import type { TerrainDataset } from './terrain';

export const FOUR_NEIGHBOR_MEAN_METHOD_ID = 'iterative-four-neighbor-mean';
export const NEAREST_VALID_CELL_METHOD_ID = 'nearest-valid-cell';

export type InterpolationMethodId =
  typeof FOUR_NEIGHBOR_MEAN_METHOD_ID | typeof NEAREST_VALID_CELL_METHOD_ID;

export type InterpolationParameterValue = number | null;
export type InterpolationParameters = Readonly<Record<string, InterpolationParameterValue>>;
export type InterpolationParameterInput = Readonly<Record<string, unknown>>;

export interface InterpolationMethodDefinition {
  readonly id: InterpolationMethodId;
  readonly version: string;
  readonly label: string;
  readonly description: string;
  readonly parameters: readonly InterpolationParameterDefinition[];
  readonly defaultParameters: InterpolationParameters;
  readonly maximumWorkerCells: number;
  readonly workEstimateFormula: InterpolationWorkEstimateFormula;
  readonly maximumValidationCellPasses: number;
  readonly fixedWorkingBytes: number;
  readonly workingBytesPerCell: number;
  /**
   * These methods operate only on raster topology. They deliberately do not
   * claim that a grid-cell step is a physical distance.
   */
  readonly spacingRequirement: 'grid-topology-only';
  readonly unitRequirements: InterpolationUnitRequirements;
  readonly cancellation: InterpolationCancellationContract;
  readonly warnings: readonly string[];
  /** Inputs that actually participate in the persisted Derived-layer ID. */
  readonly deterministicIdentityInputs: readonly InterpolationIdentityInput[];
  readonly limitations: readonly string[];
}

export interface InterpolationUnitRequirements {
  readonly horizontal: 'not-required';
  readonly elevation: 'preserved-without-conversion';
}

export interface InterpolationCancellationContract {
  readonly supported: true;
  readonly mechanism: 'worker-termination-and-cooperative-checkpoints';
  readonly partialResultPolicy: 'discard';
}

export type InterpolationIdentityInput =
  'source-dataset-id' | 'method-id' | 'method-version' | 'normalized-parameters';

export interface InterpolationParameterDefinition {
  readonly name: string;
  readonly label: string;
  readonly kind: 'integer' | 'nullable-integer';
  readonly minimum: number;
  readonly maximum: number;
}

export interface InterpolationMethodRequest {
  readonly methodId: InterpolationMethodId;
  readonly methodVersion: string;
  readonly parameters: InterpolationParameters;
}

export interface InterpolationAvailability {
  readonly status: 'available' | 'unavailable';
  readonly method: InterpolationMethodRequest;
  readonly cellCount: number;
  readonly missingCellCount: number;
  readonly estimatedWorkingBytes: number;
  readonly maximumPasses: number;
  readonly estimatedCellPasses: number | null;
  readonly estimatedCellPassesText: string;
  readonly maximumValidationCellPasses: number;
  readonly reason: string | null;
}

export type InterpolationWorkEstimateFormula =
  'cell-count-times-maximum-passes' | 'linear-cell-count';

export interface InterpolationWorkEstimate {
  readonly method: InterpolationMethodRequest;
  readonly formula: InterpolationWorkEstimateFormula;
  readonly cellCount: number;
  readonly maximumPasses: number;
  readonly estimatedCellPasses: number | null;
  readonly estimatedCellPassesText: string;
  readonly maximumValidationCellPasses: number;
  readonly supported: boolean;
  readonly reason: string | null;
}

export class UnsupportedInterpolationWorkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedInterpolationWorkError';
  }
}

const MAX_INTERPOLATION_ITERATIONS = 1_000;
const MAX_NEAREST_DISTANCE = 4_000_000;
export const MAX_INTERPOLATION_WORKER_CELLS = 1_000_000;
/**
 * One shared bound for worker previews and synchronous exact-result validation.
 *
 * A one-million-cell four-neighbor source at the shipped default of 25 passes
 * is exactly at this ceiling. Equal-work benchmarks on the Windows release host
 * completed in 225-402 ms with observed RSS increases up to about 100 MiB. The
 * bound prevents the registry's otherwise-valid 1,000-pass maximum from
 * multiplying a one-million-cell source into one billion synchronous visits.
 */
export const MAX_INTERPOLATION_VALIDATION_CELL_PASSES = 25_000_000;
const FIXED_WORKER_BYTES = 64 * 1_024;

const METHOD_DEFINITIONS: Readonly<Record<InterpolationMethodId, InterpolationMethodDefinition>> =
  Object.freeze({
    [FOUR_NEIGHBOR_MEAN_METHOD_ID]: freezeDefinition({
      id: FOUR_NEIGHBOR_MEAN_METHOD_ID,
      version: '1.0.0',
      label: 'Iterative four-neighbor mean',
      description:
        'Fills a missing cell from the arithmetic mean of its valid orthogonal neighbors. Each pass reads an immutable snapshot.',
      parameters: [
        {
          name: 'maxIterations',
          label: 'Maximum passes',
          kind: 'integer',
          minimum: 1,
          maximum: MAX_INTERPOLATION_ITERATIONS,
        },
        {
          name: 'minimumNeighbors',
          label: 'Minimum valid neighbors',
          kind: 'integer',
          minimum: 1,
          maximum: 4,
        },
      ],
      defaultParameters: { maxIterations: 25, minimumNeighbors: 2 },
      maximumWorkerCells: MAX_INTERPOLATION_WORKER_CELLS,
      workEstimateFormula: 'cell-count-times-maximum-passes',
      maximumValidationCellPasses: MAX_INTERPOLATION_VALIDATION_CELL_PASSES,
      fixedWorkingBytes: FIXED_WORKER_BYTES,
      // Transferred source arrays plus current and next elevation/mask snapshots.
      workingBytesPerCell: 27,
      spacingRequirement: 'grid-topology-only',
      unitRequirements: {
        horizontal: 'not-required',
        elevation: 'preserved-without-conversion',
      },
      cancellation: {
        supported: true,
        mechanism: 'worker-termination-and-cooperative-checkpoints',
        partialResultPolicy: 'discard',
      },
      warnings: [
        'Orthogonal grid adjacency is used without interpreting cell spacing as physical distance.',
      ],
      // This is the identity shipped before the registry existed. Keep it
      // explicit so persisted same-method Derived IDs remain stable.
      deterministicIdentityInputs: ['source-dataset-id', 'method-id', 'normalized-parameters'],
      limitations: [
        'Values are deterministic local means, not observations or model predictions.',
        'Large or isolated regions can remain unresolved when too few neighbors are available.',
      ],
    }),
    [NEAREST_VALID_CELL_METHOD_ID]: freezeDefinition({
      id: NEAREST_VALID_CELL_METHOD_ID,
      version: '1.0.0',
      label: 'Nearest valid cell',
      description:
        'Copies the nearest source elevation by orthogonal grid distance. Equal-distance ties use the lowest row-major source-cell index.',
      parameters: [
        {
          name: 'maximumDistanceCells',
          label: 'Maximum grid distance',
          kind: 'nullable-integer',
          minimum: 1,
          maximum: MAX_NEAREST_DISTANCE,
        },
      ],
      defaultParameters: { maximumDistanceCells: null },
      maximumWorkerCells: MAX_INTERPOLATION_WORKER_CELLS,
      workEstimateFormula: 'linear-cell-count',
      maximumValidationCellPasses: MAX_INTERPOLATION_VALIDATION_CELL_PASSES,
      fixedWorkingBytes: FIXED_WORKER_BYTES,
      // Transferred source arrays, output arrays, queue, distance and owner arrays.
      workingBytesPerCell: 30,
      spacingRequirement: 'grid-topology-only',
      unitRequirements: {
        horizontal: 'not-required',
        elevation: 'preserved-without-conversion',
      },
      cancellation: {
        supported: true,
        mechanism: 'worker-termination-and-cooperative-checkpoints',
        partialResultPolicy: 'discard',
      },
      warnings: ['Nearest distance is measured in grid-cell steps, not horizontal physical units.'],
      deterministicIdentityInputs: [
        'source-dataset-id',
        'method-id',
        'method-version',
        'normalized-parameters',
      ],
      limitations: [
        'Values repeat the nearest valid source cell by grid distance; they are not observations or a smooth surface model.',
        'Grid distance does not account for barriers or terrain processes.',
      ],
    }),
  });

export const INTERPOLATION_METHODS: readonly InterpolationMethodDefinition[] = Object.freeze([
  METHOD_DEFINITIONS[FOUR_NEIGHBOR_MEAN_METHOD_ID],
  METHOD_DEFINITIONS[NEAREST_VALID_CELL_METHOD_ID],
]);

export function interpolationMethodDefinition(
  methodId: InterpolationMethodId,
): InterpolationMethodDefinition {
  const definition = METHOD_DEFINITIONS[methodId];
  if (!definition) {
    throw new Error(`Unsupported interpolation method: ${String(methodId)}.`);
  }
  return definition;
}

export function normalizeInterpolationMethodRequest(
  methodId: InterpolationMethodId,
  input: InterpolationParameterInput = {},
): InterpolationMethodRequest {
  const definition = interpolationMethodDefinition(methodId);
  if (
    input === null ||
    typeof input !== 'object' ||
    (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)
  ) {
    throw new Error(`${definition.label} parameters must be a plain object.`);
  }
  const allowedNames = new Set(definition.parameters.map((parameter) => parameter.name));
  const unknownNames = Object.keys(input)
    .filter((name) => !allowedNames.has(name))
    .sort((left, right) => left.localeCompare(right));
  if (unknownNames.length > 0) {
    throw new Error(
      `${definition.label} does not support parameter${unknownNames.length === 1 ? '' : 's'} ${unknownNames.join(', ')}.`,
    );
  }

  const normalized: Record<string, InterpolationParameterValue> = {};
  for (const parameter of definition.parameters) {
    const value = Object.prototype.hasOwnProperty.call(input, parameter.name)
      ? input[parameter.name]
      : definition.defaultParameters[parameter.name];
    if (value === null && parameter.kind === 'nullable-integer') {
      normalized[parameter.name] = null;
      continue;
    }
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < parameter.minimum ||
      value > parameter.maximum
    ) {
      const nullable = parameter.kind === 'nullable-integer' ? ' or null' : '';
      throw new Error(
        `${definition.label} ${parameter.name} must be an integer between ${parameter.minimum} and ${parameter.maximum}${nullable}.`,
      );
    }
    normalized[parameter.name] = value;
  }

  return Object.freeze({
    methodId,
    methodVersion: definition.version,
    parameters: Object.freeze(normalized),
  });
}

export function interpolationAvailability(
  terrain: TerrainDataset,
  methodId: InterpolationMethodId,
  parameters: InterpolationParameterInput = {},
): InterpolationAvailability {
  const method = normalizeInterpolationMethodRequest(methodId, parameters);
  const definition = interpolationMethodDefinition(methodId);
  const cellCount = terrain.width * terrain.height;
  const work = interpolationWorkEstimate(method, cellCount);
  let missingCellCount = 0;
  for (const missing of terrain.noData.mask) {
    if (missing) missingCellCount += 1;
  }

  let reason: string | null = null;
  if (terrain.provenance.classification !== 'Imported') {
    reason = 'Supported interpolation previews require an Imported source terrain.';
  } else if (!work.supported) {
    reason = work.reason;
  } else if (missingCellCount === 0) {
    reason = 'The source terrain has no elevation gaps to fill.';
  } else if (missingCellCount === cellCount) {
    reason = 'Interpolation requires at least one valid source elevation.';
  }

  return Object.freeze({
    status: reason === null ? 'available' : 'unavailable',
    method,
    cellCount,
    missingCellCount,
    estimatedWorkingBytes:
      definition.fixedWorkingBytes + definition.workingBytesPerCell * cellCount,
    maximumPasses: work.maximumPasses,
    estimatedCellPasses: work.estimatedCellPasses,
    estimatedCellPassesText: work.estimatedCellPassesText,
    maximumValidationCellPasses: work.maximumValidationCellPasses,
    reason,
  });
}

export function interpolationWorkEstimate(
  method: InterpolationMethodRequest,
  cellCount: number,
): InterpolationWorkEstimate {
  if (!Number.isSafeInteger(cellCount) || cellCount < 0) {
    throw new UnsupportedInterpolationWorkError(
      `${method.methodId}@${method.methodVersion} cell count must be a non-negative safe integer.`,
    );
  }
  const definition = interpolationMethodDefinition(method.methodId);
  if (method.methodVersion !== definition.version) {
    throw new UnsupportedInterpolationWorkError(
      `${method.methodId}@${method.methodVersion} does not match supported version ${definition.version}.`,
    );
  }
  const maximumPasses =
    method.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
      ? requiredIntegerParameter(method, 'maxIterations')
      : 1;
  const exactWork = BigInt(cellCount) * BigInt(maximumPasses);
  const maximumWork = BigInt(definition.maximumValidationCellPasses);
  const exceedsSafeInteger = exactWork > BigInt(Number.MAX_SAFE_INTEGER);
  const estimatedCellPasses = exceedsSafeInteger ? null : Number(exactWork);
  const estimatedCellPassesText = exactWork.toLocaleString('en-US');
  let reason: string | null = null;
  if (cellCount > definition.maximumWorkerCells) {
    reason = `${workDescription(definition, method, cellCount, maximumPasses, estimatedCellPassesText)} exceeds the supported terrain maximum of ${definition.maximumWorkerCells.toLocaleString('en-US')} cells; the supported work ceiling is ${definition.maximumValidationCellPasses.toLocaleString('en-US')} cell passes.`;
  } else if (exactWork > maximumWork) {
    reason = `${workDescription(definition, method, cellCount, maximumPasses, estimatedCellPassesText)} exceeds the supported maximum of ${definition.maximumValidationCellPasses.toLocaleString('en-US')} cell passes.`;
  } else if (exceedsSafeInteger) {
    reason = `${workDescription(definition, method, cellCount, maximumPasses, estimatedCellPassesText)} exceeds the safe integer range and the supported maximum of ${definition.maximumValidationCellPasses.toLocaleString('en-US')} cell passes.`;
  }
  return Object.freeze({
    method,
    formula: definition.workEstimateFormula,
    cellCount,
    maximumPasses,
    estimatedCellPasses,
    estimatedCellPassesText,
    maximumValidationCellPasses: definition.maximumValidationCellPasses,
    supported: reason === null,
    reason,
  });
}

export function assertInterpolationWorkSupported(
  method: InterpolationMethodRequest,
  cellCount: number,
): InterpolationWorkEstimate {
  const estimate = interpolationWorkEstimate(method, cellCount);
  if (!estimate.supported) {
    throw new UnsupportedInterpolationWorkError(
      estimate.reason ?? `${method.methodId} interpolation work is unsupported.`,
    );
  }
  return estimate;
}

export function interpolationMethodIdentity(request: InterpolationMethodRequest): string {
  return `${request.methodId}@${request.methodVersion}:${stableParameters(request.parameters)}`;
}

/**
 * Produces the exact identity material declared by the method registry. The
 * legacy four-neighbor shape intentionally omits the version delimiter to
 * preserve IDs already stored by prior application versions.
 */
export function interpolationMethodDerivedIdentity(
  sourceDatasetId: string,
  request: InterpolationMethodRequest,
): string {
  const definition = interpolationMethodDefinition(request.methodId);
  const inputs = definition.deterministicIdentityInputs;
  const normalizedParameters = stableParameters(request.parameters);
  if (arrayEquals(inputs, ['source-dataset-id', 'method-id', 'normalized-parameters'] as const)) {
    return `${sourceDatasetId}:${request.methodId}:${normalizedParameters}`;
  }
  if (
    arrayEquals(inputs, [
      'source-dataset-id',
      'method-id',
      'method-version',
      'normalized-parameters',
    ] as const)
  ) {
    return `${sourceDatasetId}:${interpolationMethodIdentity(request)}`;
  }
  throw new Error(`${definition.label} declares unsupported deterministic identity inputs.`);
}

function stableParameters(parameters: InterpolationParameters): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(parameters).sort(([left], [right]) => left.localeCompare(right)),
    ),
  );
}

function requiredIntegerParameter(method: InterpolationMethodRequest, name: string): number {
  const value = method.parameters[name];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new UnsupportedInterpolationWorkError(
      `${method.methodId}@${method.methodVersion} ${name} must be a non-negative safe integer.`,
    );
  }
  return value;
}

function workDescription(
  definition: InterpolationMethodDefinition,
  method: InterpolationMethodRequest,
  cellCount: number,
  maximumPasses: number,
  estimatedCellPassesText: string,
): string {
  return `${definition.label} (${method.methodId}@${method.methodVersion}) requested ${cellCount.toLocaleString('en-US')} cells and ${maximumPasses.toLocaleString('en-US')} maximum pass${maximumPasses === 1 ? '' : 'es'}, for estimated work of ${estimatedCellPassesText} cell passes`;
}

function arrayEquals<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function freezeDefinition(
  definition: Omit<
    InterpolationMethodDefinition,
    'parameters' | 'defaultParameters' | 'limitations'
  > & {
    readonly parameters: readonly InterpolationParameterDefinition[];
    readonly defaultParameters: InterpolationParameters;
    readonly unitRequirements: InterpolationUnitRequirements;
    readonly cancellation: InterpolationCancellationContract;
    readonly warnings: readonly string[];
    readonly deterministicIdentityInputs: readonly InterpolationIdentityInput[];
    readonly limitations: readonly string[];
  },
): InterpolationMethodDefinition {
  return Object.freeze({
    ...definition,
    parameters: Object.freeze(
      definition.parameters.map((parameter) => Object.freeze({ ...parameter })),
    ),
    defaultParameters: Object.freeze({ ...definition.defaultParameters }),
    unitRequirements: Object.freeze({ ...definition.unitRequirements }),
    cancellation: Object.freeze({ ...definition.cancellation }),
    warnings: Object.freeze([...definition.warnings]),
    deterministicIdentityInputs: Object.freeze([...definition.deterministicIdentityInputs]),
    limitations: Object.freeze([...definition.limitations]),
  });
}
