import { describe, expect, it, vi } from 'vitest';
import { interpolateElevationArrays } from '../../src/domain/interpolationCore';
import { commitInterpolationPreview } from '../../src/domain/interpolationPreview';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
  type InterpolationMethodId,
  type InterpolationParameters,
} from '../../src/domain/interpolationMethods';
import { createTerrainDataset, unknownMetadata } from '../../src/domain/terrain';
import {
  interpolateMissingElevationsInWorker,
  previewMissingElevationsInWorker,
  type InterpolationWorkerLike,
} from '../../src/services/interpolationWorkerClient';

interface StartRequest {
  readonly type: 'start';
  readonly requestId: string;
  readonly width: number;
  readonly height: number;
  readonly elevations: ArrayBuffer;
  readonly mask: ArrayBuffer;
  readonly methodId: InterpolationMethodId;
  readonly methodParameters: InterpolationParameters;
  readonly maxIterations: number;
  readonly minimumNeighbors: 1 | 2 | 3 | 4;
}

class ComputingWorker implements InterpolationWorkerLike {
  onmessage: InterpolationWorkerLike['onmessage'] = null;
  onerror: InterpolationWorkerLike['onerror'] = null;
  readonly terminate = vi.fn();

  postMessage(message: unknown): void {
    const request = message as StartRequest;
    queueMicrotask(() => {
      this.onmessage?.(
        new MessageEvent('message', {
          data: { type: 'started', requestId: request.requestId },
        }),
      );
      const result = interpolateElevationArrays(
        request.width,
        request.height,
        new Float64Array(request.elevations),
        new Uint8Array(request.mask),
        {
          methodId: request.methodId,
          maxIterations: request.maxIterations,
          minimumNeighbors: request.minimumNeighbors,
          maximumDistanceCells:
            request.methodId === NEAREST_VALID_CELL_METHOD_ID
              ? (request.methodParameters.maximumDistanceCells as number | null)
              : undefined,
        },
      );
      this.onmessage?.(
        new MessageEvent('message', {
          data: {
            type: 'complete',
            requestId: request.requestId,
            elevations: result.elevations.buffer,
            mask: result.mask.buffer,
            changedCellCount: result.changedCellCount,
            unresolvedCellCount: result.unresolvedCellCount,
            completedIterations: result.completedIterations,
          },
        }),
      );
    });
  }
}

class StartedOnlyWorker implements InterpolationWorkerLike {
  onmessage: InterpolationWorkerLike['onmessage'] = null;
  onerror: InterpolationWorkerLike['onerror'] = null;
  readonly terminate = vi.fn();

  postMessage(message: unknown): void {
    const request = message as StartRequest;
    queueMicrotask(() => {
      this.onmessage?.(
        new MessageEvent('message', {
          data: { type: 'started', requestId: request.requestId },
        }),
      );
    });
  }
}

function terrain() {
  return createTerrainDataset({
    name: 'Worker fixture',
    source: {
      filename: 'worker.json',
      format: 'custom-json',
      importedAt: '2026-07-26T00:00:00.000Z',
      fingerprint: 'fnv1a64:4444444444444444',
      selectedBand: null,
      sampleType: unknownMetadata('fixture'),
    },
    width: 3,
    height: 3,
    elevations: [1, 2, 3, 4, Number.NaN, 6, 7, 8, 9],
    noData: {
      mask: [false, false, false, false, true, false, false, false, false],
      sourceValue: null,
    },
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

function completeTerrain() {
  const source = terrain();
  return createTerrainDataset({
    ...source,
    elevations: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    noData: { mask: Array(9).fill(false), sourceValue: null },
  });
}

function sizedTerrain(cellCount: number) {
  const height = 5;
  const width = cellCount / height;
  const elevations = new Float64Array(cellCount);
  const mask = new Uint8Array(cellCount);
  elevations[cellCount - 1] = Number.NaN;
  mask[cellCount - 1] = 1;
  return createTerrainDataset({
    ...terrain(),
    width,
    height,
    elevations: Array.from(elevations),
    noData: { mask: Array.from(mask, Boolean), sourceValue: null },
  });
}

describe('interpolation worker client', () => {
  it('remains deterministic for identical inputs and parameters', async () => {
    const source = terrain();
    const options = {
      maxIterations: 5,
      minimumNeighbors: 2 as const,
      generatedAt: '2026-07-26T00:00:01.000Z',
    };
    const first = await interpolateMissingElevationsInWorker(source, {
      ...options,
      workerFactory: () => new ComputingWorker(),
    });
    const second = await interpolateMissingElevationsInWorker(source, {
      ...options,
      workerFactory: () => new ComputingWorker(),
    });

    expect(first.dataset.elevations).toEqual(second.dataset.elevations);
    expect(first.dataset.noData.mask).toEqual(second.dataset.noData.mask);
    expect(first.changedCellCount).toBe(1);
    expect(first.unresolvedCellCount).toBe(0);
  });

  it('creates an immutable nearest-cell preview whose exact arrays are reused on commit', async () => {
    const source = terrain();
    const ownership = {
      projectId: 'worker-project',
      projectSessionGeneration: 2,
      contentRevision: 3,
      operationId: 4,
    };
    const progress: string[] = [];
    const preview = await previewMissingElevationsInWorker(source, {
      methodId: NEAREST_VALID_CELL_METHOD_ID,
      maximumDistanceCells: null,
      generatedAt: '2026-08-12T00:01:00.000Z',
      ownership,
      workerFactory: () => new ComputingWorker(),
      onProgress: (event) => progress.push(`${event.stage}:${event.methodId}`),
    });

    expect(progress).toContain(`started:${NEAREST_VALID_CELL_METHOD_ID}`);
    expect(preview.method).toBe(NEAREST_VALID_CELL_METHOD_ID);
    expect(preview.changedCellCount).toBe(1);
    const committed = commitInterpolationPreview(preview, {
      sourceDataset: source,
      ...ownership,
      expectedPreviewId: preview.id,
      expectedMethodId: preview.method,
      expectedMethodVersion: preview.methodVersion,
      expectedParameters: preview.parameters,
    });
    expect(committed.dataset).toBe(preview.derivedDataset);
    expect(committed.dataset.elevations).toBe(preview.derivedDataset.elevations);
  });

  it('refuses a preview when the source has no gaps before allocating a worker', async () => {
    const workerFactory = vi.fn(() => new ComputingWorker());
    await expect(
      previewMissingElevationsInWorker(completeTerrain(), {
        ownership: {
          projectId: 'worker-project',
          projectSessionGeneration: 2,
          contentRevision: 3,
          operationId: 4,
        },
        workerFactory,
      }),
    ).rejects.toThrow('no elevation gaps');
    expect(workerFactory).not.toHaveBeenCalled();
  });

  it('rejects over-budget work before copying arrays or allocating a worker', async () => {
    const workerFactory = vi.fn(() => new ComputingWorker());
    const source = sizedTerrain(25_005);

    await expect(
      previewMissingElevationsInWorker(source, {
        methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
        maxIterations: 1_000,
        minimumNeighbors: 2,
        ownership: {
          projectId: 'worker-project',
          projectSessionGeneration: 2,
          contentRevision: 3,
          operationId: 4,
        },
        workerFactory,
      }),
    ).rejects.toThrow('estimated work of 25,005,000 cell passes');
    expect(workerFactory).not.toHaveBeenCalled();
    expect(source.elevations[cellCountLast(source)]).toBeNaN();
  });

  it('terminates a worker after processing starts and leaves the source unchanged', async () => {
    const source = terrain();
    const elevations = [...source.elevations];
    const mask = [...source.noData.mask];
    const controller = new AbortController();
    const worker = new StartedOnlyWorker();
    let observedStarted = false;
    const lifecycle: unknown[] = [];

    const operation = interpolateMissingElevationsInWorker(source, {
      signal: controller.signal,
      workerFactory: () => worker,
      onLifecycle: (event) => lifecycle.push(event),
      onProgress: (progress) => {
        if (progress.stage === 'started') {
          observedStarted = true;
          controller.abort();
        }
      },
    });

    await expect(operation).rejects.toMatchObject({ name: 'AbortError' });
    expect(observedStarted).toBe(true);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(lifecycle).toEqual([
      { stage: 'allocated', requestId: expect.stringMatching(/^interpolation-/) },
      { stage: 'started', requestId: expect.stringMatching(/^interpolation-/) },
      {
        stage: 'terminated',
        requestId: expect.stringMatching(/^interpolation-/),
        outcome: 'cancelled',
        started: true,
      },
    ]);
    expect(source.elevations).toEqual(elevations);
    expect(source.noData.mask).toEqual(mask);
  });

  it('distinguishes cancellation before the worker start acknowledgement', async () => {
    const controller = new AbortController();
    const worker = new StartedOnlyWorker();
    worker.postMessage = vi.fn();
    const lifecycle: unknown[] = [];

    const operation = interpolateMissingElevationsInWorker(terrain(), {
      signal: controller.signal,
      workerFactory: () => worker,
      onLifecycle: (event) => lifecycle.push(event),
    });
    controller.abort();

    await expect(operation).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(lifecycle).toEqual([
      { stage: 'allocated', requestId: expect.stringMatching(/^interpolation-/) },
      {
        stage: 'terminated',
        requestId: expect.stringMatching(/^interpolation-/),
        outcome: 'cancelled',
        started: false,
      },
    ]);
  });

  it('does not post a request when allocation reporting synchronously aborts the signal', async () => {
    const controller = new AbortController();
    const worker = new StartedOnlyWorker();
    worker.postMessage = vi.fn();
    const lifecycle: unknown[] = [];

    const operation = interpolateMissingElevationsInWorker(terrain(), {
      signal: controller.signal,
      workerFactory: () => worker,
      onLifecycle: (event) => {
        lifecycle.push(event);
        if (event.stage === 'allocated') controller.abort();
      },
    });

    await expect(operation).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(lifecycle).toEqual([
      { stage: 'allocated', requestId: expect.stringMatching(/^interpolation-/) },
      {
        stage: 'terminated',
        requestId: expect.stringMatching(/^interpolation-/),
        outcome: 'cancelled',
        started: false,
      },
    ]);
  });

  it('surfaces worker errors and terminates the failed worker', async () => {
    const worker = new StartedOnlyWorker();
    worker.postMessage = function postMessage() {
      queueMicrotask(() => {
        this.onerror?.(new ErrorEvent('error', { message: 'Synthetic worker failure' }));
      });
    };

    await expect(
      interpolateMissingElevationsInWorker(terrain(), {
        workerFactory: () => worker,
      }),
    ).rejects.toThrow('Synthetic worker failure');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('terminates a worker when posting the transferred request fails synchronously', async () => {
    const worker = new StartedOnlyWorker();
    worker.postMessage = function postMessage() {
      throw new Error('Synthetic postMessage failure');
    };

    await expect(
      interpolateMissingElevationsInWorker(terrain(), {
        workerFactory: () => worker,
      }),
    ).rejects.toThrow('Synthetic postMessage failure');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('rejects a worker response whose reported counts contradict its arrays', async () => {
    const worker = new ComputingWorker();
    worker.postMessage = function postMessage(message: unknown) {
      const request = message as StartRequest;
      queueMicrotask(() => {
        this.onmessage?.(
          new MessageEvent('message', {
            data: {
              type: 'complete',
              requestId: request.requestId,
              elevations: new Float64Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer,
              mask: new Uint8Array(9).buffer,
              changedCellCount: 0,
              unresolvedCellCount: 0,
              completedIterations: 1,
            },
          }),
        );
      });
    };

    await expect(
      interpolateMissingElevationsInWorker(terrain(), {
        methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
        workerFactory: () => worker,
      }),
    ).rejects.toThrow('counts do not match');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('refuses terrain above the declared worker budget before allocating transfer arrays', async () => {
    const oversized = {
      ...terrain(),
      width: 1_000_001,
      height: 2,
      elevations: { length: 1_000_001 },
    };

    await expect(
      interpolateMissingElevationsInWorker(oversized as ReturnType<typeof terrain>),
    ).rejects.toThrow('supported terrain maximum');
  });
});

function cellCountLast(source: ReturnType<typeof terrain>): number {
  return source.elevations.length - 1;
}
