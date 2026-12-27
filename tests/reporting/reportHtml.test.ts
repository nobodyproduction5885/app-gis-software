import { createLandProject, type LandProject } from '../../src/domain/project';
import { createTerrainDataset, type TerrainDataset } from '../../src/domain/terrain';
import { buildTerrainReport } from '../../src/reporting/reportBuilder';
import { renderTerrainReportHtml } from '../../src/reporting/reportHtml';
import type { TerrainReport, TerrainReportCaptureInput } from '../../src/reporting/reportModel';
import { createProjectFixture } from '../helpers/projectFixture';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=';

describe('self-contained terrain report HTML', () => {
  it('renders deterministic accessible printable HTML with no external dependency', () => {
    const report = reportFixture();
    const first = renderTerrainReportHtml(report);
    const second = renderTerrainReportHtml(report);
    const document = new DOMParser().parseFromString(first.html, 'text/html');

    expect(second).toEqual(first);
    expect(first.utf8Bytes).toBe(new TextEncoder().encode(first.html).byteLength);
    expect(first.fingerprint).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dataset.landTerrainReportSchema).toBe('1');
    expect(document.querySelector('main h1')).toBeTruthy();
    expect(document.querySelector('figure img[alt]')).toBeTruthy();
    expect(document.querySelectorAll('table th[scope]').length).toBeGreaterThan(10);
    expect(document.querySelector('meta[http-equiv="Content-Security-Policy"]')).toBeTruthy();
    expect(first.html).toContain('@media print');
    expect(first.html).toContain('display-only');
    expect(first.html).toContain('Affine transform (a, b, c, d, e, f)');
    expect(first.html).toContain('Cell size (x, y)');
    expect(first.html).toContain('Orthographic — north up');
    expect(first.html).toContain('<th scope="row">North up</th><td class="pre">Yes</td>');
    expect(first.html).toContain('not a complete <code>.ltwproj</code> backup');
    expect(first.html).not.toMatch(/\b(?:src|href)="https?:/i);
    expect(first.html).not.toMatch(/<script\b|<iframe\b|<object\b|<embed\b|<form\b/i);
  });

  it('escapes hostile project, parcel, record, product, warning, and capture text', () => {
    const project = maliciousDomainProject();
    const built = buildTerrainReport({
      ...reportOptions(project, {
        ...captureInput(project),
        alternativeText: 'Terrain" onerror="alert(1)',
      }),
      includeNotes: true,
      reportType: 'parcel',
      parcelId: 'parcel-north',
    });
    const report = structuredClone(built) as unknown as MutableReport;
    report.warnings.push({ scope: 'terrain', message: '<iframe src="file:///private">' });
    report.acquisitions.push({
      id: 'unsafe-display-only-acquisition',
      provider: 'USGS',
      mode: 'published-product',
      serviceIdentity: 'TNMAccess',
      productId: 'product-1',
      productTitle: '<script>alert("product")</script>',
      productFamily: 'one-metre',
      queryAoi: { west: -93.1, south: 44.9, east: -93.09, north: 44.91 },
      requestedCellSize: null,
      dimensions: [2, 2],
      requestedOutputCrs: null,
      actualOutputCrs: 'EPSG:32615',
      providerReportedServiceCrs: null,
      resamplingMethod: 'none',
      acquiredAt: '2026-08-12T12:00:00.000Z',
      publicationDate: null,
      sourceAcquisitionDate: null,
      responseBytes: 512,
      finalOriginHost: 'prd-tnm.s3.amazonaws.com',
      sourceFingerprint: 'fnv1a64:source',
      attribution: 'USGS',
      warnings: [],
      limitations: [],
    });

    const rendered = renderTerrainReportHtml(report as unknown as TerrainReport);
    const document = new DOMParser().parseFromString(rendered.html, 'text/html');

    expect(rendered.html).not.toMatch(/<script\b|<iframe\b|<style>body|<svg\b|<a href=/i);
    expect(rendered.html).toContain('&lt;script&gt;alert(&quot;project&quot;)&lt;/script&gt;');
    expect(rendered.html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(document.querySelectorAll('[onerror],[onload]').length).toBe(0);
    const image = document.querySelector('figure img');
    expect(image?.getAttribute('alt')).toBe('Terrain" onerror="alert(1)');
    expect([...document.querySelectorAll('[src],[href]')]).toEqual([image]);
  });

  it('removes a local path from the source filename while preserving the leaf filename', () => {
    const project = maliciousDomainProject();
    const rendered = renderTerrainReportHtml(
      buildTerrainReport({
        ...reportOptions(project, captureInput(project)),
        reportType: 'project',
      }),
    );

    expect(rendered.html).toContain('private-source.tif');
    expect(rendered.html).not.toContain('Users\\PrivateOwner');
    expect(rendered.html).not.toContain('file:///');
  });

  it('distinguishes Derived identity from unavailable legacy result-content evidence', () => {
    const report = structuredClone(reportFixture()) as unknown as MutableReport & {
      terrain: { provenance: { resultContentFingerprint?: string } };
    };
    delete report.terrain.provenance.resultContentFingerprint;

    const rendered = renderTerrainReportHtml(report as unknown as TerrainReport);

    expect(rendered.html).toContain(
      '<th scope="row">Result content fingerprint</th><td class="pre">Unavailable in this legacy Derived record</td>',
    );
    expect(rendered.html).toContain('Derived identity fingerprint');
  });

  it('rejects tampered capture identity, media type, schema, or required disclaimers', () => {
    const report = structuredClone(reportFixture()) as unknown as MutableReport;
    report.capture.pngDataUrl = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
    expect(() => renderTerrainReportHtml(report as unknown as TerrainReport)).toThrow(
      /PNG data URL/i,
    );

    const badIdentity = structuredClone(reportFixture()) as unknown as MutableReport;
    badIdentity.capture.captureId = 'capture-forged';
    expect(() => renderTerrainReportHtml(badIdentity as unknown as TerrainReport)).toThrow(
      /capture identity/i,
    );

    const future = structuredClone(reportFixture()) as unknown as MutableReport;
    future.schemaVersion = 99;
    expect(() => renderTerrainReportHtml(future as unknown as TerrainReport)).toThrow(
      /schema version/i,
    );

    const missingDisclaimer = structuredClone(reportFixture()) as unknown as MutableReport;
    missingDisclaimer.disclaimers.pop();
    expect(() => renderTerrainReportHtml(missingDisclaimer as unknown as TerrainReport)).toThrow(
      /required disclaimers/i,
    );
  });

  it('fails closed when escaped output exceeds the HTML byte budget', () => {
    const project = createLandProject({
      ...createProjectFixture(),
      description: '&'.repeat(1_700_000),
    });
    const report = buildTerrainReport({
      ...reportOptions(project, captureInput(project)),
      reportType: 'project',
    });

    expect(() => renderTerrainReportHtml(report)).toThrow(/HTML limit/i);
  });
});

function reportFixture(): TerrainReport {
  const project = createProjectFixture();
  return buildTerrainReport({
    ...reportOptions(project, captureInput(project)),
    reportType: 'parcel',
    parcelId: 'parcel-north',
    includeNotes: true,
  });
}

function reportOptions(project: LandProject, capture: TerrainReportCaptureInput) {
  return {
    project,
    reportType: 'project' as const,
    projectContentRevision: 2,
    projectSessionGeneration: 3,
    capture,
    applicationVersion: '0.5.0-rc.1',
    clock: () => '2026-08-12T12:30:00.000Z',
  };
}

function captureInput(project: LandProject): TerrainReportCaptureInput {
  const terrain = activeTerrain(project);
  return {
    projectId: project.id,
    projectContentRevision: 2,
    projectSessionGeneration: 3,
    activeTerrainLayerId: terrain.id,
    terrainFingerprint: terrain.source.fingerprint,
    viewMode: project.settings.viewMode,
    cameraFraming: {
      viewMode: project.settings.viewMode,
      orientation:
        project.settings.viewMode === 'orthographic-2d' ? 'orthographic-north-up' : 'perspective',
      position: [1, 2, 3],
      target: [0, 0, 0],
      zoom: 1,
      northUp: project.settings.viewMode === 'orthographic-2d',
    },
    colorRamp: project.settings.colorRamp,
    wireframe: project.settings.wireframe,
    gridVisible: project.settings.gridVisible,
    terrainOpacity: project.settings.terrainOpacity,
    verticalExaggeration: project.settings.verticalExaggeration,
    selectedParcelId: project.settings.selectedParcelId,
    parcelOverlayVisible: project.settings.parcelOverlayVisible,
    parcelOverlayOpacity: project.settings.parcelOverlayOpacity,
    legend: {
      representedValue: 'Elevation',
      units: { status: 'available', value: 'metres' },
      displayOnly: true,
      noDataAppearance: 'Transparent holes',
    },
    capturedAt: '2026-08-12T12:00:00.000Z',
    width: 640,
    height: 360,
    pngDataUrl: PNG_DATA_URL,
    alternativeText: 'Terrain and parcel overlay.',
  };
}

function maliciousDomainProject(): LandProject {
  const fixture = createProjectFixture();
  const source = fixture.terrainLayers[0];
  const terrain = createTerrainDataset({
    ...source,
    id: 'terrain-source',
    source: {
      ...source.source,
      filename: 'C:\\Samples\\Demo\\private-source.tif?temporary=secret',
    },
    warnings: ['<img src=x onerror="warning()">'],
  });
  return createLandProject({
    ...fixture,
    name: '<script>alert("project")</script>',
    terrainLayers: [terrain],
    activeTerrainLayerId: terrain.id,
    parcels: fixture.parcels.map((parcel) => ({
      ...parcel,
      name: '<img src=x onerror="alert(1)">',
    })),
    observations: fixture.observations.map((record) => ({
      ...record,
      title: '<style>body{display:none}</style>',
      content: '<svg onload=alert(1)>observed</svg>',
    })),
    notes: fixture.notes.map((record) => ({
      ...record,
      content: '<a href="https://attacker.invalid">note</a>',
    })),
    workItems: fixture.workItems.map((record) => ({
      ...record,
      description: '</td><script>alert("work")</script>',
    })),
    settings: fixture.settings,
  });
}

function activeTerrain(project: LandProject): TerrainDataset {
  const terrain = project.terrainLayers.find((layer) => layer.id === project.activeTerrainLayerId);
  if (!terrain) throw new Error('Test project has no active terrain.');
  return terrain;
}

type MutableReport = {
  -readonly [Key in keyof TerrainReport]: TerrainReport[Key] extends readonly (infer Entry)[]
    ? Array<Entry extends object ? { -readonly [Field in keyof Entry]: Entry[Field] } : Entry>
    : TerrainReport[Key] extends object
      ? { -readonly [Field in keyof TerrainReport[Key]]: TerrainReport[Key][Field] }
      : TerrainReport[Key];
};
