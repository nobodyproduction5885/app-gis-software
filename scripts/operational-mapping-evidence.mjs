const SHA256 = /^[0-9a-f]{64}$/u;
const SAFE_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}$/u;

export const OPERATIONAL_PACKAGE_STAGES = Object.freeze([
  'preflight-protected-scope',
  'canonical-schema-6-native-document',
  'projected-terrain-and-parcel',
  'reviewed-wgs84-reprojection',
  'imported-mixed-geometries',
  'point-edit-save',
  'line-edit-snapping-undo-redo',
  'edit-cancel-no-mutation',
  'orthographic-perspective-rendering',
  'picking-filter-style-visibility-order-budgets',
  'measurements-and-terrain-profile',
  'records-and-embedded-attachment-linkage',
  'autosave-close-fresh-reopen-equivalence',
  'deterministic-native-geojson-export',
  'provenance-report-integration',
  'project-bundle-local-database-transfer',
  'hostile-future-crs-stale-cancel-no-mutation',
  'zero-unexpected-network',
  'zero-residual-processes-and-owned-cleanup',
  'protected-profile-install-shortcut-uninstall-unchanged',
]);

export function validateOperationalPerformanceEvidence(value, expected) {
  requireObject(value, 'Operational performance evidence');
  requireExpectedIdentity(value, expected, ['sourceSha', 'runId', 'runStartedAt']);
  if (value.schemaVersion !== 2)
    throw new Error('Operational performance evidence schema is invalid.');
  requireTimestamp(value.generatedAt, 'operational performance generation');
  if (Date.parse(value.generatedAt) < Date.parse(value.runStartedAt)) {
    throw new Error('Operational performance evidence predates its release run.');
  }
  const policy = requireObject(value.policy, 'Operational performance policy');
  const requiredPolicy = {
    maximumProjectFeatures: 10_000,
    maximumProjectGeometryCoordinates: 100_000,
    maximumRetainedSourceGeometryCoordinates: 75_000,
    maximumTotalStoredCoordinates: 150_000,
    maximumDecodedOperationalAllocationBytes: 128 * 1024 * 1024,
    maximumRenderedVertices: 60_000,
    maximumPickingEntries: 60_000,
    maximumSnapTargets: 4_096,
    maximumEditHistoryEntries: 100,
    maximumMeasuredMilliseconds: 120_000,
  };
  for (const [field, expectedValue] of Object.entries(requiredPolicy)) {
    if (policy[field] !== expectedValue) {
      throw new Error(`Operational performance policy has invalid ${field}.`);
    }
  }
  const metrics = requireObject(value.metrics, 'Operational performance metrics');
  const exact = {
    importedFeatures: 37,
    importProjectCoordinates: 74_000,
    importSourceCoordinates: 74_000,
    importTotalStoredCoordinates: 148_000,
    projectLayers: 3,
    projectFeatures: 7_500,
    projectCoordinates: 95_000,
    filteredFeatures: 1_250,
    renderedVertices: 60_000,
    renderedSegments: 28_750,
    renderedMarkers: 2_500,
    renderedLabels: 0,
    pickingEntries: 31_250,
    snapTargets: 4_096,
    editHistoryEntries: 100,
    reportFeatures: 500,
  };
  for (const [field, expectedValue] of Object.entries(exact)) {
    if (metrics[field] !== expectedValue) {
      throw new Error(`Operational performance evidence has invalid ${field}.`);
    }
  }
  for (const field of [
    'bundleBytes',
    'importTransferredBytes',
    'importEstimatedPeakAllocationBytes',
    'importMilliseconds',
    'projectBuildMilliseconds',
    'filterOrderMilliseconds',
    'bundleRoundTripMilliseconds',
    'repositoryRoundTripMilliseconds',
    'overlayMilliseconds',
    'snappingMilliseconds',
    'editHistoryMilliseconds',
    'reportMilliseconds',
    'disposeMilliseconds',
    'rssDeltaMiB',
    'peakRssDeltaMiB',
  ]) {
    if (typeof metrics[field] !== 'number' || !Number.isFinite(metrics[field])) {
      throw new Error(`Operational performance evidence has invalid ${field}.`);
    }
  }
  if (metrics.bundleBytes <= 0 || metrics.bundleBytes > 512 * 1024 * 1024) {
    throw new Error('Operational performance bundle evidence is outside its bounded container.');
  }
  if (
    metrics.importTransferredBytes <= 0 ||
    metrics.importTransferredBytes > 16 * 1024 * 1024 ||
    metrics.importEstimatedPeakAllocationBytes <= 0 ||
    metrics.importEstimatedPeakAllocationBytes > policy.maximumDecodedOperationalAllocationBytes ||
    metrics.peakRssDeltaMiB < 0
  ) {
    throw new Error('Operational near-budget memory or transfer evidence is invalid.');
  }
  const measuredMilliseconds = [
    'importMilliseconds',
    'projectBuildMilliseconds',
    'filterOrderMilliseconds',
    'bundleRoundTripMilliseconds',
    'repositoryRoundTripMilliseconds',
    'overlayMilliseconds',
    'snappingMilliseconds',
    'editHistoryMilliseconds',
    'reportMilliseconds',
    'disposeMilliseconds',
  ].reduce((sum, field) => sum + metrics[field], 0);
  if (measuredMilliseconds >= policy.maximumMeasuredMilliseconds) {
    throw new Error('Operational performance evidence exceeded its measured time ceiling.');
  }
  const packagedWorker =
    expected.releaseMode === 'windows' || expected.releaseMode === 'all'
      ? validatePackagedWorkerEvidence(value.packagedWorker, policy)
      : null;
  return Object.freeze({
    sourceSha: value.sourceSha,
    generatedAt: value.generatedAt,
    projectFeatures: metrics.projectFeatures,
    projectCoordinates: metrics.projectCoordinates,
    bundleBytes: metrics.bundleBytes,
    measuredMilliseconds,
    rssDeltaMiB: metrics.rssDeltaMiB,
    peakRssDeltaMiB: metrics.peakRssDeltaMiB,
    packagedWorker,
  });
}

export function validateOperationalPackageEvidence(value, expected) {
  requireObject(value, 'Operational package evidence');
  requireExpectedIdentity(value, expected, [
    'sourceSha',
    'version',
    'releaseMode',
    'runId',
    'runStartedAt',
  ]);
  if (value.schemaVersion !== 1 || value.status !== 'passed') {
    throw new Error('Operational package evidence status or schema is invalid.');
  }
  if (!['windows', 'all'].includes(value.releaseMode)) {
    throw new Error('Operational package evidence is not bound to a Windows release run.');
  }
  requireTimestamp(value.completedAt, 'operational package completion');
  if (Date.parse(value.completedAt) < Date.parse(value.runStartedAt)) {
    throw new Error('Operational package evidence completion predates its release run.');
  }
  if (!Array.isArray(value.stages) || value.stages.length !== OPERATIONAL_PACKAGE_STAGES.length) {
    throw new Error('Operational package evidence does not contain exactly twenty stages.');
  }
  const stages = value.stages.map((stage) => {
    requireObject(stage, 'Operational package stage');
    if (stage.status !== 'passed')
      throw new Error(`Operational package stage failed: ${stage.id}.`);
    requireObject(stage.details, `Operational package stage ${stage.id} details`);
    return stage.id;
  });
  if (JSON.stringify(stages) !== JSON.stringify(OPERATIONAL_PACKAGE_STAGES)) {
    throw new Error('Operational package stages are missing, repeated, or out of order.');
  }
  const project = requireObject(value.project, 'Operational package project');
  if (
    project.schemaVersion !== 6 ||
    project.importedFeatureCount !== 3 ||
    project.finalLayerCount < 3 ||
    project.finalFeatureCount < 6 ||
    !SHA256.test(project.operationalStateSha256)
  ) {
    throw new Error('Operational package project evidence is incomplete.');
  }
  const nativeDocument = requireObject(value.nativeDocument, 'Operational native document');
  assertIdentity(nativeDocument.identity, 'native document');
  for (const field of ['initialSha256', 'exactReopenSha256', 'finalSha256']) {
    if (!SHA256.test(nativeDocument[field])) {
      throw new Error(`Operational native document ${field} is invalid.`);
    }
  }
  const artifacts = requireObject(value.artifacts, 'Operational package artifacts');
  for (const field of ['geoJsonIdentity', 'reportIdentity', 'bundleIdentity']) {
    assertIdentity(artifacts[field], field);
  }
  for (const field of ['geoJsonSha256', 'reportSha256', 'bundleSha256']) {
    if (!SHA256.test(artifacts[field]))
      throw new Error(`Operational artifact ${field} is invalid.`);
  }
  const exportStage = value.stages.find(
    (stage) => stage.id === 'deterministic-native-geojson-export',
  ).details;
  if (
    exportStage.browserSha256 !== exportStage.nativeSha256 ||
    exportStage.nativeSha256 !== artifacts.geoJsonSha256 ||
    exportStage.byteIdentical !== true ||
    exportStage.targetCrs !== 'EPSG:4326' ||
    exportStage.schemaVersion !== 2 ||
    exportStage.losslessStructuredTags !== true ||
    exportStage.truthfulGeneratedTimestamp !== true
  ) {
    throw new Error('Operational browser/native deterministic export evidence is invalid.');
  }
  requireTimestamp(exportStage.generatedAt, 'operational GeoJSON generation');
  requireTimestamp(exportStage.sourceProjectUpdatedAt, 'operational source-project revision');
  if (Date.parse(exportStage.generatedAt) < Date.parse(exportStage.sourceProjectUpdatedAt)) {
    throw new Error('Operational GeoJSON generation predates its source project revision.');
  }
  const reviewStage = value.stages.find(
    (stage) => stage.id === 'reviewed-wgs84-reprojection',
  ).details;
  if (
    reviewStage.importedLineageRederived !== true ||
    reviewStage.non4326GeographicRefusedAsProjected !== true
  ) {
    throw new Error('Operational lineage or CRS-truth package evidence is incomplete.');
  }
  validatePackagedWorkerEvidence(reviewStage.worker, {
    maximumProjectGeometryCoordinates: 100_000,
    maximumRetainedSourceGeometryCoordinates: 75_000,
    maximumTotalStoredCoordinates: 150_000,
    maximumDecodedOperationalAllocationBytes: 128 * 1024 * 1024,
  });
  const pointEditStage = value.stages.find((stage) => stage.id === 'point-edit-save').details;
  if (
    pointEditStage.keyboardVisibleFocus !== true ||
    pointEditStage.keyboardFineAndCoarseMovement !== true ||
    pointEditStage.keyboardEnterActivation !== true ||
    pointEditStage.screenReaderStatus !== true ||
    pointEditStage.persistedOnlyOnSave !== true
  ) {
    throw new Error('Operational keyboard package evidence is incomplete.');
  }
  const cancelStage = value.stages.find((stage) => stage.id === 'edit-cancel-no-mutation').details;
  if (cancelStage.keyboardEscape !== true || cancelStage.before !== cancelStage.after) {
    throw new Error('Operational keyboard cancellation package evidence is incomplete.');
  }
  const styleStage = value.stages.find(
    (stage) => stage.id === 'picking-filter-style-visibility-order-budgets',
  ).details;
  const styleBounds = requireObject(styleStage.exactStyleBounds, 'Operational style bounds');
  if (
    JSON.stringify(styleBounds.lineWidth) !== JSON.stringify([1, 8]) ||
    JSON.stringify(styleBounds.pointSize) !== JSON.stringify([4, 24]) ||
    JSON.stringify(styleBounds.fillOpacity) !== JSON.stringify([0, 0.6]) ||
    styleBounds.minimumApplied !== true ||
    styleBounds.maximumApplied !== true
  ) {
    throw new Error('Operational style-boundary package evidence is invalid.');
  }
  const transferStage = value.stages.find(
    (stage) => stage.id === 'project-bundle-local-database-transfer',
  ).details;
  if (transferStage.exactEquivalent !== true || transferStage.storeSyncClaimed !== false) {
    throw new Error('Operational local-database transfer evidence overclaims synchronization.');
  }
  if (
    value.unexpectedNetworkRequests !== 0 ||
    value.residualProcessCount !== 0 ||
    value.cleanup?.runOwnedRootsRemoved !== true ||
    value.protectedScopeUnchanged !== true
  ) {
    throw new Error('Operational package network, process, cleanup, or protected scope failed.');
  }
  if (/[A-Za-z]:[\\/]|file:\/\/|\\\\/u.test(JSON.stringify(value))) {
    throw new Error('Operational package evidence contains a private absolute path.');
  }
  return Object.freeze({
    sourceSha: value.sourceSha,
    completedAt: value.completedAt,
    stagesPassed: value.stages.length,
    finalLayerCount: project.finalLayerCount,
    finalFeatureCount: project.finalFeatureCount,
    geoJsonSha256: artifacts.geoJsonSha256,
    reportSha256: artifacts.reportSha256,
    bundleSha256: artifacts.bundleSha256,
  });
}

function validatePackagedWorkerEvidence(value, policy) {
  const worker = requireObject(value, 'Operational packaged worker evidence');
  for (const field of [
    'workerDurationMs',
    'rendererHeartbeatCount',
    'rendererHeartbeatMaximumLatencyMs',
    'afterStartCancellationLatencyMs',
    'transferredBytes',
    'estimatedWorkerPeakAllocationBytes',
    'rendererHeapBaselineBytes',
    'rendererPeakHeapBytes',
    'projectCoordinateCount',
    'sourceCoordinateCount',
    'totalStoredCoordinateCount',
  ]) {
    if (typeof worker[field] !== 'number' || !Number.isFinite(worker[field])) {
      throw new Error(`Operational packaged worker evidence has invalid ${field}.`);
    }
  }
  if (
    worker.workerDurationMs <= 0 ||
    worker.rendererHeartbeatCount < 1 ||
    worker.rendererHeartbeatMaximumLatencyMs < 0 ||
    worker.rendererHeartbeatMaximumLatencyMs > 500 ||
    worker.afterStartCancellationLatencyMs < 0 ||
    worker.afterStartCancellationLatencyMs > 1_000 ||
    worker.transferredBytes <= 0 ||
    worker.transferredBytes > 16 * 1024 * 1024 ||
    worker.estimatedWorkerPeakAllocationBytes <= 0 ||
    worker.estimatedWorkerPeakAllocationBytes > policy.maximumDecodedOperationalAllocationBytes ||
    worker.rendererHeapBaselineBytes <= 0 ||
    worker.rendererPeakHeapBytes < worker.rendererHeapBaselineBytes ||
    worker.projectCoordinateCount !== 74_000 ||
    worker.sourceCoordinateCount !== 74_000 ||
    worker.totalStoredCoordinateCount !== 148_000 ||
    worker.projectCoordinateCount > policy.maximumProjectGeometryCoordinates ||
    worker.sourceCoordinateCount > policy.maximumRetainedSourceGeometryCoordinates ||
    worker.totalStoredCoordinateCount > policy.maximumTotalStoredCoordinates ||
    worker.reviewDisplayedAfterCancellation !== false ||
    worker.projectMutationAfterCancellation !== false
  ) {
    throw new Error('Operational packaged worker responsiveness or budget evidence is invalid.');
  }
  return Object.freeze({
    workerDurationMs: worker.workerDurationMs,
    rendererHeartbeatMaximumLatencyMs: worker.rendererHeartbeatMaximumLatencyMs,
    afterStartCancellationLatencyMs: worker.afterStartCancellationLatencyMs,
    transferredBytes: worker.transferredBytes,
    estimatedWorkerPeakAllocationBytes: worker.estimatedWorkerPeakAllocationBytes,
    rendererPeakHeapBytes: worker.rendererPeakHeapBytes,
  });
}

function requireExpectedIdentity(value, expected, fields) {
  requireObject(expected, 'Operational evidence expectation');
  for (const field of fields) {
    if (value[field] !== expected[field]) {
      throw new Error(`Operational evidence ${field} is stale or mismatched.`);
    }
  }
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value;
}

function requireTimestamp(value, label) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} timestamp is invalid.`);
  }
}

function assertIdentity(value, label) {
  if (
    typeof value !== 'string' ||
    !SAFE_IDENTITY.test(value) ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\')
  ) {
    throw new Error(`Operational ${label} identity is unsafe.`);
  }
}
