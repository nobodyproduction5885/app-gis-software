const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const PORTABLE_PATH_PATTERN = /^<run-output>\/native-pdf-dialog-cycle-\d{2}\.pdf$/;
const ABSOLUTE_PRIVATE_PATH_PATTERN = /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+/;

export const NATIVE_PDF_DIALOG_CYCLES = 7;

export function buildNativePdfRunIdentity(environment, { now, randomId }) {
  const releaseMode = environment.LAND_TERRAIN_RELEASE_MODE;
  const runId = environment.LAND_TERRAIN_RELEASE_RUN_ID;
  const runStartedAt = environment.LAND_TERRAIN_RELEASE_STARTED_AT;
  const supplied = [releaseMode, runId, runStartedAt].filter(Boolean).length;
  if (supplied !== 0 && supplied !== 3) {
    throw new Error('Native PDF release identity must be supplied as one complete set.');
  }
  if (supplied === 0) {
    return Object.freeze({
      releaseMode: 'standalone',
      runId: `standalone-${randomId()}`,
      runStartedAt: now(),
    });
  }
  if (!['windows', 'all'].includes(releaseMode)) {
    throw new Error('Native PDF release evidence is valid only for Windows or all mode.');
  }
  if (!isTimestamp(runStartedAt)) {
    throw new Error('Native PDF release start timestamp is invalid.');
  }
  return Object.freeze({ releaseMode, runId, runStartedAt });
}

export function validateNativePdfArtifact(bytes) {
  if (!Buffer.isBuffer(bytes)) throw new Error('Native PDF artifact must be a byte buffer.');
  if (bytes.length === 0 || bytes.length > 64 * 1024 * 1024) {
    throw new Error('Native PDF artifact size is outside the accepted range.');
  }
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('Native PDF artifact is missing its signature.');
  }
  const tail = bytes
    .subarray(Math.max(0, bytes.length - 1024))
    .toString('latin1')
    .trimEnd();
  if (!tail.endsWith('%%EOF')) {
    throw new Error('Native PDF artifact is missing its EOF marker.');
  }
  return Object.freeze({ headerValid: true, trailerValid: true });
}

export function assertNativePdfDirectoryTransition({ before, after, expectedFilename }) {
  if (!(before instanceof Map) || !(after instanceof Map)) {
    throw new Error('Native PDF directory transition requires exact file manifests.');
  }
  if (before.has(expectedFilename)) {
    throw new Error('Native PDF destination already existed before the cycle.');
  }
  const added = [...after.keys()].filter((name) => !before.has(name));
  const removed = [...before.keys()].filter((name) => !after.has(name));
  const changed = [...before.keys()].filter(
    (name) =>
      after.has(name) && JSON.stringify(before.get(name)) !== JSON.stringify(after.get(name)),
  );
  if (
    added.length !== 1 ||
    added[0] !== expectedFilename ||
    removed.length !== 0 ||
    changed.length !== 0
  ) {
    throw new Error(
      'Native PDF cycle produced a stale, duplicate, changed, or unexpected artifact.',
    );
  }
  return Object.freeze({
    destinationAbsent: true,
    newArtifactCount: 1,
    unexpectedArtifactCount: 0,
    preexistingArtifactsUnchanged: true,
  });
}

export function validateNativePdfDialogEvidence(value, expected) {
  if (!isRecord(value)) throw new Error('Native PDF dialog evidence is malformed.');
  rejectAbsolutePrivatePaths(value);
  for (const field of ['sourceSha', 'version', 'releaseMode', 'runId', 'runStartedAt']) {
    if (value[field] !== expected[field]) {
      throw new Error(`Native PDF dialog evidence ${field} does not match the release run.`);
    }
  }
  if (!SHA_PATTERN.test(value.sourceSha)) {
    throw new Error('Native PDF dialog evidence source SHA is invalid.');
  }
  if (
    value.schemaVersion !== 1 ||
    value.status !== 'passed' ||
    value.cyclesExpected !== NATIVE_PDF_DIALOG_CYCLES ||
    value.cyclesCompleted !== NATIVE_PDF_DIALOG_CYCLES ||
    !Array.isArray(value.cycles) ||
    value.cycles.length !== NATIVE_PDF_DIALOG_CYCLES
  ) {
    throw new Error('Native PDF dialog evidence does not contain seven passing cycles.');
  }
  const startedAt = Date.parse(value.runStartedAt);
  const completedAt = Date.parse(value.completedAt);
  if (!Number.isFinite(startedAt) || !Number.isFinite(completedAt) || completedAt < startedAt) {
    throw new Error('Native PDF dialog evidence timestamps are invalid.');
  }
  value.cycles.forEach((cycle, index) => validateCycle(cycle, index + 1));
  if (value.finalResidualProcessCount !== 0) {
    throw new Error('Native PDF dialog evidence reports residual packaged processes.');
  }
  if (
    !isRecord(value.protectedScope) ||
    value.protectedScope.unchanged !== true ||
    JSON.stringify(value.protectedScope.before) !== JSON.stringify(value.protectedScope.after)
  ) {
    throw new Error('Native PDF dialog evidence reports a protected-scope change.');
  }
  if (
    !isRecord(value.cleanup) ||
    value.cleanup.status !== 'passed' ||
    value.cleanup.applicationClosed !== true ||
    !isRecord(value.cleanup.application) ||
    value.cleanup.application.pageCloseRequested !== true ||
    value.cleanup.application.transportClosed !== true ||
    value.cleanup.application.gracefulClose !== true ||
    value.cleanup.application.scopedTerminationUsed !== false ||
    value.cleanup.application.scopedTerminationSucceeded !== false ||
    value.cleanup.profileRemoved !== true ||
    value.cleanup.outputRemoved !== true
  ) {
    throw new Error('Native PDF dialog evidence reports incomplete cleanup.');
  }
  return Object.freeze({ ...value, cycles: Object.freeze([...value.cycles]) });
}

function validateCycle(cycle, ordinal) {
  if (
    !isRecord(cycle) ||
    cycle.ordinal !== ordinal ||
    cycle.outcome !== 'passed' ||
    cycle.diagnosticStage !== 'success' ||
    !Number.isSafeInteger(cycle.elapsedMs) ||
    cycle.elapsedMs < 0
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} is incomplete or failed.`);
  }
  const artifact = cycle.artifact;
  if (
    !isRecord(artifact) ||
    !PORTABLE_PATH_PATTERN.test(artifact.identity) ||
    !Number.isSafeInteger(artifact.bytes) ||
    artifact.bytes <= 0 ||
    !SHA256_PATTERN.test(artifact.sha256) ||
    artifact.headerValid !== true ||
    artifact.trailerValid !== true
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} artifact evidence is invalid.`);
  }
  const stale = cycle.staleDuplicateProtection;
  if (
    !isRecord(stale) ||
    stale.destinationAbsent !== true ||
    stale.newArtifactCount !== 1 ||
    stale.unexpectedArtifactCount !== 0 ||
    stale.preexistingArtifactsUnchanged !== true
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} stale-artifact protection failed.`);
  }
  const dialog = cycle.dialog;
  const valuePatternRoute =
    dialog?.filenameEntryMechanism === 'uia-value-pattern' &&
    dialog?.valuePatternProbeResult === 'supported' &&
    Number.isSafeInteger(dialog?.valuePatternProbeAttempts) &&
    dialog.valuePatternProbeAttempts >= 1 &&
    dialog.valuePatternProbeAttempts <= 20;
  const ownedHwndRoute =
    dialog?.filenameEntryMechanism === 'wm-settext-owned-hwnd' &&
    dialog?.valuePatternProbeResult === 'unsupported' &&
    dialog?.valuePatternProbeAttempts === 20;
  if (
    !isRecord(dialog) ||
    dialog.matchCount !== 1 ||
    dialog.filenameControlMatchCount !== 1 ||
    dialog.saveControlMatchCount !== 1 ||
    dialog.saveInvocationMechanism !== 'sendmessage-timeout-owned-dialog-wm-command' ||
    (!valuePatternRoute && !ownedHwndRoute) ||
    dialog.filenameEntrySubstage !== 0 ||
    dialog.closed !== true ||
    dialog.remainingMatchCount !== 0 ||
    typeof dialog.redactedExpectedFilename !== 'string' ||
    !/^<isolated-output>\/[A-Za-z0-9._-]+\.pdf$/i.test(dialog.redactedExpectedFilename)
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} owned-dialog evidence is invalid.`);
  }
  if (
    !isRecord(cycle.network) ||
    cycle.network.status !== 'passed' ||
    cycle.network.unexpectedRequestCount !== 0
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} network evidence failed.`);
  }
  if (
    !Number.isSafeInteger(cycle.trackedExecutableProcessCount) ||
    cycle.trackedExecutableProcessCount < 1
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} lost its tracked packaged process.`);
  }
  validateProcessCensus(cycle.processCensus, cycle.trackedExecutableProcessCount, ordinal);
  if (
    !isRecord(cycle.responsiveness) ||
    cycle.responsiveness.status !== 'passed' ||
    !Number.isSafeInteger(cycle.responsiveness.roundTripMs) ||
    cycle.responsiveness.roundTripMs < 0
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} responsiveness evidence failed.`);
  }
  if (
    !isRecord(cycle.projectState) ||
    cycle.projectState.unchanged !== true ||
    !SHA256_PATTERN.test(cycle.projectState.beforeSha256) ||
    cycle.projectState.beforeSha256 !== cycle.projectState.afterSha256
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} changed project state.`);
  }
}

function validateProcessCensus(census, trackedCount, ordinal) {
  if (
    !isRecord(census) ||
    census.status !== 'passed' ||
    census.maxAttempts !== 5 ||
    census.retryDelayMs !== 250 ||
    !Number.isSafeInteger(census.retryCount) ||
    census.retryCount < 0 ||
    census.retryCount > 4 ||
    !Array.isArray(census.attempts) ||
    census.attempts.length !== census.retryCount + 1 ||
    census.count !== trackedCount
  ) {
    throw new Error(`Native PDF dialog cycle ${ordinal} process census evidence is invalid.`);
  }
  census.attempts.forEach((attempt, index) => {
    const final = index === census.attempts.length - 1;
    if (
      !isRecord(attempt) ||
      attempt.ordinal !== index + 1 ||
      (final
        ? attempt.status !== 'passed' || attempt.count !== trackedCount
        : attempt.status !== 'incomplete-unreadable-path' || Object.hasOwn(attempt, 'count'))
    ) {
      throw new Error(`Native PDF dialog cycle ${ordinal} process census retry is invalid.`);
    }
  });
}

function rejectAbsolutePrivatePaths(value) {
  const stack = [value];
  while (stack.length) {
    const current = stack.pop();
    if (typeof current === 'string' && ABSOLUTE_PRIVATE_PATH_PATTERN.test(current)) {
      throw new Error('Native PDF dialog evidence contains an absolute private path.');
    }
    if (Array.isArray(current)) stack.push(...current);
    else if (isRecord(current)) stack.push(...Object.values(current));
  }
}

function isTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
