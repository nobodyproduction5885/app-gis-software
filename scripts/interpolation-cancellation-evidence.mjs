function requirePlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
  return value;
}

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) {
    throw new Error(`${label} must be bounded non-empty text.`);
  }
  return value;
}

function requireNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_000_000) {
    throw new Error(`${label} must be a bounded non-negative integer.`);
  }
  return value;
}

function invariantSnapshot(value, label) {
  const input = requirePlainObject(value, label);
  return Object.freeze({
    projectContentRevision: requireNonNegativeInteger(
      input.projectContentRevision,
      `${label} project revision`,
    ),
    derivedLayerCount: requireNonNegativeInteger(
      input.derivedLayerCount,
      `${label} Derived-layer count`,
    ),
    sourceLayerId: requireText(input.sourceLayerId, `${label} source layer ID`),
    sourceFingerprint: requireText(input.sourceFingerprint, `${label} source fingerprint`),
    sourceStateSha256: requireSha256(input.sourceStateSha256, `${label} source-state SHA-256`),
  });
}

function requireSha256(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

function requireSameInvariants(expected, actual, label) {
  for (const key of Object.keys(expected)) {
    if (actual[key] !== expected[key]) {
      throw new Error(`${label} changed ${key}.`);
    }
  }
}

/**
 * Converts bounded DOM/storage observations into release evidence. No boolean is
 * accepted on trust: qualifying after-start cancellation is derived here.
 */
export function deriveInterpolationCancellationEvidence(observations) {
  const input = requirePlainObject(observations, 'Interpolation cancellation observations');
  const before = invariantSnapshot(input.before, 'Before-cancellation observation');
  const started = requirePlainObject(input.started, 'Worker-start observation');
  const cancelled = requirePlainObject(input.cancelled, 'Cancellation observation');
  const restarted = requirePlainObject(input.restarted, 'Restart observation');

  const firstOperationId = requireText(started.operationId, 'Started operation ID');
  const firstWorkerRequestId = requireText(started.workerRequestId, 'Started worker request ID');
  if (
    !['worker-started', 'working'].includes(started.stage) ||
    started.workerStarted !== true ||
    started.workerActive !== true
  ) {
    throw new Error(
      'Cancellation evidence did not observe a live worker-started or working stage.',
    );
  }
  if (
    cancelled.stage !== 'cancelled' ||
    cancelled.workerStarted !== true ||
    cancelled.workerActive !== false ||
    cancelled.workerOutcome !== 'cancelled' ||
    cancelled.previewPresent !== false
  ) {
    throw new Error('Cancellation evidence does not prove terminal after-start worker teardown.');
  }
  if (
    cancelled.operationId !== firstOperationId ||
    cancelled.workerRequestId !== firstWorkerRequestId
  ) {
    throw new Error('Cancellation evidence changed operation or worker identity.');
  }
  const afterCancellation = invariantSnapshot(cancelled, 'After-cancellation observation');
  requireSameInvariants(before, afterCancellation, 'After-start cancellation');

  const restartOperationId = requireText(restarted.operationId, 'Restart operation ID');
  const restartWorkerRequestId = requireText(
    restarted.workerRequestId,
    'Restart worker request ID',
  );
  if (
    restarted.stage !== 'preview-ready' ||
    restarted.workerStarted !== true ||
    restarted.workerActive !== false ||
    restarted.workerOutcome !== 'completed' ||
    restarted.previewPresent !== true
  ) {
    throw new Error('Restart evidence does not prove a normally completed preview.');
  }
  if (restartOperationId === firstOperationId || restartWorkerRequestId === firstWorkerRequestId) {
    throw new Error('Restart must allocate a new operation and worker identity.');
  }
  const afterRestart = invariantSnapshot(restarted, 'Restart observation');
  requireSameInvariants(before, afterRestart, 'Preview restart before commit');

  return Object.freeze({
    cancelledAfterStart: true,
    cancelledOperationId: firstOperationId,
    cancelledWorkerRequestId: firstWorkerRequestId,
    terminationOutcome: 'cancelled',
    workerActiveAfterCancellation: false,
    previewRetainedAfterCancellation: false,
    projectRevisionUnchanged: true,
    derivedLayerCountUnchanged: true,
    sourceStateSha256: before.sourceStateSha256,
    restartOperationId,
    restartWorkerRequestId,
    restartCompletedNormally: true,
  });
}

/**
 * Fails closed unless the compact preview summary is exactly represented by the
 * Derived layer that was subsequently saved. This intentionally accepts only
 * bounded metadata and digests, never source cell values.
 */
export function bindCommittedInterpolationPreviewEvidence(inputValue) {
  const input = requirePlainObject(inputValue, 'Committed interpolation evidence');
  const preview = previewSnapshot(input.preview);
  const persisted = persistedDerivedSnapshot(input.persistedDerived);
  const preCancelSourceStateSha256 = requireSha256(
    input.preCancelSourceStateSha256,
    'Pre-cancel source-state SHA-256',
  );
  const finalPersistedSourceStateSha256 = requireSha256(
    input.finalPersistedSourceStateSha256,
    'Final persisted source-state SHA-256',
  );
  const derivedLayerCountBefore = requireNonNegativeInteger(
    input.derivedLayerCountBefore,
    'Pre-cancel Derived-layer count',
  );
  const finalDerivedLayerCount = requireNonNegativeInteger(
    input.finalDerivedLayerCount,
    'Final Derived-layer count',
  );

  if (!preview.summaryVisible) {
    throw new Error('Committed interpolation evidence requires a visible preview summary.');
  }
  if (
    preview.beforeValidCellCount + preview.beforeNoDataCellCount !==
      preview.afterValidCellCount + preview.afterNoDataCellCount ||
    preview.afterValidCellCount !== preview.beforeValidCellCount + preview.changedCellCount ||
    preview.afterNoDataCellCount !== preview.beforeNoDataCellCount - preview.changedCellCount ||
    preview.unresolvedCellCount !== preview.afterNoDataCellCount
  ) {
    throw new Error('Interpolation preview cell counts are internally inconsistent.');
  }
  if (
    persisted.id !== preview.targetDerivedLayerId ||
    persisted.derivedIdentityFingerprint !== preview.resultIdentityFingerprint ||
    persisted.resultContentFingerprint !== preview.resultContentFingerprint ||
    persisted.sourceLayerId !== preview.sourceLayerId ||
    persisted.sourceFingerprint !== preview.sourceFingerprint ||
    persisted.methodId !== preview.methodId ||
    persisted.methodVersion !== preview.methodVersion ||
    canonicalParameters(persisted.methodParameters) !==
      canonicalParameters(preview.methodParameters) ||
    persisted.changedCellCount !== preview.changedCellCount ||
    persisted.unresolvedCellCount !== preview.unresolvedCellCount ||
    persisted.validCellCount !== preview.afterValidCellCount ||
    persisted.noDataCellCount !== preview.afterNoDataCellCount
  ) {
    throw new Error('Persisted Derived layer does not exactly match the observed preview.');
  }
  if (finalDerivedLayerCount !== derivedLayerCountBefore + 1) {
    throw new Error('Exact preview commit did not add exactly one persisted Derived layer.');
  }
  if (finalPersistedSourceStateSha256 !== preCancelSourceStateSha256) {
    throw new Error('Exact preview commit changed the persisted immutable source state.');
  }

  return Object.freeze({
    previewId: preview.previewId,
    targetDerivedLayerId: preview.targetDerivedLayerId,
    sourceLayerId: preview.sourceLayerId,
    sourceFingerprint: preview.sourceFingerprint,
    methodId: preview.methodId,
    methodVersion: preview.methodVersion,
    methodParameters: preview.methodParameters,
    changedCellCount: preview.changedCellCount,
    unresolvedCellCount: preview.unresolvedCellCount,
    beforeValidCellCount: preview.beforeValidCellCount,
    afterValidCellCount: preview.afterValidCellCount,
    beforeNoDataCellCount: preview.beforeNoDataCellCount,
    afterNoDataCellCount: preview.afterNoDataCellCount,
    resultIdentityFingerprint: preview.resultIdentityFingerprint,
    resultContentFingerprint: preview.resultContentFingerprint,
    persistedDerivedBoundToPreview: true,
    persistedDerivedLayerCountDelta: 1,
    preCancelSourceStateSha256,
    finalPersistedSourceStateSha256,
    persistedSourceUnchangedThroughCommit: true,
  });
}

function previewSnapshot(value) {
  const input = requirePlainObject(value, 'Interpolation preview observation');
  return Object.freeze({
    previewId: requireText(input.previewId, 'Preview ID'),
    targetDerivedLayerId: requireText(input.targetDerivedLayerId, 'Derived target ID'),
    sourceLayerId: requireText(input.sourceLayerId, 'Preview source layer ID'),
    sourceFingerprint: requireFingerprint(input.sourceFingerprint, 'Preview source fingerprint'),
    methodId: requireText(input.methodId, 'Preview method ID'),
    methodVersion: requireText(input.methodVersion, 'Preview method version'),
    methodParameters: requireParameters(input.methodParameters, 'Preview method parameters'),
    changedCellCount: requireNonNegativeInteger(
      input.changedCellCount,
      'Preview changed-cell count',
    ),
    unresolvedCellCount: requireNonNegativeInteger(
      input.unresolvedCellCount,
      'Preview unresolved-cell count',
    ),
    beforeValidCellCount: requireNonNegativeInteger(
      input.beforeValidCellCount,
      'Preview before-valid-cell count',
    ),
    afterValidCellCount: requireNonNegativeInteger(
      input.afterValidCellCount,
      'Preview after-valid-cell count',
    ),
    beforeNoDataCellCount: requireNonNegativeInteger(
      input.beforeNoDataCellCount,
      'Preview before-no-data-cell count',
    ),
    afterNoDataCellCount: requireNonNegativeInteger(
      input.afterNoDataCellCount,
      'Preview after-no-data-cell count',
    ),
    resultIdentityFingerprint: requireFingerprint(
      input.resultIdentityFingerprint,
      'Preview Derived identity fingerprint',
    ),
    resultContentFingerprint: requireFingerprint(
      input.resultContentFingerprint,
      'Preview result-content fingerprint',
    ),
    summaryVisible: input.summaryVisible === true,
  });
}

function persistedDerivedSnapshot(value) {
  const input = requirePlainObject(value, 'Persisted Derived observation');
  if (input.classification !== 'Derived') {
    throw new Error('Persisted interpolation result must be classified as Derived.');
  }
  return Object.freeze({
    id: requireText(input.id, 'Persisted Derived layer ID'),
    derivedIdentityFingerprint: requireFingerprint(
      input.derivedIdentityFingerprint,
      'Persisted Derived identity fingerprint',
    ),
    sourceLayerId: requireText(input.sourceLayerId, 'Persisted Derived source layer ID'),
    sourceFingerprint: requireFingerprint(
      input.sourceFingerprint,
      'Persisted Derived source fingerprint',
    ),
    resultContentFingerprint: requireFingerprint(
      input.resultContentFingerprint,
      'Persisted Derived result-content fingerprint',
    ),
    methodId: requireText(input.methodId, 'Persisted Derived method ID'),
    methodVersion: requireText(input.methodVersion, 'Persisted Derived method version'),
    methodParameters: requireParameters(
      input.methodParameters,
      'Persisted Derived method parameters',
    ),
    changedCellCount: requireNonNegativeInteger(
      input.changedCellCount,
      'Persisted Derived changed-cell count',
    ),
    unresolvedCellCount: requireNonNegativeInteger(
      input.unresolvedCellCount,
      'Persisted Derived unresolved-cell count',
    ),
    validCellCount: requireNonNegativeInteger(
      input.validCellCount,
      'Persisted Derived valid-cell count',
    ),
    noDataCellCount: requireNonNegativeInteger(
      input.noDataCellCount,
      'Persisted Derived no-data-cell count',
    ),
  });
}

function requireFingerprint(value, label) {
  if (typeof value !== 'string' || !/^fnv1a64:[0-9a-f]{16}$/u.test(value)) {
    throw new Error(`${label} must be a canonical FNV-1a fingerprint.`);
  }
  return value;
}

function requireParameters(value, label) {
  const input = requirePlainObject(value, label);
  const entries = Object.entries(input);
  if (entries.length > 50) throw new Error(`${label} contains too many entries.`);
  const output = {};
  for (const [key, parameter] of entries) {
    requireText(key, `${label} key`);
    if (
      parameter !== null &&
      typeof parameter !== 'string' &&
      typeof parameter !== 'boolean' &&
      (typeof parameter !== 'number' || !Number.isFinite(parameter))
    ) {
      throw new Error(`${label} values must be bounded JSON scalars.`);
    }
    if (typeof parameter === 'string' && parameter.length > 512) {
      throw new Error(`${label} values must be bounded JSON scalars.`);
    }
    output[key] = parameter;
  }
  return Object.freeze(output);
}

function canonicalParameters(parameters) {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(parameters).sort(([left], [right]) => left.localeCompare(right)),
    ),
  );
}

/** Reads only one bounded Imported layer from a production .ltwproj export. */
export function sourceStateSha256FromProjectBundle(bundleValue, sourceLayerIdValue) {
  const sourceLayerId = requireText(sourceLayerIdValue, 'Exported source layer ID');
  const bytes =
    bundleValue instanceof Uint8Array
      ? bundleValue
      : bundleValue instanceof ArrayBuffer
        ? new Uint8Array(bundleValue)
        : null;
  if (!bytes || bytes.byteLength < 20 || bytes.byteLength > 512 * 1024 * 1024) {
    throw new Error('Exported project bundle has an invalid bounded byte length.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (new TextDecoder().decode(bytes.subarray(0, 7)) !== 'LTWPROJ') {
    throw new Error('Exported project bundle magic is invalid.');
  }
  const bundleVersion = view.getUint16(8, true);
  if (bundleVersion !== 1 && bundleVersion !== 2) {
    throw new Error('Exported project bundle version is unsupported.');
  }
  const manifestLength = view.getUint32(12, true);
  if (
    manifestLength < 1 ||
    manifestLength > 8 * 1024 * 1024 ||
    20 + manifestLength > bytes.length
  ) {
    throw new Error('Exported project bundle manifest length is invalid.');
  }
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + manifestLength)));
  } catch {
    throw new Error('Exported project bundle manifest is not valid JSON.');
  }
  const project = requirePlainObject(
    requirePlainObject(manifest, 'Exported project bundle manifest').project,
    'Exported project bundle project',
  );
  if (!Array.isArray(project.terrainLayers)) {
    throw new Error('Exported project bundle terrain layers are unavailable.');
  }
  const layers = project.terrainLayers.filter((layer) => layer?.id === sourceLayerId);
  if (layers.length !== 1) {
    throw new Error('Exported source layer is not uniquely present in the live project bundle.');
  }
  const terrain = requirePlainObject(layers[0], 'Exported source terrain');
  const source = requirePlainObject(terrain.source, 'Exported source identity');
  const provenance = requirePlainObject(terrain.provenance, 'Exported source provenance');
  if (provenance.classification !== 'Imported') {
    throw new Error('Exported interpolation source is not classified as Imported.');
  }
  const width = requirePositiveInteger(terrain.width, 'Exported source width');
  const height = requirePositiveInteger(terrain.height, 'Exported source height');
  const cellCount = width * height;
  if (!Number.isSafeInteger(cellCount) || cellCount > 8_000_000) {
    throw new Error('Exported source cell count exceeds the bounded evidence limit.');
  }
  if (!Array.isArray(manifest.blocks)) {
    throw new Error('Exported project bundle block descriptors are unavailable.');
  }
  const elevationBlock = exactBlock(
    manifest.blocks,
    terrain.elevationBlockId,
    sourceLayerId,
    'elevations',
    'float64-le',
    cellCount * 8,
  );
  const maskBlock = exactBlock(
    manifest.blocks,
    terrain.maskBlockId,
    sourceLayerId,
    'no-data-mask',
    'uint8',
    cellCount,
  );
  const binaryStart = 20 + manifestLength;
  const maskBytes = readByteBlock(bytes, binaryStart, maskBlock);
  const noDataMask = Array.from(maskBytes, (value) => {
    if (value !== 0 && value !== 1) {
      throw new Error('Exported source no-data mask contains a non-boolean byte.');
    }
    return value === 1;
  });
  const elevations = readFloat64Block(bytes, binaryStart, elevationBlock, cellCount, noDataMask);
  const fingerprint = requireFingerprint(source.fingerprint, 'Exported source fingerprint');
  return createHash('sha256')
    .update(
      canonicalSerialize({
        id: sourceLayerId,
        fingerprint,
        elevations,
        noDataMask,
      }),
      'utf8',
    )
    .digest('hex');
}

function requirePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return value;
}

function exactBlock(blocks, id, terrainLayerId, kind, encoding, expectedByteLength) {
  const matches = blocks.filter((block) => block?.id === id);
  if (matches.length !== 1) throw new Error(`Exported ${kind} block is not unique.`);
  const block = requirePlainObject(matches[0], `Exported ${kind} block`);
  if (
    block.terrainLayerId !== terrainLayerId ||
    block.kind !== kind ||
    block.encoding !== encoding ||
    block.byteLength !== expectedByteLength ||
    !Number.isSafeInteger(block.offset) ||
    block.offset < 0
  ) {
    throw new Error(`Exported ${kind} block descriptor is inconsistent.`);
  }
  return block;
}

function readByteBlock(bytes, binaryStart, block) {
  const start = binaryStart + block.offset;
  const end = start + block.byteLength;
  if (!Number.isSafeInteger(start) || end > bytes.length) {
    throw new Error(`Exported ${block.kind} block exceeds the bundle bounds.`);
  }
  return bytes.subarray(start, end);
}

function readFloat64Block(bytes, binaryStart, block, cellCount, noDataMask) {
  const blockBytes = readByteBlock(bytes, binaryStart, block);
  const view = new DataView(blockBytes.buffer, blockBytes.byteOffset, blockBytes.byteLength);
  const values = new Array(cellCount);
  for (let index = 0; index < cellCount; index += 1) {
    const value = view.getFloat64(index * 8, true);
    if (noDataMask[index]) {
      if (!Number.isNaN(value)) {
        throw new Error('Exported source masked elevation is not the canonical no-data NaN.');
      }
      // CDP return-by-value represents the same nested no-data NaN as JSON null.
      // Normalize only after proving the mask/value contract so live and IndexedDB
      // semantic digests remain comparable without losing fabricated-value detection.
      values[index] = null;
    } else if (!Number.isFinite(value)) {
      throw new Error('Exported source elevations contain a non-finite value.');
    } else {
      values[index] = value;
    }
  }
  return values;
}
import { createHash } from 'node:crypto';
import { canonicalSerialize } from './usgs-smoke-evidence.mjs';
