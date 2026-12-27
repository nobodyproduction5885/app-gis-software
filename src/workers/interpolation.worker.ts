/// <reference lib="webworker" />

import { interpolateElevationArrays } from '../domain/interpolationCore';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  normalizeInterpolationMethodRequest,
} from '../domain/interpolationMethods';
import type { InterpolationWorkerStartRequest } from '../services/interpolationWorkerClient';

const workerScope: DedicatedWorkerGlobalScope = self as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<InterpolationWorkerStartRequest>) => {
  const request = event.data;
  if (request.type !== 'start') return;

  try {
    const method = normalizeInterpolationMethodRequest(request.methodId, request.methodParameters);
    if (method.methodVersion !== request.methodVersion) {
      throw new Error(
        `Interpolation worker does not support ${request.methodId} version ${request.methodVersion}.`,
      );
    }
    workerScope.postMessage({ type: 'started', requestId: request.requestId });
    const result = interpolateElevationArrays(
      request.width,
      request.height,
      new Float64Array(request.elevations),
      new Uint8Array(request.mask),
      {
        methodId: method.methodId,
        maxIterations:
          method.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
            ? (method.parameters.maxIterations as number)
            : undefined,
        minimumNeighbors:
          method.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
            ? (method.parameters.minimumNeighbors as 1 | 2 | 3 | 4)
            : undefined,
        maximumDistanceCells:
          method.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
            ? undefined
            : (method.parameters.maximumDistanceCells as number | null),
        onIteration: (iteration, changedCellCount) => {
          workerScope.postMessage({
            type: 'progress',
            requestId: request.requestId,
            iteration,
            changedCellCount,
          });
        },
      },
    );

    workerScope.postMessage(
      {
        type: 'complete',
        requestId: request.requestId,
        elevations: result.elevations.buffer,
        mask: result.mask.buffer,
        changedCellCount: result.changedCellCount,
        unresolvedCellCount: result.unresolvedCellCount,
        completedIterations: result.completedIterations,
      },
      [result.elevations.buffer, result.mask.buffer],
    );
  } catch (error) {
    workerScope.postMessage({
      type: 'error',
      requestId: request.requestId,
      message: error instanceof Error ? error.message : 'Interpolation worker failed.',
    });
  }
};

export {};
