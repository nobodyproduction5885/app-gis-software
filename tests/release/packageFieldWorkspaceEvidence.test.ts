import { describe, expect, it } from 'vitest';
// @ts-expect-error The packaged acceptance helper is a Node ESM module used directly by its script.
import {
  bindPointerSnapsToPersistedParcelRing,
  buildParcelGeometryLifecycleEvidence,
  buildPointerSnapEvidence,
} from '../../scripts/parcel-pointer-evidence.mjs';

const geometrySha = 'a'.repeat(64);

describe('packaged field-workspace pointer evidence', () => {
  it.each([
    ['display-grid', 'Active display-grid intersections'],
    ['parcel-vertex', 'Existing parcel vertices'],
  ] as const)('derives truthful %s evidence from an observed near-pointer snap', (kind, label) => {
    expect(
      pointerEvidence({
        expectedKind: kind,
        observedCandidate: {
          id: `${kind}:fixture`,
          kind,
          projectCoordinate: [500_000, 4_500_000],
          clientCoordinate: [100, 100],
        },
        visibleCandidateText: `Snap candidate: ${label} at 500000, 4500000.`,
      }),
    ).toEqual(
      expect.objectContaining({
        candidateTypeObserved: kind,
        candidateCoordinate: [500_000, 4_500_000],
        rawUnsnappedPointerCoordinate: [500_000.5, 4_499_999.5],
        snappedPersistedCoordinate: [500_000, 4_500_000],
        tolerancePixels: 12,
        pointerDistancePixels: 5,
      }),
    );
  });

  it('cannot claim snapping without a visible candidate and an actual coordinate change', () => {
    expect(() => pointerEvidence({ observedCandidate: null })).toThrow(/visible candidate marker/);
    expect(() =>
      pointerEvidence({ rawPointerCoordinate: [500_000, 4_500_000] }),
    ).toThrow(/raw project coordinate to change/);
    expect(() =>
      pointerEvidence({ rawPointerClientCoordinate: [100, 100] }),
    ).toThrow(/near click, not an exact target click/);
  });

  it('rejects candidates outside tolerance or a persisted coordinate other than the target', () => {
    expect(() =>
      pointerEvidence({ rawPointerClientCoordinate: [120, 100] }),
    ).toThrow(/outside the observed tolerance/);
    expect(() =>
      pointerEvidence({ snappedPersistedCoordinate: [500_001, 4_500_000] }),
    ).toThrow(/persisted coordinate did not equal/);
  });

  it('populates snap evidence from the exact closed ring read back after Save', () => {
    const observations = [
      pendingPointerEvidence([500_000, 4_500_000], 'display-grid:0:0'),
      pendingPointerEvidence([500_010, 4_500_000], 'display-grid:1:0'),
      pendingPointerEvidence([500_010, 4_500_010], 'display-grid:1:1'),
      pendingPointerEvidence([500_000, 4_500_010], 'display-grid:0:1'),
    ];
    const persistedRing = observations
      .map((observation) => observation.observedCandidate.projectCoordinate)
      .concat([[500_000, 4_500_000]]);

    expect(
      bindPointerSnapsToPersistedParcelRing({
        parcelName: 'Parcel 1',
        persistedRing,
        snapObservations: observations,
      }).map((evidence) => evidence.snappedPersistedCoordinate),
    ).toEqual(persistedRing.slice(0, -1));
  });

  it('fails when the saved ring changes a snap target, omits a vertex, or is not closed', () => {
    const observations = [
      pendingPointerEvidence([0, 0], 'grid:0'),
      pendingPointerEvidence([10, 0], 'grid:1'),
      pendingPointerEvidence([0, 10], 'grid:2'),
    ];
    for (const persistedRing of [
      [
        [0, 0],
        [11, 0],
        [0, 10],
        [0, 0],
      ],
      [
        [0, 0],
        [10, 0],
        [0, 0],
      ],
      [
        [0, 0],
        [10, 0],
        [0, 10],
        [1, 1],
      ],
    ]) {
      expect(() =>
        bindPointerSnapsToPersistedParcelRing({
          parcelName: 'Parcel 1',
          persistedRing,
          snapObservations: observations,
        }),
      ).toThrow();
    }
  });

  it('records all matching graphical parcel persistence hashes', () => {
    expect(
      buildParcelGeometryLifecycleEvidence({
        resultingGeometrySha256: geometrySha,
        offlineReopenGeometrySha256: geometrySha,
        bundleImportGeometrySha256: geometrySha,
        restoredReopenGeometrySha256: geometrySha,
      }),
    ).toEqual({
      resultingGeometrySha256: geometrySha,
      offlineReopenGeometrySha256: geometrySha,
      bundleImportGeometrySha256: geometrySha,
      restoredReopenGeometrySha256: geometrySha,
    });
  });

  it('fails when the offline reopen geometry differs', () => {
    expect(() =>
      buildParcelGeometryLifecycleEvidence({
        resultingGeometrySha256: geometrySha,
        offlineReopenGeometrySha256: 'b'.repeat(64),
        bundleImportGeometrySha256: geometrySha,
        restoredReopenGeometrySha256: geometrySha,
      }),
    ).toThrow(/offlineReopenGeometrySha256/);
  });

  it('fails when bundle restoration geometry differs', () => {
    expect(() =>
      buildParcelGeometryLifecycleEvidence({
        resultingGeometrySha256: geometrySha,
        offlineReopenGeometrySha256: geometrySha,
        bundleImportGeometrySha256: 'c'.repeat(64),
        restoredReopenGeometrySha256: geometrySha,
      }),
    ).toThrow(/bundleImportGeometrySha256/);
  });
});

function pointerEvidence(overrides: Record<string, unknown> = {}) {
  return buildPointerSnapEvidence({
    expectedKind: 'display-grid',
    observedCandidate: {
      id: 'display-grid:0:0',
      kind: 'display-grid',
      projectCoordinate: [500_000, 4_500_000],
      clientCoordinate: [100, 100],
    },
    visibleCandidateText:
      'Snap candidate: Active display-grid intersections at 500000, 4500000.',
    rawPointerCoordinate: [500_000.5, 4_499_999.5],
    rawPointerClientCoordinate: [103, 104],
    snappedPersistedCoordinate: [500_000, 4_500_000],
    tolerancePixels: 12,
    ...overrides,
  });
}

function pendingPointerEvidence(projectCoordinate: [number, number], id: string) {
  return {
    expectedKind: 'display-grid',
    observedCandidate: {
      id,
      kind: 'display-grid',
      projectCoordinate,
      clientCoordinate: [100, 100],
    },
    visibleCandidateText: 'Snap candidate: Active display-grid intersections.',
    rawPointerCoordinate: [projectCoordinate[0] + 0.5, projectCoordinate[1] - 0.5],
    rawPointerClientCoordinate: [103, 104],
    tolerancePixels: 12,
  };
}
