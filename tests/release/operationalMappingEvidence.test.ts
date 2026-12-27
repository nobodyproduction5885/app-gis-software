import { describe, expect, it } from 'vitest';
import {
  OPERATIONAL_PACKAGE_STAGES,
  validateOperationalPackageEvidence,
  validateOperationalPerformanceEvidence,
} from '../../scripts/operational-mapping-evidence.mjs';

const expected = {
  sourceSha: 'a'.repeat(40),
  version: '0.7.0-rc.1',
  releaseMode: 'all',
  runId: 'operational-release-run',
  runStartedAt: '2026-08-28T12:00:00.000Z',
};

type PerformanceEvidence = {
  schemaVersion: number;
  sourceSha: string;
  runId: string;
  runStartedAt: string;
  generatedAt: string;
  policy: Record<string, number>;
  metrics: Record<string, number>;
  packagedWorker: Record<string, unknown> | null;
};

type PackageStage = {
  id: string;
  status: string;
  details: Record<string, unknown>;
};

type PackageEvidence = {
  schemaVersion: number;
  sourceSha: string;
  version: string;
  releaseMode: string;
  runId: string;
  runStartedAt: string;
  completedAt: string;
  status: string;
  stages: PackageStage[];
  project: Record<string, unknown>;
  nativeDocument: Record<string, unknown>;
  artifacts: Record<string, unknown>;
  unexpectedNetworkRequests: number;
  residualProcessCount: number;
  cleanup: Record<string, unknown>;
  protectedScopeUnchanged: boolean;
};

describe('operational mapping release evidence', () => {
  it('accepts the exact near-budget performance policy and measurements', () => {
    expect(validateOperationalPerformanceEvidence(validPerformanceEvidence(), expected)).toMatchObject({
      sourceSha: expected.sourceSha,
      projectFeatures: 7_500,
      projectCoordinates: 95_000,
      bundleBytes: 8_000_000,
      measuredMilliseconds: 208,
      rssDeltaMiB: 248,
      peakRssDeltaMiB: 256,
      packagedWorker: expect.objectContaining({
        rendererHeartbeatMaximumLatencyMs: 12,
        afterStartCancellationLatencyMs: 24,
      }),
    });
  });

  it.each([
    ['stale run', (value: PerformanceEvidence) => (value.runId = 'prior-run')],
    [
      'predated run',
      (value: PerformanceEvidence) => (value.generatedAt = '2026-08-28T11:59:59.000Z'),
    ],
    ['changed feature budget', (value: PerformanceEvidence) => (value.policy.maximumProjectFeatures = 9_999)],
    ['missing coordinates', (value: PerformanceEvidence) => (value.metrics.projectCoordinates = 94_999)],
    ['unbounded bundle', (value: PerformanceEvidence) => (value.metrics.bundleBytes = 513 * 1024 * 1024)],
    ['non-finite timing', (value: PerformanceEvidence) => (value.metrics.overlayMilliseconds = Number.NaN)],
    ['over-time run', (value: PerformanceEvidence) => (value.metrics.repositoryRoundTripMilliseconds = 120_000)],
    ['blocked heartbeat', (value: PerformanceEvidence) => ((value.packagedWorker as Record<string, unknown>).rendererHeartbeatCount = 0)],
    ['slow cancellation', (value: PerformanceEvidence) => ((value.packagedWorker as Record<string, unknown>).afterStartCancellationLatencyMs = 1_001)],
  ])('rejects %s performance evidence', (_label, mutate) => {
    const value = validPerformanceEvidence();
    mutate(value);
    expect(() => validateOperationalPerformanceEvidence(value, expected)).toThrow();
  });

  it('accepts exactly twenty ordered packaged workflow stages and bounded artifacts', () => {
    expect(OPERATIONAL_PACKAGE_STAGES).toHaveLength(20);
    expect(validateOperationalPackageEvidence(validPackageEvidence(), expected)).toMatchObject({
      sourceSha: expected.sourceSha,
      stagesPassed: 20,
      finalLayerCount: 3,
      finalFeatureCount: 7,
      geoJsonSha256: '2'.repeat(64),
      reportSha256: '3'.repeat(64),
      bundleSha256: '4'.repeat(64),
    });
  });

  it.each([
    ['stale source', (value: PackageEvidence) => (value.sourceSha = 'b'.repeat(40))],
    ['portable mode', (value: PackageEvidence) => (value.releaseMode = 'portable')],
    ['missing stage', (value: PackageEvidence) => value.stages.pop()],
    ['reordered stages', (value: PackageEvidence) => value.stages.reverse()],
    ['failed stage', (value: PackageEvidence) => (value.stages[2].status = 'failed')],
    ['wrong project schema', (value: PackageEvidence) => (value.project.schemaVersion = 5)],
    ['mismatched native export', (value: PackageEvidence) => (value.stages[13].details.nativeSha256 = '5'.repeat(64))],
    ['lossy tags', (value: PackageEvidence) => (value.stages[13].details.losslessStructuredTags = false)],
    ['missing keyboard activation', (value: PackageEvidence) => (value.stages[5].details.keyboardEnterActivation = false)],
    ['wrong style bounds', (value: PackageEvidence) => (value.stages[9].details.exactStyleBounds = {})],
    ['blocked packaged worker', (value: PackageEvidence) => ((value.stages[3].details.worker as Record<string, unknown>).rendererHeartbeatCount = 0)],
    ['store sync claim', (value: PackageEvidence) => (value.stages[15].details.storeSyncClaimed = true)],
    ['network request', (value: PackageEvidence) => (value.unexpectedNetworkRequests = 1)],
    ['residual process', (value: PackageEvidence) => (value.residualProcessCount = 1)],
    ['private path', (value: PackageEvidence) => (value.nativeDocument.identity = String.raw`C:\private\project.ltwproj`)],
  ])('rejects %s packaged evidence', (_label, mutate) => {
    const value = validPackageEvidence();
    mutate(value);
    expect(() => validateOperationalPackageEvidence(value, expected)).toThrow();
  });
});

function validPerformanceEvidence(): PerformanceEvidence {
  return {
    schemaVersion: 2,
    sourceSha: expected.sourceSha,
    runId: expected.runId,
    runStartedAt: expected.runStartedAt,
    generatedAt: '2026-08-28T12:30:00.000Z',
    policy: {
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
    },
    metrics: {
      importedFeatures: 37,
      importProjectCoordinates: 74_000,
      importSourceCoordinates: 74_000,
      importTotalStoredCoordinates: 148_000,
      importTransferredBytes: 4_000_000,
      importEstimatedPeakAllocationBytes: 42_000_000,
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
      bundleBytes: 8_000_000,
      importMilliseconds: 10,
      projectBuildMilliseconds: 20,
      filterOrderMilliseconds: 5,
      bundleRoundTripMilliseconds: 30,
      repositoryRoundTripMilliseconds: 40,
      overlayMilliseconds: 50,
      snappingMilliseconds: 6,
      editHistoryMilliseconds: 5,
      reportMilliseconds: 40,
      disposeMilliseconds: 2,
      rssDeltaMiB: 248,
      peakRssDeltaMiB: 256,
    },
    packagedWorker: validPackagedWorkerEvidence(),
  };
}

function validPackageEvidence(): PackageEvidence {
  const stages = OPERATIONAL_PACKAGE_STAGES.map((id) => ({ id, status: 'passed', details: {} }));
  stages[3].details = {
    importedLineageRederived: true,
    non4326GeographicRefusedAsProjected: true,
    worker: validPackagedWorkerEvidence(),
  };
  stages[5].details = {
    keyboardVisibleFocus: true,
    keyboardFineAndCoarseMovement: true,
    keyboardEnterActivation: true,
    screenReaderStatus: true,
    persistedOnlyOnSave: true,
  };
  stages[7].details = { before: 5, after: 5, keyboardEscape: true };
  stages[9].details = {
    exactStyleBounds: {
      lineWidth: [1, 8],
      pointSize: [4, 24],
      fillOpacity: [0, 0.6],
      minimumApplied: true,
      maximumApplied: true,
    },
  };
  stages[13].details = {
    browserSha256: '2'.repeat(64),
    nativeSha256: '2'.repeat(64),
    byteIdentical: true,
    targetCrs: 'EPSG:4326',
    schemaVersion: 2,
    losslessStructuredTags: true,
    generatedAt: '2026-08-28T12:45:00.000Z',
    sourceProjectUpdatedAt: '2026-08-28T12:30:00.000Z',
    truthfulGeneratedTimestamp: true,
  };
  stages[15].details = { exactEquivalent: true, storeSyncClaimed: false };
  return {
    schemaVersion: 1,
    ...expected,
    completedAt: '2026-08-28T13:00:00.000Z',
    status: 'passed',
    stages,
    project: {
      schemaVersion: 6,
      importedFeatureCount: 3,
      finalLayerCount: 3,
      finalFeatureCount: 7,
      operationalStateSha256: '1'.repeat(64),
    },
    nativeDocument: {
      identity: 'synthetic-operational-acceptance.ltwproj',
      initialSha256: '6'.repeat(64),
      exactReopenSha256: '7'.repeat(64),
      finalSha256: '8'.repeat(64),
    },
    artifacts: {
      geoJsonIdentity: 'operational.geojson',
      geoJsonSha256: '2'.repeat(64),
      reportIdentity: 'report.html',
      reportSha256: '3'.repeat(64),
      bundleIdentity: 'transfer.ltwproj',
      bundleSha256: '4'.repeat(64),
    },
    unexpectedNetworkRequests: 0,
    residualProcessCount: 0,
    cleanup: { runOwnedRootsRemoved: true },
    protectedScopeUnchanged: true,
  };
}

function validPackagedWorkerEvidence(): Record<string, unknown> {
  return {
    workerDurationMs: 80,
    rendererHeartbeatCount: 8,
    rendererHeartbeatMaximumLatencyMs: 12,
    afterStartCancellationLatencyMs: 24,
    transferredBytes: 4_000_000,
    estimatedWorkerPeakAllocationBytes: 42_000_000,
    rendererHeapBaselineBytes: 20_000_000,
    rendererPeakHeapBytes: 32_000_000,
    projectCoordinateCount: 74_000,
    sourceCoordinateCount: 74_000,
    totalStoredCoordinateCount: 148_000,
    reviewDisplayedAfterCancellation: false,
    projectMutationAfterCancellation: false,
  };
}
