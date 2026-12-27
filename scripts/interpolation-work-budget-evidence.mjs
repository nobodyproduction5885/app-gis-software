const MAXIMUM_VALIDATION_CELL_PASSES = 25_000_000;

export function validateInterpolationWorkBudgetEvidence(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Interpolation work-budget evidence must be an object.');
  }
  for (const field of ['sourceSha', 'runId', 'runStartedAt']) {
    if (value[field] !== expected[field]) {
      throw new Error(`Interpolation work-budget evidence has stale ${field}.`);
    }
  }
  if (value.schemaVersion !== 1) throw new Error('Unsupported interpolation work-budget schema.');
  const policy = requiredObject(value.policy, 'policy');
  if (
    policy.fourNeighborFormula !== 'cellCount * maxIterations' ||
    policy.nearestValidFormula !== 'cellCount' ||
    policy.maximumValidationCellPasses !== MAXIMUM_VALIDATION_CELL_PASSES
  ) {
    throw new Error('Interpolation work-budget policy does not match the production contract.');
  }
  const cases = requiredObject(value.cases, 'cases');
  const nearCeiling = requiredObject(cases.nearCeiling, 'near-ceiling case');
  const rejected = requiredObject(cases.rejected, 'rejected case');
  const nearest = requiredObject(cases.nearest, 'nearest-valid case');
  requireCase(nearCeiling, {
    methodId: 'iterative-four-neighbor-mean',
    cellCount: 1_000_000,
    maximumPasses: 25,
    estimatedCellPasses: MAXIMUM_VALIDATION_CELL_PASSES,
    supported: true,
    coreInvocationCount: 1,
    iterationCount: 25,
  });
  requireCase(rejected, {
    methodId: 'iterative-four-neighbor-mean',
    cellCount: 1_000_000,
    maximumPasses: 1_000,
    estimatedCellPasses: 1_000_000_000,
    supported: false,
    coreInvocationCount: 0,
    iterationCount: 0,
  });
  if (
    typeof rejected.rejection !== 'string' ||
    !rejected.rejection.includes('estimated work of 1,000,000,000 cell passes') ||
    !rejected.rejection.includes('25,000,000 cell passes')
  ) {
    throw new Error('Rejected interpolation evidence lacks the exact resource explanation.');
  }
  requireCase(nearest, {
    methodId: 'nearest-valid-cell',
    cellCount: 1_000_000,
    maximumPasses: 1,
    estimatedCellPasses: 1_000_000,
    supported: true,
    coreInvocationCount: 1,
  });
  for (const item of [nearCeiling, rejected, nearest]) {
    if (item.maximumValidationCellPasses !== MAXIMUM_VALIDATION_CELL_PASSES) {
      throw new Error('Interpolation case does not bind the shared work ceiling.');
    }
    for (const field of ['elapsedMs', 'rssBeforeBytes', 'rssAfterBytes', 'rssDeltaBytes']) {
      if (typeof item[field] !== 'number' || !Number.isFinite(item[field])) {
        throw new Error(`Interpolation case has invalid ${field}.`);
      }
    }
  }
  return value;
}

function requiredObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Interpolation work-budget ${label} must be an object.`);
  }
  return value;
}

function requireCase(actual, expected) {
  for (const [field, value] of Object.entries(expected)) {
    if (actual[field] !== value) {
      throw new Error(`Interpolation work-budget case has invalid ${field}.`);
    }
  }
}
