import { describe, expect, it } from 'vitest';
import {
  createTerrainDataset,
  knownMetadata,
  unknownMetadata,
  type AffineTransform,
  type TerrainDataset,
} from '../../src/domain/terrain';
import {
  mapMeshLocalPointToSourceCell,
  probeTerrainAtLocalPoint,
} from '../../src/rendering/terrainProbe';

const renderTransform = { width: 100, height: 50 };

function terrain(
  transform: AffineTransform | null = { values: [10, 0, 500_000, 0, -10, 4_100_000] },
  unit: 'metre' | 'degree' = 'metre',
  mask: readonly boolean[] = Array(9).fill(false),
): TerrainDataset {
  return createTerrainDataset({
    id: 'probe-terrain',
    name: 'Probe terrain',
    source: {
      filename: 'probe.tif',
      format: 'geotiff',
      importedAt: '2026-07-28T00:00:00.000Z',
      fingerprint: 'fnv1a64:probe',
      selectedBand: 1,
      sampleType: knownMetadata('Float64'),
    },
    width: 3,
    height: 3,
    elevations: [0, 10, 20, 0, mask[4] ? Number.NaN : 10, 20, 0, 10, 20],
    noData: { mask, sourceValue: -9999 },
    bounds: knownMetadata({ west: 500_000, south: 4_099_980, east: 500_020, north: 4_100_000 }),
    georeferencing: {
      transform: transform ? knownMetadata(transform) : unknownMetadata('fixture'),
      cellSize: knownMetadata({ x: 10, y: 10 }),
    },
    horizontalUnits: knownMetadata({
      code: unit,
      label: unit === 'metre' ? 'metres' : 'degrees',
    }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs:
      unit === 'metre'
        ? knownMetadata({ identifier: 'EPSG:32615' })
        : knownMetadata({ identifier: 'EPSG:4326' }),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

describe('full-resolution terrain probing', () => {
  it('maps all sampled-mesh corners and clamps edges to the full source grid', () => {
    const large = { width: 2_000, height: 2_000 } as TerrainDataset;

    expect(mapMeshLocalPointToSourceCell(-50, 25, renderTransform, large)).toMatchObject({
      row: 0,
      column: 0,
    });
    expect(mapMeshLocalPointToSourceCell(50, 25, renderTransform, large)).toMatchObject({
      row: 0,
      column: 1_999,
    });
    expect(mapMeshLocalPointToSourceCell(-50, -25, renderTransform, large)).toMatchObject({
      row: 1_999,
      column: 0,
    });
    expect(mapMeshLocalPointToSourceCell(80, -80, renderTransform, large)).toMatchObject({
      row: 1_999,
      column: 1_999,
    });
  });

  it('reports affine coordinates, elevation, unit-aware slope, and downslope aspect', () => {
    const result = probeTerrainAtLocalPoint(terrain(), renderTransform, 0, 0);

    expect(result.cell).toMatchObject({ row: 1, column: 1 });
    expect(result.projectCoordinate).toEqual({ x: 500_010, y: 4_099_990 });
    expect(result.elevation).toBe(10);
    expect(result.slopeDegrees).toMatchObject({ status: 'available', value: 45 });
    expect(result.aspectDegrees).toMatchObject({ status: 'available', value: 270 });
  });

  it('uses the complete rotated/skewed affine transform for project coordinates', () => {
    const result = probeTerrainAtLocalPoint(
      terrain({ values: [10, 3, 100, 4, -8, 200] }),
      renderTransform,
      0,
      0,
    );

    expect(result.projectCoordinate).toEqual({ x: 113, y: 196 });
    expect(result.aspectDegrees.status).toBe('available');
  });

  it('does not fabricate values at no-data cells', () => {
    const mask = [false, false, false, false, true, false, false, false, false];
    const result = probeTerrainAtLocalPoint(
      terrain(undefined, 'metre', mask),
      renderTransform,
      0,
      0,
    );

    expect(result.noData).toBe(true);
    expect(result.elevation).toBeNull();
    expect(result.slopeDegrees).toMatchObject({ status: 'unavailable' });
    expect(result.aspectDegrees).toMatchObject({ status: 'unavailable' });
  });

  it('warns for unknown transforms and refuses geographic slope/aspect', () => {
    const unknown = probeTerrainAtLocalPoint(terrain(null), renderTransform, 0, 0);
    expect(unknown.projectCoordinate).toBeNull();
    expect(unknown.aspectDegrees).toMatchObject({
      status: 'unavailable',
      warning: expect.stringContaining('affine transform'),
    });

    const geographic = probeTerrainAtLocalPoint(
      terrain(undefined, 'degree'),
      renderTransform,
      0,
      0,
    );
    expect(geographic.slopeDegrees).toMatchObject({
      status: 'unavailable',
      warning: expect.stringContaining('Angular'),
    });
    expect(geographic.aspectDegrees).toMatchObject({ status: 'unavailable' });
  });

  it('reports a singular affine as unavailable for slope and aspect orientation', () => {
    const result = probeTerrainAtLocalPoint(
      terrain({ values: [1, 2, 0, 2, 4, 0] }),
      renderTransform,
      0,
      0,
    );
    expect(result.slopeDegrees).toMatchObject({
      status: 'unavailable',
      warning: expect.stringContaining('singular'),
    });
    expect(result.aspectDegrees).toMatchObject({ status: 'unavailable' });
  });
});
