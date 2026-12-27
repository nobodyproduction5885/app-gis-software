import { describe, expect, it } from 'vitest';
import { createOperationalFeature } from '../../src/domain/operationalFeature';
import {
  buildOperationalTerrainProfile,
  measureOperationalFeature,
} from '../../src/domain/operationalMeasurements';
import { createUnknownProjectSpatialReference } from '../../src/domain/spatialReference';
import { FIXED_TIME, createProjectFixture } from '../helpers/projectFixture';
import { createOperationalFeatureFixture } from '../helpers/operationalFixture';

describe('operational measurements and terrain profile', () => {
  it('reports projected point, line, and polygon values with explicit units and limitations', () => {
    const project = createProjectFixture();
    const point = createOperationalFeatureFixture({ type: 'Point', coordinates: [3, 4] });
    const line = createOperationalFeatureFixture({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [3, 4],
      ],
    });
    const polygon = createOperationalFeatureFixture({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [4, 0],
          [4, 3],
          [0, 3],
          [0, 0],
        ],
      ],
    });

    expect(measureOperationalFeature(point, project.spatialReference).coordinates).toMatchObject({
      status: 'available',
      x: 3,
      y: 4,
      unit: 'metre',
      crs: 'EPSG:32615',
    });
    expect(measureOperationalFeature(line, project.spatialReference).length).toMatchObject({
      status: 'available',
      value: 5,
      unit: 'metres',
    });
    expect(measureOperationalFeature(polygon, project.spatialReference).perimeter).toMatchObject({
      status: 'available',
      value: 14,
    });
    expect(measureOperationalFeature(polygon, project.spatialReference).area).toMatchObject({
      status: 'available',
      value: 12,
      unit: 'square metres',
    });
  });

  it('withholds measurements for unknown-definition and non-4326 geographic coordinates', () => {
    const point = createOperationalFeatureFixture({ type: 'Point', coordinates: [3, 4] });
    expect(
      measureOperationalFeature(point, createUnknownProjectSpatialReference()).coordinates,
    ).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('unknown') });
    const spatialReference = createProjectFixture().spatialReference;
    expect(
      measureOperationalFeature(point, {
        ...spatialReference,
        crs: { status: 'known', value: { identifier: 'EPSG:4269' } },
        horizontalUnits: {
          status: 'known',
          value: { code: 'degree', label: 'degrees' },
        },
      }).coordinates,
    ).toMatchObject({ status: 'unavailable' });
    expect(
      measureOperationalFeature(point, {
        ...spatialReference,
        crs: { status: 'known', value: { identifier: 'EPSG:9999' } },
      }).coordinates,
    ).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('has no recognized semantics'),
    });
  });

  it('samples the immutable affine terrain grid and keeps no-data spans unresolved', () => {
    const project = createProjectFixture();
    const derived = project.terrainLayers[1];
    const line = createOperationalFeatureFixture({
      type: 'LineString',
      coordinates: [
        [500_000, 4_100_000],
        [500_010, 4_099_990],
      ],
    });
    const profile = buildOperationalTerrainProfile(line, project.spatialReference, derived);
    expect(profile.status).toBe('available');
    if (profile.status === 'available') {
      expect(profile.sampleCount).toBe(3);
      expect(profile.totalDistance).toBeCloseTo(Math.sqrt(200));
      expect(profile.resolvedDistance).toBeCloseTo(profile.totalDistance);
      expect(profile.unresolvedDistance).toBe(0);
      expect(profile.samples.every((sample) => sample.resolved)).toBe(true);
      expect(profile.method).toBe('affine-triangle-linear-profile');
    }

    const { geometryFingerprint, sourceGeometryFingerprint, ...lineInput } = line;
    void geometryFingerprint;
    void sourceGeometryFingerprint;
    const outside = createOperationalFeature({
      ...lineInput,
      id: 'operational-feature-outside',
      geometry: {
        type: 'LineString',
        coordinates: [
          [400_000, 4_000_000],
          [400_010, 4_000_000],
        ],
      },
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
    });
    const unresolved = buildOperationalTerrainProfile(outside, project.spatialReference, derived);
    expect(unresolved.status).toBe('available');
    if (unresolved.status === 'available') {
      expect(unresolved.resolvedDistance).toBe(0);
      expect(unresolved.unresolvedDistance).toBe(unresolved.totalDistance);
      expect(unresolved.ascent).toBeNull();
      expect(unresolved.warnings.join(' ')).toMatch(/unresolved/);
    }
  });
});
