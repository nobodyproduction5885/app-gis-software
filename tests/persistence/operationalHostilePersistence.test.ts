import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createLandProject, type LandProject } from '../../src/domain/project';
import { createProjectDocument } from '../../src/domain/projectDocument';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  IndexedDbProjectRepository,
  PROJECT_OBJECT_STORE,
} from '../../src/persistence/indexedDbProjectRepository';
import { decodeStoredProjectRecord } from '../../src/persistence/storedProjectRecord';
import { migrateProjectRecord } from '../../src/persistence/migrations';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
} from '../../src/persistence/projectBundle';
import { createOperationalProjectFixture } from '../helpers/operationalFixture';
import {
  metadataHeavyProject,
  rewriteBundleProject,
  CORRECTION_TIME,
} from '../helpers/operationalReviewCorrectionFixture';

type MutableProject = {
  operationalFeatureLayers: Array<{ projectCrs: unknown }>;
  spatialReference: { crs: unknown; horizontalUnits: unknown };
};
function crsHostile(kind: string): LandProject {
  const raw = structuredClone(createOperationalProjectFixture());
  const mutable = raw as unknown as MutableProject;
  if (kind === 'unbound') mutable.operationalFeatureLayers[0].projectCrs = null;
  if (kind === 'kind')
    mutable.operationalFeatureLayers[0].projectCrs = {
      identifier: 'EPSG:32615',
      kind: 'geographic',
      axisOrder: 'longitude-latitude',
    };
  if (kind === 'axis')
    mutable.operationalFeatureLayers[0].projectCrs = {
      identifier: 'EPSG:32615',
      kind: 'projected',
      axisOrder: 'longitude-latitude',
    };
  if (kind === 'unknown')
    mutable.operationalFeatureLayers[0].projectCrs = {
      identifier: 'EPSG:9999',
      kind: 'projected',
      axisOrder: 'easting-northing',
    };
  return raw;
}
describe('hostile operational memory/IndexedDB/bundle/native-document admission', () => {
  it.each(['kind', 'axis', 'unknown', 'unbound', 'metadata'])(
    'rejects %s through every boundary without overwriting valid persisted content',
    async (kind) => {
      const valid = createOperationalProjectFixture();
      const hostile = kind === 'metadata' ? metadataHeavyProject() : crsHostile(kind);
      const error = /CRS|axis|geographic|metadata|manifest.*(large|budget|limit|exceed)/i;
      expect(() => createLandProject(hostile)).toThrow(error);
      expect(() => decodeStoredProjectRecord(hostile, () => CORRECTION_TIME)).toThrow(error);
      expect(() => migrateProjectRecord(hostile, CORRECTION_TIME)).toThrow(error);
      expect(() =>
        createProjectDocument({ documentId: 'hostile-correction', project: hostile }),
      ).toThrow(error);
      const idb = new IDBFactory();
      const databaseName = 'hostile-correction-' + kind;
      const memory = new MemoryProjectRepository();
      const indexed = new IndexedDbProjectRepository(idb, databaseName);
      for (const repository of [memory, indexed]) {
        await repository.create(valid);
        await expect(repository.save(hostile)).rejects.toThrow(error);
        expect(await repository.load(valid.id)).toEqual(valid);
        await expect(repository.create({ ...hostile, id: 'hostile-new-' + kind })).rejects.toThrow(
          error,
        );
        expect(await repository.list()).toHaveLength(1);
      }
      const bundle = exportProjectDocumentBundle(
        createProjectDocument({ documentId: 'valid-hostile-base', project: valid }),
        CORRECTION_TIME,
      );
      const hostileBundle = rewriteBundleProject(bundle, (project) => ({
        ...project,
        operationalFeatureLayers: hostile.operationalFeatureLayers,
        operationalFeatures: hostile.operationalFeatures,
        settings: hostile.settings,
      }));
      expect(() => parseProjectDocumentBundle(hostileBundle)).toThrow(error);
      // Bypass only the test database write to prove actual persisted read admission.
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = idb.open(databaseName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(PROJECT_OBJECT_STORE, 'readwrite');
        transaction.objectStore(PROJECT_OBJECT_STORE).put(hostile);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      await expect(indexed.load(valid.id)).rejects.toThrow(error);
      database.close();
    },
    60_000,
  );
});
