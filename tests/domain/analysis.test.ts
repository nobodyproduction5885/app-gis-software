import { describe, expect, it } from 'vitest';
import {
  GAP_INTERPOLATION_METHOD,
  MAX_RENDERER_ANALYSIS_CELLS,
  calculateAspectAt,
  calculateSlopeAt,
  calculateSlopeSummary,
  createGapInterpolationResult,
  interpolateMissingElevations,
} from '../../src/domain/analysis';
import {
  createTerrainDataset,
  knownMetadata,
  summarizeTerrain,
  TERRAIN_SURFACE_DIMENSIONS_ERROR,
  unknownMetadata,
  type TerrainDataset,
} from '../../src/domain/terrain';

function terrain(
  elevations: readonly number[],
  options: {
    width?: number;
    height?: number;
    mask?: readonly boolean[];
    spacing?: { x: number; y: number } | null;
    horizontalUnit?: 'metre' | 'foot' | 'degree' | null;
    elevationUnit?: 'metre' | 'foot' | null;
  } = {},
): TerrainDataset {
  const width = options.width ?? 3;
  const height = options.height ?? Math.ceil(elevations.length / width);
  const mask = options.mask ?? elevations.map((value) => !Number.isFinite(value));
  const unit = (code: 'metre' | 'foot' | 'degree') =>
    ({
      code,
      label: code === 'metre' ? 'metres' : code === 'foot' ? 'feet' : 'degrees',
    }) as const;

  return createTerrainDataset({
    name: 'Test terrain',
    source: {
      filename: 'test.json',
      format: 'custom-json',
      importedAt: '2026-07-26T00:00:00.000Z',
      fingerprint: `fnv1a64:${elevations.length.toString(16).padStart(16, '0')}`,
      selectedBand: null,
      sampleType: knownMetadata('number'),
    },
    width,
    height,
    elevations,
    noData: { mask, sourceValue: null },
    bounds: unknownMetadata('test fixture'),
    georeferencing: {
      transform: options.spacing
        ? knownMetadata({
            values: [
              options.spacing.x,
              0,
              0,
              0,
              -options.spacing.y,
              options.spacing.y * (height - 1),
            ],
          })
        : unknownMetadata('test fixture'),
      cellSize: options.spacing ? knownMetadata(options.spacing) : unknownMetadata('test fixture'),
    },
    horizontalUnits: options.horizontalUnit
      ? knownMetadata(unit(options.horizontalUnit))
      : unknownMetadata('test fixture'),
    elevationUnits: options.elevationUnit
      ? knownMetadata(unit(options.elevationUnit))
      : unknownMetadata('test fixture'),
    crs: unknownMetadata('test fixture'),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

describe('deterministic elevation-gap interpolation', () => {
  it('produces identical derived values for identical data and parameters', () => {
    const source = terrain([10, 10, 10, 10, Number.NaN, 10, 10, 10, 10]);
    const parameters = {
      maxIterations: 10,
      minimumNeighbors: 2 as const,
      generatedAt: '2026-07-26T00:00:01.000Z',
    };

    const first = interpolateMissingElevations(source, parameters);
    const second = interpolateMissingElevations(source, parameters);

    expect(first.dataset.elevations).toEqual(second.dataset.elevations);
    expect(first.dataset.noData.mask).toEqual(second.dataset.noData.mask);
    expect(first).toMatchObject({
      changedCellCount: 1,
      unresolvedCellCount: 0,
      method: GAP_INTERPOLATION_METHOD,
      sourceDatasetId: source.id,
    });
  });

  it('leaves isolated gaps unresolved and terminates', () => {
    const source = terrain([
      5,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    ]);
    const result = interpolateMissingElevations(source, {
      maxIterations: 100,
      minimumNeighbors: 2,
      generatedAt: '2026-07-26T00:00:01.000Z',
    });

    expect(result.changedCellCount).toBe(0);
    expect(result.unresolvedCellCount).toBe(8);
    expect(result.warnings.join(' ')).toContain('remain unresolved');
  });

  it('does not mutate source elevations or mask and creates complete derived provenance', () => {
    const source = terrain([1, 2, 3, 4, Number.NaN, 6, 7, 8, 9]);
    const originalElevations = [...source.elevations];
    const originalMask = [...source.noData.mask];
    const result = interpolateMissingElevations(source, {
      generatedAt: '2026-07-26T00:00:01.000Z',
    });

    expect(source.elevations).toEqual(originalElevations);
    expect(source.noData.mask).toEqual(originalMask);
    expect(result.dataset).not.toBe(source);
    expect(result.dataset.provenance).toMatchObject({
      classification: 'Derived',
      sourceLayerIds: [source.id],
      method: {
        name: GAP_INTERPOLATION_METHOD,
        version: '1.0.0',
        parameters: { maxIterations: 25, minimumNeighbors: 2 },
      },
      generatedAt: '2026-07-26T00:00:01.000Z',
    });
  });

  it('preserves valid zero elevations', () => {
    const source = terrain([0, 1, 2, 3, Number.NaN, 5, 6, 7, 8]);
    const result = interpolateMissingElevations(source);

    expect(result.dataset.elevations[0]).toBe(0);
    expect(result.changedCellCount).toBe(1);
  });

  it('supports cancellation without changing the source', () => {
    const source = terrain([1, Number.NaN, 3, 4, Number.NaN, 6, 7, 8, 9]);
    const controller = new AbortController();
    controller.abort();

    expect(() => interpolateMissingElevations(source, { signal: controller.signal })).toThrow(
      'cancelled',
    );
    expect(source.noData.mask.filter(Boolean)).toHaveLength(2);
  });

  it('does not let derived construction bypass the two-dimensional surface rule', () => {
    const source = terrain([1, 2, 3, 4], { width: 2, height: 2 });
    const forgedProfile = { ...source, width: 1, height: 4 } as TerrainDataset;

    expect(() =>
      createGapInterpolationResult(
        forgedProfile,
        {
          elevations: Float64Array.from([1, 2, 3, 4]),
          mask: Uint8Array.from([0, 0, 0, 0]),
          changedCellCount: 0,
          unresolvedCellCount: 0,
        },
        { generatedAt: '2026-07-26T00:00:01.000Z' },
      ),
    ).toThrow(TERRAIN_SURFACE_DIMENSIONS_ERROR);
  });
});

describe('unit-aware terrain calculations', () => {
  it('calculates slope and aspect using physical x/y spacing', () => {
    const source = terrain([0, 10, 20, 0, 10, 20, 0, 10, 20], {
      spacing: { x: 10, y: 20 },
      horizontalUnit: 'metre',
      elevationUnit: 'metre',
    });

    const slope = calculateSlopeAt(source, 1, 1);
    const aspect = calculateAspectAt(source, 1, 1);

    expect(slope).toMatchObject({ status: 'available' });
    if (slope.status === 'available') expect(slope.value).toBeCloseTo(45, 8);
    expect(aspect).toMatchObject({ status: 'available' });
    if (aspect.status === 'available') expect(aspect.value).toBeCloseTo(270, 8);
  });

  it('converts compatible feet/metre units before calculating slope', () => {
    const source = terrain([0, 1, 2, 0, 1, 2, 0, 1, 2], {
      spacing: { x: 1, y: 1 },
      horizontalUnit: 'foot',
      elevationUnit: 'metre',
    });
    const slope = calculateSlopeAt(source, 1, 1);
    expect(slope.status).toBe('available');
    if (slope.status === 'available') {
      expect(slope.value).toBeCloseTo(Math.atan(1 / 0.3048) * (180 / Math.PI), 8);
    }
  });

  it('returns unavailable for unknown spacing and incompatible degree units', () => {
    const unknown = terrain(Array(9).fill(1), {
      horizontalUnit: 'metre',
      elevationUnit: 'metre',
    });
    expect(calculateSlopeAt(unknown, 1, 1)).toMatchObject({ status: 'unavailable' });

    const geographic = terrain(Array(9).fill(1), {
      spacing: { x: 0.01, y: 0.01 },
      horizontalUnit: 'degree',
      elevationUnit: 'metre',
    });
    expect(calculateSlopeSummary(geographic)).toMatchObject({
      status: 'unavailable',
      warning: expect.stringContaining('Angular'),
    });
  });

  it('refuses whole-grid renderer-thread analysis above the declared budget', () => {
    const small = terrain(Array(9).fill(1), {
      spacing: { x: 1, y: 1 },
      horizontalUnit: 'metre',
      elevationUnit: 'metre',
    });
    const oversized = {
      ...small,
      elevations: { length: MAX_RENDERER_ANALYSIS_CELLS + 1 },
    } as TerrainDataset;

    expect(calculateSlopeSummary(oversized)).toMatchObject({
      status: 'unavailable',
      warning: expect.stringContaining(MAX_RENDERER_ANALYSIS_CELLS.toLocaleString()),
    });
    expect(() => interpolateMissingElevations(oversized)).toThrow('dedicated interpolation worker');
  });
});

describe('iterative terrain statistics', () => {
  it('summarizes a large array without spreading values into Math.min or Math.max', () => {
    const width = 1_000;
    const height = 1_000;
    const elevations = Array.from({ length: width * height }, (_, index) => index % 1_000);
    const source = terrain(elevations, { width, height });
    const summary = summarizeTerrain(source);

    expect(summary).toMatchObject({
      totalCellCount: 1_000_000,
      validCellCount: 1_000_000,
      missingCellCount: 0,
      minimum: 0,
      maximum: 999,
      mean: 499.5,
      relief: 999,
    });
  });
});
