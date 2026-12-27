import { describe, expect, it } from 'vitest';
import { validateInterpolationWorkBudgetEvidence } from '../../scripts/interpolation-work-budget-evidence.mjs';

const expected = {
  sourceSha: 'a'.repeat(40),
  runId: 'run-1',
  runStartedAt: '2026-08-15T00:00:00.000Z',
};

describe('interpolation work-budget release evidence', () => {
  it('accepts exact current-run policy and measurement controls', () => {
    expect(validateInterpolationWorkBudgetEvidence(evidence(), expected)).toEqual(evidence());
  });

  it.each([
    ['stale source', (value: Evidence) => (value.sourceSha = 'b'.repeat(40))],
    [
      'larger ceiling',
      (value: Evidence) => (value.policy.maximumValidationCellPasses = 1_000_000_000),
    ],
    [
      'core invocation on rejection',
      (value: Evidence) => (value.cases.rejected.coreInvocationCount = 1),
    ],
    ['missing rejection reason', (value: Evidence) => (value.cases.rejected.rejection = '')],
    [
      'nonlinear nearest estimate',
      (value: Evidence) => (value.cases.nearest.estimatedCellPasses = 25_000_000),
    ],
  ])('rejects %s evidence', (_label, mutate) => {
    const value = evidence();
    mutate(value);
    expect(() => validateInterpolationWorkBudgetEvidence(value, expected)).toThrow(
      /interpolation/i,
    );
  });
});

type Evidence = ReturnType<typeof evidence>;

function evidence() {
  const measurement = {
    maximumValidationCellPasses: 25_000_000,
    elapsedMs: 1,
    rssBeforeBytes: 100,
    rssAfterBytes: 200,
    rssDeltaBytes: 100,
  };
  return {
    schemaVersion: 1,
    ...expected,
    policy: {
      fourNeighborFormula: 'cellCount * maxIterations',
      nearestValidFormula: 'cellCount',
      maximumValidationCellPasses: 25_000_000,
    },
    cases: {
      nearCeiling: {
        ...measurement,
        methodId: 'iterative-four-neighbor-mean',
        cellCount: 1_000_000,
        maximumPasses: 25,
        estimatedCellPasses: 25_000_000,
        supported: true,
        coreInvocationCount: 1,
        iterationCount: 25,
      },
      rejected: {
        ...measurement,
        methodId: 'iterative-four-neighbor-mean',
        cellCount: 1_000_000,
        maximumPasses: 1_000,
        estimatedCellPasses: 1_000_000_000,
        supported: false,
        coreInvocationCount: 0,
        iterationCount: 0,
        rejection:
          'estimated work of 1,000,000,000 cell passes exceeds 25,000,000 cell passes',
      },
      nearest: {
        ...measurement,
        methodId: 'nearest-valid-cell',
        cellCount: 1_000_000,
        maximumPasses: 1,
        estimatedCellPasses: 1_000_000,
        supported: true,
        coreInvocationCount: 1,
      },
    },
  };
}
