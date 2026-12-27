import {
  admitOperationalGeoJsonImportWorkerReview,
  type GeoJsonSourceContract,
  type OperationalGeoJsonImportReview,
  type OperationalImportContext,
} from '../domain/operationalGeoJson';
import { OPERATIONAL_FEATURE_BUDGETS } from '../domain/operationalPolicy';

export interface OperationalImportWorkerLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
  terminate(): void;
}

export interface OperationalImportWorkerMetrics {
  readonly workerDurationMs: number;
  readonly transferredBytes: number;
  readonly estimatedPeakAllocationBytes: number;
}

export interface OperationalImportWorkerResult {
  readonly review: OperationalGeoJsonImportReview;
  readonly metrics: OperationalImportWorkerMetrics;
}

export type OperationalImportWorkerLifecycleEvent =
  | {
      readonly stage: 'allocated';
      readonly requestId: string;
      readonly importRunId: number;
      readonly transferredBytes: number;
    }
  | {
      readonly stage: 'started';
      readonly requestId: string;
      readonly importRunId: number;
      readonly transferredBytes: number;
      readonly sourceFingerprint: string;
    }
  | {
      readonly stage: 'terminated';
      readonly requestId: string;
      readonly importRunId: number;
      readonly transferredBytes: number;
      readonly outcome: 'completed' | 'cancelled' | 'failed' | 'stale';
      readonly started: boolean;
    };

export interface BuildOperationalImportInWorkerOptions {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly sourceContract: GeoJsonSourceContract;
  readonly context: OperationalImportContext;
  readonly importRunId: number;
  readonly signal?: AbortSignal;
  readonly deadlineMs?: number;
  readonly onLifecycle?: (event: OperationalImportWorkerLifecycleEvent) => void;
  readonly workerFactory?: () => OperationalImportWorkerLike;
}

export interface OperationalImportWorkerStartRequest {
  readonly type: 'start';
  readonly requestId: string;
  readonly importRunId: number;
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly projectContentRevision: number;
  readonly filename: string;
  readonly sourceContract: GeoJsonSourceContract;
  readonly context: OperationalImportContext;
  readonly deadlineMs: number;
  readonly transferredBytes: number;
  readonly bytes: ArrayBuffer;
}

export type OperationalImportFailureCategory =
  'malformed' | 'budget' | 'unsupported-crs' | 'deadline' | 'invalid';

export type OperationalImportWorkerResponse =
  | {
      readonly type: 'started';
      readonly requestId: string;
      readonly importRunId: number;
      readonly projectId: string;
      readonly projectSessionGeneration: number;
      readonly projectContentRevision: number;
      readonly sourceContract: GeoJsonSourceContract;
      readonly sourceFingerprint: string;
    }
  | {
      readonly type: 'complete';
      readonly requestId: string;
      readonly importRunId: number;
      readonly projectId: string;
      readonly projectSessionGeneration: number;
      readonly projectContentRevision: number;
      readonly sourceContract: GeoJsonSourceContract;
      readonly sourceFingerprint: string;
      readonly review: unknown;
      readonly metrics: OperationalImportWorkerMetrics;
    }
  | {
      readonly type: 'error';
      readonly requestId: string;
      readonly importRunId: number;
      readonly projectId: string;
      readonly projectSessionGeneration: number;
      readonly projectContentRevision: number;
      readonly sourceContract: GeoJsonSourceContract;
      readonly sourceFingerprint: string | null;
      readonly category: OperationalImportFailureCategory;
      readonly message: string;
    };

let nextOperationalImportRequest = 0;
const FINGERPRINT = /^fnv1a64:[0-9a-f]{16}$/;

export function buildOperationalImportReviewInWorker(
  options: BuildOperationalImportInWorkerOptions,
): Promise<OperationalImportWorkerResult> {
  const deadlineMs = options.deadlineMs ?? 10_000;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > 60_000) {
    return Promise.reject(
      new Error('Operational import deadline must be between 1 and 60,000 milliseconds.'),
    );
  }
  if (
    !isUint8Array(options.bytes) ||
    options.bytes.byteLength === 0 ||
    options.bytes.byteLength > OPERATIONAL_FEATURE_BUDGETS.maximumFileBytes
  ) {
    return Promise.reject(new Error('Operational import source bytes exceed the file budget.'));
  }
  if (!Number.isSafeInteger(options.importRunId) || options.importRunId < 1) {
    return Promise.reject(new Error('Operational import run ID is invalid.'));
  }
  if (options.signal?.aborted) return Promise.reject(cancellationError());

  const requestId = `operational-import-${++nextOperationalImportRequest}`;
  const sourceBuffer = transferableBuffer(options.bytes);
  const transferredBytes = sourceBuffer.byteLength;
  let worker: OperationalImportWorkerLike;
  try {
    worker = (options.workerFactory ?? defaultWorkerFactory)();
  } catch {
    return Promise.reject(new Error('The bounded operational import worker could not be created.'));
  }

  return new Promise<OperationalImportWorkerResult>((resolve, reject) => {
    let settled = false;
    let started = false;
    let boundSourceFingerprint: string | null = null;
    const cleanup = (outcome: 'completed' | 'cancelled' | 'failed' | 'stale'): void => {
      globalThis.clearTimeout(deadlineTimer);
      options.signal?.removeEventListener('abort', handleAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      options.onLifecycle?.({
        stage: 'terminated',
        requestId,
        importRunId: options.importRunId,
        transferredBytes,
        outcome,
        started,
      });
    };
    const fail = (error: Error, outcome: 'cancelled' | 'failed' | 'stale' = 'failed'): void => {
      if (settled) return;
      settled = true;
      cleanup(outcome);
      reject(error);
    };
    const handleAbort = () => fail(cancellationError(), 'cancelled');
    const deadlineTimer = globalThis.setTimeout(
      () => fail(new Error('Operational import worker exceeded its bounded deadline.')),
      deadlineMs,
    );

    options.signal?.addEventListener('abort', handleAbort, { once: true });
    worker.onerror = () => {
      fail(
        new Error('The bounded operational import worker failed without exposing a private path.'),
      );
    };
    worker.onmessage = (event) => {
      void handleWorkerResponse(event);
    };
    const handleWorkerResponse = async (event: MessageEvent<unknown>): Promise<void> => {
      let response: OperationalImportWorkerResponse;
      try {
        response = normalizeWorkerResponse(event.data);
      } catch {
        fail(new Error('Operational import worker returned an invalid bounded response.'));
        return;
      }
      if (settled || response.requestId !== requestId) return;
      if (!responseMatchesRequest(response, options)) {
        fail(
          new DOMException('Operational import worker response is stale.', 'InvalidStateError'),
          'stale',
        );
        return;
      }
      if (response.type === 'started') {
        if (started || boundSourceFingerprint !== null) {
          fail(new Error('Operational import worker start binding is invalid.'));
          return;
        }
        started = true;
        boundSourceFingerprint = response.sourceFingerprint;
        options.onLifecycle?.({
          stage: 'started',
          requestId,
          importRunId: options.importRunId,
          transferredBytes,
          sourceFingerprint: response.sourceFingerprint,
        });
        return;
      }
      if (response.type === 'error') {
        if (
          response.sourceFingerprint !== null &&
          response.sourceFingerprint !== boundSourceFingerprint
        ) {
          fail(new Error('Operational import worker source fingerprint binding is invalid.'));
          return;
        }
        fail(workerFailureError(response.category));
        return;
      }
      try {
        if (
          !started ||
          boundSourceFingerprint === null ||
          response.sourceFingerprint !== boundSourceFingerprint ||
          response.sourceFingerprint !==
            (response.review as { sourceFingerprint?: unknown })?.sourceFingerprint
        ) {
          throw new Error('Operational import worker source fingerprint binding is invalid.');
        }
        const review = await admitOperationalGeoJsonImportWorkerReview(
          response.review,
          options.context,
          () => settled || Boolean(options.signal?.aborted),
        );
        if (settled || options.signal?.aborted) return;
        const metrics = normalizeWorkerMetrics(
          response.metrics,
          deadlineMs,
          transferredBytes,
          review.budget.estimatedDecodedAllocationBytes,
        );
        settled = true;
        cleanup('completed');
        resolve(Object.freeze({ review, metrics }));
      } catch (error) {
        fail(
          error instanceof Error
            ? error
            : new Error('Operational import worker result is invalid.'),
        );
      }
    };

    options.onLifecycle?.({
      stage: 'allocated',
      requestId,
      importRunId: options.importRunId,
      transferredBytes,
    });
    if (options.signal?.aborted || settled) {
      handleAbort();
      return;
    }
    try {
      worker.postMessage(
        {
          type: 'start',
          requestId,
          importRunId: options.importRunId,
          projectId: options.context.projectId,
          projectSessionGeneration: options.context.projectSessionGeneration,
          projectContentRevision: options.context.projectContentRevision,
          filename: options.filename,
          sourceContract: options.sourceContract,
          context: options.context,
          deadlineMs,
          transferredBytes,
          bytes: sourceBuffer,
        } satisfies OperationalImportWorkerStartRequest,
        [sourceBuffer],
      );
    } catch {
      fail(new Error('The bounded operational import worker could not start.'));
    }
  });
}

export function isOperationalImportCancellation(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function responseMatchesRequest(
  response: OperationalImportWorkerResponse,
  options: BuildOperationalImportInWorkerOptions,
): boolean {
  return (
    response.importRunId === options.importRunId &&
    response.projectId === options.context.projectId &&
    response.projectSessionGeneration === options.context.projectSessionGeneration &&
    response.projectContentRevision === options.context.projectContentRevision &&
    response.sourceContract === options.sourceContract
  );
}

function normalizeWorkerResponse(value: unknown): OperationalImportWorkerResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Operational import worker response must be an object.');
  }
  const response = value as Record<string, unknown>;
  if (
    (response.type !== 'started' && response.type !== 'complete' && response.type !== 'error') ||
    typeof response.requestId !== 'string' ||
    !response.requestId ||
    !Number.isSafeInteger(response.importRunId) ||
    !Number.isSafeInteger(response.projectSessionGeneration) ||
    !Number.isSafeInteger(response.projectContentRevision) ||
    typeof response.projectId !== 'string' ||
    (response.sourceContract !== 'rfc7946-wgs84' &&
      response.sourceContract !== 'matching-project-crs')
  ) {
    throw new Error('Operational import worker response binding is invalid.');
  }
  if (response.type === 'started' || response.type === 'complete') {
    if (
      typeof response.sourceFingerprint !== 'string' ||
      !FINGERPRINT.test(response.sourceFingerprint)
    ) {
      throw new Error('Operational import worker response fingerprint is invalid.');
    }
  }
  if (response.type === 'complete') {
    if (!('review' in response) || !('metrics' in response)) {
      throw new Error('Operational import worker completion is invalid.');
    }
  }
  if (response.type === 'error') {
    if (
      (response.sourceFingerprint !== null &&
        (typeof response.sourceFingerprint !== 'string' ||
          !FINGERPRINT.test(response.sourceFingerprint))) ||
      !isFailureCategory(response.category)
    ) {
      throw new Error('Operational import worker failure is invalid.');
    }
  }
  return value as OperationalImportWorkerResponse;
}

function normalizeWorkerMetrics(
  value: unknown,
  deadlineMs: number,
  transferredBytes: number,
  expectedAllocationBytes: number,
): OperationalImportWorkerMetrics {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Operational import worker metrics are invalid.');
  }
  const metrics = value as Record<string, unknown>;
  if (
    typeof metrics.workerDurationMs !== 'number' ||
    !Number.isFinite(metrics.workerDurationMs) ||
    metrics.workerDurationMs < 0 ||
    metrics.workerDurationMs > deadlineMs ||
    metrics.transferredBytes !== transferredBytes ||
    metrics.estimatedPeakAllocationBytes !== expectedAllocationBytes
  ) {
    throw new Error('Operational import worker metrics do not match the bounded request.');
  }
  return Object.freeze({
    workerDurationMs: metrics.workerDurationMs,
    transferredBytes,
    estimatedPeakAllocationBytes: expectedAllocationBytes,
  });
}

function isFailureCategory(value: unknown): value is OperationalImportFailureCategory {
  return ['malformed', 'budget', 'unsupported-crs', 'deadline', 'invalid'].includes(String(value));
}

function workerFailureError(category: OperationalImportFailureCategory): Error {
  const messages: Record<OperationalImportFailureCategory, string> = {
    malformed: 'Operational import content is malformed or unsupported.',
    budget: 'Operational import exceeded a bounded resource policy.',
    'unsupported-crs': 'Operational import CRS or focused reprojection is unsupported.',
    deadline: 'Operational import exceeded its bounded deadline.',
    invalid: 'Operational import failed bounded validation.',
  };
  return new Error(messages[category]);
}

function transferableBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    Object.prototype.toString.call(bytes.buffer) === '[object ArrayBuffer]' &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer as ArrayBuffer;
  }
  return Uint8Array.from(bytes).buffer;
}

function defaultWorkerFactory(): OperationalImportWorkerLike {
  return new Worker(new URL('../workers/operationalImport.worker.ts', import.meta.url), {
    type: 'module',
    name: 'operational-geojson-import',
  });
}

function cancellationError(): Error {
  const error = new Error('Operational GeoJSON import was cancelled.');
  error.name = 'AbortError';
  return error;
}

function isUint8Array(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]'
  );
}
