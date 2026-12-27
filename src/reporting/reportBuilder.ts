import { calculateSlopeSummary } from '../domain/analysis';
import { assertIsoTimestamp, assertNonEmptyText, copyAndFreezeJson } from '../domain/immutable';
import { calculateParcelArea, type Parcel } from '../domain/parcel';
import { validateOperationalProjectAdmission, type LandProject } from '../domain/project';
import { DEFAULT_OPERATIONAL_LIMITATION } from '../domain/operationalFeature';
import {
  buildOperationalTerrainProfile,
  measureOperationalFeature,
} from '../domain/operationalMeasurements';
import { fingerprintText } from '../domain/provenance';
import { assertIdentifier } from '../domain/records';
import { terrainStatisticsFor } from '../domain/terrainStatisticsCache';
import type { MetadataValue, TerrainDataset } from '../domain/terrain';
import type { TerrainAcquisitionRecord } from '../domain/usgsAcquisition';
import {
  REPORT_OUTPUT_LIMITS,
  REQUIRED_REPORT_DISCLAIMERS,
  TERRAIN_REPORT_SCHEMA_VERSION,
  type ReportAcquisitionSummary,
  type ReportParcelSummary,
  type ReportOperationalContext,
  type ReportOperationalFeatureSummary,
  type ReportValue,
  type TerrainReport,
  type TerrainReportCapture,
  type TerrainReportCaptureInput,
  type TerrainReportType,
} from './reportModel';

export interface BuildTerrainReportOptions {
  readonly project: LandProject;
  readonly reportType: TerrainReportType;
  readonly parcelId?: string;
  readonly includeNotes?: boolean;
  readonly includeOperationalContext?: boolean;
  readonly projectContentRevision: number;
  readonly projectSessionGeneration: number;
  readonly capture: TerrainReportCaptureInput;
  readonly applicationVersion: string;
  readonly clock: () => string;
}

export function createTerrainReportCapture(input: TerrainReportCaptureInput): TerrainReportCapture {
  const width = boundedPositiveInteger(
    input.width,
    REPORT_OUTPUT_LIMITS.captureWidth,
    'Report capture width',
  );
  const height = boundedPositiveInteger(
    input.height,
    REPORT_OUTPUT_LIMITS.captureHeight,
    'Report capture height',
  );
  if (width * height > REPORT_OUTPUT_LIMITS.capturePixels) {
    throw new Error(
      `Report capture exceeds the ${REPORT_OUTPUT_LIMITS.capturePixels.toLocaleString()}-pixel limit.`,
    );
  }
  const encodedBytes = validatePngDataUrl(input.pngDataUrl);
  if (encodedBytes > REPORT_OUTPUT_LIMITS.captureEncodedBytes) {
    throw new Error(
      `Report capture exceeds the ${REPORT_OUTPUT_LIMITS.captureEncodedBytes.toLocaleString()}-byte encoded-image limit.`,
    );
  }
  const projectContentRevision = nonNegativeSafeInteger(
    input.projectContentRevision,
    'Report capture project content revision',
  );
  const projectSessionGeneration = nonNegativeSafeInteger(
    input.projectSessionGeneration,
    'Report capture project session generation',
  );
  if (input.cameraFraming.viewMode !== input.viewMode) {
    throw new Error('Report capture camera framing must match its view mode.');
  }
  if (input.viewMode !== 'perspective-3d' && input.viewMode !== 'orthographic-2d') {
    throw new Error('Report capture view mode is unsupported.');
  }
  if (
    input.cameraFraming.orientation !== 'perspective' &&
    input.cameraFraming.orientation !== 'orthographic-grid-up' &&
    input.cameraFraming.orientation !== 'orthographic-north-up'
  ) {
    throw new Error('Report capture orientation is unsupported.');
  }
  const orientationViewMode =
    input.cameraFraming.orientation === 'perspective' ? 'perspective-3d' : 'orthographic-2d';
  if (input.viewMode !== orientationViewMode) {
    throw new Error('Report capture orientation must match its actual view mode.');
  }
  if (!['elevation', 'grayscale', 'high-contrast', 'lit'].includes(input.colorRamp)) {
    throw new Error('Report capture color ramp is unsupported.');
  }
  for (const [value, label] of [
    [input.wireframe, 'wireframe'],
    [input.gridVisible, 'grid visibility'],
    [input.parcelOverlayVisible, 'parcel-overlay visibility'],
    [input.cameraFraming.northUp, 'north-up state'],
  ] as const) {
    if (typeof value !== 'boolean') throw new Error(`Report capture ${label} must be boolean.`);
  }
  const orientationNorthUp = input.cameraFraming.orientation === 'orthographic-north-up';
  if (input.cameraFraming.northUp !== orientationNorthUp) {
    throw new Error('Report capture north-up state must be derived from its actual orientation.');
  }
  const position = finiteTuple(input.cameraFraming.position, 'Report camera position');
  const target = finiteTuple(input.cameraFraming.target, 'Report camera target');
  if (!Number.isFinite(input.cameraFraming.zoom) || input.cameraFraming.zoom <= 0) {
    throw new Error('Report camera zoom must be positive and finite.');
  }
  validateOpacity(input.terrainOpacity, 'Report terrain opacity');
  validateOpacity(input.parcelOverlayOpacity, 'Report parcel-overlay opacity');
  if (
    !Number.isFinite(input.verticalExaggeration) ||
    input.verticalExaggeration < 0.25 ||
    input.verticalExaggeration > 10
  ) {
    throw new Error('Report vertical exaggeration must be between 0.25 and 10.');
  }
  if (input.legend.displayOnly !== true) {
    throw new Error('Report capture legends must be explicitly identified as display-only.');
  }

  const normalized = {
    projectId: assertIdentifier(input.projectId, 'Report capture project ID'),
    projectContentRevision,
    projectSessionGeneration,
    activeTerrainLayerId: assertIdentifier(
      input.activeTerrainLayerId,
      'Report capture terrain layer ID',
    ),
    terrainFingerprint: assertNonEmptyText(
      input.terrainFingerprint,
      'Report capture terrain fingerprint',
      500,
    ),
    viewMode: input.viewMode,
    cameraFraming: {
      viewMode: input.cameraFraming.viewMode,
      orientation: input.cameraFraming.orientation,
      position,
      target,
      zoom: input.cameraFraming.zoom,
      northUp: orientationNorthUp,
    },
    colorRamp: input.colorRamp,
    wireframe: input.wireframe,
    gridVisible: input.gridVisible,
    terrainOpacity: input.terrainOpacity,
    verticalExaggeration: input.verticalExaggeration,
    selectedParcelId:
      input.selectedParcelId === null
        ? null
        : assertIdentifier(input.selectedParcelId, 'Report capture selected parcel ID'),
    parcelOverlayVisible: input.parcelOverlayVisible,
    parcelOverlayOpacity: input.parcelOverlayOpacity,
    legend: {
      representedValue: assertNonEmptyText(
        input.legend.representedValue,
        'Report legend represented value',
        200,
      ),
      units: normalizeUnitReportValue(input.legend.units),
      displayOnly: true as const,
      noDataAppearance: assertNonEmptyText(
        input.legend.noDataAppearance,
        'Report legend no-data appearance',
        500,
      ),
    },
    capturedAt: assertIsoTimestamp(input.capturedAt, 'Report capture timestamp'),
    width,
    height,
    encodedBytes,
    pngDataUrl: input.pngDataUrl,
    alternativeText: assertNonEmptyText(
      input.alternativeText,
      'Report capture alternative text',
      1_000,
    ),
  };
  const captureId = `capture-${fingerprintText(
    canonicalJson({
      ...normalized,
      pngDataUrl: fingerprintText(input.pngDataUrl),
    }),
  ).slice('fnv1a64:'.length)}`;
  return copyAndFreezeJson({ captureId, ...normalized });
}

export function buildTerrainReport(options: BuildTerrainReportOptions): TerrainReport {
  const admittedOperational = validateOperationalProjectAdmission(options.project);
  const project = {
    ...options.project,
    operationalFeatureLayers: admittedOperational.layers,
    operationalFeatures: admittedOperational.features,
  };
  const generatedAt = assertIsoTimestamp(options.clock(), 'Report generation timestamp');
  const applicationVersion = assertNonEmptyText(
    options.applicationVersion,
    'Report application version',
    100,
  );
  const revision = nonNegativeSafeInteger(
    options.projectContentRevision,
    'Report project content revision',
  );
  const session = nonNegativeSafeInteger(
    options.projectSessionGeneration,
    'Report project session generation',
  );
  const activeTerrain = project.terrainLayers.find(
    (terrain) => terrain.id === project.activeTerrainLayerId,
  );
  if (!activeTerrain) {
    throw new Error('A report requires an active terrain layer.');
  }

  const parcel = resolveReportParcel(options.reportType, options.parcelId, project);
  const capture = createTerrainReportCapture(options.capture);
  validateCaptureBinding(capture, project, activeTerrain, parcel, revision, session);
  if (Date.parse(capture.capturedAt) > Date.parse(generatedAt)) {
    throw new Error('Report capture timestamp cannot be later than report generation.');
  }

  const sourceLayers = relevantSourceLayers(activeTerrain, project.terrainLayers);
  const sourceIds = new Set(sourceLayers.map((terrain) => terrain.id));
  const acquisitions = project.terrainAcquisitions
    .filter((record) => sourceIds.has(record.terrainLayerId))
    .map(summarizeAcquisition)
    .sort(compareById);
  const verifications = project.terrainVerifications
    .filter((record) => sourceIds.has(record.terrainLayerId))
    .map((record) => ({
      id: record.id,
      terrainLayerId: record.terrainLayerId,
      provenance: record.provenance,
      sourceIdentity: 'USGS Elevation Point Query Service' as const,
      queriedAt: record.queriedAt,
      requestedCoordinate: [record.longitude, record.latitude] as const,
      returnedCoordinate: [record.returnedLongitude, record.returnedLatitude] as const,
      elevation: record.elevation,
      units: record.units,
      rasterId: record.rasterId,
      resolution: record.resolution,
      sourceDate: record.sourceDate,
      sourceCell: record.sourceCell,
      terrainElevation: record.terrainElevation,
      warning: record.warning,
    }))
    .sort(compareById);

  const operational = options.includeOperationalContext
    ? summarizeOperationalContext(project, activeTerrain)
    : null;
  const operationalFeatureIds = new Set(operational?.features.map((feature) => feature.id) ?? []);
  const belongsToReport = (
    parcelId: string | undefined,
    operationalFeatureId: string | undefined,
  ) =>
    options.reportType === 'project' ||
    parcelId === parcel?.id ||
    (options.includeOperationalContext === true &&
      operationalFeatureId !== undefined &&
      operationalFeatureIds.has(operationalFeatureId));
  const observations = project.observations
    .filter((record) => belongsToReport(record.parcelId, record.target?.id))
    .map((record) => ({
      id: record.id,
      provenance: record.provenance,
      observationType: record.observationType,
      title: record.title,
      content: record.content,
      observedAt: record.observedAt,
      coordinates: record.coordinates ?? null,
      parcelId: record.parcelId ?? null,
      operationalFeatureId: record.target?.id ?? null,
      tags: record.tags,
    }))
    .sort(compareById);
  const openWorkItems = project.workItems
    .filter(
      (record) =>
        record.status !== 'completed' &&
        record.status !== 'cancelled' &&
        belongsToReport(record.parcelId, record.target?.id),
    )
    .map((record) => ({
      id: record.id,
      title: record.title,
      description: record.description,
      status: record.status as 'planned' | 'in-progress' | 'blocked',
      priority: record.priority,
      dueAt: record.dueAt ?? null,
      parcelId: record.parcelId ?? null,
      operationalFeatureId: record.target?.id ?? null,
      tags: record.tags,
    }))
    .sort(compareById);
  const notes = options.includeNotes
    ? project.notes
        .filter((record) => belongsToReport(record.parcelId, record.target?.id))
        .map((record) => ({
          id: record.id,
          title: record.title,
          content: record.content,
          occurredAt: record.occurredAt,
          parcelId: record.parcelId ?? null,
          operationalFeatureId: record.target?.id ?? null,
          tags: record.tags,
        }))
        .sort(compareById)
    : [];
  enforceRecordBudget(
    acquisitions.length +
      verifications.length +
      observations.length +
      openWorkItems.length +
      notes.length,
  );

  const statistics = terrainStatisticsFor(activeTerrain);
  const slope = calculateSlopeSummary(activeTerrain);
  const warnings = collectWarnings(
    project,
    activeTerrain,
    parcel,
    acquisitions,
    slope,
    operational,
  );
  const primarySource =
    sourceLayers.find((layer) => layer.provenance.classification === 'Imported') ?? activeTerrain;
  const terrain = {
    id: activeTerrain.id,
    name: activeTerrain.name,
    classification: activeTerrain.provenance.classification,
    sourceName: sourceDisplayName(primarySource, acquisitions),
    sourceFilename: sourceFilename(primarySource.source.filename),
    sourceFingerprint: activeTerrain.source.fingerprint,
    dimensions: [activeTerrain.width, activeTerrain.height] as const,
    bounds: metadataToReportValue(
      activeTerrain.bounds,
      (value) => [value.west, value.south, value.east, value.north] as const,
    ),
    transform: metadataToReportValue(
      activeTerrain.georeferencing.transform,
      (value) => value.values,
    ),
    cellSize: metadataToReportValue(
      activeTerrain.georeferencing.cellSize,
      (value) => [value.x, value.y] as const,
    ),
    crs: metadataToReportValue(activeTerrain.crs, (value) => value.identifier),
    horizontalUnits: metadataToReportValue(activeTerrain.horizontalUnits, (value) => value.label),
    elevationUnits: metadataToReportValue(activeTerrain.elevationUnits, (value) => value.label),
    statistics,
    slope,
    provenance: activeTerrain.provenance,
    lineage: sourceLayers.map((layer) => ({
      id: layer.id,
      name: layer.name,
      fingerprint: layer.source.fingerprint,
      classification: layer.provenance.classification,
    })),
  };
  const content = {
    schemaVersion: TERRAIN_REPORT_SCHEMA_VERSION as typeof TERRAIN_REPORT_SCHEMA_VERSION,
    reportType: options.reportType,
    generatedAt,
    applicationVersion,
    project: {
      id: project.id,
      name: project.name,
      description: project.description,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    },
    parcel: parcel ? summarizeParcel(parcel, project) : null,
    terrain,
    capture,
    acquisitions,
    verifications,
    observations,
    openWorkItems,
    notesIncluded: options.includeNotes ?? false,
    notes,
    operational,
    warnings,
    disclaimers: REQUIRED_REPORT_DISCLAIMERS,
  };
  enforceTextBudget(content);
  const reportIdentity = canonicalJson({
    ...content,
    capture: { ...capture, pngDataUrl: capture.captureId },
  });
  const reportId = `report-${fingerprintText(reportIdentity).slice('fnv1a64:'.length)}`;
  return copyAndFreezeJson({ reportId, ...content });
}

function validateCaptureBinding(
  capture: TerrainReportCapture,
  project: LandProject,
  activeTerrain: TerrainDataset,
  parcel: Parcel | null,
  revision: number,
  session: number,
): void {
  if (capture.projectId !== project.id)
    throw new Error('Report capture belongs to another project.');
  if (capture.projectContentRevision !== revision)
    throw new Error('Report capture is stale because the project content revision changed.');
  if (capture.projectSessionGeneration !== session)
    throw new Error('Report capture is stale because the project session changed.');
  if (capture.activeTerrainLayerId !== activeTerrain.id)
    throw new Error('Report capture is stale because the active terrain layer changed.');
  if (capture.terrainFingerprint !== activeTerrain.source.fingerprint)
    throw new Error('Report capture terrain fingerprint does not match the active layer.');
  if (capture.selectedParcelId !== (parcel?.id ?? project.settings.selectedParcelId))
    throw new Error('Report capture selected parcel does not match the report state.');
  if (
    capture.colorRamp !== project.settings.colorRamp ||
    capture.wireframe !== project.settings.wireframe ||
    capture.gridVisible !== project.settings.gridVisible ||
    capture.terrainOpacity !== project.settings.terrainOpacity ||
    capture.verticalExaggeration !== project.settings.verticalExaggeration ||
    capture.parcelOverlayVisible !== project.settings.parcelOverlayVisible ||
    capture.parcelOverlayOpacity !== project.settings.parcelOverlayOpacity
  ) {
    throw new Error('Report capture presentation does not match the visible project settings.');
  }
  const expectedUnits = metadataToReportValue(activeTerrain.elevationUnits, (value) => value.label);
  if (canonicalJson(capture.legend.units) !== canonicalJson(expectedUnits)) {
    throw new Error('Report capture legend units do not match the active terrain.');
  }
}

function resolveReportParcel(
  reportType: TerrainReportType,
  requestedParcelId: string | undefined,
  project: LandProject,
): Parcel | null {
  if (reportType === 'project') return null;
  if (reportType !== 'parcel') throw new Error(`Unsupported report type: ${String(reportType)}.`);
  const parcelId = requestedParcelId ?? project.settings.selectedParcelId;
  if (!parcelId) throw new Error('A selected parcel is required for a parcel report.');
  const parcel = project.parcels.find((candidate) => candidate.id === parcelId);
  if (!parcel) throw new Error(`Selected report parcel ${parcelId} does not exist.`);
  return parcel;
}

function relevantSourceLayers(
  activeTerrain: TerrainDataset,
  allLayers: readonly TerrainDataset[],
): readonly TerrainDataset[] {
  if (activeTerrain.provenance.classification !== 'Derived') return [activeTerrain];
  const layersById = new Map(allLayers.map((layer) => [layer.id, layer]));
  const resolved: TerrainDataset[] = [];
  const visited = new Set<string>();
  const pending = [...activeTerrain.provenance.sourceLayerIds];
  while (pending.length) {
    const id = pending.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const layer = layersById.get(id);
    if (!layer) continue;
    resolved.push(layer);
    if (layer.provenance.classification === 'Derived') {
      pending.push(...layer.provenance.sourceLayerIds);
    }
  }
  return resolved.length ? Object.freeze(resolved) : Object.freeze([]);
}

function summarizeAcquisition(record: TerrainAcquisitionRecord): ReportAcquisitionSummary {
  return {
    id: record.id,
    provider: record.provider,
    mode: record.mode,
    serviceIdentity: record.serviceIdentity,
    productId: record.productId,
    productTitle: record.productTitle,
    productFamily: record.productFamily,
    queryAoi: record.queryAoi,
    requestedCellSize: record.requestedCellSize,
    dimensions: record.dimensions,
    requestedOutputCrs: record.requestedOutputCrs,
    actualOutputCrs: record.actualOutputCrs,
    providerReportedServiceCrs:
      record.request.kind === 'bounded-3dep-extract' ? record.request.reportedServiceCrs : null,
    resamplingMethod: record.resamplingMethod,
    acquiredAt: record.acquiredAt,
    publicationDate: record.publicationDate,
    sourceAcquisitionDate: record.sourceAcquisitionDate,
    responseBytes: record.responseBytes,
    finalOriginHost: new URL(record.finalOrigin).hostname,
    sourceFingerprint: record.sourceFingerprint,
    attribution: record.attribution,
    warnings: record.warnings,
    limitations: record.limitations,
  };
}

function summarizeParcel(parcel: Parcel, project: LandProject): ReportParcelSummary {
  const area = calculateParcelArea(parcel, project.spatialReference);
  const coordinates = parcel.polygon.slice(0, -1);
  const xs = coordinates.map(([x]) => x);
  const ys = coordinates.map(([, y]) => y);
  return {
    id: parcel.id,
    name: parcel.name,
    description: parcel.description ?? null,
    status: parcel.status,
    tags: parcel.tags,
    vertexCount: coordinates.length,
    coordinateBounds: {
      minimumX: Math.min(...xs),
      minimumY: Math.min(...ys),
      maximumX: Math.max(...xs),
      maximumY: Math.max(...ys),
    },
    area:
      area.status === 'available'
        ? { status: 'available', value: area }
        : unavailable('not-calculable', area.reason),
    perimeter: parcelPerimeter(parcel, project),
  };
}

function parcelPerimeter(
  parcel: Parcel,
  project: LandProject,
): ReportValue<{
  readonly value: number;
  readonly unit: string;
  readonly method: string;
  readonly warning: string;
}> {
  const reference = project.spatialReference;
  if (reference.crs.status !== 'known')
    return unavailable(
      reference.crs.status,
      'Perimeter is unavailable because the project CRS is not known.',
    );
  if (reference.horizontalUnits.status !== 'known')
    return unavailable(
      reference.horizontalUnits.status,
      'Perimeter is unavailable because horizontal units are not known.',
    );
  if (
    reference.horizontalUnits.value.code === 'degree' ||
    /^EPSG:(?:4\d{3}|84\d{2})$/i.test(reference.crs.value.identifier)
  ) {
    return unavailable(
      'not-calculable',
      'Perimeter is unavailable for geographic coordinates; no geodesic distance is claimed.',
    );
  }
  let value = 0;
  for (let index = 1; index < parcel.polygon.length; index += 1) {
    const previous = parcel.polygon[index - 1];
    const current = parcel.polygon[index];
    value += Math.hypot(current[0] - previous[0], current[1] - previous[1]);
  }
  return {
    status: 'available',
    value: {
      value,
      unit: reference.horizontalUnits.value.label,
      method: 'planar-segment-sum',
      warning:
        'Planar perimeter assumes project coordinates use the declared linear CRS units; no survey or geodesic accuracy is claimed.',
    },
  };
}

function summarizeOperationalContext(
  project: LandProject,
  activeTerrain: TerrainDataset,
): ReportOperationalContext {
  const visibleLayers = [...project.operationalFeatureLayers]
    .filter((layer) => layer.visible)
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  const featureById = new Map(project.operationalFeatures.map((feature) => [feature.id, feature]));
  const visibleFeatures = visibleLayers.flatMap((layer) =>
    layer.featureIds.map((id) => {
      const feature = featureById.get(id);
      if (!feature) throw new Error(`Report operational feature ${id} is missing.`);
      return feature;
    }),
  );
  const selectedFeature = project.settings.selectedOperationalFeatureId
    ? (featureById.get(project.settings.selectedOperationalFeatureId) ?? null)
    : null;
  const orderedFeatures = selectedFeature
    ? [selectedFeature, ...visibleFeatures.filter((feature) => feature.id !== selectedFeature.id)]
    : visibleFeatures;
  const includedFeatures = orderedFeatures.slice(0, REPORT_OUTPUT_LIMITS.operationalFeatures);
  const summarizeFeature = (
    feature: (typeof project.operationalFeatures)[number],
  ): ReportOperationalFeatureSummary => ({
    id: feature.id,
    layerId: feature.layerId,
    name: feature.name,
    category: feature.category,
    status: feature.status,
    geometryType: feature.geometry.type,
    geometryFingerprint: feature.geometryFingerprint,
    sourceGeometryFingerprint: feature.sourceGeometryFingerprint,
    provenance: feature.provenance.classification,
    measurements: measureOperationalFeature(feature, project.spatialReference),
    linkedObservationIds: project.observations
      .filter((record) => record.target?.id === feature.id)
      .map((record) => record.id)
      .sort(),
    linkedOpenWorkItemIds: project.workItems
      .filter(
        (record) =>
          record.target?.id === feature.id &&
          record.status !== 'completed' &&
          record.status !== 'cancelled',
      )
      .map((record) => record.id)
      .sort(),
    linkedNoteIds: project.notes
      .filter((record) => record.target?.id === feature.id)
      .map((record) => record.id)
      .sort(),
    warnings: feature.provenance.warnings,
    limitations: feature.provenance.limitations,
  });
  const summaries = includedFeatures.map(summarizeFeature);
  const selectedSummary = selectedFeature ? summarizeFeature(selectedFeature) : null;
  const profile = selectedFeature
    ? buildOperationalTerrainProfile(selectedFeature, project.spatialReference, activeTerrain)
    : null;
  const selectedTerrainProfile =
    profile?.status === 'available'
      ? {
          status: profile.status,
          terrainLayerId: profile.terrainLayerId,
          terrainSourceFingerprint: profile.terrainSourceFingerprint,
          geometryFingerprint: profile.geometryFingerprint,
          method: profile.method,
          methodVersion: profile.methodVersion,
          horizontalUnit: profile.horizontalUnit,
          elevationUnit: profile.elevationUnit,
          sampleSpacing: profile.sampleSpacing,
          sampleCount: profile.sampleCount,
          totalDistance: profile.totalDistance,
          resolvedDistance: profile.resolvedDistance,
          unresolvedDistance: profile.unresolvedDistance,
          ascent: profile.ascent,
          descent: profile.descent,
          meanGradePercent: profile.meanGradePercent,
          maximumAbsoluteGradePercent: profile.maximumAbsoluteGradePercent,
          warnings: profile.warnings,
          limitations: profile.limitations,
        }
      : profile;
  const layers = visibleLayers.map((layer) => {
    const layerFeatures = layer.featureIds.map((id) => {
      const feature = featureById.get(id);
      if (!feature) throw new Error(`Report operational feature ${id} is missing.`);
      return feature;
    });
    return {
      id: layer.id,
      name: layer.name,
      order: layer.order,
      provenance: layer.provenance,
      featureCount: layerFeatures.length,
      sourceCrs: layer.sourceCrs?.identifier ?? null,
      projectCrs: layer.projectCrs?.identifier ?? null,
      transform: layer.transform ? `${layer.transform.method}@${layer.transform.version}` : null,
      layerFingerprint: fingerprintText(
        canonicalJson({
          id: layer.id,
          order: layer.order,
          style: layer.style,
          featureIds: layer.featureIds,
          geometryFingerprints: layerFeatures.map((feature) => feature.geometryFingerprint),
        }),
      ),
      warnings: layer.warnings,
      limitations: layer.limitations,
    };
  });
  const limitations = [
    ...new Set([
      DEFAULT_OPERATIONAL_LIMITATION,
      ...layers.flatMap((layer) => layer.limitations),
      ...summaries.flatMap((feature) => feature.limitations),
    ]),
  ];
  return copyAndFreezeJson({
    overlayFingerprint: fingerprintText(
      canonicalJson({
        layers,
        selectedFeatureId: selectedFeature?.id ?? null,
      }),
    ),
    visibleLayerCount: visibleLayers.length,
    visibleFeatureCount: visibleFeatures.length,
    includedFeatureCount: summaries.length,
    omittedFeatureCount: Math.max(0, orderedFeatures.length - summaries.length),
    projectCrs:
      project.spatialReference.crs.status === 'known'
        ? project.spatialReference.crs.value.identifier
        : null,
    layers,
    features: summaries,
    selectedFeature: selectedSummary,
    selectedTerrainProfile,
    limitations,
  });
}

function collectWarnings(
  project: LandProject,
  terrain: TerrainDataset,
  parcel: Parcel | null,
  acquisitions: readonly ReportAcquisitionSummary[],
  slope: ReturnType<typeof calculateSlopeSummary>,
  operational: ReportOperationalContext | null,
) {
  const warnings: {
    scope: 'project' | 'terrain' | 'parcel' | 'operational' | 'acquisition' | 'analysis';
    message: string;
  }[] = [];
  if (project.spatialReference.status !== 'known') {
    warnings.push({
      scope: 'project',
      message: `Project spatial reference is ${project.spatialReference.status}; coordinate measurements may be unavailable.`,
    });
  }
  for (const message of terrain.warnings) warnings.push({ scope: 'terrain', message });
  for (const message of terrain.unsupportedMetadata)
    warnings.push({ scope: 'terrain', message: `Unsupported source metadata: ${message}` });
  for (const message of terrain.provenance.warnings) warnings.push({ scope: 'terrain', message });
  for (const message of terrain.provenance.limitations)
    warnings.push({ scope: 'terrain', message });
  for (const acquisition of acquisitions) {
    for (const message of acquisition.warnings) warnings.push({ scope: 'acquisition', message });
    for (const message of acquisition.limitations) warnings.push({ scope: 'acquisition', message });
  }
  if (slope.status === 'unavailable') warnings.push({ scope: 'analysis', message: slope.warning });
  if (parcel) {
    const area = calculateParcelArea(parcel, project.spatialReference);
    warnings.push({
      scope: 'parcel',
      message: area.status === 'available' ? area.warning : area.reason,
    });
  }
  if (operational) {
    for (const layer of operational.layers) {
      for (const message of layer.warnings) warnings.push({ scope: 'operational', message });
      for (const message of layer.limitations) warnings.push({ scope: 'operational', message });
    }
    for (const message of operational.selectedFeature?.warnings ?? [])
      warnings.push({ scope: 'operational', message });
    if (operational.selectedTerrainProfile?.status === 'available') {
      for (const message of operational.selectedTerrainProfile.warnings)
        warnings.push({ scope: 'operational', message });
    }
  }
  const unique = [
    ...new Map(
      warnings.map((warning) => [`${warning.scope}\0${warning.message}`, warning]),
    ).values(),
  ];
  if (unique.length > REPORT_OUTPUT_LIMITS.warnings)
    throw new Error(`Report contains more than ${REPORT_OUTPUT_LIMITS.warnings} warnings.`);
  return unique;
}

function sourceDisplayName(
  terrain: TerrainDataset,
  acquisitions: readonly ReportAcquisitionSummary[],
): string {
  const acquisition = acquisitions[0];
  if (!acquisition) return sourceFilename(terrain.source.filename);
  if (acquisition.mode === 'published-product')
    return acquisition.productTitle ?? acquisition.productId ?? acquisition.serviceIdentity;
  return `USGS 3DEP ${acquisition.serviceIdentity}`;
}

function sourceFilename(value: string): string {
  const withoutQuery = value.split(/[?#]/, 1)[0];
  const segments = withoutQuery.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? 'Unavailable source filename';
}

function metadataToReportValue<T, R>(
  metadata: MetadataValue<T>,
  select: (value: T) => R,
): ReportValue<R> {
  if (metadata.status === 'known') return { status: 'available', value: select(metadata.value) };
  return unavailable(metadata.status, metadata.reason);
}

function normalizeUnitReportValue(value: ReportValue<string>): ReportValue<string> {
  if (value.status === 'available') {
    if (typeof value.value !== 'string') throw new Error('Report legend units must be text.');
    return {
      status: 'available',
      value: assertNonEmptyText(value.value, 'Report legend units', 200),
    };
  }
  return unavailable(
    value.state,
    assertNonEmptyText(value.reason, 'Report legend units unavailable reason', 1_000),
  );
}

function unavailable<T>(
  state: 'unknown' | 'unsupported' | 'not-applicable' | 'not-calculable',
  reason: string,
): ReportValue<T> {
  return { status: 'unavailable', state, reason };
}

function validatePngDataUrl(value: string): number {
  const prefix = 'data:image/png;base64,';
  if (!value.startsWith(prefix))
    throw new Error('Report capture must be a self-contained PNG data URL.');
  const payload = value.slice(prefix.length);
  if (payload.length < 12 || payload.length % 4 !== 0) {
    throw new Error('Report capture contains invalid base64 PNG data.');
  }
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  const encodedBytes = (payload.length / 4) * 3 - padding;
  if (encodedBytes > REPORT_OUTPUT_LIMITS.captureEncodedBytes) {
    throw new Error(
      `Report capture exceeds the ${REPORT_OUTPUT_LIMITS.captureEncodedBytes.toLocaleString()}-byte encoded-image limit.`,
    );
  }
  const dataLength = payload.length - padding;
  for (let index = 0; index < dataLength; index += 1) {
    const code = payload.charCodeAt(index);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47;
    if (!valid) throw new Error('Report capture contains invalid base64 PNG data.');
  }
  for (let index = dataLength; index < payload.length; index += 1) {
    if (payload.charCodeAt(index) !== 61)
      throw new Error('Report capture contains invalid base64 PNG data.');
  }
  const signature = atob(payload.slice(0, 12));
  const expected = [137, 80, 78, 71, 13, 10, 26, 10];
  if (expected.some((byte, index) => signature.charCodeAt(index) !== byte))
    throw new Error('Report capture data does not have a PNG signature.');
  return encodedBytes;
}

function finiteTuple(
  value: readonly [number, number, number],
  label: string,
): readonly [number, number, number] {
  if (value.length !== 3 || value.some((entry) => !Number.isFinite(entry)))
    throw new Error(`${label} must contain three finite coordinates.`);
  return Object.freeze([value[0], value[1], value[2]]);
}

function validateOpacity(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1)
    throw new Error(`${label} must be between 0 and 1.`);
}

function boundedPositiveInteger(value: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
    throw new Error(`${label} must be a positive integer no greater than ${maximum}.`);
  return value;
}

function nonNegativeSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(`${label} must be a non-negative safe integer.`);
  return value;
}

function compareById<T extends { readonly id: string }>(left: T, right: T): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function enforceRecordBudget(count: number): void {
  if (count > REPORT_OUTPUT_LIMITS.includedRecords)
    throw new Error(
      `Report includes ${count.toLocaleString()} records, exceeding the ${REPORT_OUTPUT_LIMITS.includedRecords.toLocaleString()}-record limit.`,
    );
}

function enforceTextBudget(value: unknown): void {
  let characters = 0;
  const visit = (entry: unknown, key = ''): void => {
    if (typeof entry === 'string') {
      if (key !== 'pngDataUrl') characters += entry.length;
      return;
    }
    if (Array.isArray(entry)) {
      for (const item of entry) visit(item);
      return;
    }
    if (entry && typeof entry === 'object') {
      for (const [childKey, child] of Object.entries(entry)) visit(child, childKey);
    }
  };
  visit(value);
  if (characters > REPORT_OUTPUT_LIMITS.textCharacters)
    throw new Error(
      `Report text exceeds the ${REPORT_OUTPUT_LIMITS.textCharacters.toLocaleString()}-character limit.`,
    );
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Report identity contains a non-finite number.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!value || typeof value !== 'object')
    throw new Error('Report identity contains unsupported data.');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new Error('Report identity contains unsupported non-plain data.');
  return `{${Object.keys(value)
    .sort()
    .map(
      (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
    )
    .join(',')}}`;
}
