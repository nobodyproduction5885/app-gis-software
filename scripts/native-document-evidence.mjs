import { createHash } from 'node:crypto';

export const NATIVE_DOCUMENT_SCENARIO_STAGES = Object.freeze([
  'zero-pre-existing-processes',
  'isolated-owned-roots',
  'new-project',
  'canonical-v2-schema-6-save-as',
  'production-directory-durability',
  'projected-terrain-import',
  'parcel-create-edit',
  'representative-records',
  'two-distinct-embedded-attachments',
  'duplicate-content-attachment',
  'attachment-deduplication',
  'autosave-canonical-transition',
  'complete-close',
  'fresh-relaunch-open',
  'complete-document-round-trip',
  'corrupt-open-preserves-active',
  'future-open-preserves-active',
  'post-failed-open-canonical-save',
  'attachment-export-sha256',
  'same-byte-rewrite-no-conflict',
  'real-conflict-blocking',
  'same-canonical-save-as-rejected',
  'conflict-save-as-preservation',
  'reload-external',
  'newer-dirty-recovery',
  'controlled-crash',
  'fresh-crash-relaunch',
  'startup-recovery-restore',
  'recovered-canonical-save',
  'recovery-cleanup',
  'legacy-v1-schema-4',
  'zero-unexpected-network',
  'zero-residual-processes',
  'owned-cleanup',
  'protected-scope-unchanged',
]);

const SHA256 = /^[0-9a-f]{64}$/u;
const FORBIDDEN_ARTIFACT =
  /(?:\.ltw-(?:staging|rollback)|\.recovery(?:\.json)?|conflict|\(\d+\))/iu;
const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|file:\/\/|\\\\|\/(?:home|Users|tmp)\/)/u;

export function validateNativeDocumentEvidence(value, expected) {
  requireObject(value, 'Native-document evidence');
  requireObject(expected, 'Native-document evidence expectation');
  if (value.schemaVersion !== 1) throw new Error('Native-document evidence schema is unsupported.');
  if (value.bundleFormatVersion !== 2 || value.projectSchemaVersion !== 6) {
    throw new Error('Native-document evidence project or bundle version is invalid.');
  }
  for (const field of ['sourceSha', 'version', 'releaseMode', 'runId', 'runStartedAt']) {
    if (value[field] !== expected[field]) {
      throw new Error(`Native-document evidence ${field} is stale or mismatched.`);
    }
  }
  if (!['windows', 'all'].includes(value.releaseMode)) {
    throw new Error('Native-document evidence cannot claim a standalone or portable run.');
  }
  if (value.status !== 'passed') throw new Error('Native-document acceptance did not pass.');
  assertTimestamp(value.runStartedAt, 'run start');
  assertTimestamp(value.completedAt, 'completion');
  if (Date.parse(value.completedAt) < Date.parse(value.runStartedAt)) {
    throw new Error('Native-document evidence completion predates its release run.');
  }
  if (
    !Array.isArray(value.stages) ||
    value.stages.length !== NATIVE_DOCUMENT_SCENARIO_STAGES.length
  ) {
    throw new Error('Native-document evidence does not contain the complete stage set.');
  }
  const actualStages = value.stages.map((stage) => {
    requireObject(stage, 'Native-document stage');
    if (stage.status !== 'passed')
      throw new Error(`Native-document stage did not pass: ${stage.id}.`);
    return stage.id;
  });
  if (JSON.stringify(actualStages) !== JSON.stringify(NATIVE_DOCUMENT_SCENARIO_STAGES)) {
    throw new Error('Native-document evidence stages are missing, repeated, or out of order.');
  }
  for (const field of ['canonicalIdentity', 'saveAsIdentity', 'attachmentExportIdentity']) {
    assertRelativeIdentity(value[field], field);
  }
  if (value.attachmentMetadataCount !== 3 || value.attachmentContentCount !== 2) {
    throw new Error('Native-document attachment deduplication counts are invalid.');
  }
  if (value.deduplicated !== true) throw new Error('Native-document deduplication did not pass.');
  for (const field of [
    'canonicalSha256',
    'saveAsSha256',
    'attachmentExportSha256',
    'externalCanonicalSha256',
  ]) {
    if (!SHA256.test(value[field])) throw new Error(`Native-document ${field} is invalid.`);
  }
  for (const field of [
    'autosavePassed',
    'sameByteRewriteIgnored',
    'realConflictBlocked',
    'conflictSaveAsPassed',
    'externalCanonicalPreserved',
    'atomicCandidateAdoptionPassed',
    'corruptOpenPreservedActive',
    'futureOpenPreservedActive',
    'postFailedOpenCanonicalSavePassed',
    'sameCanonicalSaveAsRejected',
    'rejectedOperationArtifactsAbsent',
    'restartRecentPassed',
    'crashRecoveryPassed',
    'legacyCompatibilityPassed',
    'recoveryCleaned',
    'protectedScopeUnchanged',
  ]) {
    if (value[field] !== true) throw new Error(`Native-document ${field} did not pass.`);
  }
  if (value.durabilityMechanism !== 'windows-directory-handle-filehandle-sync') {
    throw new Error('Native-document production durability mechanism is missing or stale.');
  }
  if (value.durabilityAttempted !== true || value.durabilityCompleted !== true) {
    throw new Error('Native-document production directory durability did not complete.');
  }
  if (value.rollbackDurabilityAttempted !== false) {
    throw new Error(
      'Native-document successful run reported an unexpected rollback durability step.',
    );
  }
  if (value.unexpectedNetworkRequests !== 0) {
    throw new Error('Native-document acceptance observed unexpected network requests.');
  }
  requireObject(value.processCensus, 'Native-document process census');
  if (value.processCensus.before !== 0 || value.processCensus.after !== 0) {
    throw new Error('Native-document process census is nonzero.');
  }
  requireObject(value.cleanup, 'Native-document cleanup');
  for (const field of ['temporary', 'recovery', 'rollback']) {
    if (value.cleanup[field] !== true) throw new Error(`Native-document ${field} cleanup failed.`);
  }
  if (!Array.isArray(value.finalFileInventory) || value.finalFileInventory.length !== 3) {
    throw new Error('Native-document final file inventory is incomplete or unexpected.');
  }
  for (const artifact of value.finalFileInventory) {
    assertRelativeIdentity(artifact, 'final file inventory item');
    if (FORBIDDEN_ARTIFACT.test(artifact)) {
      throw new Error(
        'Native-document final inventory contains a transient or duplicate artifact.',
      );
    }
  }
  const expectedInventory = [
    value.canonicalIdentity,
    value.saveAsIdentity,
    value.attachmentExportIdentity,
  ].sort();
  if (JSON.stringify([...value.finalFileInventory].sort()) !== JSON.stringify(expectedInventory)) {
    throw new Error('Native-document final file inventory does not match the intended artifacts.');
  }
  if (value.canonicalSha256 !== value.externalCanonicalSha256) {
    throw new Error('Native-document evidence does not prove external canonical preservation.');
  }
  const serialized = JSON.stringify(value);
  if (ABSOLUTE_PATH.test(serialized)) {
    throw new Error('Native-document evidence contains a private absolute path.');
  }
  return Object.freeze({
    status: 'passed',
    sourceSha: value.sourceSha,
    runId: value.runId,
    completedAt: value.completedAt,
    stagesPassed: value.stages.length,
    attachmentMetadataCount: value.attachmentMetadataCount,
    attachmentContentCount: value.attachmentContentCount,
    unexpectedNetworkRequests: value.unexpectedNetworkRequests,
    sha256: createHash('sha256')
      .update(`${JSON.stringify(value, null, 2)}\n`)
      .digest('hex'),
  });
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} is malformed.`);
  }
}

function assertTimestamp(value, label) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Native-document ${label} is invalid.`);
  }
}

function assertRelativeIdentity(value, label) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.includes('..') ||
    value.includes('\\') ||
    value.startsWith('/') ||
    /^[A-Za-z]:/u.test(value)
  ) {
    throw new Error(`Native-document ${label} must be a safe relative identity.`);
  }
}
