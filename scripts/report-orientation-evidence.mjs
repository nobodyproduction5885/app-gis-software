const MAX_STAGE_LENGTH = 128;
const MAX_REPORT_HTML_BYTES = 8 * 1024 * 1024;

const ORIENTATION_CONTRACTS = Object.freeze({
  perspective: Object.freeze({
    viewMode: 'perspective-3d',
    orientation: 'perspective',
    northUp: false,
    htmlOrientation: 'Perspective',
    alternativeTextPrefix: 'Perspective terrain view',
  }),
  'orthographic-grid-up': Object.freeze({
    viewMode: 'orthographic-2d',
    orientation: 'orthographic-grid-up',
    northUp: false,
    htmlOrientation: 'Orthographic — raster/grid up',
    alternativeTextPrefix: 'Grid-up orthographic terrain view',
  }),
  'orthographic-north-up': Object.freeze({
    viewMode: 'orthographic-2d',
    orientation: 'orthographic-north-up',
    northUp: true,
    htmlOrientation: 'Orthographic — north up',
    alternativeTextPrefix: 'North-up orthographic terrain view',
  }),
});

export function reportOrientationContract(orientation) {
  const contract = ORIENTATION_CONTRACTS[orientation];
  if (!contract) throw new Error('Packaged report evidence requested an unsupported orientation.');
  return contract;
}

/**
 * Binds an observed ordinary TerrainViewer camera to exact exported report rows.
 * The evidence fails closed for transient/session viewers, mismatched camera state,
 * duplicate rows, or an HTML artifact that reports different capture semantics.
 */
export function buildReportOrientationEvidence({
  stage,
  expectedOrientation,
  observedViewer,
  html,
}) {
  if (typeof stage !== 'string' || stage.length < 1 || stage.length > MAX_STAGE_LENGTH) {
    throw new Error('Packaged report orientation stage must be bounded non-empty text.');
  }
  const expected = reportOrientationContract(expectedOrientation);
  if (!observedViewer || typeof observedViewer !== 'object') {
    throw new Error('Packaged report orientation evidence requires an observed ordinary viewer.');
  }
  if (observedViewer.sessionView !== 'none') {
    throw new Error(
      'Packaged report capture must use the ordinary viewer, not a transient session.',
    );
  }
  if (
    observedViewer.viewMode !== expected.viewMode ||
    observedViewer.orientation !== expected.orientation ||
    observedViewer.northUp !== expected.northUp
  ) {
    throw new Error('Observed viewer orientation did not match the requested report orientation.');
  }
  if (typeof html !== 'string' || Buffer.byteLength(html, 'utf8') > MAX_REPORT_HTML_BYTES) {
    throw new Error('Packaged report orientation HTML was missing or exceeded its byte budget.');
  }
  if (!html.includes('data-land-terrain-report-schema="1"')) {
    throw new Error(
      'Packaged report orientation HTML did not contain the supported schema marker.',
    );
  }

  const rows = Object.freeze({
    viewMode: exactRowValue(html, 'View mode'),
    orientation: exactRowValue(html, 'Orientation'),
    northUp: exactRowValue(html, 'North up'),
  });
  if (
    rows.viewMode !== expected.viewMode ||
    rows.orientation !== expected.htmlOrientation ||
    rows.northUp !== (expected.northUp ? 'Yes' : 'No')
  ) {
    throw new Error('Generated report orientation rows did not match the observed viewer camera.');
  }
  if (!html.includes(`alt="${expected.alternativeTextPrefix}`)) {
    throw new Error('Generated report alternative text did not match the observed orientation.');
  }

  return Object.freeze({
    stage,
    ordinaryViewer: true,
    viewMode: expected.viewMode,
    orientation: expected.orientation,
    northUp: expected.northUp,
    htmlRows: rows,
    alternativeTextPrefix: expected.alternativeTextPrefix,
  });
}

export function buildReportOrientationCoverage(reportArtifacts, requiredStages) {
  if (
    !Array.isArray(reportArtifacts) ||
    !Array.isArray(requiredStages) ||
    requiredStages.length < 1 ||
    requiredStages.length > 32
  ) {
    throw new Error(
      'Packaged report orientation coverage requires bounded artifact and stage lists.',
    );
  }
  const observed = new Map();
  for (const artifact of reportArtifacts) {
    const orientation = artifact?.reportOrientation;
    if (!orientation) continue;
    if (observed.has(orientation.stage)) {
      throw new Error(`Packaged report orientation stage ${orientation.stage} was duplicated.`);
    }
    observed.set(orientation.stage, orientation);
  }
  const coverage = [];
  for (const requirement of requiredStages) {
    const expected = reportOrientationContract(requirement.orientation);
    const actual = observed.get(requirement.stage);
    if (
      !actual ||
      actual.orientation !== expected.orientation ||
      actual.viewMode !== expected.viewMode ||
      actual.northUp !== expected.northUp ||
      actual.ordinaryViewer !== true
    ) {
      throw new Error(
        `Packaged report orientation coverage is missing truthful stage ${requirement.stage}.`,
      );
    }
    coverage.push(actual);
  }
  if (observed.size !== coverage.length) {
    throw new Error('Packaged report orientation coverage contained an unexpected observed stage.');
  }
  return Object.freeze(coverage);
}

function exactRowValue(html, label) {
  const prefix = `<th scope="row">${label}</th><td class="pre">`;
  const first = html.indexOf(prefix);
  if (first < 0 || html.indexOf(prefix, first + prefix.length) >= 0) {
    throw new Error(`Generated report must contain exactly one ${label} capture row.`);
  }
  const start = first + prefix.length;
  const end = html.indexOf('</td>', start);
  if (end < 0) throw new Error(`Generated report ${label} capture row was incomplete.`);
  const value = html.slice(start, end);
  if (!value || value.includes('<') || value.length > 128) {
    throw new Error(`Generated report ${label} capture row was not bounded plain text.`);
  }
  return value;
}
