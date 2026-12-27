/// <reference lib="webworker" />

import { buildOperationalGeoJsonImportReview } from '../domain/operationalGeoJson';
import type {
  OperationalImportFailureCategory,
  OperationalImportWorkerStartRequest,
} from '../services/operationalImportWorkerClient';

const workerScope: DedicatedWorkerGlobalScope = self as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<OperationalImportWorkerStartRequest>) => {
  const request = event.data;
  if (request.type !== 'start') return;
  const binding = {
    requestId: request.requestId,
    importRunId: request.importRunId,
    projectId: request.projectId,
    projectSessionGeneration: request.projectSessionGeneration,
    projectContentRevision: request.projectContentRevision,
    sourceContract: request.sourceContract,
  };
  const startedAt = performance.now();
  let sourceFingerprint: string | null = null;
  try {
    if (request.bytes.byteLength !== request.transferredBytes) {
      throw new Error('Operational import transferred-byte ownership is invalid.');
    }
    const review = buildOperationalGeoJsonImportReview({
      filename: request.filename,
      bytes: new Uint8Array(request.bytes),
      sourceContract: request.sourceContract,
      context: request.context,
      deadlineMs: request.deadlineMs,
      onSourceFingerprint: (fingerprint) => {
        sourceFingerprint = fingerprint;
        workerScope.postMessage({
          type: 'started',
          ...binding,
          sourceFingerprint,
        });
      },
    });
    workerScope.postMessage({
      type: 'complete',
      ...binding,
      sourceFingerprint,
      review,
      metrics: {
        workerDurationMs: Number((performance.now() - startedAt).toFixed(3)),
        transferredBytes: request.transferredBytes,
        estimatedPeakAllocationBytes: review.budget.estimatedDecodedAllocationBytes,
      },
    });
  } catch (error) {
    const failure = classifyFailure(error);
    workerScope.postMessage({ type: 'error', ...binding, sourceFingerprint, ...failure });
  }
};

function classifyFailure(error: unknown): {
  readonly category: OperationalImportFailureCategory;
  readonly message: string;
} {
  const source = error instanceof Error ? error.message : '';
  if (/deadline/iu.test(source)) {
    return { category: 'deadline', message: 'Operational import exceeded its bounded deadline.' };
  }
  if (/budget|exceed|allocation|at most|between 1 and/iu.test(source)) {
    return {
      category: 'budget',
      message: 'Operational import exceeded a bounded resource policy.',
    };
  }
  if (/CRS|projection|reprojection|UTM|Mercator/iu.test(source)) {
    return {
      category: 'unsupported-crs',
      message: 'Operational import CRS or focused reprojection is unsupported.',
    };
  }
  if (/JSON|UTF-8|FeatureCollection|geometry|coordinate|properties/iu.test(source)) {
    return {
      category: 'malformed',
      message: 'Operational import content is malformed or unsupported.',
    };
  }
  return { category: 'invalid', message: 'Operational import failed bounded validation.' };
}

export {};
