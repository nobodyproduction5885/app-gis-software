import { fingerprintText } from '../domain/provenance';
import type {
  OperationalFeatureMeasurements,
  OperationalMeasurementValue,
} from '../domain/operationalMeasurements';
import { createTerrainReportCapture } from './reportBuilder';
import {
  REPORT_OUTPUT_LIMITS,
  REQUIRED_REPORT_DISCLAIMERS,
  TERRAIN_REPORT_SCHEMA_VERSION,
  type ReportCaptureOrientation,
  type ReportValue,
  type TerrainReport,
} from './reportModel';

export interface RenderedTerrainReportHtml {
  readonly html: string;
  readonly utf8Bytes: number;
  readonly fingerprint: string;
}

const PRINT_STYLES = `
:root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #172019; background: #fff; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #172019; font-size: 10.5pt; line-height: 1.45; }
main { max-width: 1120px; margin: 0 auto; padding: 28px; }
h1, h2, h3 { color: #173c2a; break-after: avoid; }
h1 { margin: 0 0 4px; font-size: 22pt; }
h2 { margin: 24px 0 8px; padding-bottom: 4px; border-bottom: 2px solid #bdd1c4; font-size: 15pt; }
h3 { margin: 16px 0 6px; font-size: 12pt; }
p { margin: 6px 0; }
.meta { color: #4c5b51; }
.pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.unavailable { color: #70470d; font-style: italic; }
.badge { display: inline-block; border: 1px solid #476b56; border-radius: 999px; padding: 1px 7px; font-size: 8.5pt; }
.capture { margin: 14px 0; break-inside: avoid; }
.capture img { display: block; width: 100%; height: auto; max-height: 720px; object-fit: contain; border: 1px solid #82988a; background: #ecefea; }
.capture figcaption { margin-top: 5px; color: #425248; }
table { width: 100%; border-collapse: collapse; margin: 8px 0 14px; break-inside: auto; }
caption { text-align: left; font-weight: 700; padding: 4px 0; }
th, td { border: 1px solid #aebdb3; padding: 5px 7px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { background: #e8efe9; }
tr { break-inside: avoid; }
ul { margin: 6px 0 10px; padding-left: 22px; }
.notice { border-left: 4px solid #9b6a20; background: #fff8e8; padding: 8px 10px; }
footer { margin-top: 28px; border-top: 1px solid #aebdb3; padding-top: 8px; color: #4c5b51; font-size: 8.5pt; }
@page { size: auto; margin: 14mm; }
@media print {
  main { max-width: none; padding: 0; }
  a { color: inherit; text-decoration: none; }
  h2 { break-before: auto; }
}
`;

export function renderTerrainReportHtml(report: TerrainReport): RenderedTerrainReportHtml {
  validateRenderableReport(report);
  const title = `${report.reportType === 'parcel' ? 'Parcel' : 'Project'} report — ${report.project.name}`;
  const html = `<!doctype html>
<html lang="en" data-land-terrain-report-schema="${report.schemaVersion}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'">
  <title>${escapeHtml(title)}</title>
  <style>${PRINT_STYLES}</style>
</head>
<body>
<main>
  <header>
    <h1>${escapeHtml(title)}</h1>
    <p class="meta">Generated ${escapeHtml(report.generatedAt)} by Land Terrain Workspace ${escapeHtml(report.applicationVersion)}</p>
    <p><span class="badge">${escapeHtml(report.terrain.classification)}</span> Active terrain: ${escapeHtml(report.terrain.name)}</p>
  </header>
  ${renderProject(report)}
  ${report.parcel ? renderParcel(report) : ''}
  ${renderCapture(report)}
  ${renderTerrain(report)}
  ${renderOperational(report)}
  ${renderAcquisitions(report)}
  ${renderVerifications(report)}
  ${renderObservations(report)}
  ${renderWorkItems(report)}
  ${renderNotes(report)}
  ${renderWarnings(report)}
  ${renderDisclaimers(report)}
  <footer>Report schema ${report.schemaVersion} · Report ID ${escapeHtml(report.reportId)} · This exported report is not a complete <code>.ltwproj</code> backup.</footer>
</main>
</body>
</html>`;
  assertNoRemoteResource(html);
  const utf8Bytes = new TextEncoder().encode(html).byteLength;
  if (utf8Bytes > REPORT_OUTPUT_LIMITS.htmlBytes) {
    throw new Error(
      `Rendered report is ${utf8Bytes.toLocaleString()} bytes, exceeding the ${REPORT_OUTPUT_LIMITS.htmlBytes.toLocaleString()}-byte HTML limit.`,
    );
  }
  return Object.freeze({
    html,
    utf8Bytes,
    fingerprint: fingerprintText(html),
  });
}

function renderProject(report: TerrainReport): string {
  return `<section aria-labelledby="project-heading">
    <h2 id="project-heading">Project</h2>
    <table>
      <caption>Project identity</caption>
      <tbody>
        ${row('Project ID', report.project.id)}
        ${row('Name', report.project.name)}
        ${row('Description', report.project.description || 'No description')}
        ${row('Created', report.project.createdAt)}
        ${row('Updated', report.project.updatedAt)}
      </tbody>
    </table>
  </section>`;
}

function renderParcel(report: TerrainReport): string {
  const parcel = report.parcel!;
  return `<section aria-labelledby="parcel-heading">
    <h2 id="parcel-heading">Selected parcel</h2>
    <table>
      <caption>Parcel geometry summary</caption>
      <tbody>
        ${row('Parcel ID', parcel.id)}
        ${row('Name', parcel.name)}
        ${row('Description', parcel.description ?? 'No description')}
        ${row('Status', parcel.status)}
        ${row('Tags', parcel.tags.join(', ') || 'None')}
        ${row('Distinct vertices', String(parcel.vertexCount))}
        ${row('Coordinate extent', `${number(parcel.coordinateBounds.minimumX)}, ${number(parcel.coordinateBounds.minimumY)} to ${number(parcel.coordinateBounds.maximumX)}, ${number(parcel.coordinateBounds.maximumY)}`)}
        ${rowHtml('Planar area', parcel.area.status === 'available' ? `${number(parcel.area.value.squareUnits)} ${escapeHtml(parcel.area.value.squareUnitLabel)} (${number(parcel.area.value.acres)} acres)<br><span class="meta">${escapeHtml(parcel.area.value.warning)}</span>` : unavailableHtml(parcel.area))}
        ${rowHtml('Planar perimeter', parcel.perimeter.status === 'available' ? `${number(parcel.perimeter.value.value)} ${escapeHtml(parcel.perimeter.value.unit)}<br><span class="meta">${escapeHtml(parcel.perimeter.value.warning)}</span>` : unavailableHtml(parcel.perimeter))}
      </tbody>
    </table>
  </section>`;
}

function renderCapture(report: TerrainReport): string {
  const capture = report.capture;
  return `<section aria-labelledby="capture-heading">
    <h2 id="capture-heading">Terrain/map capture</h2>
    <figure class="capture">
      <img src="${capture.pngDataUrl}" width="${capture.width}" height="${capture.height}" alt="${escapeHtml(capture.alternativeText)}">
      <figcaption>${escapeHtml(capture.legend.representedValue)}; ${renderValue(capture.legend.units)}. No-data appearance: ${escapeHtml(capture.legend.noDataAppearance)}. Display-only style: yes.</figcaption>
    </figure>
    <table>
      <caption>Capture binding and presentation</caption>
      <tbody>
        ${row('Captured', capture.capturedAt)}
        ${row('View mode', capture.viewMode)}
        ${row('Orientation', reportCaptureOrientationLabel(capture.cameraFraming.orientation))}
        ${row('Camera position', capture.cameraFraming.position.map(number).join(', '))}
        ${row('Camera target', capture.cameraFraming.target.map(number).join(', '))}
        ${row('North up', capture.cameraFraming.northUp ? 'Yes' : 'No')}
        ${row('Color ramp', `${capture.colorRamp} (display-only)`)}
        ${row('Wireframe', yesNo(capture.wireframe))}
        ${row('Grid', yesNo(capture.gridVisible))}
        ${row('Terrain opacity', number(capture.terrainOpacity))}
        ${row('Vertical exaggeration', `${number(capture.verticalExaggeration)}× (display-only)`)}
        ${row('Parcel overlay', capture.parcelOverlayVisible ? `Visible at ${number(capture.parcelOverlayOpacity)} opacity` : 'Hidden')}
      </tbody>
    </table>
  </section>`;
}

function reportCaptureOrientationLabel(orientation: ReportCaptureOrientation): string {
  switch (orientation) {
    case 'perspective':
      return 'Perspective';
    case 'orthographic-grid-up':
      return 'Orthographic — raster/grid up';
    case 'orthographic-north-up':
      return 'Orthographic — north up';
  }
}

function renderTerrain(report: TerrainReport): string {
  const terrain = report.terrain;
  const statistics = terrain.statistics;
  const slope = terrain.slope;
  const provenance = terrain.provenance;
  return `<section aria-labelledby="terrain-heading">
    <h2 id="terrain-heading">Terrain and provenance</h2>
    <table>
      <caption>Active terrain</caption>
      <tbody>
        ${row('Layer ID', terrain.id)}
        ${row('Layer name', terrain.name)}
        ${row('Classification', terrain.classification)}
        ${row('Source', terrain.sourceName)}
        ${row('Source filename', terrain.sourceFilename)}
        ${row(terrain.provenance.classification === 'Derived' ? 'Derived identity fingerprint' : 'Source fingerprint', terrain.sourceFingerprint)}
        ${row('Dimensions', `${terrain.dimensions[0]} columns × ${terrain.dimensions[1]} rows`)}
        ${rowHtml('Bounds (west, south, east, north)', renderNumericTuple(terrain.bounds))}
        ${rowHtml('Affine transform (a, b, c, d, e, f)', renderNumericTuple(terrain.transform))}
        ${rowHtml('Cell size (x, y)', renderNumericTuple(terrain.cellSize))}
        ${rowHtml('CRS', renderValue(terrain.crs))}
        ${rowHtml('Horizontal units', renderValue(terrain.horizontalUnits))}
        ${rowHtml('Elevation units', renderValue(terrain.elevationUnits))}
        ${row('Valid / no-data cells', `${statistics.validCellCount} / ${statistics.missingCellCount}`)}
        ${row('Minimum elevation', nullableNumber(statistics.minimum))}
        ${row('Maximum elevation', nullableNumber(statistics.maximum))}
        ${row('Mean elevation', nullableNumber(statistics.mean))}
        ${rowHtml('Slope summary', slope.status === 'available' ? `${number(slope.value.minimumDegrees)}° minimum; ${number(slope.value.maximumDegrees)}° maximum; ${number(slope.value.meanDegrees)}° mean across ${slope.value.sampleCount} defensible samples` : `<span class="unavailable">Unavailable: ${escapeHtml(slope.warning)}</span>`)}
      </tbody>
    </table>
    ${provenance.classification === 'Derived' ? `<h3>Derived method</h3><table><tbody>${row('Method', provenance.method.name)}${row('Method version', provenance.method.version)}${row('Parameters', stableParameterText(provenance.method.parameters))}${row('Generated', provenance.generatedAt)}${row('Source fingerprint', provenance.sourceFingerprint ?? 'Unavailable in this legacy Derived record')}${row('Result content fingerprint', provenance.resultContentFingerprint ?? 'Unavailable in this legacy Derived record')}${row('Changed / unresolved cells', provenance.changedCellCount === undefined || provenance.unresolvedCellCount === undefined ? 'Unavailable in this legacy Derived record' : `${provenance.changedCellCount} / ${provenance.unresolvedCellCount}`)}${row('Units', provenance.units)}${row('Source layers', provenance.sourceLayerIds.join(', '))}</tbody></table>` : ''}
    <h3>Lineage</h3>
    ${terrain.lineage.length ? `<table><thead><tr><th scope="col">Layer</th><th scope="col">Classification</th><th scope="col">Fingerprint</th></tr></thead><tbody>${terrain.lineage.map((layer) => `<tr><td>${escapeHtml(layer.name)}<br><span class="meta">${escapeHtml(layer.id)}</span></td><td>${escapeHtml(layer.classification)}</td><td>${escapeHtml(layer.fingerprint)}</td></tr>`).join('')}</tbody></table>` : '<p class="unavailable">No source lineage layer is available in this project.</p>'}
  </section>`;
}

function renderNumericTuple(value: ReportValue<readonly number[]>): string {
  if (value.status === 'unavailable') {
    return `<span class="unavailable">Unavailable (${escapeHtml(value.state)}): ${escapeHtml(value.reason)}</span>`;
  }
  return escapeHtml(value.value.map(number).join(', '));
}

function renderOperational(report: TerrainReport): string {
  const operational = report.operational;
  if (!operational) {
    return '<section aria-labelledby="operational-heading"><h2 id="operational-heading">Operational map context</h2><p>Operational context was not included by explicit report choice.</p></section>';
  }
  const selected = operational.selectedFeature;
  const profile = operational.selectedTerrainProfile;
  return `<section aria-labelledby="operational-heading">
    <h2 id="operational-heading">Operational map context</h2>
    <table><tbody>
      ${row('Overlay fingerprint', operational.overlayFingerprint)}
      ${row('Project CRS', operational.projectCrs ?? 'Unavailable')}
      ${row('Visible layers / features', `${operational.visibleLayerCount} / ${operational.visibleFeatureCount}`)}
      ${row('Included / omitted feature summaries', `${operational.includedFeatureCount} / ${operational.omittedFeatureCount}`)}
    </tbody></table>
    <h3>Visible layers</h3>
    ${
      operational.layers.length
        ? `<table><thead><tr><th scope="col">Layer</th><th scope="col">Provenance</th><th scope="col">Features</th><th scope="col">CRS / transform</th><th scope="col">Fingerprint</th></tr></thead><tbody>${operational.layers
            .map(
              (layer) =>
                `<tr><td>${escapeHtml(layer.name)}<br><span class="meta">${escapeHtml(layer.id)}</span></td><td>${escapeHtml(layer.provenance)}</td><td>${layer.featureCount}</td><td>${escapeHtml(layer.sourceCrs ?? 'project coordinates')} → ${escapeHtml(layer.projectCrs ?? 'unknown project CRS')}<br><span class="meta">${escapeHtml(layer.transform ?? 'no transform')}</span></td><td>${escapeHtml(layer.layerFingerprint)}</td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<p>No operational layers are currently visible.</p>'
    }
    <h3>Bounded feature summary</h3>
    ${
      operational.features.length
        ? `<table><thead><tr><th scope="col">Feature</th><th scope="col">Category / status</th><th scope="col">Geometry</th><th scope="col">Measurements</th><th scope="col">Linked context</th></tr></thead><tbody>${operational.features
            .map(
              (feature) =>
                `<tr><td>${escapeHtml(feature.name)}<br><span class="meta">${escapeHtml(feature.id)}</span></td><td>${escapeHtml(feature.category)} / ${escapeHtml(feature.status)}<br><span class="meta">${escapeHtml(feature.provenance)}</span></td><td>${escapeHtml(feature.geometryType)}<br><span class="meta">${escapeHtml(feature.geometryFingerprint)}</span></td><td>${renderOperationalMeasurements(feature.measurements)}</td><td>${feature.linkedObservationIds.length} observations; ${feature.linkedOpenWorkItemIds.length} open work items; ${feature.linkedNoteIds.length} notes</td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<p>No visible operational features are included.</p>'
    }
    ${
      selected
        ? `<h3>Selected feature</h3><table><tbody>${row('Feature', `${selected.name} (${selected.id})`)}${row('Category / status', `${selected.category} / ${selected.status}`)}${row('Geometry fingerprint', selected.geometryFingerprint)}${row('Source geometry fingerprint', selected.sourceGeometryFingerprint ?? 'Not imported')}${rowHtml('Measurements', renderOperationalMeasurements(selected.measurements))}</tbody></table>`
        : '<p>No operational feature is selected.</p>'
    }
    ${
      profile
        ? profile.status === 'available'
          ? `<h3>Selected line terrain profile</h3><table><tbody>${row('Method', `${profile.method}@${profile.methodVersion}`)}${row('Terrain fingerprint', profile.terrainSourceFingerprint)}${row('Samples', `${profile.sampleCount} at ${number(profile.sampleSpacing)} ${profile.horizontalUnit}`)}${row('Resolved / unresolved distance', `${number(profile.resolvedDistance)} / ${number(profile.unresolvedDistance)} ${profile.horizontalUnit}`)}${row('Ascent / descent', `${nullableNumber(profile.ascent)} / ${nullableNumber(profile.descent)} ${profile.horizontalUnit}`)}${row('Mean / maximum absolute grade', `${nullableNumber(profile.meanGradePercent)}% / ${nullableNumber(profile.maximumAbsoluteGradePercent)}%`)}</tbody></table>`
          : `<p class="unavailable">Selected terrain profile unavailable: ${escapeHtml(profile.reason)}</p>`
        : ''
    }
    <p class="notice">${operational.limitations.map(escapeHtml).join(' ')}</p>
  </section>`;
}

function renderOperationalMeasurements(measurements: OperationalFeatureMeasurements): string {
  const values = [
    measurements.coordinates.status === 'available'
      ? `Coordinates ${number(measurements.coordinates.x)}, ${number(measurements.coordinates.y)} ${measurements.coordinates.unit}`
      : null,
    operationalMeasurementText('Length', measurements.length),
    operationalMeasurementText('Perimeter', measurements.perimeter),
    operationalMeasurementText('Area', measurements.area),
  ].filter((value): value is string => Boolean(value));
  return values.length ? values.map(escapeHtml).join('<br>') : 'No defensible measurement';
}

function operationalMeasurementText(
  label: string,
  measurement: OperationalMeasurementValue,
): string | null {
  return measurement.status === 'available'
    ? `${label} ${number(measurement.value)} ${measurement.unit}`
    : null;
}

function renderAcquisitions(report: TerrainReport): string {
  if (!report.acquisitions.length)
    return '<section aria-labelledby="acquisition-heading"><h2 id="acquisition-heading">Acquisition provenance</h2><p>No USGS acquisition record is linked to this terrain source.</p></section>';
  return `<section aria-labelledby="acquisition-heading">
    <h2 id="acquisition-heading">Acquisition provenance</h2>
    ${report.acquisitions
      .map(
        (record) => `<article><h3>${escapeHtml(record.serviceIdentity)}</h3><table><tbody>
          ${row('Provider / mode', `${record.provider} / ${record.mode}`)}
          ${row('Product', record.productTitle ?? record.productId ?? 'Bounded server-generated extract')}
          ${row('Product family', record.productFamily ?? 'Not applicable')}
          ${row('Query AOI (WGS84)', `${number(record.queryAoi.west)}, ${number(record.queryAoi.south)}, ${number(record.queryAoi.east)}, ${number(record.queryAoi.north)}`)}
          ${row('Raster size', `${record.dimensions[0]} × ${record.dimensions[1]}`)}
          ${row('Target cell size', record.requestedCellSize === null ? 'Not requested; original published product retained' : `${number(record.requestedCellSize)} metres`)}
          ${row('Requested output CRS', record.requestedOutputCrs ?? 'None; no reprojection requested')}
          ${row('Actual terrain CRS', record.actualOutputCrs ?? 'Unavailable')}
          ${row('Provider-reported service CRS', record.providerReportedServiceCrs ?? 'Not applicable')}
          ${row('Resampling', record.resamplingMethod)}
          ${row('Acquired', record.acquiredAt)}
          ${row('Source publication date', record.publicationDate ?? 'Unavailable')}
          ${row('Source acquisition date', record.sourceAcquisitionDate ?? 'Unavailable')}
          ${row('Response bytes', String(record.responseBytes))}
          ${row('Final provider host', record.finalOriginHost)}
          ${row('Source fingerprint', record.sourceFingerprint)}
          ${row('Attribution', record.attribution)}
        </tbody></table></article>`,
      )
      .join('')}
  </section>`;
}

function renderVerifications(report: TerrainReport): string {
  return `<section aria-labelledby="verification-heading">
    <h2 id="verification-heading">EPQS reference checks</h2>
    ${
      report.verifications.length
        ? `<table><thead><tr><th scope="col">Queried</th><th scope="col">Coordinate</th><th scope="col">EPQS elevation</th><th scope="col">Imported terrain comparison</th><th scope="col">Source</th></tr></thead><tbody>${report.verifications
            .map(
              (record) =>
                `<tr><td>${escapeHtml(record.queriedAt)}</td><td>${record.requestedCoordinate.map(number).join(', ')}</td><td>${number(record.elevation)} ${escapeHtml(record.units)}</td><td>${record.terrainElevation === null ? '<span class="unavailable">Unavailable</span>' : number(record.terrainElevation)}</td><td>${escapeHtml(record.rasterId ?? 'Unavailable')}<br><span class="meta">${escapeHtml(record.warning)}</span></td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<p>No EPQS verification records are linked to the relevant Imported source.</p>'
    }
  </section>`;
}

function renderObservations(report: TerrainReport): string {
  return `<section aria-labelledby="observations-heading">
    <h2 id="observations-heading">User observations</h2>
    ${
      report.observations.length
        ? `<table><thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Title</th><th scope="col">Observed content</th></tr></thead><tbody>${report.observations
            .map(
              (record) =>
                `<tr><td>${escapeHtml(record.observedAt)}</td><td>${escapeHtml(record.observationType)} · ${escapeHtml(record.provenance)}</td><td>${escapeHtml(record.title)}</td><td class="pre">${escapeHtml(record.content)}</td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<p>No observations are included.</p>'
    }
  </section>`;
}

function renderWorkItems(report: TerrainReport): string {
  return `<section aria-labelledby="work-heading">
    <h2 id="work-heading">Open work items</h2>
    ${
      report.openWorkItems.length
        ? `<table><thead><tr><th scope="col">Status</th><th scope="col">Priority</th><th scope="col">Title</th><th scope="col">Description</th><th scope="col">Due</th></tr></thead><tbody>${report.openWorkItems
            .map(
              (record) =>
                `<tr><td>${escapeHtml(record.status)}</td><td>${escapeHtml(record.priority)}</td><td>${escapeHtml(record.title)}</td><td class="pre">${escapeHtml(record.description)}</td><td>${escapeHtml(record.dueAt ?? 'Not set')}</td></tr>`,
            )
            .join('')}</tbody></table>`
        : '<p>No open work items are included.</p>'
    }
  </section>`;
}

function renderNotes(report: TerrainReport): string {
  if (!report.notesIncluded)
    return '<section aria-labelledby="notes-heading"><h2 id="notes-heading">Notes</h2><p>Notes were not included by explicit report choice.</p></section>';
  return `<section aria-labelledby="notes-heading"><h2 id="notes-heading">Included notes</h2>${
    report.notes.length
      ? report.notes
          .map(
            (note) =>
              `<article><h3>${escapeHtml(note.title)}</h3><p class="meta">${escapeHtml(note.occurredAt)}</p><p class="pre">${escapeHtml(note.content)}</p></article>`,
          )
          .join('')
      : '<p>No matching notes exist.</p>'
  }</section>`;
}

function renderWarnings(report: TerrainReport): string {
  return `<section aria-labelledby="warnings-heading"><h2 id="warnings-heading">Warnings and limitations</h2>${
    report.warnings.length
      ? `<ul>${report.warnings.map((warning) => `<li><strong>${escapeHtml(warning.scope)}:</strong> ${escapeHtml(warning.message)}</li>`).join('')}</ul>`
      : '<p>No additional project, source, parcel, operational, acquisition, or analysis warning was recorded.</p>'
  }</section>`;
}

function renderDisclaimers(report: TerrainReport): string {
  return `<section class="notice" aria-labelledby="disclaimers-heading"><h2 id="disclaimers-heading">Required limitations</h2><ul>${report.disclaimers.map((value) => `<li>${escapeHtml(value)}</li>`).join('')}</ul></section>`;
}

function validateRenderableReport(report: TerrainReport): void {
  if (report.schemaVersion !== TERRAIN_REPORT_SCHEMA_VERSION)
    throw new Error(`Report schema version ${String(report.schemaVersion)} is unsupported.`);
  const normalizedCapture = createTerrainReportCapture(report.capture);
  if (normalizedCapture.captureId !== report.capture.captureId)
    throw new Error('Report capture identity is invalid.');
  if (
    report.capture.projectId !== report.project.id ||
    report.capture.activeTerrainLayerId !== report.terrain.id ||
    report.capture.terrainFingerprint !== report.terrain.sourceFingerprint
  )
    throw new Error('Report capture binding does not match the report project and terrain.');
  if (
    (report.reportType === 'parcel' &&
      (!report.parcel || report.capture.selectedParcelId !== report.parcel.id)) ||
    (report.reportType === 'project' && report.parcel !== null)
  )
    throw new Error('Report parcel state is inconsistent with its capture binding.');
  if (!REQUIRED_REPORT_DISCLAIMERS.every((value) => report.disclaimers.includes(value)))
    throw new Error('Report is missing one or more required disclaimers.');
  const records =
    report.acquisitions.length +
    report.verifications.length +
    report.observations.length +
    report.openWorkItems.length +
    report.notes.length;
  if (records > REPORT_OUTPUT_LIMITS.includedRecords)
    throw new Error('Report exceeds the supported included-record limit.');
}

function row(label: string, value: string): string {
  return `<tr><th scope="row">${escapeHtml(label)}</th><td class="pre">${escapeHtml(value)}</td></tr>`;
}

function rowHtml(label: string, value: string): string {
  return `<tr><th scope="row">${escapeHtml(label)}</th><td>${value}</td></tr>`;
}

function renderValue<T>(value: ReportValue<T>): string {
  return value.status === 'available' ? escapeHtml(String(value.value)) : unavailableHtml(value);
}

function unavailableHtml(value: Extract<ReportValue<unknown>, { status: 'unavailable' }>): string {
  return `<span class="unavailable">Unavailable (${escapeHtml(value.state)}): ${escapeHtml(value.reason)}</span>`;
}

function stableParameterText(
  parameters: Readonly<Record<string, string | number | boolean | null>>,
): string {
  return Object.keys(parameters)
    .sort()
    .map((key) => `${key}=${String(parameters[key])}`)
    .join(', ');
}

function nullableNumber(value: number | null): string {
  return value === null ? 'Unavailable' : number(value);
}

function number(value: number): string {
  if (!Number.isFinite(value)) return 'Unavailable';
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

function yesNo(value: boolean): string {
  return value ? 'Visible / enabled' : 'Hidden / disabled';
}

function escapeHtml(value: string): string {
  const withoutControls = [...value]
    .map((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127
        ? '�'
        : character;
    })
    .join('');
  return withoutControls
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function assertNoRemoteResource(html: string): void {
  const resourceAttributes = [...html.matchAll(/\b(?:src|href)="([^"]+)"/gi)].map(
    (match) => match[1],
  );
  if (resourceAttributes.some((value) => !value.startsWith('data:image/png;base64,')))
    throw new Error('Rendered report contains a non-embedded resource reference.');
  if (/<script\b|<iframe\b|<object\b|<embed\b|<form\b/i.test(html))
    throw new Error('Rendered report contains an executable or navigable HTML element.');
}
