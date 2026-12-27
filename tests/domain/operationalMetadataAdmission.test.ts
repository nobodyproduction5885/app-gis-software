import { describe, expect, it, vi } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import {
  createOperationalFeature,
  createOperationalFeatureLayer,
  validateOperationalFeatureCollections,
} from '../../src/domain/operationalFeature';
import {
  OPERATIONAL_FEATURE_BUDGETS,
  OPERATIONAL_METADATA_DECODED_MULTIPLIER,
} from '../../src/domain/operationalPolicy';
import {
  buildOperationalGeoJsonImportReview,
  commitOperationalGeoJsonImportReview,
} from '../../src/domain/operationalGeoJson';
import { buildTerrainReport } from '../../src/reporting/reportBuilder';
import {
  createOperationalFeatureFixture,
  createOperationalLayerFixture,
  PROJECT_UTM_15N,
} from '../helpers/operationalFixture';
import {
  metadataHeavyProject,
  CORRECTION_TIME,
} from '../helpers/operationalReviewCorrectionFixture';

describe('metadata-heavy operational allocation admission', () => {
  it('counts exact UTF-8 string occurrences, ordered IDs, and metadata independently of properties', () => {
    const first = createOperationalFeature({
      ...createOperationalFeatureFixture(),
      description: '',
      tags: [],
      properties: {},
    });
    const layer = createOperationalLayerFixture([first.id]);
    const before = validateOperationalFeatureCollections([layer], [first]);
    const tags = ['north, access', '東京 🌿'];
    const afterFeature = createOperationalFeature({
      ...first,
      id: first.id + '-new',
      description: '😀,東京',
      tags,
      properties: { privateProperty: 'property-only'.repeat(100) },
    });
    const afterLayer = createOperationalFeatureLayer({ ...layer, featureIds: [afterFeature.id] });
    const after = validateOperationalFeatureCollections([afterLayer], [afterFeature]);
    const addedUtf8Bytes =
      8 + 11 + new TextEncoder().encode(tags[0]).length + new TextEncoder().encode(tags[1]).length;
    expect(after.metadataBytes - before.metadataBytes).toBe(addedUtf8Bytes);
    expect(after.propertyBytes).toBe(
      new TextEncoder().encode(JSON.stringify(afterFeature.properties)).length,
    );
    expect(after.projectCoordinateCount).toBe(2);
    expect(after.sourceCoordinateCount).toBe(0);
    expect(after.totalStoredCoordinateCount).toBe(2);
    expect(after.estimatedDecodedAllocationBytes).toBe(
      2 * 64 +
        after.propertyBytes * 2 +
        after.metadataBytes * 4 +
        after.metadataStructuralBytes +
        1024 +
        2048,
    );
    expect(OPERATIONAL_METADATA_DECODED_MULTIPLIER).toBe(4);
    expect(OPERATIONAL_FEATURE_BUDGETS.maximumAggregateMetadataBytes).toBe(6 * 1024 * 1024);
  });
  it('rejects many near-limit descriptions, tags, warnings and limitations with only 16 points before project or report work', () => {
    const hostile = metadataHeavyProject();
    expect(hostile.operationalFeatures).toHaveLength(16);
    expect(() => createLandProject(hostile)).toThrow(/metadata.*byte budget/i);
    const clock = vi.fn(() => CORRECTION_TIME);
    expect(() =>
      buildTerrainReport({ project: hostile, clock, includeOperationalContext: false } as never),
    ).toThrow(/metadata.*byte budget/i);
    expect(clock).not.toHaveBeenCalled();
  });
  it('includes existing metadata at import review and binds exact metadata totals at commit', () => {
    const context = {
      projectId: 'metadata-import',
      projectSessionGeneration: 1,
      projectContentRevision: 0,
      projectCrs: PROJECT_UTM_15N,
    };
    const options = {
      context,
      filename: 'synthetic.geojson',
      sourceContract: 'rfc7946-wgs84' as const,
      bytes: new TextEncoder().encode(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { name: 'Gate', ltwTags: ['north, access', '東京'] },
              geometry: { type: 'Point', coordinates: [-93, 45] },
            },
          ],
        }),
      ),
    };
    expect(() =>
      buildOperationalGeoJsonImportReview({
        ...options,
        context: {
          ...context,
          existingMetadataBytes: OPERATIONAL_FEATURE_BUDGETS.maximumAggregateMetadataBytes,
        },
      }),
    ).toThrow(/metadata/i);
    const review = buildOperationalGeoJsonImportReview(options);
    expect(review.budget.metadataBytes).toBeGreaterThan(0);
    expect(() =>
      commitOperationalGeoJsonImportReview({
        review,
        context: { ...context, existingMetadataBytes: 1 },
        collisionStrategy: 'reject',
        importedAt: CORRECTION_TIME,
      }),
    ).toThrow(/binding/i);
  });
});
