import {
  createGapInterpolationResult,
  normalizeGapInterpolationRequest,
  type GapInterpolationParameters,
  type GapInterpolationResult,
} from '../domain/analysis';
import {
  createInterpolationPreview,
  type InterpolationPreview,
  type InterpolationPreviewOwnership,
} from '../domain/interpolationPreview';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  assertInterpolationWorkSupported,
  interpolationAvailability,
  type InterpolationMethodId,
  type InterpolationParameters,
} from '../domain/interpolationMethods';
import type { TerrainDataset } from '../domain/terrain';

export interface InterpolationProgress {
  readonly stage: 'started' | 'iteration';
  /** Present for real worker events; optional only for legacy injected test clients. */
  readonly methodId?: InterpolationMethodId;
  readonly iteration: number;
  readonly changedCellCount: number;
}

export interface InterpolationWorkerLike {
  onmessage: ((event: MessageEvent<InterpolationWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
  terminate(): void;
}

export type InterpolationWorkerLifecycleEvent =
  | {
      readonly stage: 'allocated' | 'started';
      readonly requestId: string;
    }
  | {
      readonly stage: 'terminated';
      readonly requestId: string;
      readonly outcome: 'completed' | 'cancelled' | 'failed';
      readonly started: boolean;
    };

export interface WorkerInterpolationOptions extends GapInterpolationParameters {
  readonly onProgress?: (progress: InterpolationProgress) => void;
  readonly onLifecycle?: (event: InterpolationWorkerLifecycleEvent) => void;
  readonly workerFactory?: () => InterpolationWorkerLike;
}

export interface InterpolationWorkerStartRequest {
  readonly type: 'start';
  readonly requestId: string;
  readonly width: number;
  readonly height: number;
  readonly elevations: ArrayBuffer;
  readonly mask: ArrayBuffer;
  readonly methodId: InterpolationMethodId;
  readonly methodVersion: string;
  readonly methodParameters: InterpolationParameters;
  /** Compatibility fields retained for existing worker doubles. */
  readonly maxIterations: number;
  readonly minimumNeighbors: 1 | 2 | 3 | 4;
}

export type InterpolationWorkerResponse =
  | { readonly type: 'started'; readonly requestId: string }
  | {
      readonly type: 'progress';
      readonly requestId: string;
      readonly iteration: number;
      readonly changedCellCount: number;
    }
  | {
      readonly type: 'complete';
      readonly requestId: string;
      readonly elevations: ArrayBuffer;
      readonly mask: ArrayBuffer;
      readonly changedCellCount: number;
      readonly unresolvedCellCount: number;
      readonly completedIterations: number;
    }
  | { readonly type: 'error'; readonly requestId: string; readonly message: string };

let nextRequestNumber = 0;

export function interpolateMissingElevationsInWorker(
  source: TerrainDataset,
  options: WorkerInterpolationOptions = {},
): Promise<GapInterpolationResult> {
  return runInterpolationWorker(source, options);
}

export interface InterpolationPreviewWorkerOptions extends WorkerInterpolationOptions {
  readonly ownership: InterpolationPreviewOwnership;
}

export async function previewMissingElevationsInWorker(
  source: TerrainDataset,
  options: InterpolationPreviewWorkerOptions,
): Promise<InterpolationPreview> {
  const request = normalizeGapInterpolationRequest(options);
  const availability = interpolationAvailability(source, request.methodId, request.parameters);
  if (availability.status === 'unavailable') {
    throw new Error(availability.reason ?? 'Interpolation preview is unavailable.');
  }
  const result = await runInterpolationWorker(source, options);
  return createInterpolationPreview(source, result, options.ownership);
}

function runInterpolationWorker(
  source: TerrainDataset,
  options: WorkerInterpolationOptions,
): Promise<GapInterpolationResult> {
  let request: ReturnType<typeof normalizeGapInterpolationRequest>;
  try {
    request = normalizeGapInterpolationRequest(options);
  } catch (error) {
    return Promise.reject(error);
  }
  try {
    assertInterpolationWorkSupported(request, source.width * source.height);
  } catch (error) {
    return Promise.reject(error);
  }
  if (options.signal?.aborted) {
    return Promise.reject(cancellationError());
  }

  const maxIterations =
    request.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
      ? (request.parameters.maxIterations as number)
      : 1;
  const minimumNeighbors =
    request.methodId === FOUR_NEIGHBOR_MEAN_METHOD_ID
      ? (request.parameters.minimumNeighbors as 1 | 2 | 3 | 4)
      : 1;
  const requestId = `interpolation-${++nextRequestNumber}`;
  const elevations = Float64Array.from(source.elevations);
  const mask = Uint8Array.from(source.noData.mask, (missing) => (missing ? 1 : 0));
  let worker: InterpolationWorkerLike;
  try {
    worker = (options.workerFactory ?? defaultWorkerFactory)();
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error('Interpolation worker could not be created.'),
    );
  }
  return new Promise<GapInterpolationResult>((resolve, reject) => {
    let settled = false;
    let started = false;

    const cleanup = (outcome: 'completed' | 'cancelled' | 'failed') => {
      options.signal?.removeEventListener('abort', handleAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      options.onLifecycle?.({ stage: 'terminated', requestId, outcome, started });
    };
    const finish = (
      operation: (value: GapInterpolationResult | PromiseLike<GapInterpolationResult>) => void,
      value: GapInterpolationResult,
    ) => {
      if (settled) return;
      settled = true;
      cleanup('completed');
      operation(value);
    };
    const fail = (error: Error, outcome: 'cancelled' | 'failed' = 'failed') => {
      if (settled) return;
      settled = true;
      cleanup(outcome);
      reject(error);
    };
    const handleAbort = () => fail(cancellationError(), 'cancelled');

    options.signal?.addEventListener('abort', handleAbort, { once: true });
    worker.onerror = (event) => {
      fail(new Error(event.message || 'Interpolation worker failed.'));
    };
    worker.onmessage = (event) => {
      const response = event.data;
      if (response.requestId !== requestId || settled) return;

      if (response.type === 'started') {
        started = true;
        options.onLifecycle?.({ stage: 'started', requestId });
        if (settled) return;
        options.onProgress?.({
          stage: 'started',
          methodId: request.methodId,
          iteration: 0,
          changedCellCount: 0,
        });
        return;
      }
      if (response.type === 'progress') {
        options.onProgress?.({
          stage: 'iteration',
          methodId: request.methodId,
          iteration: response.iteration,
          changedCellCount: response.changedCellCount,
        });
        return;
      }
      if (response.type === 'error') {
        fail(new Error(response.message));
        return;
      }

      try {
        const result = createGapInterpolationResult(
          source,
          {
            elevations: new Float64Array(response.elevations),
            mask: new Uint8Array(response.mask),
            changedCellCount: response.changedCellCount,
            unresolvedCellCount: response.unresolvedCellCount,
          },
          {
            methodId: request.methodId,
            methodParameters: request.parameters,
            generatedAt: options.generatedAt,
          },
        );
        finish(resolve, result);
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Interpolation result was invalid.'));
      }
    };

    options.onLifecycle?.({ stage: 'allocated', requestId });
    if (options.signal?.aborted || settled) {
      handleAbort();
      return;
    }

    try {
      worker.postMessage(
        {
          type: 'start',
          requestId,
          width: source.width,
          height: source.height,
          elevations: elevations.buffer,
          mask: mask.buffer,
          methodId: request.methodId,
          methodVersion: request.methodVersion,
          methodParameters: request.parameters,
          maxIterations,
          minimumNeighbors,
        } satisfies InterpolationWorkerStartRequest,
        [elevations.buffer, mask.buffer],
      );
    } catch (error) {
      fail(error instanceof Error ? error : new Error('Interpolation worker could not start.'));
    }
  });
}

export function isInterpolationCancellation(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function defaultWorkerFactory(): InterpolationWorkerLike {
  return new Worker(new URL('../workers/interpolation.worker.ts', import.meta.url), {
    type: 'module',
    name: 'terrain-gap-interpolation',
  });
}

function cancellationError(): Error {
  const error = new Error('Elevation-gap interpolation was cancelled.');
  error.name = 'AbortError';
  return error;
}
