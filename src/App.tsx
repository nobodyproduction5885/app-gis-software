import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import Sidebar from './components/Sidebar';
import Toolbar from './components/Toolbar';
import ProjectWorkspaceBar from './components/ProjectWorkspaceBar';
import { MAX_WORKER_INTERPOLATION_CELLS, type GapInterpolationResult } from './domain/analysis';
import { buildImportSummary, type TerrainImportResult } from './domain/import';
import { createSampleTerrainDataset } from './domain/sample';
import { terrainStatisticsFor } from './domain/terrainStatisticsCache';
import { ProjectProvider, useProjectActions, useProjectState } from './state/ProjectContext';
import type { TerrainProcessingState } from './state/terrainProcessing';
import type { TerrainViewerHandle, TerrainViewerSessionView } from './components/TerrainViewer';
import type { InterpolationPreviewWorkspaceHandle } from './components/InterpolationPreviewWorkspace';
import packageMetadata from '../package.json';
import { getTerrainDisplayDimensions, sampleTerrainAxis } from './rendering/terrainSampling';
import { gridToProject } from './rendering/affineTransform';

const TerrainViewer = lazy(() => import('./components/TerrainViewer'));
const ParcelManager = lazy(() => import('./components/ParcelManager'));
const NotesPanel = lazy(() => import('./components/NotesPanel'));
const AnalyticsPanel = lazy(() => import('./components/AnalyticsPanel'));
const UsgsTerrainAcquisition = lazy(() => import('./components/UsgsTerrainAcquisition'));
const ReportWorkspace = lazy(() => import('./components/ReportWorkspace'));
const OperationalMappingPanel = lazy(() => import('./components/OperationalMappingPanel'));
const InterpolationPreviewWorkspace = lazy(
  () => import('./components/InterpolationPreviewWorkspace'),
);

const AppContainer = styled.div`
  display: flex;
  width: 100%;
  height: 100%;
  background: #1a1a1a;
  position: relative;
`;

const MainContent = styled.div`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
`;

const PanelFallback = styled.div`
  flex: 1;
  display: grid;
  place-items: center;
  background: #1a1a1a;
  color: #d7e2e7;
  font-size: 15px;
`;

const WaitingFallbackContent = styled.div`
  display: grid;
  justify-items: center;
  gap: 14px;
  padding: 24px;
  text-align: center;
`;

const FallbackButton = styled.button`
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid #626d76;
  border-radius: 6px;
  background: #343a40;
  color: #fff;
`;

const WorkspaceEditor = styled.fieldset`
  flex: 1;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  display: flex;
  flex-direction: column;
`;

type OperationStatus = {
  readonly tone: 'success' | 'error' | 'working';
  readonly message: string;
} | null;

type ActiveFieldWorkspace =
  | {
      readonly kind: 'parcel-edit';
      readonly sessionId: string;
      readonly projectSessionGeneration: number;
    }
  | {
      readonly kind: 'operational-edit';
      readonly sessionId: string;
      readonly projectSessionGeneration: number;
    }
  | {
      readonly kind: 'interpolation-preview';
      readonly sourceLayerId: string;
      readonly recomputeLayerId: string | null;
      readonly projectSessionGeneration: number;
    }
  | {
      readonly kind: 'report';
      readonly stage: 'waiting-for-viewer' | 'open';
      readonly projectSessionGeneration: number;
    }
  | { readonly kind: 'usgs-acquisition'; readonly projectSessionGeneration: number }
  | null;

type ReportWorkspaceOwner = Extract<NonNullable<ActiveFieldWorkspace>, { readonly kind: 'report' }>;

export function ProjectWorkspace() {
  const [activePanel, setActivePanel] = useState('terrain');
  const [lastInterpolation, setLastInterpolation] = useState<GapInterpolationResult | null>(null);
  const [operationStatus, setOperationStatus] = useState<OperationStatus>(null);
  const [terrainProcessing, setTerrainProcessing] = useState<TerrainProcessingState>(null);
  const [activeFieldWorkspace, setActiveFieldWorkspace] = useState<ActiveFieldWorkspace>(null);
  const activeFieldWorkspaceRef = useRef<ActiveFieldWorkspace>(null);
  const [ordinaryReportViewerReadyIdentity, setOrdinaryReportViewerReadyIdentity] = useState<
    string | null
  >(null);
  const [selectedSourceCell, setSelectedSourceCell] = useState<{
    readonly row: number;
    readonly column: number;
    readonly terrainIdentity: string;
  } | null>(null);
  const terrainViewerRef = useRef<TerrainViewerHandle>(null);
  const interpolationPreviewRef = useRef<InterpolationPreviewWorkspaceHandle>(null);
  const { project, busy, operationType, contentRevision, projectSessionGeneration } =
    useProjectState();
  const projectActions = useProjectActions();
  const importWorking = busy && operationType === 'import';
  const replaceActiveFieldWorkspace = useCallback((next: ActiveFieldWorkspace) => {
    activeFieldWorkspaceRef.current = next;
    setActiveFieldWorkspace(next);
  }, []);

  const currentActiveFieldWorkspace =
    activeFieldWorkspace?.projectSessionGeneration === projectSessionGeneration
      ? activeFieldWorkspace
      : null;
  const currentFieldWorkspaceOwner = useCallback((): ActiveFieldWorkspace => {
    const owner = activeFieldWorkspaceRef.current;
    return owner?.projectSessionGeneration === projectSessionGeneration ? owner : null;
  }, [projectSessionGeneration]);

  const interpolationOpen =
    currentActiveFieldWorkspace?.kind === 'interpolation-preview'
      ? currentActiveFieldWorkspace
      : null;
  const reportsOpen =
    currentActiveFieldWorkspace?.kind === 'report' ? currentActiveFieldWorkspace : null;
  const waitingReportOwner = reportsOpen?.stage === 'waiting-for-viewer' ? reportsOpen : null;
  const usgsOpen = currentActiveFieldWorkspace?.kind === 'usgs-acquisition';

  const layers = project?.terrainLayers ?? [];
  const activeDataset =
    layers.find((layer) => layer.id === project?.activeTerrainLayerId) ?? layers[0] ?? null;
  const activeTerrainIdentity = activeDataset
    ? [projectSessionGeneration, activeDataset.id, activeDataset.source.fingerprint].join('|')
    : null;
  const ordinaryReportViewerExpectedIdentity = activeDataset
    ? [
        project?.id ?? '',
        projectSessionGeneration,
        contentRevision,
        activeDataset.id,
        activeDataset.source.fingerprint,
        project?.settings.viewMode ?? '',
      ].join('|')
    : null;
  const ordinaryReportViewerReady =
    ordinaryReportViewerExpectedIdentity !== null &&
    ordinaryReportViewerReadyIdentity === ordinaryReportViewerExpectedIdentity;
  const activeSelectedSourceCell = useMemo(
    () =>
      selectedSourceCell?.terrainIdentity === activeTerrainIdentity
        ? { row: selectedSourceCell.row, column: selectedSourceCell.column }
        : null,
    [activeTerrainIdentity, selectedSourceCell],
  );
  const activeSelectedProjectCoordinate = useMemo(() => {
    if (
      !activeDataset ||
      !activeSelectedSourceCell ||
      activeDataset.georeferencing.transform.status !== 'known'
    ) {
      return null;
    }
    const coordinate = gridToProject(
      activeDataset.georeferencing.transform.value,
      activeSelectedSourceCell.column,
      activeSelectedSourceCell.row,
    );
    return Object.freeze([coordinate.x, coordinate.y] as const);
  }, [activeDataset, activeSelectedSourceCell]);
  const activeStatistics = activeDataset ? terrainStatisticsFor(activeDataset) : null;
  const activeDisplayGrid = useMemo(() => {
    if (!activeDataset) return null;
    const dimensions = getTerrainDisplayDimensions(activeDataset.width, activeDataset.height);
    return {
      sourceColumnIndices: sampleTerrainAxis(activeDataset.width, dimensions.width),
      sourceRowIndices: sampleTerrainAxis(activeDataset.height, dimensions.height),
    };
  }, [activeDataset]);
  const activeSummary = useMemo(
    () =>
      activeDataset && activeStatistics
        ? buildImportSummary(activeDataset, activeStatistics)
        : null,
    [activeDataset, activeStatistics],
  );
  const missingCellCount = activeStatistics?.missingCellCount ?? 0;
  const isFillingGaps = terrainProcessing !== null;
  const exceedsWorkerBudget =
    (activeDataset?.elevations.length ?? 0) > MAX_WORKER_INTERPOLATION_CELLS;
  const canFillGaps =
    Boolean(activeDataset) &&
    activeDataset?.provenance.classification === 'Imported' &&
    missingCellCount > 0 &&
    !exceedsWorkerBudget &&
    !isFillingGaps &&
    currentActiveFieldWorkspace === null;
  const fillGapsUnavailableReason = !activeDataset
    ? 'Load terrain before filling gaps.'
    : activeDataset.provenance.classification !== 'Imported'
      ? 'Supported interpolation previews require an Imported source terrain.'
      : missingCellCount === 0
        ? 'The active layer has no elevation gaps.'
        : exceedsWorkerBudget
          ? `Gap filling is unavailable above the worker budget of ${MAX_WORKER_INTERPOLATION_CELLS.toLocaleString()} cells.`
          : isFillingGaps
            ? 'Gap filling is already running.'
            : currentActiveFieldWorkspace
              ? `Close the active ${fieldWorkspaceLabel(currentActiveFieldWorkspace)} before filling gaps.`
              : null;
  useEffect(() => {
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      replaceActiveFieldWorkspace(null);
      setTerrainProcessing(null);
      setOrdinaryReportViewerReadyIdentity(null);
    });
    return () => {
      current = false;
    };
  }, [projectSessionGeneration, replaceActiveFieldWorkspace]);

  useEffect(() => {
    if (operationType !== 'open' && operationType !== 'import') return;
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      replaceActiveFieldWorkspace(null);
      setTerrainProcessing(null);
      setOrdinaryReportViewerReadyIdentity(null);
    });
    return () => {
      current = false;
    };
  }, [operationType, replaceActiveFieldWorkspace]);

  const stopActiveOperation = () => {
    replaceActiveFieldWorkspace(null);
    setTerrainProcessing(null);
    setOrdinaryReportViewerReadyIdentity(null);
  };

  const handleImport = (result: TerrainImportResult) => {
    const owner = currentFieldWorkspaceOwner();
    if (owner && owner.kind !== 'interpolation-preview') {
      setOperationStatus({
        tone: 'error',
        message: `Close the active ${fieldWorkspaceLabel(owner)} before replacing terrain.`,
      });
      return;
    }
    if (!project) {
      setOperationStatus({
        tone: 'error',
        message: 'Create or open a project before importing terrain.',
      });
      return;
    }
    if (
      project.terrainLayers.length > 0 &&
      !window.confirm(
        'Replace this project’s terrain layers? Existing source and derived terrain layers will be removed, while land records remain.',
      )
    ) {
      return;
    }
    stopActiveOperation();
    if (!projectActions.setTerrainSource(result.dataset)) {
      setOperationStatus({
        tone: 'error',
        message:
          'Terrain replacement was blocked because its spatial reference is incompatible with existing coordinates.',
      });
      return;
    }
    setLastInterpolation(null);
    setOperationStatus({
      tone: 'success',
      message: `Imported ${result.dataset.name}: ${result.summary.validCellCount.toLocaleString()} valid and ${result.summary.missingCellCount.toLocaleString()} missing cells.`,
    });
  };

  const handleGenerateSample = () => {
    const owner = currentFieldWorkspaceOwner();
    if (owner && owner.kind !== 'interpolation-preview') {
      setOperationStatus({
        tone: 'error',
        message: `Close the active ${fieldWorkspaceLabel(owner)} before replacing terrain.`,
      });
      return;
    }
    if (!project) {
      setOperationStatus({
        tone: 'error',
        message: 'Create or open a project before loading the opt-in sample.',
      });
      return;
    }
    if (
      project.terrainLayers.length > 0 &&
      !window.confirm(
        'Replace this project’s terrain layers with the opt-in sample? Land records remain.',
      )
    ) {
      return;
    }
    stopActiveOperation();
    const dataset = createSampleTerrainDataset();
    if (!projectActions.setTerrainSource(dataset)) return;
    setLastInterpolation(null);
    setOperationStatus({
      tone: 'success',
      message: 'Loaded the deterministic sample. It is Estimated data with relative units.',
    });
  };

  const handleFillGaps = () => {
    const owner = currentFieldWorkspaceOwner();
    if (owner) {
      setOperationStatus({
        tone: 'error',
        message: `Close the active ${fieldWorkspaceLabel(owner)} before filling gaps.`,
      });
      return;
    }
    if (!activeDataset || !canFillGaps) {
      setOperationStatus({
        tone: 'error',
        message: fillGapsUnavailableReason ?? 'Gap filling is unavailable for the active terrain.',
      });
      return;
    }
    replaceActiveFieldWorkspace({
      kind: 'interpolation-preview',
      sourceLayerId: activeDataset.id,
      recomputeLayerId: null,
      projectSessionGeneration,
    });
  };

  const handleRecomputeDerived = (layerId: string) => {
    if (terrainProcessing) {
      setOperationStatus({
        tone: 'error',
        message: 'A terrain gap operation is already running. Cancel it before recomputing.',
      });
      return;
    }
    const owner = currentFieldWorkspaceOwner();
    if (owner) {
      setOperationStatus({
        tone: 'error',
        message: `Close the active ${fieldWorkspaceLabel(owner)} before recomputing terrain.`,
      });
      return;
    }
    const derived = layers.find((layer) => layer.id === layerId);
    if (!derived || derived.provenance.classification !== 'Derived') {
      setOperationStatus({ tone: 'error', message: 'Only Derived terrain can be recomputed.' });
      return;
    }
    if (
      derived.provenance.method.name !== 'iterative-four-neighbor-mean' &&
      derived.provenance.method.name !== 'nearest-valid-cell'
    ) {
      setOperationStatus({
        tone: 'error',
        message: `Recomputation is unavailable for method ${derived.provenance.method.name}.`,
      });
      return;
    }
    const sourceLayerIds = derived.provenance.sourceLayerIds;
    const source =
      sourceLayerIds.length === 1
        ? layers.find((layer) => layer.id === sourceLayerIds[0])
        : undefined;
    if (!source || source.provenance.classification !== 'Imported') {
      setOperationStatus({
        tone: 'error',
        message:
          'Recomputation requires exactly one recorded Imported source terrain that still exists.',
      });
      return;
    }
    if (source.elevations.length > MAX_WORKER_INTERPOLATION_CELLS) {
      setOperationStatus({
        tone: 'error',
        message: `Recomputation is unavailable above the worker budget of ${MAX_WORKER_INTERPOLATION_CELLS.toLocaleString()} cells.`,
      });
      return;
    }
    replaceActiveFieldWorkspace({
      kind: 'interpolation-preview',
      sourceLayerId: source.id,
      recomputeLayerId: layerId,
      projectSessionGeneration,
    });
  };

  const handleRemoveDerived = (layerId: string) => {
    const owner = currentFieldWorkspaceOwner();
    if (terrainProcessing || owner) {
      setOperationStatus({
        tone: 'error',
        message: terrainProcessing
          ? 'Terrain removal is unavailable while terrain gap processing is active.'
          : `Close the active ${fieldWorkspaceLabel(owner!)} before removing terrain.`,
      });
      return;
    }
    if (!projectActions.removeDerivedTerrain(layerId)) return;
    if (lastInterpolation?.dataset.id === layerId) setLastInterpolation(null);
    setOperationStatus({
      tone: 'success',
      message: 'Removed the Derived terrain layer. Imported source terrain was retained.',
    });
  };

  const handleCancelGapFilling = () => interpolationPreviewRef.current?.cancel();

  const handleSelectLayer = (layerId: string) => {
    const owner = currentFieldWorkspaceOwner();
    if (terrainProcessing || owner) {
      setOperationStatus({
        tone: 'error',
        message: terrainProcessing
          ? 'Layer switching is unavailable while terrain gap processing is active.'
          : `Close the active ${fieldWorkspaceLabel(owner!)} before switching terrain layers.`,
      });
      return;
    }
    projectActions.setActiveTerrainLayer(layerId);
  };

  const handlePanelChange = (panel: string) => {
    if (panel === activePanel) return;
    const owner = currentFieldWorkspaceOwner();
    if (owner) {
      setOperationStatus({
        tone: 'error',
        message: `Save, cancel, or close the active ${fieldWorkspaceLabel(owner)} before changing panels.`,
      });
      return;
    }
    setOrdinaryReportViewerReadyIdentity(null);
    setActivePanel(panel);
  };

  const handleOpenUsgs = () => {
    const owner = currentFieldWorkspaceOwner();
    if (owner) {
      setOperationStatus({
        tone: 'error',
        message: `Close the active ${fieldWorkspaceLabel(owner)} before opening USGS acquisition.`,
      });
      return;
    }
    replaceActiveFieldWorkspace({ kind: 'usgs-acquisition', projectSessionGeneration });
  };

  const handleOpenReports = () => {
    const owner = currentFieldWorkspaceOwner();
    if (owner) {
      setOperationStatus({
        tone: 'error',
        message: `Save, cancel, or close the active ${fieldWorkspaceLabel(owner)} before opening Reports.`,
      });
      return;
    }
    const readyNow =
      activePanel === 'terrain' && ordinaryReportViewerReady && terrainViewerRef.current !== null;
    replaceActiveFieldWorkspace({
      kind: 'report',
      stage: readyNow ? 'open' : 'waiting-for-viewer',
      projectSessionGeneration,
    });
    if (!readyNow) {
      setOperationStatus({
        tone: 'working',
        message: 'Opening the ordinary terrain workspace and waiting for its active mesh…',
      });
    }
    setActivePanel('terrain');
  };

  const handleReportCaptureReadinessChange = (ready: boolean) => {
    setOrdinaryReportViewerReadyIdentity(ready ? ordinaryReportViewerExpectedIdentity : null);
    const owner = currentFieldWorkspaceOwner();
    if (owner?.kind !== 'report') return;
    const next: ActiveFieldWorkspace = {
      kind: 'report',
      stage: ready ? 'open' : 'waiting-for-viewer',
      projectSessionGeneration,
    };
    replaceActiveFieldWorkspace(next);
    if (ready) {
      setOperationStatus(null);
    }
  };

  const handleCancelWaitingReport = (expectedOwner: ReportWorkspaceOwner) => {
    const owner = currentFieldWorkspaceOwner();
    if (
      owner !== expectedOwner ||
      owner.kind !== 'report' ||
      owner.stage !== 'waiting-for-viewer'
    ) {
      return;
    }
    replaceActiveFieldWorkspace(null);
    setOperationStatus(null);
  };

  const handleRequestParcelEdit = (sessionId: string): boolean => {
    const owner = currentFieldWorkspaceOwner();
    if (owner) {
      setOperationStatus({
        tone: 'error',
        message: `Close the active ${fieldWorkspaceLabel(owner)} before editing a parcel.`,
      });
      return false;
    }
    replaceActiveFieldWorkspace({ kind: 'parcel-edit', sessionId, projectSessionGeneration });
    return true;
  };

  const handleReleaseParcelEdit = (sessionId: string) => {
    const owner = currentFieldWorkspaceOwner();
    if (owner?.kind === 'parcel-edit' && owner.sessionId === sessionId) {
      replaceActiveFieldWorkspace(null);
    }
  };

  const handleRequestOperationalEdit = (sessionId: string): boolean => {
    const owner = currentFieldWorkspaceOwner();
    if (owner) {
      setOperationStatus({
        tone: 'error',
        message: `Close the active ${fieldWorkspaceLabel(owner)} before editing an operational feature.`,
      });
      return false;
    }
    replaceActiveFieldWorkspace({ kind: 'operational-edit', sessionId, projectSessionGeneration });
    return true;
  };

  const handleReleaseOperationalEdit = (sessionId: string) => {
    const owner = currentFieldWorkspaceOwner();
    if (owner?.kind === 'operational-edit' && owner.sessionId === sessionId) {
      replaceActiveFieldWorkspace(null);
    }
  };

  const renderTerrainViewer = (options?: {
    readonly surfaceOnly?: boolean;
    readonly sessionView?: TerrainViewerSessionView | null;
    readonly onSessionViewReady?: (sessionId: string) => void;
    readonly operationalVisibleFeatureIds?: ReadonlySet<string> | null;
    readonly onOperationalEditCoordinate?: (coordinate: readonly [number, number]) => void;
  }) => (
    <TerrainViewer
      ref={options?.surfaceOnly ? undefined : terrainViewerRef}
      projectId={project?.id ?? null}
      projectContentRevision={contentRevision}
      projectSessionGeneration={projectSessionGeneration}
      terrainData={activeDataset}
      summary={activeSummary}
      interpolationResult={lastInterpolation}
      layers={layers}
      parcels={project?.parcels ?? []}
      selectedParcelId={project?.settings.selectedParcelId ?? null}
      operationalLayers={project?.operationalFeatureLayers ?? []}
      operationalFeatures={project?.operationalFeatures ?? []}
      selectedOperationalFeatureId={project?.settings.selectedOperationalFeatureId ?? null}
      operationalVisibleFeatureIds={options?.operationalVisibleFeatureIds ?? null}
      settings={
        project?.settings ?? {
          verticalExaggeration: 1,
          selectedParcelId: null,
          selectedOperationalLayerId: null,
          selectedOperationalFeatureId: null,
          viewMode: 'perspective-3d',
          gridVisible: true,
          wireframe: false,
          parcelOverlayVisible: true,
          parcelOverlayOpacity: 0.9,
          terrainOpacity: 1,
          colorRamp: 'elevation',
          inspectorVisible: true,
        }
      }
      processingState={terrainProcessing}
      acquisitions={project?.terrainAcquisitions ?? []}
      sessionView={options?.sessionView ?? null}
      surfaceOnly={options?.surfaceOnly ?? false}
      onSessionViewReady={options?.onSessionViewReady}
      onReportCaptureReadinessChange={
        options?.surfaceOnly ? undefined : handleReportCaptureReadinessChange
      }
      onSelectLayer={handleSelectLayer}
      onSelectParcel={projectActions.selectParcel}
      onSelectOperationalFeature={projectActions.selectOperationalFeature}
      onOperationalEditCoordinate={options?.onOperationalEditCoordinate}
      onProbeSelectionChange={(cell) =>
        setSelectedSourceCell(
          cell && activeTerrainIdentity
            ? { ...cell, terrainIdentity: activeTerrainIdentity }
            : null,
        )
      }
      onRemoveDerived={handleRemoveDerived}
      onRecomputeDerived={handleRecomputeDerived}
      onSettingsChange={projectActions.updateViewerSettings}
    />
  );

  return (
    <AppContainer>
      <Sidebar activePanel={activePanel} onPanelChange={handlePanelChange} />
      <MainContent>
        <ProjectWorkspaceBar />
        <WorkspaceEditor disabled={importWorking} aria-busy={importWorking}>
          <Toolbar
            workspaceEnabled={Boolean(project)}
            activeDataset={activeDataset}
            layers={layers}
            canFillGaps={canFillGaps}
            fillGapsUnavailableReason={fillGapsUnavailableReason}
            isFillingGaps={isFillingGaps}
            operationStatus={operationStatus}
            onImportResult={handleImport}
            onGenerateSample={handleGenerateSample}
            onOpenUsgs={handleOpenUsgs}
            onOpenReports={handleOpenReports}
            onFillGaps={handleFillGaps}
            onCancelGapFilling={handleCancelGapFilling}
            onLayerChange={handleSelectLayer}
          />
          <Suspense fallback={<PanelFallback>Loading workspace…</PanelFallback>}>
            {activePanel === 'terrain' ? renderTerrainViewer() : null}
            {activePanel === 'parcels' ? (
              <ParcelManager
                key={`parcel-manager-${projectSessionGeneration}`}
                activeTerrain={activeDataset}
                displayGrid={activeDisplayGrid}
                selectedSourceCell={activeSelectedSourceCell}
                onRequestGraphicalEdit={handleRequestParcelEdit}
                onReleaseGraphicalEdit={handleReleaseParcelEdit}
                renderTerrainEditSurface={(request) =>
                  renderTerrainViewer({
                    surfaceOnly: true,
                    sessionView: request.orthographicNorthUpRequested
                      ? {
                          sessionId: request.editSessionId,
                          kind: 'parcel-edit',
                          viewMode: 'orthographic-2d',
                          northUp: true,
                        }
                      : null,
                    onSessionViewReady: request.onSessionViewReady,
                  })
                }
              />
            ) : null}
            {activePanel === 'operational' ? (
              <OperationalMappingPanel
                key={`operational-mapping-${projectSessionGeneration}`}
                activeTerrain={activeDataset}
                displayGrid={activeDisplayGrid}
                selectedTerrainCoordinate={activeSelectedProjectCoordinate}
                onRequestEdit={handleRequestOperationalEdit}
                onReleaseEdit={handleReleaseOperationalEdit}
                renderTerrainSurface={(request) =>
                  renderTerrainViewer({
                    surfaceOnly: true,
                    operationalVisibleFeatureIds: request.visibleFeatureIds,
                    sessionView: request.editSession
                      ? {
                          sessionId: request.editSession.sessionId,
                          kind: 'operational-edit',
                          viewMode: 'orthographic-2d',
                          northUp: true,
                        }
                      : null,
                    onOperationalEditCoordinate: request.editSession?.onCoordinate,
                  })
                }
              />
            ) : null}
            {activePanel === 'notes' ? <NotesPanel /> : null}
            {activePanel === 'analytics' ? <AnalyticsPanel terrainData={activeDataset} /> : null}
          </Suspense>
          {usgsOpen && project ? (
            <Suspense
              fallback={
                <PanelFallback role="status">Loading USGS acquisition workflow…</PanelFallback>
              }
            >
              <UsgsTerrainAcquisition
                project={project}
                projectRevision={contentRevision}
                projectSessionGeneration={projectSessionGeneration}
                onClose={() => {
                  if (currentFieldWorkspaceOwner()?.kind === 'usgs-acquisition') {
                    replaceActiveFieldWorkspace(null);
                  }
                }}
                onCommitTerrain={projectActions.setUsgsTerrainSource}
                onCommitVerification={projectActions.addTerrainVerification}
              />
            </Suspense>
          ) : null}
          {waitingReportOwner ? (
            <PanelFallback role="status">
              <WaitingFallbackContent>
                <span>Preparing the ordinary terrain viewer for a truthful report capture…</span>
                <FallbackButton
                  type="button"
                  onClick={() => handleCancelWaitingReport(waitingReportOwner)}
                >
                  Cancel report preparation
                </FallbackButton>
              </WaitingFallbackContent>
            </PanelFallback>
          ) : null}
          {reportsOpen?.stage === 'open' && project ? (
            <Suspense
              fallback={<PanelFallback role="status">Loading report workspace…</PanelFallback>}
            >
              <ReportWorkspace
                project={project}
                projectContentRevision={contentRevision}
                projectSessionGeneration={projectSessionGeneration}
                applicationVersion={packageMetadata.version}
                onCapture={(selectedParcelId) => {
                  const owner = currentFieldWorkspaceOwner();
                  if (owner?.kind !== 'report' || owner.stage !== 'open') {
                    throw new Error('The report workspace no longer owns the ordinary viewer.');
                  }
                  if (!ordinaryReportViewerReady) {
                    throw new Error(
                      'Wait for the ordinary terrain viewer before capturing a report.',
                    );
                  }
                  const viewer = terrainViewerRef.current;
                  if (!viewer)
                    throw new Error('Open the terrain workspace before capturing a report.');
                  return viewer.captureTerrainForReport(selectedParcelId);
                }}
                onClose={() => {
                  if (currentFieldWorkspaceOwner()?.kind === 'report') {
                    replaceActiveFieldWorkspace(null);
                  }
                }}
              />
            </Suspense>
          ) : null}
          {interpolationOpen && project ? (
            <Suspense
              fallback={<PanelFallback role="status">Loading interpolation preview…</PanelFallback>}
            >
              <InterpolationPreviewWorkspace
                ref={interpolationPreviewRef}
                project={project}
                projectContentRevision={contentRevision}
                projectSessionGeneration={projectSessionGeneration}
                initialSourceLayerId={interpolationOpen.sourceLayerId}
                recomputeLayerId={interpolationOpen.recomputeLayerId}
                onCommit={(result) => {
                  if (!projectActions.commitDerivedTerrainPreview(result.dataset)) return false;
                  setLastInterpolation(result);
                  setOperationStatus({
                    tone: 'success',
                    message: `Committed exact ${result.method} preview: ${result.changedCellCount.toLocaleString()} cells changed and ${result.unresolvedCellCount.toLocaleString()} remain unresolved.`,
                  });
                  return true;
                }}
                onProcessingChange={setTerrainProcessing}
                onClose={() => {
                  if (currentFieldWorkspaceOwner()?.kind === 'interpolation-preview') {
                    replaceActiveFieldWorkspace(null);
                  }
                }}
              />
            </Suspense>
          ) : null}
        </WorkspaceEditor>
      </MainContent>
    </AppContainer>
  );
}

function App() {
  return (
    <ProjectProvider>
      <ProjectWorkspace />
    </ProjectProvider>
  );
}

function fieldWorkspaceLabel(workspace: Exclude<ActiveFieldWorkspace, null>): string {
  switch (workspace.kind) {
    case 'parcel-edit':
      return 'parcel edit';
    case 'operational-edit':
      return 'operational feature edit';
    case 'interpolation-preview':
      return 'interpolation preview';
    case 'report':
      return 'report workspace';
    case 'usgs-acquisition':
      return 'USGS acquisition';
  }
}

export default App;
