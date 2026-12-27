import { createLandProject, projectWithChanges, type LandProject } from '../../src/domain/project';
import { createNote, createObservation, createWorkItem } from '../../src/domain/records';
import {
  createTerrainAcquisition,
  createTerrainVerification,
} from '../../src/domain/usgsAcquisition';
import {
  createTerrainDataset,
  unknownMetadata,
  type TerrainDataset,
} from '../../src/domain/terrain';
import {
  USGS_IMAGE_SERVICE,
  USGS_PRODUCT_ORIGIN,
  USGS_TNM_API,
} from '../../src/integrations/usgs/constants';
import { buildTerrainReport, createTerrainReportCapture } from '../../src/reporting/reportBuilder';
import { renderTerrainReportHtml } from '../../src/reporting/reportHtml';
import {
  REPORT_OUTPUT_LIMITS,
  TERRAIN_REPORT_SCHEMA_VERSION,
  type TerrainReportCaptureInput,
} from '../../src/reporting/reportModel';
import { createProjectFixture, FIXED_TIME } from '../helpers/projectFixture';
import { createOperationalProjectFixture } from '../helpers/operationalFixture';

const GENERATED_AT = '2026-08-12T12:30:00.000Z';
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=';

describe('terrain report domain', () => {
  it('builds a deterministic immutable whole-project report without mutating terrain', () => {
    const project = importedProject();
    const terrain = activeTerrain(project);
    const elevationIdentity = terrain.elevations;
    const maskIdentity = terrain.noData.mask;
    const options = reportOptions(project, 'project');

    const first = buildTerrainReport(options);
    const second = buildTerrainReport(options);

    expect(first).toEqual(second);
    expect(first.reportId).toBe(second.reportId);
    expect(first.schemaVersion).toBe(TERRAIN_REPORT_SCHEMA_VERSION);
    expect(first.reportType).toBe('project');
    expect(first.parcel).toBeNull();
    expect(first.terrain.classification).toBe('Imported');
    expect(first.terrain.statistics).toMatchObject({
      validCellCount: 3,
      missingCellCount: 1,
      minimum: 0,
      maximum: 3,
    });
    expect(first.terrain.slope.status).toBe('unavailable');
    expect(first.observations).toHaveLength(1);
    expect(first.openWorkItems).toHaveLength(1);
    expect(first.notes).toEqual([]);
    expect(first.notesIncluded).toBe(false);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.capture.cameraFraming.position)).toBe(true);
    expect(Object.isFrozen(first.terrain.statistics)).toBe(true);
    expect(terrain.elevations).toBe(elevationIdentity);
    expect(terrain.noData.mask).toBe(maskIdentity);
  });

  it('builds a selected-parcel report with projected area, perimeter, and explicit notes', () => {
    const project = createProjectFixture();
    const report = buildTerrainReport({
      ...reportOptions(project, 'parcel'),
      parcelId: 'parcel-north',
      includeNotes: true,
    });

    expect(report.parcel).toMatchObject({
      id: 'parcel-north',
      vertexCount: 4,
      area: {
        status: 'available',
        value: { squareUnits: 10_000, method: 'planar-shoelace' },
      },
      perimeter: { status: 'available', value: { value: 400, method: 'planar-segment-sum' } },
    });
    expect(report.terrain.classification).toBe('Derived');
    expect(report.terrain.sourceFilename).toBe('projected-real.tif');
    expect(report.terrain.provenance).toMatchObject({
      classification: 'Derived',
      method: { name: 'orthogonal-neighbor-mean', version: '1.0.0' },
      sourceLayerIds: ['terrain-source'],
    });
    expect(report.terrain.lineage).toEqual([
      expect.objectContaining({ id: 'terrain-source', classification: 'Imported' }),
    ]);
    expect(report.notes.map((note) => note.id)).toEqual(['note-access']);
    expect(report.observations.map((record) => record.id)).toEqual(['observation-soil']);
    expect(report.openWorkItems.map((record) => record.id)).toEqual(['work-fence']);
  });

  it('binds requested operational overlays, geometry measurements, terrain profile, and linked records', () => {
    const source = createOperationalProjectFixture();
    const featureId = source.operationalFeatures[0].id;
    const linked = projectWithChanges(
      source,
      {
        observations: [
          ...source.observations,
          createObservation({
            id: 'observation-operational',
            observationType: 'infrastructure',
            title: 'Road condition',
            content: 'Synthetic observation.',
            observedAt: FIXED_TIME,
            target: { kind: 'operational-feature', id: featureId },
            createdAt: FIXED_TIME,
            updatedAt: FIXED_TIME,
          }),
        ],
        workItems: [
          ...source.workItems,
          createWorkItem({
            id: 'work-operational',
            title: 'Inspect road',
            description: 'Synthetic work item.',
            status: 'planned',
            priority: 'normal',
            target: { kind: 'operational-feature', id: featureId },
            createdAt: FIXED_TIME,
            updatedAt: FIXED_TIME,
          }),
        ],
        notes: [
          ...source.notes,
          createNote({
            id: 'note-operational',
            title: 'Road note',
            content: 'Synthetic note.',
            occurredAt: FIXED_TIME,
            target: { kind: 'operational-feature', id: featureId },
            createdAt: FIXED_TIME,
            updatedAt: FIXED_TIME,
          }),
        ],
      },
      () => '2026-08-12T11:00:00.000Z',
    );
    const report = buildTerrainReport({
      ...reportOptions(linked, 'project'),
      includeNotes: true,
      includeOperationalContext: true,
    });
    const rendered = renderTerrainReportHtml(report);

    expect(report.operational).toMatchObject({
      visibleLayerCount: 1,
      visibleFeatureCount: 1,
      includedFeatureCount: 1,
      omittedFeatureCount: 0,
      projectCrs: 'EPSG:32615',
      selectedFeature: {
        id: featureId,
        category: 'road',
        geometryType: 'LineString',
        linkedObservationIds: ['observation-operational'],
        linkedOpenWorkItemIds: ['work-operational'],
        linkedNoteIds: ['note-operational'],
        measurements: { length: { status: 'available' } },
      },
      selectedTerrainProfile: { status: 'available', terrainLayerId: 'terrain-derived' },
    });
    expect(report.operational?.overlayFingerprint).toMatch(/^fnv1a64:/);
    expect(report.operational?.layers[0].layerFingerprint).toMatch(/^fnv1a64:/);
    expect(
      report.observations.find((record) => record.id === 'observation-operational'),
    ).toMatchObject({ operationalFeatureId: featureId });
    expect(report.openWorkItems.find((record) => record.id === 'work-operational')).toMatchObject({
      operationalFeatureId: featureId,
    });
    expect(rendered.html).toContain('Operational map context');
    expect(rendered.html).toContain(featureId);
    expect(rendered.html).toContain(report.operational!.overlayFingerprint);
    expect(rendered.html).not.toMatch(/https?:\/\//);
  });

  it('revalidates operational lineage and budgets before report preparation', () => {
    const source = createOperationalProjectFixture();
    const hostile = structuredClone(source) as LandProject;
    const feature = hostile.operationalFeatures[0] as unknown as Record<string, unknown>;
    feature.provenance = {
      ...(feature.provenance as Record<string, unknown>),
      classification: 'Imported',
      sourceFeatureIndex: 0,
    };
    expect(() =>
      buildTerrainReport({
        ...reportOptions(hostile, 'project'),
        includeOperationalContext: true,
      }),
    ).toThrow(/preserve bounded source geometry/i);
  });

  it('renders truthful empty record collections without inventing content', () => {
    const base = importedProject();
    const project = createLandProject({
      ...base,
      parcels: [],
      observations: [],
      notes: [],
      workItems: [],
      attachments: [],
      settings: { ...base.settings, selectedParcelId: null },
    });
    const report = buildTerrainReport({
      ...reportOptions(project, 'project'),
      includeNotes: true,
    });

    expect(report.observations).toEqual([]);
    expect(report.openWorkItems).toEqual([]);
    expect(report.notes).toEqual([]);
    expect(report.notesIncluded).toBe(true);
  });

  it('requires a real selected parcel for a parcel report', () => {
    const project = projectWithChanges(
      createProjectFixture(),
      { settings: { selectedParcelId: null } },
      () => GENERATED_AT,
    );
    expect(() =>
      buildTerrainReport({
        ...reportOptions(project, 'parcel'),
        capture: captureFor(project, { selectedParcelId: null }),
      }),
    ).toThrow(/selected parcel is required/i);
    expect(() =>
      buildTerrainReport({ ...reportOptions(project, 'parcel'), parcelId: 'missing-parcel' }),
    ).toThrow(/does not exist/i);
  });

  it('represents unknown CRS, units, parcel measurements, and slope as unavailable', () => {
    const base = createProjectFixture().terrainLayers[0];
    const reason = 'The source fixture intentionally omits this metadata.';
    const terrain = createTerrainDataset({
      ...base,
      id: 'unknown-terrain',
      source: { ...base.source, fingerprint: 'fnv1a64:unknown-report' },
      crs: unknownMetadata(reason),
      horizontalUnits: unknownMetadata(reason),
      elevationUnits: unknownMetadata(reason),
      bounds: unknownMetadata(reason),
      georeferencing: {
        transform: unknownMetadata(reason),
        cellSize: unknownMetadata(reason),
      },
    });
    const project = createLandProject({
      id: 'unknown-project',
      name: 'Unknown metadata project',
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
      parcels: createProjectFixture().parcels,
      settings: { selectedParcelId: 'parcel-north' },
    });
    const report = buildTerrainReport({
      ...reportOptions(project, 'parcel'),
      parcelId: 'parcel-north',
      capture: captureFor(project, {
        selectedParcelId: 'parcel-north',
        legend: {
          representedValue: 'Elevation',
          units: { status: 'unavailable', state: 'unknown', reason },
          displayOnly: true,
          noDataAppearance: 'Transparent',
        },
      }),
    });

    expect(report.terrain.crs).toEqual({ status: 'unavailable', state: 'unknown', reason });
    expect(report.terrain.horizontalUnits).toEqual({
      status: 'unavailable',
      state: 'unknown',
      reason,
    });
    expect(report.terrain.elevationUnits).toEqual({
      status: 'unavailable',
      state: 'unknown',
      reason,
    });
    expect(report.terrain.bounds).toEqual({ status: 'unavailable', state: 'unknown', reason });
    expect(report.terrain.transform).toEqual({
      status: 'unavailable',
      state: 'unknown',
      reason,
    });
    expect(report.terrain.cellSize).toEqual({
      status: 'unavailable',
      state: 'unknown',
      reason,
    });
    expect(report.parcel?.area).toMatchObject({ status: 'unavailable' });
    expect(report.parcel?.perimeter).toMatchObject({ status: 'unavailable' });
    expect(report.terrain.slope).toMatchObject({ status: 'unavailable' });
  });

  it('preserves complete rotated and skewed terrain georeferencing', () => {
    const base = createProjectFixture().terrainLayers[0];
    const terrain = createTerrainDataset({
      ...base,
      id: 'rotated-report-terrain',
      source: { ...base.source, fingerprint: 'fnv1a64:rotated-report' },
      bounds: { status: 'known', value: { west: 10, south: 20, east: 50, north: 70 } },
      georeferencing: {
        transform: { status: 'known', value: { values: [30, 4, 10, -3, -25, 70] } },
        cellSize: { status: 'known', value: { x: 30.14962686336267, y: 25.317977802344327 } },
      },
    });
    const project = createLandProject({
      id: 'rotated-report-project',
      name: 'Rotated report project',
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
    });

    const report = buildTerrainReport(reportOptions(project, 'project'));

    expect(report.terrain.bounds).toEqual({ status: 'available', value: [10, 20, 50, 70] });
    expect(report.terrain.transform).toEqual({
      status: 'available',
      value: [30, 4, 10, -3, -25, 70],
    });
    expect(report.terrain.cellSize).toEqual({
      status: 'available',
      value: [30.14962686336267, 25.317977802344327],
    });
  });

  it('includes a unit-aware slope summary when physical metadata and neighbors support it', () => {
    const base = createProjectFixture().terrainLayers[0];
    const terrain = createTerrainDataset({
      ...base,
      id: 'slope-terrain',
      source: { ...base.source, fingerprint: 'fnv1a64:slope-report' },
      width: 3,
      height: 3,
      elevations: [0, 1, 2, 1, 2, 3, 2, 3, 4],
      noData: { mask: Array(9).fill(false), sourceValue: null },
    });
    const project = createLandProject({
      id: 'slope-project',
      name: 'Slope project',
      createdAt: FIXED_TIME,
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
    });
    const report = buildTerrainReport(reportOptions(project, 'project'));

    expect(report.terrain.slope).toMatchObject({
      status: 'available',
      value: { sampleCount: 1 },
    });
  });

  it.each(['bounded-3dep-extract', 'published-product'] as const)(
    'retains truthful %s acquisition and EPQS reference provenance',
    (mode) => {
      const project = usgsProject(mode);
      const report = buildTerrainReport(reportOptions(project, 'project'));

      expect(report.acquisitions).toHaveLength(1);
      expect(report.acquisitions[0]).toMatchObject({
        mode,
        dimensions: [2, 2],
        actualOutputCrs: 'EPSG:32615',
        sourceFingerprint: activeTerrain(project).source.fingerprint,
      });
      expect(report.acquisitions[0].requestedOutputCrs).toBe(
        mode === 'bounded-3dep-extract' ? 'EPSG:32615' : null,
      );
      expect(report.acquisitions[0].providerReportedServiceCrs).toBe(
        mode === 'bounded-3dep-extract' ? 'EPSG:3857' : null,
      );
      expect(report.verifications).toEqual([
        expect.objectContaining({
          provenance: 'Estimated',
          sourceIdentity: 'USGS Elevation Point Query Service',
          elevation: 12.5,
          terrainElevation: 0,
        }),
      ]);
    },
  );

  it.each([
    ['project revision', { projectContentRevision: 8 }, /content revision changed/i],
    ['project session', { projectSessionGeneration: 12 }, /project session changed/i],
    ['active layer', { activeTerrainLayerId: 'other-layer' }, /active terrain layer changed/i],
    ['terrain fingerprint', { terrainFingerprint: 'fnv1a64:other' }, /fingerprint/i],
    ['presentation', { terrainOpacity: 0.25 }, /presentation does not match/i],
  ] as const)('rejects a capture stale by %s', (_label, override, expected) => {
    const project = importedProject();
    expect(() =>
      buildTerrainReport({
        ...reportOptions(project, 'project'),
        capture: captureFor(project, override),
      }),
    ).toThrow(expected);
  });

  it('accepts truthful grid-up orthographic and effective perspective captures', () => {
    const project = importedProject();
    const base = captureFor(project);
    const gridUp = buildTerrainReport({
      ...reportOptions(project, 'project'),
      capture: captureFor(project, {
        viewMode: 'orthographic-2d',
        cameraFraming: {
          ...base.cameraFraming,
          viewMode: 'orthographic-2d',
          orientation: 'orthographic-grid-up',
          northUp: false,
        },
      }),
    });
    expect(gridUp.capture.cameraFraming).toMatchObject({
      orientation: 'orthographic-grid-up',
      northUp: false,
    });

    const perspective = buildTerrainReport({
      ...reportOptions(project, 'project'),
      capture: captureFor(project, {
        viewMode: 'perspective-3d',
        cameraFraming: {
          ...base.cameraFraming,
          viewMode: 'perspective-3d',
          orientation: 'perspective',
          northUp: false,
        },
      }),
    });
    expect(perspective.capture.viewMode).toBe('perspective-3d');
    expect(project.settings.viewMode).toBe('orthographic-2d');
  });

  it('defensively copies capture input and enforces image, view, and output budgets', () => {
    const project = importedProject();
    const input = captureFor(project);
    const capture = createTerrainReportCapture(input);
    expect(Object.isFrozen(input)).toBe(false);
    (input.cameraFraming.position as number[])[0] = 999;
    expect(capture.cameraFraming.position[0]).toBe(1);

    expect(() =>
      createTerrainReportCapture({
        ...captureFor(project),
        width: REPORT_OUTPUT_LIMITS.captureWidth + 1,
      }),
    ).toThrow(/capture width/i);
    expect(() =>
      createTerrainReportCapture({
        ...captureFor(project),
        pngDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      }),
    ).toThrow(/PNG data URL/i);
    const oversizedPayloadLength =
      Math.ceil((REPORT_OUTPUT_LIMITS.captureEncodedBytes + 1) / 3) * 4;
    expect(() =>
      createTerrainReportCapture({
        ...captureFor(project),
        pngDataUrl: `data:image/png;base64,iVBORw0KGgoA${'A'.repeat(oversizedPayloadLength - 12)}`,
      }),
    ).toThrow(/encoded-image limit/i);
    expect(() =>
      createTerrainReportCapture({
        ...captureFor(project),
        viewMode: 'orthographic-2d',
        cameraFraming: {
          ...captureFor(project).cameraFraming,
          viewMode: 'orthographic-2d',
          orientation: 'orthographic-north-up',
          northUp: false,
        },
      }),
    ).toThrow(/north-up/i);
    expect(() =>
      createTerrainReportCapture({
        ...captureFor(project),
        viewMode: 'perspective-3d',
        cameraFraming: {
          ...captureFor(project).cameraFraming,
          viewMode: 'perspective-3d',
          orientation: 'orthographic-grid-up',
          northUp: false,
        },
      }),
    ).toThrow(/orientation.*view mode/i);
  });

  it('enforces record and text budgets before rendering', () => {
    const base = importedProject();
    const observations = Array.from(
      { length: REPORT_OUTPUT_LIMITS.includedRecords + 1 },
      (_, index) => ({
        id: `observation-${index.toString().padStart(4, '0')}`,
        observationType: 'other' as const,
        title: `Observation ${index}`,
        content: 'Synthetic report-budget record.',
        observedAt: FIXED_TIME,
        tags: [],
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      }),
    );
    const crowded = createLandProject({ ...base, observations });
    expect(() => buildTerrainReport(reportOptions(crowded, 'project'))).toThrow(/record limit/i);

    const oversized = createLandProject({
      ...base,
      description: 'x'.repeat(REPORT_OUTPUT_LIMITS.textCharacters + 1),
    });
    expect(() => buildTerrainReport(reportOptions(oversized, 'project'))).toThrow(
      /character limit/i,
    );
  });
});

function reportOptions(project: LandProject, reportType: 'project' | 'parcel') {
  return {
    project,
    reportType,
    projectContentRevision: 7,
    projectSessionGeneration: 11,
    capture: captureFor(project),
    applicationVersion: '0.5.0-rc.1',
    clock: () => GENERATED_AT,
  } as const;
}

function captureFor(
  project: LandProject,
  override: Partial<TerrainReportCaptureInput> = {},
): TerrainReportCaptureInput {
  const terrain = activeTerrain(project);
  const unitValue =
    terrain.elevationUnits.status === 'known'
      ? ({ status: 'available', value: terrain.elevationUnits.value.label } as const)
      : ({
          status: 'unavailable',
          state: terrain.elevationUnits.status,
          reason: terrain.elevationUnits.reason,
        } as const);
  return {
    projectId: project.id,
    projectContentRevision: 7,
    projectSessionGeneration: 11,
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
      units: unitValue,
      displayOnly: true,
      noDataAppearance: 'Transparent holes',
    },
    capturedAt: '2026-08-12T12:00:00.000Z',
    width: 640,
    height: 360,
    pngDataUrl: PNG_DATA_URL,
    alternativeText: 'Terrain surface with the active parcel overlay.',
    ...override,
  };
}

function activeTerrain(project: LandProject): TerrainDataset {
  const terrain = project.terrainLayers.find((layer) => layer.id === project.activeTerrainLayerId);
  if (!terrain) throw new Error('Test project has no active terrain.');
  return terrain;
}

function importedProject(): LandProject {
  const project = createProjectFixture();
  return projectWithChanges(
    project,
    { activeTerrainLayerId: 'terrain-source' },
    () => '2026-08-12T11:00:00.000Z',
  );
}

function usgsProject(mode: 'bounded-3dep-extract' | 'published-product'): LandProject {
  const baseProject = importedProject();
  const terrain = activeTerrain(baseProject);
  const acquisition = createTerrainAcquisition({
    id: `acquisition-${mode}`,
    terrainLayerId: terrain.id,
    mode,
    endpoint: mode === 'bounded-3dep-extract' ? USGS_IMAGE_SERVICE : USGS_TNM_API,
    serviceIdentity: mode === 'bounded-3dep-extract' ? '3DEP Elevation' : 'TNMAccess',
    productId: mode === 'bounded-3dep-extract' ? null : 'product-1',
    productTitle: mode === 'bounded-3dep-extract' ? null : 'One-metre DEM product',
    productFamily: mode === 'bounded-3dep-extract' ? 'dynamic' : 'one-metre',
    sourceFootprint: null,
    queryAoi: { west: -93.1, south: 44.9, east: -93.09, north: 44.91 },
    requestedCellSize: mode === 'bounded-3dep-extract' ? 10 : null,
    dimensions: [2, 2],
    requestedOutputCrs: mode === 'bounded-3dep-extract' ? 'EPSG:32615' : null,
    actualOutputCrs: 'EPSG:32615',
    resamplingMethod: mode === 'bounded-3dep-extract' ? 'bilinear' : 'none',
    acquiredAt: GENERATED_AT,
    publicationDate: mode === 'published-product' ? '2025-01-01' : null,
    sourceAcquisitionDate: null,
    responseBytes: 512,
    finalOrigin:
      mode === 'bounded-3dep-extract' ? 'https://elevation.nationalmap.gov' : USGS_PRODUCT_ORIGIN,
    sourceFingerprint: terrain.source.fingerprint,
    attribution: 'USGS 3DEP',
    warnings: ['<warning> is provider text, not markup.'],
    limitations: ['Fixture metadata only.'],
    request:
      mode === 'bounded-3dep-extract'
        ? {
            kind: 'bounded-3dep-extract',
            planId: 'plan-1',
            bbox: [-93.1, 44.9, -93.09, 44.91],
            outputCrs: 'EPSG:32615',
            reportedServiceCrs: 'EPSG:3857',
            width: 2,
            height: 2,
            cellSizeMetres: 10,
            resampling: 'bilinear',
          }
        : {
            kind: 'published-product',
            productId: 'product-1',
            origin: USGS_PRODUCT_ORIGIN,
            pathname: '/StagedProducts/Elevation/1m/product-1.tif',
            declaredBytes: 512,
            width: 2,
            height: 2,
          },
  });
  const verification = createTerrainVerification({
    id: `verification-${mode}`,
    terrainLayerId: terrain.id,
    endpoint: 'https://epqs.nationalmap.gov/v1/json',
    queriedAt: GENERATED_AT,
    longitude: -93.1,
    latitude: 44.9,
    returnedLongitude: -93.1,
    returnedLatitude: 44.9,
    elevation: 12.5,
    units: 'metres',
    rasterId: 'synthetic-raster',
    resolution: 1,
    sourceDate: '2025',
    sourceCell: [0, 0],
    terrainElevation: 0,
  });
  return createLandProject({
    ...baseProject,
    terrainAcquisitions: [acquisition],
    terrainVerifications: [verification],
  });
}
