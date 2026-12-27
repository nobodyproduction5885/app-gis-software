import {
  createTerrainDataset,
  knownMetadata,
  summarizeTerrain,
  type CellSize,
  type MetadataValue,
  type TerrainDataset,
  type TerrainStatistics,
  type UnitDefinition,
} from './terrain';
import { deterministicLayerId, fingerprintText } from './provenance';
import { terrainResultContentFingerprint } from './terrainContentFingerprint';
import { interpolateElevationArrays } from './interpolationCore';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  MAX_INTERPOLATION_WORKER_CELLS,
  NEAREST_VALID_CELL_METHOD_ID,
  assertInterpolationWorkSupported,
  interpolationMethodDefinition,
  interpolationMethodDerivedIdentity,
  normalizeInterpolationMethodRequest,
  type InterpolationMethodId,
  type InterpolationMethodRequest,
  type InterpolationParameterInput,
  type InterpolationParameters,
} from './interpolationMethods';

export const GAP_INTERPOLATION_METHOD = FOUR_NEIGHBOR_MEAN_METHOD_ID;
export const GAP_INTERPOLATION_VERSION = '1.0.0';
/** Upper bound for CPU-wide analysis performed synchronously on the renderer thread. */
export const MAX_RENDERER_ANALYSIS_CELLS = 250_000;
/** Upper bound for interpolation delegated to the dedicated worker. */
export const MAX_WORKER_INTERPOLATION_CELLS = MAX_INTERPOLATION_WORKER_CELLS;

export interface GapInterpolationParameters {
  readonly methodId?: InterpolationMethodId;
  readonly methodParameters?: InterpolationParameterInput;
  readonly maxIterations?: number;
  readonly minimumNeighbors?: 1 | 2 | 3 | 4;
  readonly maximumDistanceCells?: number | null;
  readonly signal?: AbortSignal;
  readonly generatedAt?: string;
}

export interface GapInterpolationResult {
  readonly dataset: TerrainDataset;
  readonly changedCellCount: number;
  readonly unresolvedCellCount: number;
  readonly before: TerrainStatistics;
  readonly after: TerrainStatistics;
  readonly method: InterpolationMethodId;
  readonly methodVersion: string;
  readonly parameters: InterpolationParameters;
  readonly sourceDatasetId: string;
  readonly targetDerivedLayerId: string;
  readonly warnings: readonly string[];
}

export interface CompletedGapInterpolation {
  readonly elevations: ArrayLike<number>;
  readonly mask: ArrayLike<number | boolean>;
  readonly changedCellCount: number;
  readonly unresolvedCellCount: number;
}

export function gapInterpolationTargetId(
  source: TerrainDataset,
  parameters: GapInterpolationParameters = {},
): string {
  const request = normalizeGapInterpolationRequest(parameters);
  const identity = interpolationDerivedIdentity(source, request);
  return deterministicLayerId('terrain-derived', identity);
}

export function normalizeGapInterpolationRequest(
  parameters: GapInterpolationParameters = {},
): InterpolationMethodRequest {
  const methodId = parameters.methodId ?? FOUR_NEIGHBOR_MEAN_METHOD_ID;
  const input: Record<string, unknown> = { ...(parameters.methodParameters ?? {}) };

  if (methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID) {
    assignCompatibleParameter(input, 'maxIterations', parameters.maxIterations);
    assignCompatibleParameter(input, 'minimumNeighbors', parameters.minimumNeighbors);
    if (parameters.maximumDistanceCells !== undefined) {
      throw new Error(`${FOUR_NEIGHBOR_MEAN_METHOD_ID} does not use maximumDistanceCells.`);
    }
  } else if (methodId === NEAREST_VALID_CELL_METHOD_ID) {
    assignCompatibleParameter(input, 'maximumDistanceCells', parameters.maximumDistanceCells);
    if (parameters.maxIterations !== undefined || parameters.minimumNeighbors !== undefined) {
      throw new Error(`${NEAREST_VALID_CELL_METHOD_ID} does not use neighbor-mean parameters.`);
    }
  }

  return normalizeInterpolationMethodRequest(methodId, input);
}

export type CalculationResult<T> =
  | { readonly status: 'available'; readonly value: T }
  | { readonly status: 'unavailable'; readonly warning: string };

export interface SlopeSummary {
  readonly sampleCount: number;
  readonly minimumDegrees: number;
  readonly maximumDegrees: number;
  readonly meanDegrees: number;
}

export function interpolateMissingElevations(
  source: TerrainDataset,
  parameters: GapInterpolationParameters = {},
): GapInterpolationResult {
  assertImportedInterpolationSource(source);
  if (source.elevations.length > MAX_RENDERER_ANALYSIS_CELLS) {
    throw new Error(
      `Synchronous interpolation is limited to ${MAX_RENDERER_ANALYSIS_CELLS.toLocaleString()} cells. Use the dedicated interpolation worker for larger terrain.`,
    );
  }

  const request = normalizeGapInterpolationRequest(parameters);
  const completed = interpolateElevationArrays(
    source.width,
    source.height,
    source.elevations,
    source.noData.mask,
    {
      methodId: request.methodId,
      maxIterations: numberParameter(request, 'maxIterations'),
      minimumNeighbors: neighborParameter(request),
      maximumDistanceCells: nullableNumberParameter(request, 'maximumDistanceCells'),
      shouldCancel: () => parameters.signal?.aborted ?? false,
    },
  );
  return createGapInterpolationResult(source, completed, parameters);
}

export function createGapInterpolationResult(
  source: TerrainDataset,
  completed: CompletedGapInterpolation,
  parameters: GapInterpolationParameters = {},
): GapInterpolationResult {
  assertImportedInterpolationSource(source);
  const request = normalizeGapInterpolationRequest(parameters);
  assertInterpolationWorkSupported(request, source.width * source.height);
  const definition = interpolationMethodDefinition(request.methodId);
  const before = summarizeTerrain(source);
  const workingElevations = Array.from(completed.elevations);
  const workingMask = Array.from(completed.mask, Boolean);
  const counts = validateCompletedInterpolation(source, workingElevations, workingMask, completed);
  const { changedCellCount, unresolvedCellCount } = counts;
  const warnings =
    unresolvedCellCount > 0
      ? [
          `${unresolvedCellCount.toLocaleString()} cells remain unresolved because they lacked enough finite neighbors.`,
        ]
      : [];
  const generatedAt = parameters.generatedAt ?? new Date().toISOString();
  const parameterRecord = request.parameters;
  const identity = interpolationDerivedIdentity(source, request);
  const derivedIdentityFingerprint = fingerprintText(`${source.source.fingerprint}:${identity}`);
  const resultContentFingerprint = terrainResultContentFingerprint(
    source.width,
    source.height,
    workingElevations,
    workingMask,
  );
  const derivedId = gapInterpolationTargetId(source, {
    methodId: request.methodId,
    methodParameters: parameterRecord,
  });
  const units =
    source.elevationUnits.status === 'known'
      ? source.elevationUnits.value.label
      : 'unknown elevation units';

  const dataset = createTerrainDataset({
    id: derivedId,
    name:
      request.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
        ? `${source.name} — Filled gaps`
        : `${source.name} — ${definition.label}`,
    source: {
      filename: source.source.filename,
      format: 'derived',
      importedAt: source.source.importedAt,
      fingerprint: derivedIdentityFingerprint,
      selectedBand: source.source.selectedBand,
      sampleType: source.source.sampleType,
    },
    width: source.width,
    height: source.height,
    elevations: workingElevations,
    noData: {
      mask: workingMask,
      sourceValue: source.noData.sourceValue,
    },
    bounds: source.bounds,
    georeferencing: source.georeferencing,
    horizontalUnits: source.horizontalUnits,
    elevationUnits: source.elevationUnits,
    crs: source.crs,
    warnings: [...source.warnings, ...warnings],
    unsupportedMetadata: source.unsupportedMetadata,
    provenance: {
      classification: 'Derived',
      sourceLayerIds: [source.id],
      method: {
        name: request.methodId,
        version: request.methodVersion,
        parameters: parameterRecord,
      },
      units,
      generatedAt,
      sourceFingerprint: source.source.fingerprint,
      resultContentFingerprint,
      changedCellCount,
      unresolvedCellCount,
      warnings,
      limitations: definition.limitations,
    },
  });

  return Object.freeze({
    dataset,
    changedCellCount,
    unresolvedCellCount,
    before,
    after: summarizeTerrain(dataset),
    method: request.methodId,
    methodVersion: request.methodVersion,
    parameters: parameterRecord,
    sourceDatasetId: source.id,
    targetDerivedLayerId: derivedId,
    warnings: Object.freeze(warnings),
  });
}

function assertImportedInterpolationSource(source: TerrainDataset): void {
  if (source.provenance.classification !== 'Imported') {
    throw new Error('Supported interpolation previews require an Imported source terrain.');
  }
}

function assignCompatibleParameter(
  input: Record<string, unknown>,
  name: string,
  value: unknown,
): void {
  if (value === undefined) return;
  if (name in input && input[name] !== value) {
    throw new Error(`Interpolation parameter ${name} was supplied with contradictory values.`);
  }
  input[name] = value;
}

function interpolationDerivedIdentity(
  source: TerrainDataset,
  request: InterpolationMethodRequest,
): string {
  return interpolationMethodDerivedIdentity(source.id, request);
}

function numberParameter(request: InterpolationMethodRequest, name: string): number | undefined {
  const value = request.parameters[name];
  return typeof value === 'number' ? value : undefined;
}

function nullableNumberParameter(
  request: InterpolationMethodRequest,
  name: string,
): number | null | undefined {
  const value = request.parameters[name];
  return typeof value === 'number' || value === null ? value : undefined;
}

function neighborParameter(request: InterpolationMethodRequest): 1 | 2 | 3 | 4 | undefined {
  const value = numberParameter(request, 'minimumNeighbors');
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : undefined;
}

function validateCompletedInterpolation(
  source: TerrainDataset,
  elevations: readonly number[],
  mask: readonly boolean[],
  reported: Pick<CompletedGapInterpolation, 'changedCellCount' | 'unresolvedCellCount'>,
): { readonly changedCellCount: number; readonly unresolvedCellCount: number } {
  if (elevations.length !== source.elevations.length || mask.length !== source.noData.mask.length) {
    throw new Error('Completed interpolation arrays must match the source terrain dimensions.');
  }

  let changedCellCount = 0;
  let unresolvedCellCount = 0;
  for (let index = 0; index < elevations.length; index += 1) {
    if (!source.noData.mask[index]) {
      if (mask[index] || !Object.is(elevations[index], source.elevations[index])) {
        throw new Error(`Interpolation changed valid source cell ${index}.`);
      }
      continue;
    }

    if (mask[index]) {
      unresolvedCellCount += 1;
    } else {
      if (!Number.isFinite(elevations[index])) {
        throw new Error(`Interpolation produced a non-finite value at filled cell ${index}.`);
      }
      changedCellCount += 1;
    }
  }

  if (
    reported.changedCellCount !== changedCellCount ||
    reported.unresolvedCellCount !== unresolvedCellCount
  ) {
    throw new Error('Interpolation result counts do not match the returned elevation arrays.');
  }
  return Object.freeze({ changedCellCount, unresolvedCellCount });
}

export function calculateSlopeAt(
  dataset: TerrainDataset,
  x: number,
  y: number,
): CalculationResult<number> {
  const gradient = calculateSurfaceGradient(dataset, x, y, false);
  if (gradient.status === 'unavailable') return gradient;
  const degrees = Math.atan(Math.hypot(gradient.value.x, gradient.value.y)) * (180 / Math.PI);

  return Number.isFinite(degrees)
    ? { status: 'available', value: degrees }
    : {
        status: 'unavailable',
        warning: 'Slope could not be calculated from the available values.',
      };
}

export function calculateAspectAt(
  dataset: TerrainDataset,
  x: number,
  y: number,
): CalculationResult<number> {
  const gradient = calculateSurfaceGradient(dataset, x, y, true);
  if (gradient.status === 'unavailable') {
    return gradient;
  }
  if (Math.hypot(gradient.value.x, gradient.value.y) <= Number.EPSILON) {
    return {
      status: 'unavailable',
      warning: 'Aspect is unavailable on a locally flat cell.',
    };
  }

  const downhillEast = -gradient.value.x;
  const downhillNorth = -gradient.value.y;
  const clockwiseFromNorth =
    (Math.atan2(downhillEast, downhillNorth) * (180 / Math.PI) + 360) % 360;
  return { status: 'available', value: clockwiseFromNorth };
}

function calculateSurfaceGradient(
  dataset: TerrainDataset,
  x: number,
  y: number,
  requireNorthOrientation: boolean,
): CalculationResult<{ readonly x: number; readonly y: number }> {
  if (x <= 0 || x >= dataset.width - 1 || y <= 0 || y >= dataset.height - 1) {
    return {
      status: 'unavailable',
      warning: 'Slope and aspect require an interior cell with four neighbors.',
    };
  }

  const index = y * dataset.width + x;
  const requiredIndices = [
    index,
    index - 1,
    index + 1,
    index - dataset.width,
    index + dataset.width,
  ];
  if (
    requiredIndices.some(
      (requiredIndex) =>
        dataset.noData.mask[requiredIndex] || !Number.isFinite(dataset.elevations[requiredIndex]),
    )
  ) {
    return {
      status: 'unavailable',
      warning: 'Slope and aspect are unavailable where a required cell is no-data.',
    };
  }

  const elevationToMetres = unitToMetres(dataset.elevationUnits);
  const horizontalToMetres = unitToMetres(dataset.horizontalUnits);
  if (elevationToMetres.status === 'unavailable') {
    return {
      status: 'unavailable',
      warning: elevationToMetres.warning,
    };
  }
  if (horizontalToMetres.status === 'unavailable') return horizontalToMetres;

  const dzdColumn =
    ((dataset.elevations[index + 1] - dataset.elevations[index - 1]) * elevationToMetres.value) / 2;
  const dzdRow =
    ((dataset.elevations[index + dataset.width] - dataset.elevations[index - dataset.width]) *
      elevationToMetres.value) /
    2;

  if (dataset.georeferencing.transform.status === 'known') {
    const [rawA, rawB, , rawD, rawE] = dataset.georeferencing.transform.value.values;
    const a = rawA * horizontalToMetres.value;
    const b = rawB * horizontalToMetres.value;
    const d = rawD * horizontalToMetres.value;
    const e = rawE * horizontalToMetres.value;
    const determinant = a * e - b * d;
    const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(d), Math.abs(e), 1);
    if (Math.abs(determinant) <= Number.EPSILON * scale * scale * 32) {
      return {
        status: 'unavailable',
        warning: 'Slope and aspect are unavailable because the affine transform is singular.',
      };
    }
    return {
      status: 'available',
      value: {
        x: (e * dzdColumn - d * dzdRow) / determinant,
        y: (-b * dzdColumn + a * dzdRow) / determinant,
      },
    };
  }

  if (requireNorthOrientation) {
    return {
      status: 'unavailable',
      warning: 'Aspect requires a known affine transform to establish project north.',
    };
  }
  const spacing = physicalSpacing(dataset);
  if (spacing.status === 'unavailable') return spacing;
  return {
    status: 'available',
    value: {
      x: dzdColumn / spacing.value.x,
      y: dzdRow / spacing.value.y,
    },
  };
}

export function calculateSlopeSummary(dataset: TerrainDataset): CalculationResult<SlopeSummary> {
  if (dataset.elevations.length > MAX_RENDERER_ANALYSIS_CELLS) {
    return {
      status: 'unavailable',
      warning: `Slope summary is unavailable on the renderer thread above ${MAX_RENDERER_ANALYSIS_CELLS.toLocaleString()} cells.`,
    };
  }

  const spacing = physicalSpacing(dataset);
  if (spacing.status === 'unavailable') {
    return spacing;
  }

  const elevationScale = unitToMetres(dataset.elevationUnits);
  if (elevationScale.status === 'unavailable') {
    return elevationScale;
  }

  let sampleCount = 0;
  let sum = 0;
  let minimumDegrees = Number.POSITIVE_INFINITY;
  let maximumDegrees = Number.NEGATIVE_INFINITY;

  for (let y = 1; y < dataset.height - 1; y += 1) {
    for (let x = 1; x < dataset.width - 1; x += 1) {
      const slope = calculateSlopeAt(dataset, x, y);
      if (slope.status !== 'available') {
        continue;
      }

      sampleCount += 1;
      sum += slope.value;
      minimumDegrees = Math.min(minimumDegrees, slope.value);
      maximumDegrees = Math.max(maximumDegrees, slope.value);
    }
  }

  if (sampleCount === 0) {
    return {
      status: 'unavailable',
      warning: 'No interior cells have the finite neighbors required for slope.',
    };
  }

  return {
    status: 'available',
    value: {
      sampleCount,
      minimumDegrees,
      maximumDegrees,
      meanDegrees: sum / sampleCount,
    },
  };
}

export function physicalSpacing(dataset: TerrainDataset): CalculationResult<CellSize> {
  const horizontalScale = unitToMetres(dataset.horizontalUnits);
  if (horizontalScale.status === 'unavailable') {
    return horizontalScale;
  }

  const cellSize = dataset.georeferencing.cellSize;
  if (cellSize.status !== 'known') {
    return {
      status: 'unavailable',
      warning: `Slope is unavailable because cell spacing is ${cellSize.status}.`,
    };
  }

  if (cellSize.value.x <= 0 || cellSize.value.y <= 0) {
    return {
      status: 'unavailable',
      warning: 'Slope is unavailable because cell spacing is not positive.',
    };
  }

  return {
    status: 'available',
    value: {
      x: cellSize.value.x * horizontalScale.value,
      y: cellSize.value.y * horizontalScale.value,
    },
  };
}

function unitToMetres(unit: MetadataValue<UnitDefinition>): CalculationResult<number> {
  if (unit.status !== 'known') {
    return {
      status: 'unavailable',
      warning: `Calculation is unavailable because units are ${unit.status}.`,
    };
  }

  if (unit.value.code === 'metre') {
    return { status: 'available', value: 1 };
  }

  if (unit.value.code === 'foot') {
    return { status: 'available', value: 0.3048 };
  }

  return {
    status: 'unavailable',
    warning: 'Angular horizontal units are incompatible with authoritative slope calculations.',
  };
}

export function knownCellSize(x: number, y: number): MetadataValue<CellSize> {
  return knownMetadata({ x, y });
}
