import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import { createProjectDocument } from '../../src/domain/projectDocument';
import {
  createOperationalFeature,
  createOperationalFeatureLayer,
  duplicateOperationalFeature,
  fingerprintOperationalGeometry,
} from '../../src/domain/operationalFeature';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { IndexedDbProjectRepository } from '../../src/persistence/indexedDbProjectRepository';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
} from '../../src/persistence/projectBundle';
import { createOperationalFeatureFixture } from '../helpers/operationalFixture';
import {
  importedCorrectionProject,
  CORRECTION_TIME,
} from '../helpers/operationalReviewCorrectionFixture';
function sourceFor(classification: 'Imported' | 'Observed' | 'Derived') {
  const imported = importedCorrectionProject().operationalFeatures[0];
  if (classification === 'Imported') return imported;
  if (classification === 'Observed') return createOperationalFeatureFixture();
  const geometry = { type: 'Point' as const, coordinates: [500001, 4982951] as const };
  return createOperationalFeature({
    ...imported,
    geometry,
    geometryFingerprint: undefined,
    provenance: {
      ...imported.provenance,
      classification: 'Derived',
      editLineage: {
        method: 'ltw-manual-geometry-edit',
        version: '1.0.0',
        baseTransformedGeometryFingerprint: imported.geometryFingerprint,
        resultGeometryFingerprint: fingerprintOperationalGeometry(geometry),
        editedAt: CORRECTION_TIME,
        projectContentRevision: 1,
        warnings: [],
        limitations: ['Synthetic edited copy fixture.'],
      },
    },
  });
}
describe('Imported/Observed/Derived independent operational duplication', () => {
  it.each(['Imported', 'Observed', 'Derived'] as const)(
    'copies %s and prior copies into another layer, survives source deletion and all persistence modes',
    async (classification) => {
      const base = importedCorrectionProject();
      const source = sourceFor(classification);
      const first = duplicateOperationalFeature({
        feature: source,
        id: 'copy-one',
        layerId: 'copy-layer',
        copiedAt: CORRECTION_TIME,
      });
      const second = duplicateOperationalFeature({
        feature: first,
        id: 'copy-two',
        layerId: 'copy-layer',
        copiedAt: CORRECTION_TIME,
      });
      expect(first.provenance.classification).toBe(classification);
      expect(first.geometryFingerprint).toBe(source.geometryFingerprint);
      expect(first.sourceGeometryFingerprint).toBe(source.sourceGeometryFingerprint);
      expect(first.provenance.editLineage).toEqual(source.provenance.editLineage);
      expect(first.provenance.copyAudit).toEqual({
        copiedFromFeatureId: source.id,
        copiedFromGeometryFingerprint: source.geometryFingerprint,
        copiedFromSourceGeometryFingerprint: source.sourceGeometryFingerprint,
        copiedAt: CORRECTION_TIME,
        copyMethod: 'ltw-record-copy',
        version: '1.0.0',
      });
      expect(second.provenance.copyAudit?.copiedFromFeatureId).toBe(first.id);
      const layer = createOperationalFeatureLayer({
        ...base.operationalFeatureLayers[0],
        id: 'copy-layer',
        featureIds: [second.id],
      });
      // Both historical source records are absent. No FK or live copy graph exists.
      const independent = createLandProject({
        ...base,
        operationalFeatureLayers: [layer],
        operationalFeatures: [second],
      });
      for (const repository of [
        new MemoryProjectRepository(),
        new IndexedDbProjectRepository(new IDBFactory(), 'copy-' + classification),
      ]) {
        await repository.create(independent);
        expect((await repository.load(independent.id)).operationalFeatures).toEqual([second]);
      }
      const document = createProjectDocument({
        documentId: 'synthetic-copy-document',
        project: independent,
      });
      const reopened = parseProjectDocumentBundle(
        exportProjectDocumentBundle(document, CORRECTION_TIME),
      );
      expect(reopened.project.operationalFeatures).toEqual([second]);
      expect(reopened.documentId).toBe(document.documentId);
    },
  );
  it('rejects an invalid duplication without mutating its source', () => {
    const source = sourceFor('Imported');
    const before = JSON.stringify(source);
    expect(() =>
      duplicateOperationalFeature({
        feature: source,
        id: source.id,
        layerId: source.layerId,
        copiedAt: CORRECTION_TIME,
      }),
    ).toThrow(/new feature ID/);
    expect(() =>
      duplicateOperationalFeature({
        feature: source,
        id: 'new-copy',
        layerId: '',
        copiedAt: CORRECTION_TIME,
      }),
    ).toThrow();
    expect(JSON.stringify(source)).toBe(before);
  });
});
