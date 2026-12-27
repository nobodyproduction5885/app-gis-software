import { describe, expect, it } from 'vitest';
import {
  buildOperationalGeoJsonImportReview,
  commitOperationalGeoJsonImportReview,
  exportOperationalGeoJson,
  type OperationalImportContext,
} from '../../src/domain/operationalGeoJson';
import { PROJECT_UTM_15N } from '../helpers/operationalFixture';
import { createOperationalFeature } from '../../src/domain/operationalFeature';

const encoder = new TextEncoder();
const importedAt = '2026-08-28T12:00:00.000Z';

function bytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function context(overrides: Partial<OperationalImportContext> = {}): OperationalImportContext {
  return {
    projectId: 'project-operational',
    projectSessionGeneration: 4,
    projectContentRevision: 9,
    projectCrs: PROJECT_UTM_15N,
    existingLayerIds: [],
    existingFeatureIds: [],
    ...overrides,
  };
}

function mixedGeoJson(): unknown {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          name: 'Gate A',
          category: 'gate',
          status: 'active',
          tags: 'north, access',
          inspected: true,
          nested: { omitted: true },
        },
        geometry: { type: 'Point', coordinates: [-93, 45] },
      },
      {
        type: 'Feature',
        properties: { name: 'Routes', category: 'trail' },
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [
              [-93, 45],
              [-92.9999, 45.0001],
            ],
            [
              [-92.9998, 45.0001],
              [-92.9997, 45.0002],
            ],
          ],
        },
      },
    ],
  };
}

describe('bounded operational GeoJSON import and export', () => {
  it('builds a non-mutating explicit-CRS review and deterministically expands multi-geometry', () => {
    const source = mixedGeoJson();
    const before = JSON.stringify(source);
    const review = buildOperationalGeoJsonImportReview({
      filename: 'synthetic-access.geojson',
      bytes: bytes(source),
      sourceContract: 'rfc7946-wgs84',
      context: context(),
    });

    expect(JSON.stringify(source)).toBe(before);
    expect(review.sourceFeatureCount).toBe(2);
    expect(review.normalizedFeatureCount).toBe(3);
    expect(review.geometryCounts).toEqual({ Point: 1, LineString: 2, Polygon: 0 });
    expect(review.reprojectionRequired).toBe(true);
    expect(review.sourceCrs.identifier).toBe('EPSG:4326');
    expect(review.projectCrs.identifier).toBe('EPSG:32615');
    expect(review.omittedPropertyNames).toEqual(['nested']);
    expect(review.collisions).toEqual([]);
    expect(Object.isFrozen(review)).toBe(true);
  });

  it('binds confirmation to project/session/revision and commits exact source/project geometry', () => {
    const baseContext = context();
    const review = buildOperationalGeoJsonImportReview({
      filename: 'synthetic-access.geojson',
      bytes: bytes(mixedGeoJson()),
      sourceContract: 'rfc7946-wgs84',
      context: baseContext,
    });
    expect(() =>
      commitOperationalGeoJsonImportReview({
        review,
        context: { ...baseContext, projectContentRevision: 10 },
        collisionStrategy: 'reject',
        importedAt,
      }),
    ).toThrow(/stale/);

    const commit = commitOperationalGeoJsonImportReview({
      review,
      context: baseContext,
      collisionStrategy: 'reject',
      importedAt,
      layerName: 'Synthetic access',
    });
    expect(commit.layer.name).toBe('Synthetic access');
    expect(commit.layer.featureIds).toEqual(commit.features.map((feature) => feature.id));
    expect(commit.features[0].sourceGeometry).toEqual({
      type: 'Point',
      coordinates: [-93, 45],
    });
    expect(commit.features[0].geometry).toEqual({
      type: 'Point',
      coordinates: [500_000, expect.closeTo(4_982_950.4002, 2)],
    });
    expect(
      commit.features.every((feature) => feature.provenance.classification === 'Imported'),
    ).toBe(true);
  });

  it('requires an explicit collision choice and produces deterministic safe GeoJSON', () => {
    const initial = buildOperationalGeoJsonImportReview({
      filename: 'synthetic-access.geojson',
      bytes: bytes(mixedGeoJson()),
      sourceContract: 'rfc7946-wgs84',
      context: context(),
    });
    const collidingContext = context({
      existingLayerIds: [initial.layerId],
      existingFeatureIds: [initial.candidates[0].stableId],
    });
    const review = buildOperationalGeoJsonImportReview({
      filename: 'synthetic-access.geojson',
      bytes: bytes(mixedGeoJson()),
      sourceContract: 'rfc7946-wgs84',
      context: collidingContext,
    });
    expect(review.collisions).toContain(initial.layerId);
    expect(() =>
      commitOperationalGeoJsonImportReview({
        review,
        context: collidingContext,
        collisionStrategy: 'reject',
        importedAt,
      }),
    ).toThrow(/explicit handling choice/);

    const committed = commitOperationalGeoJsonImportReview({
      review,
      context: collidingContext,
      collisionStrategy: 'replace-layer',
      importedAt,
    });
    expect(committed.replaceLayerIds).toEqual([review.layerId]);
    const first = exportOperationalGeoJson({
      layers: [committed.layer],
      features: committed.features,
      projectCrs: PROJECT_UTM_15N,
      target: 'wgs84',
      generatedAt: importedAt,
      sourceProjectUpdatedAt: importedAt,
      filename: 'safe name.geojson',
    });
    const second = exportOperationalGeoJson({
      layers: [committed.layer],
      features: committed.features,
      projectCrs: PROJECT_UTM_15N,
      target: 'wgs84',
      generatedAt: importedAt,
      sourceProjectUpdatedAt: importedAt,
      filename: 'safe name.geojson',
    });
    expect(second.bytes).toEqual(first.bytes);
    expect(second.sha256).toBe(first.sha256);
    expect(first.filename).toBe('safe name.geojson');
    const payload = JSON.parse(new TextDecoder().decode(first.bytes));
    expect(payload.crs).toBeUndefined();
    expect(payload.ltw.targetCrs.identifier).toBe('EPSG:4326');
    expect(payload.features).toHaveLength(3);
    expect(JSON.stringify(payload)).not.toContain('C:\\');
  });

  it('rejects malformed, legacy-CRS, unsupported geometry, hostile coordinates, cancellation, and deadlines', () => {
    expect(() =>
      buildOperationalGeoJsonImportReview({
        filename: 'bad.geojson',
        bytes: encoder.encode('{'),
        sourceContract: 'rfc7946-wgs84',
        context: context(),
      }),
    ).toThrow(/malformed JSON/);
    expect(() =>
      buildOperationalGeoJsonImportReview({
        filename: 'legacy.geojson',
        bytes: bytes({ ...mixedGeoJson(), crs: { type: 'name' } }),
        sourceContract: 'rfc7946-wgs84',
        context: context(),
      }),
    ).toThrow(/legacy crs/);
    expect(() =>
      buildOperationalGeoJsonImportReview({
        filename: 'collection.geojson',
        bytes: bytes({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'GeometryCollection', geometries: [] },
            },
          ],
        }),
        sourceContract: 'rfc7946-wgs84',
        context: context(),
      }),
    ).toThrow(/GeometryCollection/);
    expect(() =>
      buildOperationalGeoJsonImportReview({
        filename: 'extent.geojson',
        bytes: bytes({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'Point', coordinates: [181, 0] },
            },
          ],
        }),
        sourceContract: 'rfc7946-wgs84',
        context: context(),
      }),
    ).toThrow(/world extent/);
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      buildOperationalGeoJsonImportReview({
        filename: 'cancel.geojson',
        bytes: bytes(mixedGeoJson()),
        sourceContract: 'rfc7946-wgs84',
        context: context(),
        signal: controller.signal,
      }),
    ).toThrow(/cancelled/);
    let now = 0;
    expect(() =>
      buildOperationalGeoJsonImportReview({
        filename: 'deadline.geojson',
        bytes: bytes(mixedGeoJson()),
        sourceContract: 'rfc7946-wgs84',
        context: context(),
        deadlineMs: 1,
        now: () => (now += 2),
      }),
    ).toThrow(/deadline/);
  });

  it('round-trips comma-bearing, multiple, Unicode, whitespace, duplicate, and empty tags losslessly', () => {
    const tagSource = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {
            ltwName: 'Lossless tags',
            ltwCategory: 'gate',
            ltwStatus: 'active',
            ltwTags: ['alpha,beta', '  multiple  ', '雪', 'alpha,beta', ''],
          },
          geometry: { type: 'Point', coordinates: [-93, 45] },
        },
      ],
    };
    const review = buildOperationalGeoJsonImportReview({
      filename: 'lossless-tags.geojson',
      bytes: bytes(tagSource),
      sourceContract: 'rfc7946-wgs84',
      context: context(),
    });
    expect(review.candidates[0].tags).toEqual(['alpha,beta', 'multiple', '雪']);
    const committed = commitOperationalGeoJsonImportReview({
      review,
      context: context(),
      collisionStrategy: 'reject',
      importedAt,
    });
    const generatedAt = '2026-08-28T12:34:56.000Z';
    const sourceProjectUpdatedAt = '2026-08-28T11:22:33.000Z';
    const first = exportOperationalGeoJson({
      layers: [committed.layer],
      features: committed.features,
      projectCrs: PROJECT_UTM_15N,
      target: 'wgs84',
      generatedAt,
      sourceProjectUpdatedAt,
    });
    const second = exportOperationalGeoJson({
      layers: [committed.layer],
      features: committed.features,
      projectCrs: PROJECT_UTM_15N,
      target: 'wgs84',
      generatedAt,
      sourceProjectUpdatedAt,
    });
    expect(second.bytes).toEqual(first.bytes);
    expect(second.sha256).toBe(first.sha256);
    const payload = JSON.parse(new TextDecoder().decode(first.bytes));
    expect(payload.ltw).toMatchObject({
      schemaVersion: 2,
      generatedAt,
      sourceProjectUpdatedAt,
    });
    expect(payload.features[0].properties.ltwTags).toEqual(['alpha,beta', 'multiple', '雪']);
    const roundTripReview = buildOperationalGeoJsonImportReview({
      filename: first.filename,
      bytes: first.bytes,
      sourceContract: 'rfc7946-wgs84',
      context: context({ projectId: 'round-trip-project' }),
    });
    expect(roundTripReview.candidates[0].tags).toEqual(committed.features[0].tags);
  });

  it('retains legacy comma-separated tags and rejects reserved LTW property collisions', () => {
    const review = buildOperationalGeoJsonImportReview({
      filename: 'legacy-tags.geojson',
      bytes: bytes({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { name: 'Legacy', tags: 'north, access' },
            geometry: { type: 'Point', coordinates: [-93, 45] },
          },
        ],
      }),
      sourceContract: 'rfc7946-wgs84',
      context: context(),
    });
    expect(review.candidates[0].tags).toEqual(['north', 'access']);
    const committed = commitOperationalGeoJsonImportReview({
      review,
      context: context(),
      collisionStrategy: 'reject',
      importedAt,
    });
    const colliding = createOperationalFeature({
      ...committed.features[0],
      properties: { ...committed.features[0].properties, ltwTags: 'user collision' },
    });
    expect(() =>
      exportOperationalGeoJson({
        layers: [committed.layer],
        features: [colliding],
        projectCrs: PROJECT_UTM_15N,
        target: 'project-crs',
        generatedAt: importedAt,
        sourceProjectUpdatedAt: importedAt,
      }),
    ).toThrow(/reserved LTW metadata.*ltwTags/i);
  });
});
