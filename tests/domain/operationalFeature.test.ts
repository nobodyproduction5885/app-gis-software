import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OPERATIONAL_LIMITATION,
  OPERATIONAL_FEATURE_BUDGETS,
  OPERATIONAL_STYLE_BOUNDS,
  createOperationalFeature,
  createOperationalFeatureLayer,
  fingerprintOperationalGeometry,
  validateOperationalFeatureCollections,
} from '../../src/domain/operationalFeature';
import {
  WGS84_CRS,
  createProjectionPlan,
  transformOperationalGeometry,
} from '../../src/domain/projectionAdapter';
import { createLandProject, projectWithChanges } from '../../src/domain/project';
import { createAttachmentMetadata, createNote } from '../../src/domain/records';
import { FIXED_TIME, createProjectFixture } from '../helpers/projectFixture';
import {
  PROJECT_UTM_15N,
  createOperationalFeatureFixture,
  createOperationalLayerFixture,
  createOperationalProjectFixture,
} from '../helpers/operationalFixture';

describe('operational feature domain and schema 6 integration', () => {
  it('owns immutable normalized geometry, properties, ordering, and stable fingerprints', () => {
    const sourceCoordinates: Array<[number, number]> = [
      [0, 0],
      [3, 4],
    ];
    const sourceProperties = { zeta: true, alpha: 'first' };
    const featureInput = featureInputWithoutFingerprints();
    const feature = createOperationalFeature({
      ...featureInput,
      geometry: { type: 'LineString', coordinates: sourceCoordinates },
      properties: sourceProperties,
    });
    sourceCoordinates[0][0] = 99;
    sourceProperties.alpha = 'mutated';

    expect(feature.geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [3, 4],
      ],
    });
    expect(feature.properties).toEqual({ alpha: 'first', zeta: true });
    expect(feature.geometryFingerprint).toBe(fingerprintOperationalGeometry(feature.geometry));
    expect(Object.isFrozen(feature)).toBe(true);
    expect(Object.isFrozen(feature.geometry)).toBe(true);
  });

  it('enforces geometry/property budgets and rejects unsafe or degenerate values', () => {
    const excessive = Array.from(
      { length: OPERATIONAL_FEATURE_BUDGETS.maximumCoordinatesPerFeature + 1 },
      (_, index) => [index, index % 2] as const,
    );
    expect(() =>
      createOperationalFeature({
        ...featureInputWithoutFingerprints(),
        geometry: { type: 'LineString', coordinates: excessive },
      }),
    ).toThrow(/coordinate feature budget/);
    expect(() =>
      createOperationalFeature({
        ...featureInputWithoutFingerprints(),
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
            [
              [1, 1],
              [2, 1],
              [1, 2],
              [1, 1],
            ],
          ],
        } as never,
      }),
    ).toThrow(/holes are unsupported/);
    expect(() =>
      createOperationalFeature({
        ...featureInputWithoutFingerprints(),
        properties: { nested: { unsafe: true } },
      }),
    ).toThrow(/scalar JSON value/);
    expect(() =>
      createOperationalFeature({
        ...featureInputWithoutFingerprints(),
        geometry: {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [0, 0],
          ],
        },
      }),
    ).toThrow(/consecutive duplicate/);
  });

  it('enforces contiguous layer order and exact bidirectional feature membership', () => {
    const feature = createOperationalFeatureFixture();
    const layer = createOperationalLayerFixture([feature.id]);
    const collections = validateOperationalFeatureCollections([layer], [feature]);
    expect(collections.coordinateCount).toBe(2);
    expect(collections.layers[0]).toBe(layer);
    expect(collections.features[0]).toBe(feature);

    const wrongOrder = createOperationalFeatureLayer({ ...layer, order: 2 });
    expect(() => validateOperationalFeatureCollections([wrongOrder], [feature])).toThrow(
      /contiguous/,
    );
    const orphanLayer = createOperationalFeatureLayer({ ...layer, featureIds: [] });
    expect(() => validateOperationalFeatureCollections([orphanLayer], [feature])).toThrow(
      /not ordered by its layer/,
    );
  });

  it('round-trips record and attachment links and blocks deleting a referenced feature', () => {
    const project = createOperationalProjectFixture();
    const featureId = project.operationalFeatures[0].id;
    const note = createNote({
      id: 'note-road',
      title: 'Road note',
      content: 'Synthetic note.',
      occurredAt: FIXED_TIME,
      target: { kind: 'operational-feature', id: featureId },
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
    });
    const attachment = createAttachmentMetadata({
      id: 'attachment-road',
      filename: 'road.txt',
      mediaType: 'text/plain',
      byteSize: 4,
      linkedRecord: { type: 'operational-feature', id: featureId },
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
    });
    const linked = projectWithChanges(
      project,
      { notes: [...project.notes, note], attachments: [...project.attachments, attachment] },
      () => '2026-07-27T13:00:00.000Z',
    );
    expect(linked.notes.at(-1)?.target).toEqual({ kind: 'operational-feature', id: featureId });
    expect(linked.attachments.at(-1)?.linkedRecord.type).toBe('operational-feature');

    expect(() =>
      projectWithChanges(
        linked,
        {
          operationalFeatureLayers: [],
          operationalFeatures: [],
          settings: {
            selectedOperationalLayerId: null,
            selectedOperationalFeatureId: null,
          },
        },
        () => '2026-07-27T13:01:00.000Z',
      ),
    ).toThrow(/links to missing operational feature/);
  });

  it('rejects operational project-CRS drift and selected layer/feature mismatch', () => {
    const base = createProjectFixture();
    const feature = createOperationalFeatureFixture();
    const layer = createOperationalFeatureLayer({
      ...createOperationalLayerFixture([feature.id]),
      projectCrs: { identifier: 'EPSG:32614', kind: 'projected', axisOrder: 'easting-northing' },
    });
    expect(() =>
      createLandProject({
        ...base,
        operationalFeatureLayers: [layer],
        operationalFeatures: [feature],
      }),
    ).toThrow(/does not use the project's exact CRS semantics/);

    const validLayer = createOperationalLayerFixture([feature.id]);
    expect(() =>
      createLandProject({
        ...base,
        operationalFeatureLayers: [validLayer],
        operationalFeatures: [feature],
        settings: {
          ...base.settings,
          selectedOperationalLayerId: 'missing-layer',
          selectedOperationalFeatureId: feature.id,
        },
      }),
    ).toThrow(/Selected operational layer/);
    expect(validLayer.projectCrs).toEqual(PROJECT_UTM_15N);
    expect(validLayer.limitations).not.toContain(DEFAULT_OPERATIONAL_LIMITATION);
  });

  it('rederives Imported geometry and validates the exact focused transform plan', () => {
    const sourceGeometry = {
      type: 'LineString' as const,
      coordinates: [
        [-93, 45],
        [-92.9999, 45.0001],
      ],
    };
    const plan = createProjectionPlan(WGS84_CRS, PROJECT_UTM_15N);
    if (plan.status !== 'supported') throw new Error(plan.reason);
    const geometry = transformOperationalGeometry(sourceGeometry, plan.metadata);
    const imported = createOperationalFeature({
      ...featureInputWithoutFingerprints(),
      geometry,
      sourceGeometry,
      provenance: {
        classification: 'Imported',
        sourceFeatureIndex: 0,
        sourcePartIndex: null,
        warnings: [],
        limitations: ['Synthetic lineage test.'],
        editLineage: null,
      },
      transform: plan.metadata,
    });
    const { geometryFingerprint: _geometryFingerprint, ...withoutGeometryFingerprint } = imported;
    void _geometryFingerprint;
    expect(() =>
      createOperationalFeature({
        ...withoutGeometryFingerprint,
        geometry: { type: 'Point', coordinates: [500_000, 4_982_950.4002] },
      }),
    ).toThrow(/exactly equal.*source transformation/i);
    expect(() =>
      createOperationalFeature({
        ...imported,
        transform: { ...plan.metadata, method: 'ltw-wgs84-web-mercator' },
      }),
    ).toThrow(/exact focused projection plan/i);
    expect(() =>
      createOperationalFeature({
        ...imported,
        transform: {
          ...plan.metadata,
          method: 'ltw-wgs84-utm',
          targetCrs: {
            identifier: 'EPSG:3857',
            kind: 'projected',
            axisOrder: 'easting-northing',
          },
        },
      }),
    ).toThrow(/exact focused projection plan/i);
    expect(() =>
      createOperationalFeature({ ...imported, geometryFingerprint: 'fnv1a64:0000000000000000' }),
    ).toThrow(/fingerprint does not match/i);
    expect(() =>
      createOperationalFeature({
        ...featureInputWithoutFingerprints(),
        provenance: {
          classification: 'Imported',
          sourceFeatureIndex: 0,
          sourcePartIndex: null,
          warnings: [],
          limitations: ['Synthetic lineage test.'],
        },
      }),
    ).toThrow(/preserve bounded source geometry/i);
  });

  it('accepts validated Derived manual-edit lineage and rejects forged lineage on reopen', () => {
    const sourceGeometry = {
      type: 'LineString' as const,
      coordinates: [
        [-93, 45],
        [-92.9999, 45.0001],
      ],
    };
    const plan = createProjectionPlan(WGS84_CRS, PROJECT_UTM_15N);
    if (plan.status !== 'supported') throw new Error(plan.reason);
    const baseGeometry = transformOperationalGeometry(sourceGeometry, plan.metadata);
    const geometry = { type: 'Point' as const, coordinates: [500_001, 4_982_951] as const };
    const lineage = {
      method: 'ltw-manual-geometry-edit' as const,
      version: '1.0.0' as const,
      baseTransformedGeometryFingerprint: fingerprintOperationalGeometry(baseGeometry),
      resultGeometryFingerprint: fingerprintOperationalGeometry(geometry),
      editedAt: FIXED_TIME,
      projectContentRevision: 7,
      warnings: ['Synthetic manual edit.'],
      limitations: ['Not survey evidence.'],
    };
    const derived = createOperationalFeature({
      ...featureInputWithoutFingerprints(),
      geometry,
      sourceGeometry,
      provenance: {
        classification: 'Derived',
        sourceFeatureIndex: 0,
        sourcePartIndex: null,
        warnings: [],
        limitations: ['Synthetic lineage test.'],
        editLineage: lineage,
      },
      transform: plan.metadata,
    });
    expect(derived.provenance.editLineage).toEqual(lineage);
    expect(() =>
      createOperationalFeature({
        ...derived,
        provenance: {
          ...derived.provenance,
          editLineage: {
            ...lineage,
            baseTransformedGeometryFingerprint: 'fnv1a64:0000000000000000',
          },
        },
      }),
    ).toThrow(/base fingerprint/i);
    expect(() =>
      createOperationalFeature({
        ...derived,
        provenance: { ...derived.provenance, editLineage: null },
      }),
    ).toThrow(/Derived with explicit geometry-edit lineage/i);
  });

  it('enforces separate project, retained-source, total-stored, and decoded policies', () => {
    const transform = {
      method: 'identity' as const,
      version: '1.0.0' as const,
      sourceCrs: PROJECT_UTM_15N,
      targetCrs: PROJECT_UTM_15N,
    };
    const features = Array.from({ length: 38 }, (_, featureIndex) => {
      const sourceGeometry = {
        type: 'LineString' as const,
        coordinates: Array.from(
          { length: OPERATIONAL_FEATURE_BUDGETS.maximumCoordinatesPerFeature },
          (_, coordinateIndex) =>
            [500_000 + coordinateIndex, 4_100_000 - featureIndex - coordinateIndex / 10] as const,
        ),
      };
      const geometry = {
        type: 'Point' as const,
        coordinates: [500_000 + featureIndex, 4_100_000 - featureIndex] as const,
      };
      return createOperationalFeature({
        ...featureInputWithoutFingerprints(),
        id: `retained-source-${featureIndex}`,
        geometry,
        sourceGeometry,
        provenance: {
          classification: 'Derived',
          sourceFeatureIndex: featureIndex,
          sourcePartIndex: null,
          warnings: [],
          limitations: ['Synthetic budget fixture.'],
          editLineage: {
            method: 'ltw-manual-geometry-edit',
            version: '1.0.0',
            baseTransformedGeometryFingerprint: fingerprintOperationalGeometry(sourceGeometry),
            resultGeometryFingerprint: fingerprintOperationalGeometry(geometry),
            editedAt: FIXED_TIME,
            projectContentRevision: 1,
            warnings: ['Synthetic budget edit.'],
            limitations: ['Synthetic only.'],
          },
        },
        transform,
      });
    });
    const layer = createOperationalFeatureLayer({
      ...createOperationalLayerFixture([]),
      featureIds: features.map((feature) => feature.id),
    });
    expect(() => validateOperationalFeatureCollections([layer], features)).toThrow(
      /retained-source budget/i,
    );
    const totalBudgetFeatures = Array.from({ length: 40 }, (_, featureIndex) => {
      const sourceGeometry = {
        type: 'LineString' as const,
        coordinates: Array.from(
          { length: 1_875 },
          (_, coordinateIndex) =>
            [400_000 + coordinateIndex, 4_000_000 - featureIndex - coordinateIndex / 10] as const,
        ),
      };
      const geometry = {
        type: 'LineString' as const,
        coordinates: Array.from(
          { length: 2_000 },
          (_, coordinateIndex) =>
            [500_000 + coordinateIndex, 4_100_000 - featureIndex - coordinateIndex / 10] as const,
        ),
      };
      return createOperationalFeature({
        ...featureInputWithoutFingerprints(),
        id: `total-stored-${featureIndex}`,
        geometry,
        sourceGeometry,
        provenance: {
          classification: 'Derived',
          sourceFeatureIndex: featureIndex,
          sourcePartIndex: null,
          warnings: [],
          limitations: ['Synthetic budget fixture.'],
          editLineage: {
            method: 'ltw-manual-geometry-edit',
            version: '1.0.0',
            baseTransformedGeometryFingerprint: fingerprintOperationalGeometry(sourceGeometry),
            resultGeometryFingerprint: fingerprintOperationalGeometry(geometry),
            editedAt: FIXED_TIME,
            projectContentRevision: 1,
            warnings: ['Synthetic budget edit.'],
            limitations: ['Synthetic only.'],
          },
        },
        transform,
      });
    });
    const totalBudgetLayer = createOperationalFeatureLayer({
      ...createOperationalLayerFixture([]),
      featureIds: totalBudgetFeatures.map((feature) => feature.id),
    });
    expect(() =>
      validateOperationalFeatureCollections([totalBudgetLayer], totalBudgetFeatures),
    ).toThrow(/total stored-geometry budget/i);
    expect(OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates).toBe(100_000);
    expect(OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates).toBe(75_000);
    expect(OPERATIONAL_FEATURE_BUDGETS.maximumTotalStoredCoordinates).toBe(150_000);
    expect(OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes).toBe(
      128 * 1024 * 1024,
    );
  });

  it('publishes the exact style bounds used by validation', () => {
    expect(OPERATIONAL_STYLE_BOUNDS).toEqual({
      lineWidth: { minimum: 1, maximum: 8, step: 1 },
      pointSize: { minimum: 4, maximum: 24, step: 1 },
      fillOpacity: { minimum: 0, maximum: 0.6, step: 0.05 },
    });
    expect(() =>
      createOperationalFeatureLayer({
        ...createOperationalLayerFixture([]),
        style: { pointSize: OPERATIONAL_STYLE_BOUNDS.pointSize.maximum + 1 },
      }),
    ).toThrow(/point size/i);
  });
});

function featureInputWithoutFingerprints() {
  const { geometryFingerprint, sourceGeometryFingerprint, ...input } =
    createOperationalFeatureFixture();
  void geometryFingerprint;
  void sourceGeometryFingerprint;
  return input;
}
