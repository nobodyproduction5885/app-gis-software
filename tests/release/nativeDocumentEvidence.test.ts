import { describe, expect, it } from 'vitest';
import {
  NATIVE_DOCUMENT_SCENARIO_STAGES,
  validateNativeDocumentEvidence,
} from '../../scripts/native-document-evidence.mjs';

const expected = {
  sourceSha: 'a'.repeat(40),
  version: '0.7.0-rc.1',
  releaseMode: 'all',
  runId: 'run-1',
  runStartedAt: '2026-08-26T12:00:00.000Z',
};

describe('packaged native-document exact-run evidence', () => {
  it('accepts only the complete exact-run scenario and derives its actual stage count', () => {
    expect(validateNativeDocumentEvidence(validEvidence(), expected)).toMatchObject({
      status: 'passed',
      sourceSha: expected.sourceSha,
      runId: expected.runId,
      stagesPassed: NATIVE_DOCUMENT_SCENARIO_STAGES.length,
      attachmentMetadataCount: 3,
      attachmentContentCount: 2,
      unexpectedNetworkRequests: 0,
    });
  });

  it.each([
    ['stale source SHA', (value: Record<string, unknown>) => (value.sourceSha = 'b'.repeat(40))],
    ['standalone mode', (value: Record<string, unknown>) => (value.releaseMode = 'standalone')],
    ['stale bundle version', (value: Record<string, unknown>) => (value.bundleFormatVersion = 1)],
    ['missing stage', (value: Record<string, unknown>) => (value.stages = value.stages.slice(1))],
    ['network request', (value: Record<string, unknown>) => (value.unexpectedNetworkRequests = 1)],
    [
      'nonzero final process census',
      (value: Record<string, unknown>) => (value.processCensus.after = 1),
    ],
    ['failed cleanup', (value: Record<string, unknown>) => (value.cleanup.rollback = false)],
    [
      'mismatched final inventory',
      (value: Record<string, unknown>) => (value.finalFileInventory[0] = 'output/other.ltwproj'),
    ],
    [
      'unpreserved external canonical',
      (value: Record<string, unknown>) => (value.externalCanonicalSha256 = '5'.repeat(64)),
    ],
    [
      'missing candidate adoption result',
      (value: Record<string, unknown>) => (value.atomicCandidateAdoptionPassed = false),
    ],
    [
      'same-canonical Save As accepted',
      (value: Record<string, unknown>) => (value.sameCanonicalSaveAsRejected = false),
    ],
    [
      'missing production durability',
      (value: Record<string, unknown>) => (value.durabilityCompleted = false),
    ],
    [
      'stale durability mechanism',
      (value: Record<string, unknown>) => (value.durabilityMechanism = 'injected-test-callback'),
    ],
    [
      'private path',
      (value: Record<string, unknown>) =>
        (value.canonicalIdentity = String.raw`C:\private\candidate.ltwproj`),
    ],
    [
      'transient artifact',
      (value: Record<string, unknown>) =>
        value.finalFileInventory.push('.candidate.transfer.ltw-rollback'),
    ],
  ])('rejects %s evidence', (_label, mutate) => {
    const value = validEvidence();
    mutate(value);
    expect(() => validateNativeDocumentEvidence(value, expected)).toThrow();
  });
});

function validEvidence(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    bundleFormatVersion: 2,
    projectSchemaVersion: 6,
    ...expected,
    completedAt: '2026-08-26T12:30:00.000Z',
    status: 'passed',
    stages: NATIVE_DOCUMENT_SCENARIO_STAGES.map((id) => ({ id, status: 'passed' })),
    canonicalIdentity: 'output/canonical.ltwproj',
    saveAsIdentity: 'output/preserved-edits.ltwproj',
    attachmentExportIdentity: 'output/exported-attachment.bin',
    attachmentMetadataCount: 3,
    attachmentContentCount: 2,
    canonicalSha256: '4'.repeat(64),
    saveAsSha256: '2'.repeat(64),
    attachmentExportSha256: '3'.repeat(64),
    externalCanonicalSha256: '4'.repeat(64),
    deduplicated: true,
    autosavePassed: true,
    sameByteRewriteIgnored: true,
    realConflictBlocked: true,
    conflictSaveAsPassed: true,
    externalCanonicalPreserved: true,
    atomicCandidateAdoptionPassed: true,
    corruptOpenPreservedActive: true,
    futureOpenPreservedActive: true,
    postFailedOpenCanonicalSavePassed: true,
    sameCanonicalSaveAsRejected: true,
    rejectedOperationArtifactsAbsent: true,
    durabilityMechanism: 'windows-directory-handle-filehandle-sync',
    durabilityAttempted: true,
    durabilityCompleted: true,
    rollbackDurabilityAttempted: false,
    restartRecentPassed: true,
    crashRecoveryPassed: true,
    legacyCompatibilityPassed: true,
    recoveryCleaned: true,
    unexpectedNetworkRequests: 0,
    processCensus: { before: 0, after: 0 },
    cleanup: { temporary: true, recovery: true, rollback: true },
    finalFileInventory: [
      'output/canonical.ltwproj',
      'output/preserved-edits.ltwproj',
      'output/exported-attachment.bin',
    ],
    protectedScopeUnchanged: true,
  };
}
