import { describe, expect, it, vi } from 'vitest';
import {
  buildOperationalGeoJsonImportReview,
  type OperationalGeoJsonImportReview,
  type OperationalImportContext,
} from '../../src/domain/operationalGeoJson';
import { fingerprintOperationalGeometry } from '../../src/domain/operationalFeature';
import {
  buildOperationalImportReviewInWorker,
  isOperationalImportCancellation,
  type OperationalImportWorkerLike,
  type OperationalImportWorkerResponse,
  type OperationalImportWorkerStartRequest,
} from '../../src/services/operationalImportWorkerClient';
import { PROJECT_UTM_15N } from '../helpers/operationalFixture';

const encoder = new TextEncoder();

describe('bounded operational import worker client', () => {
  it('rejects cancellation before allocation without creating a worker', async () => {
    const controller = new AbortController();
    controller.abort();
    const workerFactory = vi.fn();
    const error = await buildOperationalImportReviewInWorker({
      ...requestOptions(bytes(simpleGeoJson())),
      signal: controller.signal,
      workerFactory,
    }).catch((caught: unknown) => caught);
    expect(isOperationalImportCancellation(error)).toBe(true);
    expect(workerFactory).not.toHaveBeenCalled();
  });

  it('terminates cancellation after start without returning a review', async () => {
    const controller = new AbortController();
    const lifecycle: string[] = [];
    let terminated = false;
    const worker = workerDouble(
      (request, instance) => {
        queueMicrotask(() =>
          instance.onmessage?.({
            data: {
              type: 'started',
              ...binding(request),
              sourceFingerprint: 'fnv1a64:0000000000000000',
            },
          } as MessageEvent<OperationalImportWorkerResponse>),
        );
      },
      () => {
        terminated = true;
      },
    );
    const error = await buildOperationalImportReviewInWorker({
      ...requestOptions(bytes(simpleGeoJson())),
      signal: controller.signal,
      workerFactory: () => worker,
      onLifecycle: (event) => {
        lifecycle.push(event.stage);
        if (event.stage === 'started') controller.abort();
      },
    }).catch((caught: unknown) => caught);
    expect(isOperationalImportCancellation(error)).toBe(true);
    expect(terminated).toBe(true);
    expect(lifecycle).toEqual(['allocated', 'started', 'terminated']);
  });

  it('transfers source ownership and exactly matches the main validator result', async () => {
    const source = bytes(simpleGeoJson());
    const mainBytes = source.slice();
    const expected = buildOperationalGeoJsonImportReview({
      filename: 'worker.geojson',
      bytes: mainBytes,
      sourceContract: 'rfc7946-wgs84',
      context: context(),
    });
    const resultPromise = buildOperationalImportReviewInWorker({
      ...requestOptions(source),
      workerFactory: validatingWorkerFactory(),
    });
    expect(source.byteLength).toBe(0);
    const result = await resultPromise;
    expect(result.review).toEqual(expected);
    expect(result.metrics.transferredBytes).toBe(mainBytes.byteLength);
    expect(result.metrics.estimatedPeakAllocationBytes).toBe(
      result.review.budget.estimatedDecodedAllocationBytes,
    );
  });

  it('time-slices exact admission and rejects a worker-forged project geometry and fingerprint', async () => {
    const importContext = context();
    const before = JSON.stringify(importContext);
    await expect(
      buildOperationalImportReviewInWorker({
        ...requestOptions(bytes(simpleGeoJson())),
        context: importContext,
        workerFactory: validatingWorkerFactory((review) => {
          const candidate = review.candidates[0];
          candidate.projectGeometry = { type: 'Point', coordinates: [1, 2] };
          candidate.projectGeometryFingerprint = fingerprintOperationalGeometry(
            candidate.projectGeometry,
          );
        }),
      }),
    ).rejects.toThrow(/exactly equal.*source transformation/i);
    expect(JSON.stringify(importContext)).toBe(before);
  });

  it('binds completion to the started source fingerprint and exact bounded metrics', async () => {
    await expect(
      buildOperationalImportReviewInWorker({
        ...requestOptions(bytes(simpleGeoJson())),
        workerFactory: validatingWorkerFactory(
          () => undefined,
          (completion) => {
            completion.sourceFingerprint = 'fnv1a64:0000000000000000';
          },
        ),
      }),
    ).rejects.toThrow(/source fingerprint binding/i);

    await expect(
      buildOperationalImportReviewInWorker({
        ...requestOptions(bytes(simpleGeoJson())),
        workerFactory: validatingWorkerFactory(
          () => undefined,
          (completion) => {
            completion.metrics.estimatedPeakAllocationBytes += 1;
          },
        ),
      }),
    ).rejects.toThrow(/metrics.*bounded request/i);
  });

  it('rejects stale binding and worker crashes without exposing private paths', async () => {
    const staleWorker = workerDouble((request, instance) => {
      queueMicrotask(() => {
        instance.onmessage?.({
          data: {
            type: 'complete',
            ...binding(request),
            projectContentRevision: request.projectContentRevision + 1,
            sourceFingerprint: 'fnv1a64:0000000000000000',
            review: {},
            metrics: {
              workerDurationMs: 1,
              transferredBytes: request.transferredBytes,
              estimatedPeakAllocationBytes: 1,
            },
          },
        } as MessageEvent<OperationalImportWorkerResponse>);
      });
    });
    await expect(
      buildOperationalImportReviewInWorker({
        ...requestOptions(bytes(simpleGeoJson())),
        workerFactory: () => staleWorker,
      }),
    ).rejects.toMatchObject({ name: 'InvalidStateError' });

    const crashWorker = workerDouble((_request, instance) => {
      queueMicrotask(() =>
        instance.onerror?.({ message: 'C:\\private\\owner.geojson' } as ErrorEvent),
      );
    });
    const crash = await buildOperationalImportReviewInWorker({
      ...requestOptions(bytes(simpleGeoJson())),
      workerFactory: () => crashWorker,
    }).catch((caught: unknown) => caught);
    expect(String(crash)).toContain('without exposing a private path');
    expect(String(crash)).not.toContain('owner.geojson');
  });

  it.each([
    ['malformed JSON', encoder.encode('{')],
    [
      'excessive coordinates',
      bytes({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: Array.from({ length: 2_001 }, (_, index) => [-93 + index / 1e8, 45]),
            },
          },
        ],
      }),
    ],
  ])('returns no review or context mutation for %s', async (_label, source) => {
    const importContext = context();
    const before = JSON.stringify(importContext);
    await expect(
      buildOperationalImportReviewInWorker({
        ...requestOptions(source),
        context: importContext,
        workerFactory: validatingWorkerFactory(),
      }),
    ).rejects.toThrow(/malformed|bounded validation/i);
    expect(JSON.stringify(importContext)).toBe(before);
  });

  it('rejects unsupported WGS84 reprojection in the worker', async () => {
    const unsupportedContext = context({
      projectCrs: {
        identifier: 'EPSG:26915',
        kind: 'projected',
        axisOrder: 'easting-northing',
      },
    });
    await expect(
      buildOperationalImportReviewInWorker({
        ...requestOptions(bytes(simpleGeoJson())),
        context: unsupportedContext,
        workerFactory: validatingWorkerFactory(),
      }),
    ).rejects.toThrow(/CRS or focused reprojection is unsupported/i);
  });
});

function validatingWorkerFactory(
  mutateReview: (review: MutableReview) => void = () => undefined,
  mutateCompletion: (completion: MutableCompletion) => void = () => undefined,
): () => OperationalImportWorkerLike {
  return () =>
    workerDouble((request, instance, transfer) => {
      const cloned = structuredClone(request, { transfer }) as OperationalImportWorkerStartRequest;
      queueMicrotask(() => {
        let sourceFingerprint: string | null = null;
        try {
          const startedAt = performance.now();
          const review = buildOperationalGeoJsonImportReview({
            filename: cloned.filename,
            bytes: new Uint8Array(cloned.bytes),
            sourceContract: cloned.sourceContract,
            context: cloned.context,
            deadlineMs: cloned.deadlineMs,
            onSourceFingerprint: (fingerprint) => {
              sourceFingerprint = fingerprint;
              instance.onmessage?.({
                data: { type: 'started', ...binding(cloned), sourceFingerprint },
              } as MessageEvent<OperationalImportWorkerResponse>);
            },
          });
          const workerReview = structuredClone(review) as MutableReview;
          mutateReview(workerReview);
          const completion: MutableCompletion = {
            type: 'complete',
            ...binding(cloned),
            sourceFingerprint: review.sourceFingerprint,
            review: workerReview,
            metrics: {
              workerDurationMs: performance.now() - startedAt,
              transferredBytes: cloned.transferredBytes,
              estimatedPeakAllocationBytes: review.budget.estimatedDecodedAllocationBytes,
            },
          };
          mutateCompletion(completion);
          instance.onmessage?.({
            data: completion,
          } as MessageEvent<OperationalImportWorkerResponse>);
        } catch (error) {
          instance.onmessage?.({
            data: {
              type: 'error',
              ...binding(cloned),
              sourceFingerprint,
              category: /CRS|projection/iu.test(String(error)) ? 'unsupported-crs' : 'malformed',
              message: /CRS|projection/iu.test(String(error))
                ? 'Operational import has unsupported CRS.'
                : 'Operational import content failed bounded validation.',
            },
          } as MessageEvent<OperationalImportWorkerResponse>);
        }
      });
    });
}

type MutableReview = {
  -readonly [Key in keyof OperationalGeoJsonImportReview]: Key extends 'candidates'
    ? Array<{
        -readonly [
          CandidateKey in keyof OperationalGeoJsonImportReview['candidates'][number]
        ]: OperationalGeoJsonImportReview['candidates'][number][CandidateKey];
      }>
    : OperationalGeoJsonImportReview[Key];
};

interface MutableCompletion {
  type: 'complete';
  requestId: string;
  importRunId: number;
  projectId: string;
  projectSessionGeneration: number;
  projectContentRevision: number;
  sourceContract: 'rfc7946-wgs84' | 'matching-project-crs';
  sourceFingerprint: string;
  review: MutableReview;
  metrics: {
    workerDurationMs: number;
    transferredBytes: number;
    estimatedPeakAllocationBytes: number;
  };
}

function workerDouble(
  onPost: (
    request: OperationalImportWorkerStartRequest,
    worker: OperationalImportWorkerLike,
    transfer: Transferable[],
  ) => void,
  onTerminate: () => void = () => undefined,
): OperationalImportWorkerLike {
  const worker: OperationalImportWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message, transfer) {
      onPost(message as OperationalImportWorkerStartRequest, worker, transfer);
    },
    terminate: onTerminate,
  };
  return worker;
}

function requestOptions(source: Uint8Array) {
  return {
    filename: 'worker.geojson',
    bytes: source,
    sourceContract: 'rfc7946-wgs84' as const,
    context: context(),
    importRunId: 1,
  };
}

function context(overrides: Partial<OperationalImportContext> = {}): OperationalImportContext {
  return {
    projectId: 'worker-project',
    projectSessionGeneration: 2,
    projectContentRevision: 3,
    projectCrs: PROJECT_UTM_15N,
    existingLayerIds: [],
    existingFeatureIds: [],
    existingProjectCoordinateCount: 0,
    existingSourceCoordinateCount: 0,
    existingTotalStoredCoordinateCount: 0,
    existingPropertyBytes: 0,
    existingFeatureCount: 0,
    existingLayerCount: 0,
    ...overrides,
  };
}

function binding(request: OperationalImportWorkerStartRequest) {
  return {
    requestId: request.requestId,
    importRunId: request.importRunId,
    projectId: request.projectId,
    projectSessionGeneration: request.projectSessionGeneration,
    projectContentRevision: request.projectContentRevision,
    sourceContract: request.sourceContract,
  };
}

function bytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function simpleGeoJson() {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: 'Synthetic gate', category: 'gate' },
        geometry: { type: 'Point', coordinates: [-93, 45] },
      },
    ],
  };
}
