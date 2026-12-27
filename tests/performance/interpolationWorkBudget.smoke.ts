import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { interpolateElevationArrays } from '../../src/domain/interpolationCore';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  MAX_INTERPOLATION_VALIDATION_CELL_PASSES,
  NEAREST_VALID_CELL_METHOD_ID,
  assertInterpolationWorkSupported,
  interpolationWorkEstimate,
  normalizeInterpolationMethodRequest,
} from '../../src/domain/interpolationMethods';

const root = resolve(process.cwd());

describe('interpolation validation work budget evidence', () => {
  it('records the permitted, rejected, and linear reference workloads', async () => {
    const nearCeiling = measureCore({
      width: 1_000,
      height: 1_000,
      methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
      maxIterations: 25,
    });
    const rejected = measureRejectedWork();
    const nearest = measureCore({
      width: 1_000,
      height: 1_000,
      methodId: NEAREST_VALID_CELL_METHOD_ID,
      maxIterations: 1,
    });

    expect(MAX_INTERPOLATION_VALIDATION_CELL_PASSES).toBe(25_000_000);
    expect(nearCeiling).toMatchObject({
      cellCount: 1_000_000,
      maximumPasses: 25,
      estimatedCellPasses: 25_000_000,
      supported: true,
      coreInvocationCount: 1,
      iterationCount: 25,
    });
    expect(rejected).toMatchObject({
      cellCount: 1_000_000,
      maximumPasses: 1_000,
      estimatedCellPasses: 1_000_000_000,
      supported: false,
      coreInvocationCount: 0,
      iterationCount: 0,
    });
    expect(nearest).toMatchObject({
      cellCount: 1_000_000,
      maximumPasses: 1,
      estimatedCellPasses: 1_000_000,
      supported: true,
      coreInvocationCount: 1,
    });

    const evidence = {
      schemaVersion: 1,
      sourceSha: gitHead(),
      runId: process.env.LAND_TERRAIN_RELEASE_RUN_ID ?? null,
      runStartedAt: process.env.LAND_TERRAIN_RELEASE_STARTED_AT ?? null,
      generatedAt: new Date().toISOString(),
      policy: {
        fourNeighborFormula: 'cellCount * maxIterations',
        nearestValidFormula: 'cellCount',
        maximumValidationCellPasses: MAX_INTERPOLATION_VALIDATION_CELL_PASSES,
        rationale:
          'Preserves the shipped one-million-cell by 25-pass default while bounding synchronous exact validation; equal-work benchmark shapes completed in under one second on the release host without a unit-test timing threshold.',
      },
      cases: { nearCeiling, rejected, nearest },
    };
    console.log(JSON.stringify(evidence));
    if (evidence.runId && evidence.runStartedAt) {
      const directory = resolve(root, '.release-evidence');
      await mkdir(directory, { recursive: true });
      await writeFile(
        resolve(directory, 'interpolation-work-budget.json'),
        `${JSON.stringify(evidence, null, 2)}\n`,
      );
    }
  });
});

function measureCore(options: {
  readonly width: number;
  readonly height: number;
  readonly methodId: typeof FOUR_NEIGHBOR_MEAN_METHOD_ID | typeof NEAREST_VALID_CELL_METHOD_ID;
  readonly maxIterations: number;
}) {
  const cellCount = options.width * options.height;
  const request = normalizeInterpolationMethodRequest(
    options.methodId,
    options.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
      ? { maxIterations: options.maxIterations, minimumNeighbors: 1 }
      : { maximumDistanceCells: null },
  );
  const estimate = interpolationWorkEstimate(request, cellCount);
  const elevations = new Float64Array(cellCount);
  const mask = new Uint8Array(cellCount);
  let iterationCount = 0;
  if (options.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID) {
    elevations.fill(Number.NaN);
    mask.fill(1);
    elevations[0] = 10;
    mask[0] = 0;
  } else {
    elevations.fill(10);
    elevations[cellCount - 1] = Number.NaN;
    mask[cellCount - 1] = 1;
  }
  const rssBeforeBytes = process.memoryUsage().rss;
  const startedAt = performance.now();
  const result = interpolateElevationArrays(options.width, options.height, elevations, mask, {
    methodId: options.methodId,
    maxIterations:
      options.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID ? options.maxIterations : undefined,
    minimumNeighbors: options.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID ? 1 : undefined,
    maximumDistanceCells: options.methodId === NEAREST_VALID_CELL_METHOD_ID ? null : undefined,
    onIteration: () => {
      iterationCount += 1;
    },
  });
  const elapsedMs = performance.now() - startedAt;
  const rssAfterBytes = process.memoryUsage().rss;
  return {
    methodId: options.methodId,
    cellCount,
    maximumPasses: estimate.maximumPasses,
    estimatedCellPasses: estimate.estimatedCellPasses,
    maximumValidationCellPasses: estimate.maximumValidationCellPasses,
    supported: estimate.supported,
    coreInvocationCount: 1,
    iterationCount,
    completedIterations: result.completedIterations,
    elapsedMs: round(elapsedMs),
    rssBeforeBytes,
    rssAfterBytes,
    rssDeltaBytes: rssAfterBytes - rssBeforeBytes,
  };
}

function measureRejectedWork() {
  const request = normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID, {
    maxIterations: 1_000,
    minimumNeighbors: 1,
  });
  const estimate = interpolationWorkEstimate(request, 1_000_000);
  let coreInvocationCount = 0;
  let iterationCount = 0;
  const rssBeforeBytes = process.memoryUsage().rss;
  const startedAt = performance.now();
  let rejection = '';
  try {
    assertInterpolationWorkSupported(request, 1_000_000);
    coreInvocationCount += 1;
    interpolateElevationArrays(1_000, 1_000, [], [], {
      methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
      maxIterations: 1_000,
      minimumNeighbors: 1,
      onIteration: () => {
        iterationCount += 1;
      },
    });
  } catch (error) {
    rejection = error instanceof Error ? error.message : String(error);
  }
  const elapsedMs = performance.now() - startedAt;
  const rssAfterBytes = process.memoryUsage().rss;
  expect(rejection).toContain('estimated work of 1,000,000,000 cell passes');
  return {
    methodId: request.methodId,
    cellCount: 1_000_000,
    maximumPasses: estimate.maximumPasses,
    estimatedCellPasses: estimate.estimatedCellPasses,
    maximumValidationCellPasses: estimate.maximumValidationCellPasses,
    supported: estimate.supported,
    rejection,
    coreInvocationCount,
    iterationCount,
    elapsedMs: round(elapsedMs),
    rssBeforeBytes,
    rssAfterBytes,
    rssDeltaBytes: rssAfterBytes - rssBeforeBytes,
  };
}

function gitHead(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

function round(value: number): number {
  return Number(value.toFixed(3));
}
