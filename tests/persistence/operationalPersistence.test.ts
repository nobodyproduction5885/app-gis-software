import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createProjectDocument } from '../../src/domain/projectDocument';
import { createLandProject } from '../../src/domain/project';
import { fingerprintOperationalGeometry } from '../../src/domain/operationalFeature';
import {
  buildOperationalGeoJsonImportReview,
  commitOperationalGeoJsonImportReview,
} from '../../src/domain/operationalGeoJson';
import { IndexedDbProjectRepository } from '../../src/persistence/indexedDbProjectRepository';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
} from '../../src/persistence/projectBundle';
import { createOperationalProjectFixture } from '../helpers/operationalFixture';
import { createProjectFixture } from '../helpers/projectFixture';
import { PROJECT_UTM_15N } from '../helpers/operationalFixture';

describe('schema-6 operational persistence parity', () => {
  it('round-trips exact operational identity through memory and IndexedDB repositories', async () => {
    const project = createOperationalProjectFixture();
    const memory = new MemoryProjectRepository();
    const indexedDb = new IndexedDbProjectRepository(
      new IDBFactory(),
      'schema-6-operational-persistence',
    );

    await memory.create(project);
    await indexedDb.create(project);
    const memoryRestored = await memory.load(project.id);
    const indexedDbRestored = await indexedDb.load(project.id);

    expect(memoryRestored).toEqual(project);
    expect(indexedDbRestored).toEqual(project);
    expect(memoryRestored.operationalFeatureLayers[0]).toEqual(
      indexedDbRestored.operationalFeatureLayers[0],
    );
    expect(memoryRestored.operationalFeatures[0].geometryFingerprint).toBe(
      indexedDbRestored.operationalFeatures[0].geometryFingerprint,
    );
    expect(memoryRestored.terrainLayers[0]).toEqual(indexedDbRestored.terrainLayers[0]);
  });

  it('keeps bundle format 2 and emits deterministic operational project documents', () => {
    const project = createOperationalProjectFixture();
    const document = createProjectDocument({ documentId: 'document-operational', project });
    const exportedAt = '2026-08-28T12:00:00.000Z';
    const first = exportProjectDocumentBundle(document, exportedAt);
    const second = exportProjectDocumentBundle(document, exportedAt);
    const restored = parseProjectDocumentBundle(first);

    expect(second).toEqual(first);
    expect(restored.bundleFormatVersion).toBe(2);
    expect(restored.project.schemaVersion).toBe(6);
    expect(restored.project.operationalFeatureLayers).toEqual(project.operationalFeatureLayers);
    expect(restored.project.operationalFeatures).toEqual(project.operationalFeatures);
    expect(restored.project.settings.selectedOperationalFeatureId).toBe(
      project.operationalFeatures[0].id,
    );
  });

  it('rejects forged Imported geometry before memory/IndexedDB mutation and on bundle reopen', async () => {
    const project = importedProject();
    const hostile = structuredClone(project) as unknown as Record<string, unknown>;
    const hostileFeatures = hostile.operationalFeatures as Array<Record<string, unknown>>;
    const forgedGeometry = { type: 'Point', coordinates: [1, 2] };
    hostileFeatures[0].geometry = forgedGeometry;
    hostileFeatures[0].geometryFingerprint = fingerprintOperationalGeometry(
      forgedGeometry as never,
    );

    const memory = new MemoryProjectRepository();
    await expect(memory.create(hostile as never)).rejects.toThrow(/source transformation/i);
    expect(await memory.list()).toEqual([]);

    const indexedDb = new IndexedDbProjectRepository(
      new IDBFactory(),
      'schema-6-hostile-operational-lineage',
    );
    await expect(indexedDb.create(hostile as never)).rejects.toThrow(/source transformation/i);
    expect(await indexedDb.list()).toEqual([]);

    const document = createProjectDocument({ documentId: 'hostile-lineage-document', project });
    const bundle = exportProjectDocumentBundle(document, '2026-08-28T12:00:00.000Z');
    const manifestLength = new DataView(
      bundle.buffer,
      bundle.byteOffset,
      bundle.byteLength,
    ).getUint32(12, true);
    const manifest = JSON.parse(new TextDecoder().decode(bundle.subarray(20, 20 + manifestLength)));
    manifest.project.operationalFeatures[0].geometry = forgedGeometry;
    manifest.project.operationalFeatures[0].geometryFingerprint = fingerprintOperationalGeometry(
      forgedGeometry as never,
    );
    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
    const payload = bundle.subarray(20 + manifestLength);
    const hostileBundle = new Uint8Array(20 + manifestBytes.byteLength + payload.byteLength);
    hostileBundle.set(bundle.subarray(0, 20));
    const view = new DataView(hostileBundle.buffer);
    view.setUint32(12, manifestBytes.byteLength, true);
    hostileBundle.set(manifestBytes, 20);
    hostileBundle.set(payload, 20 + manifestBytes.byteLength);
    expect(() => parseProjectDocumentBundle(hostileBundle)).toThrow(/source transformation/i);
  });
});

function importedProject() {
  const context = {
    projectId: 'project-fixture',
    projectSessionGeneration: 1,
    projectContentRevision: 0,
    projectCrs: PROJECT_UTM_15N,
    existingLayerIds: [] as string[],
    existingFeatureIds: [] as string[],
  };
  const review = buildOperationalGeoJsonImportReview({
    filename: 'persistence-lineage.geojson',
    bytes: new TextEncoder().encode(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { name: 'Imported lineage' },
            geometry: { type: 'Point', coordinates: [-93, 45] },
          },
        ],
      }),
    ),
    sourceContract: 'rfc7946-wgs84',
    context,
  });
  const commit = commitOperationalGeoJsonImportReview({
    review,
    context,
    collisionStrategy: 'reject',
    importedAt: '2026-08-28T12:00:00.000Z',
  });
  const base = createProjectFixture();
  return createLandProject({
    ...base,
    operationalFeatureLayers: [commit.layer],
    operationalFeatures: commit.features,
  });
}
