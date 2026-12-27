import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  bindCommittedInterpolationPreviewEvidence,
  deriveInterpolationCancellationEvidence,
  sourceStateSha256FromProjectBundle,
} from '../../scripts/interpolation-cancellation-evidence.mjs';
import { canonicalSerialize } from '../../scripts/usgs-smoke-evidence.mjs';

const sha = 'a'.repeat(64);
const invariants = {
  projectContentRevision: 7,
  derivedLayerCount: 0,
  sourceLayerId: 'source',
  sourceFingerprint: 'fnv1a64:0123456789abcdef',
  sourceStateSha256: sha,
};

function observations() {
  return {
    before: invariants,
    started: {
      stage: 'worker-started',
      workerStarted: true,
      workerActive: true,
      operationId: '11',
      workerRequestId: 'interpolation-11',
    },
    cancelled: {
      ...invariants,
      stage: 'cancelled',
      workerStarted: true,
      workerActive: false,
      workerOutcome: 'cancelled',
      previewPresent: false,
      operationId: '11',
      workerRequestId: 'interpolation-11',
    },
    restarted: {
      ...invariants,
      stage: 'preview-ready',
      workerStarted: true,
      workerActive: false,
      workerOutcome: 'completed',
      previewPresent: true,
      operationId: '12',
      workerRequestId: 'interpolation-12',
    },
  };
}

describe('packaged interpolation cancellation evidence', () => {
  it('derives after-start cancellation only from observed lifecycle and unchanged state', () => {
    expect(deriveInterpolationCancellationEvidence(observations())).toMatchObject({
      cancelledAfterStart: true,
      terminationOutcome: 'cancelled',
      restartCompletedNormally: true,
      sourceStateSha256: sha,
    });
  });

  it('rejects pre-start cancellation as after-start evidence', () => {
    const value = observations();
    value.started.stage = 'preparing';
    value.started.workerStarted = false;
    expect(() => deriveInterpolationCancellationEvidence(value)).toThrow(
      'worker-started or working',
    );
  });

  it('accepts the working stage only when workerStarted and workerActive are both observed', () => {
    const value = observations();
    value.started.stage = 'working';
    expect(deriveInterpolationCancellationEvidence(value).cancelledAfterStart).toBe(true);

    for (const change of [{ workerStarted: false }, { workerActive: false }]) {
      const invalid = observations();
      invalid.started.stage = 'working';
      Object.assign(invalid.started, change);
      expect(() => deriveInterpolationCancellationEvidence(invalid)).toThrow(
        'worker-started or working',
      );
    }
  });

  it('rejects missing termination, retained preview, and active worker claims', () => {
    for (const change of [
      { workerOutcome: '' },
      { previewPresent: true },
      { workerActive: true },
    ]) {
      const value = observations();
      Object.assign(value.cancelled, change);
      expect(() => deriveInterpolationCancellationEvidence(value)).toThrow('teardown');
    }
  });

  it('rejects project, source, Derived-count, or restart-identity drift', () => {
    for (const mutate of [
      (value: ReturnType<typeof observations>) => {
        value.cancelled.projectContentRevision += 1;
      },
      (value: ReturnType<typeof observations>) => {
        value.cancelled.sourceStateSha256 = 'b'.repeat(64);
      },
      (value: ReturnType<typeof observations>) => {
        value.cancelled.derivedLayerCount += 1;
      },
      (value: ReturnType<typeof observations>) => {
        value.restarted.operationId = value.started.operationId;
      },
    ]) {
      const value = observations();
      mutate(value);
      expect(() => deriveInterpolationCancellationEvidence(value)).toThrow();
    }
  });

  it('binds a bounded preview to the exact Derived metadata saved after commit', () => {
    expect(bindCommittedInterpolationPreviewEvidence(commitObservations())).toMatchObject({
      targetDerivedLayerId: 'derived-target',
      persistedDerivedBoundToPreview: true,
      persistedSourceUnchangedThroughCommit: true,
      persistedDerivedLayerCountDelta: 1,
    });
  });

  it('rejects blank preview metadata, Derived drift, count drift, and source mutation', () => {
    for (const mutate of [
      (value: ReturnType<typeof commitObservations>) => {
        value.preview.previewId = '';
      },
      (value: ReturnType<typeof commitObservations>) => {
        value.persistedDerived.resultContentFingerprint = 'fnv1a64:ffffffffffffffff';
      },
      (value: ReturnType<typeof commitObservations>) => {
        value.preview.afterValidCellCount -= 1;
      },
      (value: ReturnType<typeof commitObservations>) => {
        value.finalPersistedSourceStateSha256 = 'b'.repeat(64);
      },
    ]) {
      const value = commitObservations();
      mutate(value);
      expect(() => bindCommittedInterpolationPreviewEvidence(value)).toThrow();
    }
  });

  it('derives the exact live Imported source digest from a bounded production bundle', () => {
    const source = {
      id: 'source',
      fingerprint: 'fnv1a64:0123456789abcdef',
      elevations: [12.5, Number.NaN, 14.25, 15],
      noDataMask: [false, true, false, false],
    };
    const expected = createHash('sha256')
      .update(canonicalSerialize({ ...source, elevations: [12.5, null, 14.25, 15] }), 'utf8')
      .digest('hex');
    expect(sourceStateSha256FromProjectBundle(projectBundle(source, 1), source.id)).toBe(expected);
    expect(sourceStateSha256FromProjectBundle(projectBundle(source, 2), source.id)).toBe(expected);
  });

  it('rejects a malformed live bundle or a non-boolean source mask byte', () => {
    const source = {
      id: 'source',
      fingerprint: 'fnv1a64:0123456789abcdef',
      elevations: [1, Number.NaN, 3, 4],
      noDataMask: [false, true, false, false],
    };
    const badMagic = projectBundle(source);
    badMagic[0] = 0;
    expect(() => sourceStateSha256FromProjectBundle(badMagic, source.id)).toThrow('magic');

    const badMask = projectBundle(source);
    badMask[badMask.length - 1] = 2;
    expect(() => sourceStateSha256FromProjectBundle(badMask, source.id)).toThrow(
      'non-boolean',
    );

    const fabricatedMaskedValue = projectBundle({
      ...source,
      elevations: [1, 2, 3, 4],
    });
    expect(() =>
      sourceStateSha256FromProjectBundle(fabricatedMaskedValue, source.id),
    ).toThrow('canonical no-data NaN');
  });
});

function commitObservations() {
  const sourceSha = 'a'.repeat(64);
  const resultIdentityFingerprint = 'fnv1a64:fedcba9876543210';
  const resultContentFingerprint = 'fnv1a64:0123456789abcdef';
  const preview = {
    previewId: 'preview-12',
    targetDerivedLayerId: 'derived-target',
    sourceLayerId: 'source',
    sourceFingerprint: 'fnv1a64:0123456789abcdef',
    methodId: 'nearest-valid-cell',
    methodVersion: '1.0.0',
    methodParameters: { maximumDistanceCells: null },
    changedCellCount: 4,
    unresolvedCellCount: 0,
    beforeValidCellCount: 5,
    afterValidCellCount: 9,
    beforeNoDataCellCount: 4,
    afterNoDataCellCount: 0,
    resultIdentityFingerprint,
    resultContentFingerprint,
    summaryVisible: true,
  };
  return {
    preview,
    persistedDerived: {
      id: preview.targetDerivedLayerId,
      classification: 'Derived',
      derivedIdentityFingerprint: resultIdentityFingerprint,
      sourceLayerId: preview.sourceLayerId,
      sourceFingerprint: preview.sourceFingerprint,
      resultContentFingerprint,
      methodId: preview.methodId,
      methodVersion: preview.methodVersion,
      methodParameters: preview.methodParameters,
      changedCellCount: preview.changedCellCount,
      unresolvedCellCount: preview.unresolvedCellCount,
      validCellCount: preview.afterValidCellCount,
      noDataCellCount: preview.afterNoDataCellCount,
    },
    preCancelSourceStateSha256: sourceSha,
    finalPersistedSourceStateSha256: sourceSha,
    derivedLayerCountBefore: 0,
    finalDerivedLayerCount: 1,
  };
}

function projectBundle(source: {
  id: string;
  fingerprint: string;
  elevations: number[];
  noDataMask: boolean[];
}, version = 1) {
  const elevationBytes = new Uint8Array(source.elevations.length * 8);
  const elevationView = new DataView(elevationBytes.buffer);
  source.elevations.forEach((value, index) => elevationView.setFloat64(index * 8, value, true));
  const maskBytes = Uint8Array.from(source.noDataMask, (missing) => (missing ? 1 : 0));
  const manifest = {
    project: {
      terrainLayers: [
        {
          id: source.id,
          width: 2,
          height: 2,
          source: { fingerprint: source.fingerprint },
          provenance: { classification: 'Imported' },
          elevationBlockId: `${source.id}:elevations`,
          maskBlockId: `${source.id}:no-data-mask`,
        },
      ],
    },
    blocks: [
      {
        id: `${source.id}:elevations`,
        terrainLayerId: source.id,
        kind: 'elevations',
        encoding: 'float64-le',
        offset: 0,
        byteLength: elevationBytes.length,
      },
      {
        id: `${source.id}:no-data-mask`,
        terrainLayerId: source.id,
        kind: 'no-data-mask',
        encoding: 'uint8',
        offset: elevationBytes.length,
        byteLength: maskBytes.length,
      },
    ],
  };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const bundle = new Uint8Array(20 + manifestBytes.length + elevationBytes.length + maskBytes.length);
  bundle.set(new TextEncoder().encode('LTWPROJ'), 0);
  const header = new DataView(bundle.buffer);
  header.setUint16(8, version, true);
  header.setUint32(12, manifestBytes.length, true);
  header.setUint32(16, 2, true);
  bundle.set(manifestBytes, 20);
  bundle.set(elevationBytes, 20 + manifestBytes.length);
  bundle.set(maskBytes, 20 + manifestBytes.length + elevationBytes.length);
  return bundle;
}
