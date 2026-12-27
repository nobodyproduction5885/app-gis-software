import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
  assertInterpolationWorkSupported,
  normalizeInterpolationMethodRequest,
  type InterpolationMethodId,
} from './interpolationMethods';

export interface InterpolationCoreParameters {
  readonly methodId?: InterpolationMethodId;
  readonly maxIterations?: number;
  readonly minimumNeighbors?: 1 | 2 | 3 | 4;
  readonly maximumDistanceCells?: number | null;
  readonly shouldCancel?: () => boolean;
  readonly onIteration?: (iteration: number, changedCellCount: number) => void;
}

export interface InterpolationCoreResult {
  readonly elevations: Float64Array;
  readonly mask: Uint8Array;
  readonly changedCellCount: number;
  readonly unresolvedCellCount: number;
  readonly completedIterations: number;
}

export function interpolateElevationArrays(
  width: number,
  height: number,
  sourceElevations: ArrayLike<number>,
  sourceMask: ArrayLike<number | boolean>,
  parameters: InterpolationCoreParameters,
): InterpolationCoreResult {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Interpolation dimensions must be positive safe integers.');
  }
  const expectedCells = width * height;
  if (!Number.isSafeInteger(expectedCells)) {
    throw new Error('Interpolation cell count exceeds the safe integer range.');
  }
  if (sourceElevations.length !== expectedCells || sourceMask.length !== expectedCells) {
    throw new Error('Interpolation arrays must match the declared grid dimensions.');
  }

  const methodId = parameters.methodId ?? FOUR_NEIGHBOR_MEAN_METHOD_ID;
  const workParameters: Record<string, number | null> = {};
  if (methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID) {
    if (parameters.maxIterations !== undefined) {
      workParameters.maxIterations = parameters.maxIterations;
    }
    if (parameters.minimumNeighbors !== undefined) {
      workParameters.minimumNeighbors = parameters.minimumNeighbors;
    }
  } else if (parameters.maximumDistanceCells !== undefined) {
    workParameters.maximumDistanceCells = parameters.maximumDistanceCells;
  }
  const workRequest = normalizeInterpolationMethodRequest(methodId, workParameters);
  assertInterpolationWorkSupported(workRequest, expectedCells);
  if (methodId === NEAREST_VALID_CELL_METHOD_ID) {
    return fillFromNearestValidCell(width, height, sourceElevations, sourceMask, parameters);
  }
  if (methodId !== FOUR_NEIGHBOR_MEAN_METHOD_ID) {
    throw new Error(`Unsupported interpolation method: ${String(methodId)}.`);
  }

  return fillFromFourNeighborMeans(width, height, sourceElevations, sourceMask, parameters);
}

function fillFromFourNeighborMeans(
  width: number,
  height: number,
  sourceElevations: ArrayLike<number>,
  sourceMask: ArrayLike<number | boolean>,
  parameters: InterpolationCoreParameters,
): InterpolationCoreResult {
  const maxIterations = parameters.maxIterations ?? 25;
  const minimumNeighbors = parameters.minimumNeighbors ?? 2;
  let workingElevations = Float64Array.from(sourceElevations);
  let workingMask = Uint8Array.from(sourceMask, (value) => (value ? 1 : 0));
  let completedIterations = 0;

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    throwIfCancelled(parameters.shouldCancel);
    const nextElevations = workingElevations.slice();
    const nextMask = workingMask.slice();
    let iterationChanges = 0;

    for (let index = 0; index < workingElevations.length; index += 1) {
      if ((index & 4_095) === 0) throwIfCancelled(parameters.shouldCancel);
      if (workingMask[index] === 0) continue;

      const x = index % width;
      const y = Math.floor(index / width);
      let neighborCount = 0;
      let neighborSum = 0;

      if (x > 0 && workingMask[index - 1] === 0) {
        neighborSum += workingElevations[index - 1];
        neighborCount += 1;
      }
      if (x < width - 1 && workingMask[index + 1] === 0) {
        neighborSum += workingElevations[index + 1];
        neighborCount += 1;
      }
      if (y > 0 && workingMask[index - width] === 0) {
        neighborSum += workingElevations[index - width];
        neighborCount += 1;
      }
      if (y < height - 1 && workingMask[index + width] === 0) {
        neighborSum += workingElevations[index + width];
        neighborCount += 1;
      }

      if (neighborCount >= minimumNeighbors) {
        nextElevations[index] = neighborSum / neighborCount;
        nextMask[index] = 0;
        iterationChanges += 1;
      }
    }

    workingElevations = nextElevations;
    workingMask = nextMask;
    completedIterations = iteration + 1;
    parameters.onIteration?.(completedIterations, iterationChanges);
    if (iterationChanges === 0) break;
  }

  let changedCellCount = 0;
  let unresolvedCellCount = 0;
  for (let index = 0; index < workingMask.length; index += 1) {
    if (Boolean(sourceMask[index]) && workingMask[index] === 0) changedCellCount += 1;
    if (workingMask[index] !== 0) unresolvedCellCount += 1;
  }

  return {
    elevations: workingElevations,
    mask: workingMask,
    changedCellCount,
    unresolvedCellCount,
    completedIterations,
  };
}

/**
 * Deterministic multi-source breadth-first search over the four-neighbor grid.
 *
 * Initial valid cells are queued in row-major order. Every breadth-first layer
 * therefore visits candidate owners in row-major order, making the lowest
 * source-cell index the stable tie-break for equal Manhattan distance.
 */
function fillFromNearestValidCell(
  width: number,
  height: number,
  sourceElevations: ArrayLike<number>,
  sourceMask: ArrayLike<number | boolean>,
  parameters: InterpolationCoreParameters,
): InterpolationCoreResult {
  const cellCount = width * height;
  const maximumDistance = parameters.maximumDistanceCells ?? Number.POSITIVE_INFINITY;
  const elevations = Float64Array.from(sourceElevations);
  const mask = Uint8Array.from(sourceMask, (value) => (value ? 1 : 0));
  const distances = new Int32Array(cellCount);
  const owners = new Int32Array(cellCount);
  const queue = new Int32Array(cellCount);
  distances.fill(-1);
  owners.fill(-1);

  let queueLength = 0;
  for (let index = 0; index < cellCount; index += 1) {
    if ((index & 4_095) === 0) throwIfCancelled(parameters.shouldCancel);
    if (mask[index] !== 0) continue;
    distances[index] = 0;
    owners[index] = index;
    queue[queueLength] = index;
    queueLength += 1;
  }

  if (queueLength === 0) {
    return {
      elevations,
      mask,
      changedCellCount: 0,
      unresolvedCellCount: cellCount,
      completedIterations: 0,
    };
  }

  let head = 0;
  let layerEnd = queueLength;
  let completedIterations = 0;
  let changedCellCount = 0;

  while (head < queueLength && completedIterations < maximumDistance) {
    throwIfCancelled(parameters.shouldCancel);
    let iterationChanges = 0;

    while (head < layerEnd) {
      if ((head & 4_095) === 0) throwIfCancelled(parameters.shouldCancel);
      const index = queue[head];
      head += 1;
      const x = index % width;
      const y = Math.floor(index / width);
      const nextDistance = distances[index] + 1;
      const owner = owners[index];

      if (x > 0) {
        iterationChanges += visitNearest(index - 1, nextDistance, owner);
      }
      if (x < width - 1) {
        iterationChanges += visitNearest(index + 1, nextDistance, owner);
      }
      if (y > 0) {
        iterationChanges += visitNearest(index - width, nextDistance, owner);
      }
      if (y < height - 1) {
        iterationChanges += visitNearest(index + width, nextDistance, owner);
      }
    }

    completedIterations += 1;
    changedCellCount += iterationChanges;
    parameters.onIteration?.(completedIterations, iterationChanges);
    if (iterationChanges === 0) break;
    layerEnd = queueLength;
  }

  let unresolvedCellCount = 0;
  for (const missing of mask) {
    if (missing !== 0) unresolvedCellCount += 1;
  }

  return {
    elevations,
    mask,
    changedCellCount,
    unresolvedCellCount,
    completedIterations,
  };

  function visitNearest(index: number, distance: number, owner: number): number {
    if (distances[index] !== -1 || distance > maximumDistance) return 0;
    distances[index] = distance;
    owners[index] = owner;
    elevations[index] = elevations[owner];
    const changed = mask[index] === 0 ? 0 : 1;
    mask[index] = 0;
    queue[queueLength] = index;
    queueLength += 1;
    return changed;
  }
}

function throwIfCancelled(shouldCancel?: () => boolean): void {
  if (!shouldCancel?.()) return;
  const error = new Error('Elevation-gap interpolation was cancelled.');
  error.name = 'AbortError';
  throw error;
}
