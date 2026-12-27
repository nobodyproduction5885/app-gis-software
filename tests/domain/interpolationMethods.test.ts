import { describe, expect, it } from 'vitest';
import { interpolateElevationArrays } from '../../src/domain/interpolationCore';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  INTERPOLATION_METHODS,
  MAX_INTERPOLATION_VALIDATION_CELL_PASSES,
  NEAREST_VALID_CELL_METHOD_ID,
  assertInterpolationWorkSupported,
  interpolationAvailability,
  interpolationMethodDerivedIdentity,
  interpolationMethodDefinition,
  interpolationWorkEstimate,
  normalizeInterpolationMethodRequest,
} from '../../src/domain/interpolationMethods';
import { createTerrainDataset, unknownMetadata } from '../../src/domain/terrain';

function terrain(mask: readonly boolean[] = [false, false, false, false]) {
  return createTerrainDataset({
    name: 'Interpolation method fixture',
    source: {
      filename: 'method.json',
      format: 'custom-json',
      importedAt: '2026-08-12T00:00:00.000Z',
      fingerprint: 'fnv1a64:method-fixture',
      selectedBand: null,
      sampleType: unknownMetadata('fixture'),
    },
    width: 2,
    height: 2,
    elevations: mask.map((missing, index) => (missing ? Number.NaN : index)),
    noData: { mask, sourceValue: null },
    bounds: unknownMetadata('fixture'),
    georeferencing: {
      transform: unknownMetadata('fixture'),
      cellSize: unknownMetadata('fixture'),
    },
    horizontalUnits: unknownMetadata('fixture'),
    elevationUnits: unknownMetadata('fixture'),
    crs: unknownMetadata('fixture'),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

describe('interpolation method registry', () => {
  it('exposes two immutable, versioned methods with validated defaults and budgets', () => {
    expect(INTERPOLATION_METHODS.map(({ id }) => id)).toEqual([
      FOUR_NEIGHBOR_MEAN_METHOD_ID,
      NEAREST_VALID_CELL_METHOD_ID,
    ]);
    for (const method of INTERPOLATION_METHODS) {
      expect(method.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(method.maximumWorkerCells).toBe(1_000_000);
      expect(method.maximumValidationCellPasses).toBe(MAX_INTERPOLATION_VALIDATION_CELL_PASSES);
      expect(method.workingBytesPerCell).toBeGreaterThan(0);
      expect(Object.isFrozen(method)).toBe(true);
      expect(Object.isFrozen(method.parameters)).toBe(true);
      expect(Object.isFrozen(method.defaultParameters)).toBe(true);
      expect(method.spacingRequirement).toBe('grid-topology-only');
      expect(method.unitRequirements).toEqual({
        horizontal: 'not-required',
        elevation: 'preserved-without-conversion',
      });
      expect(method.cancellation).toEqual({
        supported: true,
        mechanism: 'worker-termination-and-cooperative-checkpoints',
        partialResultPolicy: 'discard',
      });
      expect(method.warnings.length).toBeGreaterThan(0);
      expect(method.deterministicIdentityInputs).toContain('normalized-parameters');
      expect(Object.isFrozen(method.unitRequirements)).toBe(true);
      expect(Object.isFrozen(method.cancellation)).toBe(true);
      expect(Object.isFrozen(method.warnings)).toBe(true);
      expect(Object.isFrozen(method.deterministicIdentityInputs)).toBe(true);
    }
  });

  it('normalizes method-specific parameters and rejects unknown or invalid values', () => {
    expect(normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID)).toMatchObject({
      methodVersion: '1.0.0',
      parameters: { maxIterations: 25, minimumNeighbors: 2 },
    });
    expect(
      normalizeInterpolationMethodRequest(NEAREST_VALID_CELL_METHOD_ID, {
        maximumDistanceCells: 7,
      }),
    ).toMatchObject({ parameters: { maximumDistanceCells: 7 } });
    expect(() =>
      normalizeInterpolationMethodRequest(NEAREST_VALID_CELL_METHOD_ID, {
        minimumNeighbors: 2,
      }),
    ).toThrow('does not support parameter');
    expect(() =>
      normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID, {
        maxIterations: 0,
      }),
    ).toThrow('between 1 and 1000');
    expect(() =>
      normalizeInterpolationMethodRequest(NEAREST_VALID_CELL_METHOD_ID, {
        maximumDistanceCells: 1.5,
      }),
    ).toThrow('integer');
    expect(() =>
      normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID, {
        maxIterations: undefined,
      }),
    ).toThrow('integer');
  });

  it('reports truthful no-gap, no-source, and worker-budget availability', () => {
    expect(interpolationAvailability(terrain(), FOUR_NEIGHBOR_MEAN_METHOD_ID)).toMatchObject({
      status: 'unavailable',
      missingCellCount: 0,
      reason: expect.stringContaining('no elevation gaps'),
    });
    expect(
      interpolationAvailability(terrain([true, true, true, true]), NEAREST_VALID_CELL_METHOD_ID),
    ).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('at least one valid'),
    });

    const source = terrain([false, true, false, false]);
    const oversized = {
      ...source,
      width: 1_000_001,
      height: 2,
    } as typeof source;
    expect(interpolationAvailability(oversized, NEAREST_VALID_CELL_METHOD_ID)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('supported terrain maximum'),
    });
    const available = interpolationAvailability(source, NEAREST_VALID_CELL_METHOD_ID);
    expect(available.status).toBe('available');
    expect(available.estimatedWorkingBytes).toBeGreaterThan(source.elevations.length * 20);
  });

  it('uses one overflow-safe deterministic work policy for both methods', () => {
    const defaultMean = normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID);
    const hostileMean = normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID, {
      maxIterations: 1_000,
      minimumNeighbors: 2,
    });
    const smallMean = interpolationWorkEstimate(hostileMean, 25_000);
    const nearest = interpolationWorkEstimate(
      normalizeInterpolationMethodRequest(NEAREST_VALID_CELL_METHOD_ID),
      1_000_000,
    );

    expect(interpolationWorkEstimate(defaultMean, 1_000_000)).toMatchObject({
      formula: 'cell-count-times-maximum-passes',
      estimatedCellPasses: 25_000_000,
      maximumPasses: 25,
      supported: true,
    });
    expect(interpolationWorkEstimate(hostileMean, 1_000_000)).toMatchObject({
      estimatedCellPasses: 1_000_000_000,
      estimatedCellPassesText: '1,000,000,000',
      maximumPasses: 1_000,
      supported: false,
      reason: expect.stringMatching(
        /iterative-four-neighbor-mean@1\.0\.0.*1,000,000 cells.*1,000 maximum passes.*1,000,000,000 cell passes.*25,000,000/s,
      ),
    });
    expect(smallMean).toMatchObject({
      estimatedCellPasses: 25_000_000,
      supported: true,
    });
    expect(nearest).toMatchObject({
      formula: 'linear-cell-count',
      estimatedCellPasses: 1_000_000,
      maximumPasses: 1,
      supported: true,
    });
    expect(() => assertInterpolationWorkSupported(hostileMean, 1_000_000)).toThrow(
      'estimated work of 1,000,000,000 cell passes',
    );
  });

  it('rejects overflowing multiplication without converting it to an unsafe number', () => {
    const request = normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID, {
      maxIterations: 1_000,
      minimumNeighbors: 2,
    });
    const estimate = interpolationWorkEstimate(request, Number.MAX_SAFE_INTEGER);

    expect(estimate.estimatedCellPasses).toBeNull();
    expect(estimate.estimatedCellPassesText).toBe('9,007,199,254,740,991,000');
    expect(estimate.supported).toBe(false);
  });

  it('returns the same frozen registry definition for a method', () => {
    expect(interpolationMethodDefinition(NEAREST_VALID_CELL_METHOD_ID)).toBe(
      INTERPOLATION_METHODS[1],
    );
  });

  it('derives IDs from each method registry contract without changing the shipped identity shape', () => {
    const mean = normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID);
    const nearest = normalizeInterpolationMethodRequest(NEAREST_VALID_CELL_METHOD_ID, {
      maximumDistanceCells: null,
    });

    expect(interpolationMethodDerivedIdentity('terrain-source', mean)).toBe(
      'terrain-source:iterative-four-neighbor-mean:{"maxIterations":25,"minimumNeighbors":2}',
    );
    expect(interpolationMethodDerivedIdentity('terrain-source', nearest)).toBe(
      'terrain-source:nearest-valid-cell@1.0.0:{"maximumDistanceCells":null}',
    );
  });
});

describe('interpolation algorithms', () => {
  it('rejects over-budget synchronous work before the interpolation loop is entered', () => {
    const cellCount = 25_001;
    let iterationCount = 0;

    expect(() =>
      interpolateElevationArrays(
        cellCount,
        1,
        new Float64Array(cellCount),
        new Uint8Array(cellCount),
        {
          methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
          maxIterations: 1_000,
          minimumNeighbors: 2,
          onIteration: () => {
            iterationCount += 1;
          },
        },
      ),
    ).toThrow('estimated work of 25,001,000 cell passes');
    expect(iterationCount).toBe(0);
  });

  it('permits 1,000 passes on a small grid under the shared work ceiling', () => {
    const result = interpolateElevationArrays(5, 5, new Float64Array(25), new Uint8Array(25), {
      methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
      maxIterations: 1_000,
      minimumNeighbors: 2,
    });
    expect(result.completedIterations).toBe(1);
  });
  it('produces meaningfully different deterministic results for the two methods', () => {
    const elevations = [0, 10, 100, 20, Number.NaN, 100, 100, 100, 100];
    const mask = [false, false, false, false, true, false, false, false, false];
    const mean = interpolateElevationArrays(3, 3, elevations, mask, {
      methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
      maxIterations: 1,
      minimumNeighbors: 2,
    });
    const nearest = interpolateElevationArrays(3, 3, elevations, mask, {
      methodId: NEAREST_VALID_CELL_METHOD_ID,
      maximumDistanceCells: null,
    });

    expect(mean.elevations[4]).toBe(57.5);
    expect(nearest.elevations[4]).toBe(10);
    expect(nearest.elevations[4]).toBe(elevations[1]);
  });

  it('fills isolated regions with nearest valid cells while preserving valid zero', () => {
    const elevations = [0, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN];
    const mask = [false, true, true, true, true, true];
    const mean = interpolateElevationArrays(3, 2, elevations, mask, {
      methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
      maxIterations: 10,
      minimumNeighbors: 2,
    });
    const nearest = interpolateElevationArrays(3, 2, elevations, mask, {
      methodId: NEAREST_VALID_CELL_METHOD_ID,
      maximumDistanceCells: null,
    });

    expect(mean.unresolvedCellCount).toBe(5);
    expect(nearest.unresolvedCellCount).toBe(0);
    expect([...nearest.elevations]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(nearest.changedCellCount).toBe(5);
  });

  it('honors a bounded nearest-cell distance without looping indefinitely', () => {
    const result = interpolateElevationArrays(
      4,
      2,
      [1, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN],
      [false, true, true, true, true, true, true, true],
      { methodId: NEAREST_VALID_CELL_METHOD_ID, maximumDistanceCells: 1 },
    );

    expect(result.changedCellCount).toBe(2);
    expect(result.unresolvedCellCount).toBe(5);
    expect(result.completedIterations).toBe(1);
  });

  it('checks cancellation after processing has begun and leaves caller arrays unchanged', () => {
    const elevations = [1, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN];
    const mask = [false, true, true, true, true, true];
    const originalElevations = [...elevations];
    const originalMask = [...mask];
    let checks = 0;

    expect(() =>
      interpolateElevationArrays(3, 2, elevations, mask, {
        methodId: NEAREST_VALID_CELL_METHOD_ID,
        shouldCancel: () => {
          checks += 1;
          return checks >= 3;
        },
      }),
    ).toThrow('cancelled');
    expect(checks).toBeGreaterThanOrEqual(3);
    expect(elevations).toEqual(originalElevations);
    expect(mask).toEqual(originalMask);
  });
});
