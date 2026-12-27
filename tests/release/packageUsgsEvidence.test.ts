import { describe, expect, it } from 'vitest';
// @ts-expect-error The packaged acceptance helper is a Node ESM module used directly by its script.
import {
  assertEquivalentStoredEvidence,
  assertOfflineLaunchQuiet,
  buildStoredProjectEvidence,
  canonicalSerialize,
  deriveOfflineRequestEvidence,
  offlineGuardOrigins,
} from '../../scripts/usgs-smoke-evidence.mjs';

const acquisition = {
  id: 'acquisition-1',
  mode: 'bounded-3dep-extract',
  terrainLayerId: 'terrain-1',
  dimensions: [2, 2],
  actualOutputCrs: 'EPSG:32615',
  requestedOutputCrs: 'EPSG:32615',
  finalOrigin: 'https://elevation.nationalmap.gov',
  resamplingMethod: 'bilinear',
  acquiredAt: '2026-08-11T00:00:00.000Z',
  request: { kind: 'bounded-3dep-extract', width: 2, height: 2 },
};
const verification = {
  id: 'verification-1',
  terrainLayerId: 'terrain-1',
  provenance: 'Estimated',
  elevation: 10,
  units: 'metres',
  endpoint: 'https://epqs.nationalmap.gov/v1/json',
  warning: 'Reference only.',
};
function project(overrides: Record<string, unknown> = {}) {
  return {
    id: 'project-1',
    schemaVersion: 4,
    activeTerrainLayerId: 'terrain-1',
    terrainLayers: [
      {
        id: 'terrain-1',
        width: 2,
        height: 2,
        source: { fingerprint: 'fnv1a64:one' },
        elevations: [0, 1, 2, 3],
        noData: { mask: [false, false, false, false] },
        provenance: { classification: 'Imported' },
        crs: { status: 'known', value: { identifier: 'EPSG:32615' } },
      },
    ],
    terrainAcquisitions: [acquisition],
    terrainVerifications: [verification],
    ...overrides,
  };
}

describe('packaged USGS evidence helpers', () => {
  it('derives both offline launch counts from observed events and rejects hidden requests', () => {
    const clean = deriveOfflineRequestEvidence([], []);
    expect(clean).toEqual({
      launch2: { count: 0, urls: [] },
      launch3: { count: 0, urls: [] },
      total: 0,
    });
    const launch2 = deriveOfflineRequestEvidence(
      ['https://elevation.nationalmap.gov/hidden'],
      [],
    );
    const launch3 = deriveOfflineRequestEvidence([], ['https://epqs.nationalmap.gov/v1/json']);
    expect(() => assertOfflineLaunchQuiet(launch2, 2)).toThrow(/launch 2/);
    expect(() => assertOfflineLaunchQuiet(launch3, 3)).toThrow(/launch 3/);
  });

  it('applies the same official-origin offline guard to fixture and live packaged modes', () => {
    expect(offlineGuardOrigins('fixture')).toEqual(offlineGuardOrigins('live'));
    expect(() => offlineGuardOrigins('unsupported')).toThrow(/fixture or live/);
  });

  it('canonicalizes reordered keys and record collections deterministically', () => {
    const first = buildStoredProjectEvidence(project());
    const reordered = buildStoredProjectEvidence({
      ...project(),
      terrainAcquisitions: [{ ...acquisition, request: { height: 2, width: 2, kind: 'bounded-3dep-extract' } }],
    });
    expect(reordered.summary.provenanceSha256).toBe(first.summary.provenanceSha256);
    expect(canonicalSerialize({ b: 2, a: 1 })).toBe(canonicalSerialize({ a: 1, b: 2 }));
  });

  it('detects changed, added, or removed provenance even when collection counts match', () => {
    const first = buildStoredProjectEvidence(project());
    const changedAcquisition = buildStoredProjectEvidence(
      project({ terrainAcquisitions: [{ ...acquisition, resamplingMethod: 'none' }] }),
    );
    const changedVerification = buildStoredProjectEvidence(
      project({ terrainVerifications: [{ ...verification, elevation: 11 }] }),
    );
    const added = buildStoredProjectEvidence(
      project({ terrainVerifications: [verification, { ...verification, id: 'verification-2' }] }),
    );
    const removed = buildStoredProjectEvidence(project({ terrainVerifications: [] }));
    expect(() => assertEquivalentStoredEvidence(first, changedAcquisition, 'reopen')).toThrow();
    expect(() => assertEquivalentStoredEvidence(first, changedVerification, 'reopen')).toThrow();
    expect(added.summary.provenanceSha256).not.toBe(first.summary.provenanceSha256);
    expect(removed.summary.provenanceSha256).not.toBe(first.summary.provenanceSha256);
  });

  it('rejects unsupported values without leaking paths or contents', () => {
    expect(() => canonicalSerialize({ value: Number.NaN })).toThrow(/non-finite/);
    expect(() => canonicalSerialize({ value: () => undefined })).toThrow(/unsupported/);
    const summary = JSON.stringify(buildStoredProjectEvidence(project()).summary);
    expect(summary).not.toContain('C:\\');
    expect(summary).not.toContain('elevations');
    expect(summary).not.toContain('mask');
  });
});
