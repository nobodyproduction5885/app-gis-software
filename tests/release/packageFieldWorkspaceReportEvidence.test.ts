import { describe, expect, it } from 'vitest';
// @ts-expect-error The packaged acceptance helper is a Node ESM module used directly by its script.
import {
  buildReportOrientationCoverage,
  buildReportOrientationEvidence,
  reportOrientationContract,
} from '../../scripts/report-orientation-evidence.mjs';

describe('packaged field-workspace report orientation evidence', () => {
  it.each([
    ['perspective', 'perspective-3d', 'Perspective', 'No', 'Perspective terrain view'],
    [
      'orthographic-grid-up',
      'orthographic-2d',
      'Orthographic — raster/grid up',
      'No',
      'Grid-up orthographic terrain view',
    ],
    [
      'orthographic-north-up',
      'orthographic-2d',
      'Orthographic — north up',
      'Yes',
      'North-up orthographic terrain view',
    ],
  ] as const)(
    'binds the ordinary %s viewer to exact exported HTML rows',
    (orientation, viewMode, htmlOrientation, northUp, alternativeText) => {
      const contract = reportOrientationContract(orientation);
      expect(
        buildReportOrientationEvidence({
          stage: `initial-${orientation}`,
          expectedOrientation: orientation,
          observedViewer: {
            viewMode,
            orientation,
            northUp: contract.northUp,
            sessionView: 'none',
          },
          html: reportHtml({ viewMode, htmlOrientation, northUp, alternativeText }),
        }),
      ).toEqual(
        expect.objectContaining({
          ordinaryViewer: true,
          viewMode,
          orientation,
          northUp: contract.northUp,
          htmlRows: { viewMode, orientation: htmlOrientation, northUp },
          alternativeTextPrefix: alternativeText,
        }),
      );
    },
  );

  it('rejects a transient parcel-edit viewer even when its orientation otherwise matches', () => {
    expect(() =>
      evidence({ observedViewer: { ...perspectiveViewer(), sessionView: 'parcel-edit' } }),
    ).toThrow(/ordinary viewer/);
  });

  it('rejects a viewer that did not establish the requested camera orientation', () => {
    expect(() =>
      evidence({
        expectedOrientation: 'orthographic-north-up',
        observedViewer: perspectiveViewer(),
      }),
    ).toThrow(/did not match/);
  });

  it.each([
    ['View mode', 'orthographic-2d'],
    ['Orientation', 'Orthographic — north up'],
    ['North up', 'Yes'],
  ])('rejects a false exported %s row', (label, falseValue) => {
    expect(() =>
      evidence({ html: perspectiveHtml().replace(row(label, expectedPerspectiveRow(label)), row(label, falseValue)) }),
    ).toThrow(/orientation rows/);
  });

  it('rejects duplicate capture rows instead of accepting the first matching claim', () => {
    const duplicate = `${perspectiveHtml()}${row('Orientation', 'Perspective')}`;
    expect(() => evidence({ html: duplicate })).toThrow(/exactly one Orientation/);
  });

  it('rejects alternative text that contradicts the capture rows', () => {
    expect(() =>
      evidence({
        html: perspectiveHtml().replace('Perspective terrain view', 'North-up terrain view'),
      }),
    ).toThrow(/alternative text/);
  });

  it('requires every named initial and restored orientation stage exactly once', () => {
    const initial = evidence();
    const restored = evidence({ stage: 'restored-perspective' });
    expect(
      buildReportOrientationCoverage(
        [
          { reportOrientation: initial },
          { reportOrientation: restored },
        ],
        [
          { stage: 'initial-perspective', orientation: 'perspective' },
          { stage: 'restored-perspective', orientation: 'perspective' },
        ],
      ),
    ).toEqual([initial, restored]);
  });

  it('fails coverage for a missing restored stage or duplicate observation', () => {
    const initial = evidence();
    expect(() =>
      buildReportOrientationCoverage([{ reportOrientation: initial }], [
        { stage: 'initial-perspective', orientation: 'perspective' },
        { stage: 'restored-perspective', orientation: 'perspective' },
      ]),
    ).toThrow(/restored-perspective/);
    expect(() =>
      buildReportOrientationCoverage(
        [{ reportOrientation: initial }, { reportOrientation: initial }],
        [{ stage: 'initial-perspective', orientation: 'perspective' }],
      ),
    ).toThrow(/duplicated/);
  });
});

function evidence(overrides: Record<string, unknown> = {}) {
  return buildReportOrientationEvidence({
    stage: 'initial-perspective',
    expectedOrientation: 'perspective',
    observedViewer: perspectiveViewer(),
    html: perspectiveHtml(),
    ...overrides,
  });
}

function perspectiveViewer() {
  return {
    viewMode: 'perspective-3d',
    orientation: 'perspective',
    northUp: false,
    sessionView: 'none',
  };
}

function perspectiveHtml() {
  return reportHtml({
    viewMode: 'perspective-3d',
    htmlOrientation: 'Perspective',
    northUp: 'No',
    alternativeText: 'Perspective terrain view',
  });
}

function reportHtml({
  viewMode,
  htmlOrientation,
  northUp,
  alternativeText,
}: {
  readonly viewMode: string;
  readonly htmlOrientation: string;
  readonly northUp: string;
  readonly alternativeText: string;
}) {
  return `<!doctype html><html data-land-terrain-report-schema="1"><body><img alt="${alternativeText} of fixture">${row('View mode', viewMode)}${row('Orientation', htmlOrientation)}${row('North up', northUp)}</body></html>`;
}

function row(label: string, value: string) {
  return `<th scope="row">${label}</th><td class="pre">${value}</td>`;
}

function expectedPerspectiveRow(label: string) {
  if (label === 'View mode') return 'perspective-3d';
  if (label === 'Orientation') return 'Perspective';
  return 'No';
}
