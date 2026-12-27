import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import styled from 'styled-components';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { GapInterpolationResult } from '../domain/analysis';
import type { TerrainImportSummary } from '../domain/import';
import type { Parcel } from '../domain/parcel';
import type { ProjectSettings } from '../domain/project';
import type { OperationalFeature, OperationalFeatureLayer } from '../domain/operationalFeature';
import type { TerrainDataset } from '../domain/terrain';
import type { TerrainProcessingState } from '../state/terrainProcessing';
import type { TerrainAcquisitionRecord } from '../domain/usgsAcquisition';
import {
  REPORT_OUTPUT_LIMITS,
  type ReportCaptureOrientation,
  type TerrainReportCaptureInput,
} from '../reporting/reportModel';
import {
  applyOrthographicFit,
  applyPerspectiveFit,
  resizeOrthographicCamera,
  viewBoundsFromObject,
  type ViewBounds,
} from '../rendering/cameraController';
import {
  createParcelOverlay,
  disposeParcelOverlay,
  MAX_RENDERER_AGGREGATE_VERTICES,
  MAX_RENDERER_HELPER_VERTICES,
  parcelIdFromIntersection,
  updateParcelOverlayOpacity,
  type ParcelOverlayResult,
} from '../rendering/parcelOverlay';
import {
  createOperationalOverlay,
  disposeOperationalOverlay,
  operationalFeatureIdFromIntersection,
  type OperationalOverlayResult,
} from '../rendering/operationalOverlay';
import {
  createTerrainMesh,
  disposeTerrainObject,
  replaceTerrainObject,
  terrainDisplayResolutionLabel,
  updateTerrainColors,
  updateTerrainMaterial,
  updateTerrainVerticalExaggeration,
  type TerrainMeshResult,
} from '../rendering/terrainDisplay';
import { probeTerrainAtLocalPoint, type TerrainProbeResult } from '../rendering/terrainProbe';
import { createTerrainNorthUpProjection } from '../rendering/terrainNorthUpProjection';
import LayerPanel from './LayerPanel';
import TerrainInspector from './TerrainInspector';

const Workspace = styled.section`
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  display: flex;
  overflow: hidden;
  background: #101820;
`;

const ViewerStage = styled.div`
  flex: 1;
  min-width: 0;
  min-height: 0;
  position: relative;
  overflow: hidden;
  background: #101820;

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    outline: none;
  }

  canvas:focus-visible {
    outline: 4px solid #f2c14e;
    outline-offset: -4px;
  }
`;

const Overlay = styled.div`
  position: absolute;
  inset: 0;
  background: rgba(10, 15, 20, 0.82);
  display: grid;
  place-items: center;
  color: white;
  font-size: 16px;
  z-index: 10;
  text-align: center;
  padding: 24px;
`;

const EmptyState = styled(Overlay)`
  background: radial-gradient(circle at 50% 45%, rgba(50, 94, 122, 0.45), transparent 30%), #101820;
  color: #d7e2e7;
  line-height: 1.6;
`;

const ErrorPanel = styled.div`
  position: absolute;
  left: 18px;
  bottom: 18px;
  max-width: min(620px, calc(100% - 36px));
  padding: 13px 15px;
  border: 1px solid #b95d50;
  border-radius: 8px;
  background: rgba(63, 23, 20, 0.96);
  color: #ffd2cc;
  z-index: 12;
`;

const ViewerNotice = styled.div`
  position: absolute;
  left: 14px;
  bottom: 14px;
  max-width: min(610px, calc(100% - 28px));
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(12, 18, 23, 0.88);
  color: #dce8ee;
  font-size: 12px;
  line-height: 1.35;
  z-index: 5;
`;

interface TerrainViewerProps {
  readonly projectId: string | null;
  readonly projectContentRevision: number;
  readonly projectSessionGeneration: number;
  readonly terrainData: TerrainDataset | null;
  readonly summary: TerrainImportSummary | null;
  readonly interpolationResult: GapInterpolationResult | null;
  readonly layers: readonly TerrainDataset[];
  readonly parcels: readonly Parcel[];
  readonly selectedParcelId: string | null;
  readonly operationalLayers?: readonly OperationalFeatureLayer[];
  readonly operationalFeatures?: readonly OperationalFeature[];
  readonly selectedOperationalFeatureId?: string | null;
  /** A transient presentation filter. It never changes persisted feature geometry or visibility. */
  readonly operationalVisibleFeatureIds?: ReadonlySet<string> | null;
  readonly settings: ProjectSettings;
  readonly processingState: TerrainProcessingState;
  /**
   * A transient presentation request owned by an active editing workflow.
   * It never flows through `onSettingsChange`, so project viewer preferences
   * remain unchanged when the workflow closes.
   */
  readonly sessionView?: TerrainViewerSessionView | null;
  readonly surfaceOnly?: boolean;
  readonly onSessionViewReady?: (sessionId: string) => void;
  readonly onReportCaptureReadinessChange?: (ready: boolean) => void;
  /** Optional bounded instrumentation for renderer lifecycle acceptance. */
  readonly onTerrainMeshPrepared?: (terrainLayerId: string) => void;
  /** Renderer construction seam used by deterministic lifecycle tests. */
  readonly rendererFactory?: (parameters: THREE.WebGLRendererParameters) => THREE.WebGLRenderer;
  readonly acquisitions?: readonly TerrainAcquisitionRecord[];
  readonly onSelectLayer: (id: string) => void;
  readonly onSelectParcel: (id: string | null) => void;
  readonly onSelectOperationalFeature?: (layerId: string | null, id: string | null) => void;
  readonly onProbeSelectionChange?: (
    cell: { readonly row: number; readonly column: number } | null,
  ) => void;
  readonly onOperationalEditCoordinate?: (coordinate: readonly [number, number]) => void;
  readonly onRemoveDerived: (id: string) => void;
  readonly onRecomputeDerived: (id: string) => void;
  readonly onSettingsChange: (changes: Partial<ProjectSettings>) => void;
}

const EMPTY_OPERATIONAL_LAYERS: readonly OperationalFeatureLayer[] = Object.freeze([]);
const EMPTY_OPERATIONAL_FEATURES: readonly OperationalFeature[] = Object.freeze([]);

export interface TerrainViewerSessionView {
  readonly sessionId: string;
  readonly kind: 'parcel-edit' | 'operational-edit';
  readonly viewMode: 'orthographic-2d';
  readonly northUp: true;
}

export interface TerrainViewerHandle {
  readonly captureTerrainForReport: (selectedParcelId: string | null) => TerrainReportCaptureInput;
}

type TerrainCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

const TerrainViewer = forwardRef<TerrainViewerHandle, TerrainViewerProps>(function TerrainViewer(
  {
    projectId,
    projectContentRevision,
    projectSessionGeneration,
    terrainData,
    summary,
    interpolationResult,
    layers,
    parcels,
    selectedParcelId,
    operationalLayers = EMPTY_OPERATIONAL_LAYERS,
    operationalFeatures = EMPTY_OPERATIONAL_FEATURES,
    selectedOperationalFeatureId = null,
    operationalVisibleFeatureIds = null,
    settings,
    processingState,
    sessionView = null,
    surfaceOnly = false,
    onSessionViewReady,
    onReportCaptureReadinessChange,
    onTerrainMeshPrepared,
    rendererFactory,
    acquisitions = [],
    onSelectLayer,
    onSelectParcel,
    onSelectOperationalFeature,
    onProbeSelectionChange,
    onOperationalEditCoordinate,
    onRemoveDerived,
    onRecomputeDerived,
    onSettingsChange,
  }: TerrainViewerProps,
  ref,
) {
  const effectiveViewMode = sessionView?.viewMode ?? settings.viewMode;
  const reportCaptureIdentity = [
    projectId ?? '',
    projectSessionGeneration,
    projectContentRevision,
    terrainData?.id ?? '',
    terrainData?.source.fingerprint ?? '',
    effectiveViewMode,
  ].join('|');
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const perspectiveCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthographicCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const activeCameraRef = useRef<TerrainCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const terrainResultRef = useRef<TerrainMeshResult | null>(null);
  const parcelOverlayRef = useRef<ParcelOverlayResult | null>(null);
  const operationalOverlayRef = useRef<OperationalOverlayResult | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const lastBoundsRef = useRef<ViewBounds | null>(null);
  const renderRunRef = useRef(0);
  const lockedProbeRef = useRef(false);
  const settingsRef = useRef(settings);
  const effectiveViewModeRef = useRef<'perspective-3d' | 'orthographic-2d'>(
    sessionView?.viewMode ?? settings.viewMode,
  );
  const datasetRef = useRef(terrainData);
  const parcelsRef = useRef(parcels);
  const selectedParcelIdRef = useRef(selectedParcelId);
  const operationalLayersRef = useRef(operationalLayers);
  const operationalFeaturesRef = useRef(operationalFeatures);
  const selectedOperationalFeatureIdRef = useRef(selectedOperationalFeatureId);
  const operationalVisibleFeatureIdsRef = useRef(operationalVisibleFeatureIds);
  const onSelectParcelRef = useRef(onSelectParcel);
  const onSelectOperationalFeatureRef = useRef(onSelectOperationalFeature);
  const onProbeSelectionChangeRef = useRef(onProbeSelectionChange);
  const onOperationalEditCoordinateRef = useRef(onOperationalEditCoordinate);
  const sessionViewRef = useRef(sessionView);
  const onSessionViewReadyRef = useRef(onSessionViewReady);
  const onReportCaptureReadinessChangeRef = useRef(onReportCaptureReadinessChange);
  const onTerrainMeshPreparedRef = useRef(onTerrainMeshPrepared);
  const rendererFactoryRef = useRef(rendererFactory);
  const [loading, setLoading] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [probe, setProbe] = useState<TerrainProbeResult | null>(null);
  const [probeLocked, setProbeLocked] = useState(false);
  const [overlayWarnings, setOverlayWarnings] = useState<readonly string[]>([]);
  const [renderedParcelVertices, setRenderedParcelVertices] = useState(0);
  const [operationalOverlayWarnings, setOperationalOverlayWarnings] = useState<readonly string[]>(
    [],
  );
  const [renderedOperationalVertices, setRenderedOperationalVertices] = useState(0);
  const initialCaptureOrientation: ReportCaptureOrientation =
    effectiveViewModeRef.current === 'orthographic-2d' ? 'orthographic-grid-up' : 'perspective';
  const captureOrientationRef = useRef<ReportCaptureOrientation>(initialCaptureOrientation);
  const [captureOrientation, setCaptureOrientationState] =
    useState<ReportCaptureOrientation>(initialCaptureOrientation);
  const reportCaptureReadyRef = useRef(false);
  const reportCaptureIdentityRef = useRef(reportCaptureIdentity);
  const preparedReportCaptureIdentityRef = useRef<string | null>(null);

  settingsRef.current = settings;
  datasetRef.current = terrainData;
  parcelsRef.current = parcels;
  selectedParcelIdRef.current = selectedParcelId;
  operationalLayersRef.current = operationalLayers;
  operationalFeaturesRef.current = operationalFeatures;
  selectedOperationalFeatureIdRef.current = selectedOperationalFeatureId;
  operationalVisibleFeatureIdsRef.current = operationalVisibleFeatureIds;
  onSelectParcelRef.current = onSelectParcel;
  onSelectOperationalFeatureRef.current = onSelectOperationalFeature;
  onProbeSelectionChangeRef.current = onProbeSelectionChange;
  onOperationalEditCoordinateRef.current = onOperationalEditCoordinate;
  sessionViewRef.current = sessionView;
  onSessionViewReadyRef.current = onSessionViewReady;
  onReportCaptureReadinessChangeRef.current = onReportCaptureReadinessChange;
  onTerrainMeshPreparedRef.current = onTerrainMeshPrepared;
  rendererFactoryRef.current = rendererFactory;
  lockedProbeRef.current = probeLocked;
  reportCaptureIdentityRef.current = reportCaptureIdentity;
  effectiveViewModeRef.current = effectiveViewMode;

  const setCaptureOrientation = useCallback((next: ReportCaptureOrientation) => {
    captureOrientationRef.current = next;
    setCaptureOrientationState((current) => (current === next ? current : next));
  }, []);

  const setReportCaptureReady = useCallback((ready: boolean, identity?: string) => {
    const preparedIdentity = identity ?? reportCaptureIdentityRef.current;
    if (ready && preparedIdentity !== reportCaptureIdentityRef.current) return;
    if (
      reportCaptureReadyRef.current === ready &&
      (!ready || preparedReportCaptureIdentityRef.current === preparedIdentity)
    ) {
      return;
    }
    reportCaptureReadyRef.current = ready;
    preparedReportCaptureIdentityRef.current = ready ? preparedIdentity : null;
    onReportCaptureReadinessChangeRef.current?.(ready);
  }, []);

  const stageAspect = useCallback(() => {
    const stage = stageRef.current;
    return stage && stage.clientHeight > 0 ? stage.clientWidth / stage.clientHeight : 1;
  }, []);

  const createControls = useCallback((camera: TerrainCamera, canvas: HTMLCanvasElement) => {
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = true;
    controls.enableZoom = true;
    controls.enableRotate = camera instanceof THREE.PerspectiveCamera;
    controls.maxPolarAngle = Math.PI / 2;
    if (camera instanceof THREE.OrthographicCamera) {
      controls.minZoom = 0.1;
      controls.maxZoom = 40;
    }
    return controls;
  }, []);

  const fitTerrain = useCallback(() => {
    const camera = activeCameraRef.current;
    const controls = controlsRef.current;
    const result = terrainResultRef.current;
    if (!camera || !controls || !result) return;
    const bounds = viewBoundsFromObject(result.mesh);
    lastBoundsRef.current = bounds;
    const aspect = stageAspect();
    if (camera instanceof THREE.PerspectiveCamera) {
      const fit = applyPerspectiveFit(camera, bounds, aspect);
      controls.target.set(fit.target.x, fit.target.y, fit.target.z);
      controls.minDistance = fit.minDistance;
      controls.maxDistance = fit.maxDistance;
      setCaptureOrientation('perspective');
    } else {
      const fit = applyOrthographicFit(camera, bounds, aspect);
      controls.target.set(fit.target.x, fit.target.y, fit.target.z);
      controls.minZoom = fit.minZoom;
      controls.maxZoom = fit.maxZoom;
      setCaptureOrientation('orthographic-grid-up');
    }
    controls.update();
  }, [setCaptureOrientation, stageAspect]);

  const northUp = useCallback((): ReportCaptureOrientation => {
    const camera = activeCameraRef.current;
    const controls = controlsRef.current;
    const bounds = lastBoundsRef.current;
    if (!camera || !controls || !bounds) return captureOrientationRef.current;
    let nextOrientation: ReportCaptureOrientation;
    if (camera instanceof THREE.OrthographicCamera) {
      const fit = applyOrthographicFit(camera, bounds, stageAspect());
      nextOrientation = 'orthographic-grid-up';
      const dataset = datasetRef.current;
      const terrainResult = terrainResultRef.current;
      if (dataset && terrainResult && dataset.georeferencing.transform.status === 'known') {
        try {
          const projection = createTerrainNorthUpProjection(
            dataset,
            terrainResult.transform,
            stageAspect(),
          );
          camera.left = -projection.halfWidth;
          camera.right = projection.halfWidth;
          camera.top = projection.halfHeight;
          camera.bottom = -projection.halfHeight;
          camera.up.set(projection.up.x, 0, projection.up.z);
          camera.lookAt(fit.target.x, fit.target.y, fit.target.z);
          camera.updateProjectionMatrix();
          nextOrientation = 'orthographic-north-up';
        } catch {
          // The ordinary deterministic row-up fit remains truthful when
          // affine north cannot be established (graphical editing is disabled).
        }
      }
      controls.target.set(fit.target.x, fit.target.y, fit.target.z);
    } else {
      nextOrientation = 'perspective';
      const target = controls.target.clone();
      const distance = Math.max(camera.position.distanceTo(target), 1);
      camera.up.set(0, 1, 0);
      camera.position.set(target.x, target.y + distance * 0.72, target.z + distance);
      camera.lookAt(target);
      camera.updateProjectionMatrix();
    }
    setCaptureOrientation(nextOrientation);
    controls.update();
    return nextOrientation;
  }, [setCaptureOrientation, stageAspect]);

  const clearProbe = useCallback(() => {
    setProbeLocked(false);
    setProbe(null);
    onProbeSelectionChangeRef.current?.(null);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      captureTerrainForReport(reportSelectedParcelId) {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = activeCameraRef.current;
        const controls = controlsRef.current;
        const dataset = datasetRef.current;
        const terrainResult = terrainResultRef.current;
        if (!projectId || !renderer || !scene || !camera || !controls || !dataset) {
          throw new Error('A rendered project terrain view is required before capturing a report.');
        }
        if (
          !terrainResult ||
          renderError ||
          loading ||
          !reportCaptureReadyRef.current ||
          preparedReportCaptureIdentityRef.current !== reportCaptureIdentityRef.current
        ) {
          throw new Error(
            'Wait for the active terrain surface to finish rendering before capture.',
          );
        }
        const actualViewMode =
          camera instanceof THREE.OrthographicCamera ? 'orthographic-2d' : 'perspective-3d';
        const orientation = captureOrientationRef.current;
        if (
          (actualViewMode === 'perspective-3d' && orientation !== 'perspective') ||
          (actualViewMode === 'orthographic-2d' && orientation === 'perspective')
        ) {
          throw new Error('The active report camera orientation is not ready for capture.');
        }
        const northUpForCapture = orientation === 'orthographic-north-up';
        const reportParcel =
          reportSelectedParcelId === null
            ? null
            : (parcelsRef.current.find((parcel) => parcel.id === reportSelectedParcelId) ?? null);
        if (reportSelectedParcelId !== null && !reportParcel) {
          throw new Error(
            'The parcel selected for this report is no longer in the active project.',
          );
        }

        const visibleOverlay = parcelOverlayRef.current;
        let reportOverlay: ParcelOverlayResult | null = null;
        try {
          if (
            settingsRef.current.parcelOverlayVisible &&
            reportSelectedParcelId !== selectedParcelIdRef.current
          ) {
            reportOverlay = createParcelOverlay(
              parcelsRef.current,
              reportSelectedParcelId,
              dataset,
              terrainResult.displayGrid,
              terrainResult.transform,
              settingsRef.current.parcelOverlayOpacity,
            );
            if (visibleOverlay) visibleOverlay.object.visible = false;
            scene.add(reportOverlay.object);
          }

          renderer.render(scene, camera);
          const source = renderer.domElement;
          if (source.width <= 0 || source.height <= 0) {
            throw new Error('The terrain canvas has no visible pixels to capture.');
          }
          const scale = Math.min(
            1,
            REPORT_OUTPUT_LIMITS.captureWidth / source.width,
            REPORT_OUTPUT_LIMITS.captureHeight / source.height,
            Math.sqrt(REPORT_OUTPUT_LIMITS.capturePixels / (source.width * source.height)),
          );
          const width = Math.max(1, Math.floor(source.width * scale));
          const height = Math.max(1, Math.floor(source.height * scale));
          const captureCanvas = document.createElement('canvas');
          captureCanvas.width = width;
          captureCanvas.height = height;
          try {
            const context = captureCanvas.getContext('2d');
            if (!context) throw new Error('A bounded report capture canvas could not be created.');
            context.drawImage(source, 0, 0, width, height);
            const pngDataUrl = captureCanvas.toDataURL('image/png');
            const position = camera.position;
            const target = controls.target;
            const units =
              dataset.elevationUnits.status === 'known'
                ? ({ status: 'available', value: dataset.elevationUnits.value.label } as const)
                : ({
                    status: 'unavailable',
                    state: dataset.elevationUnits.status,
                    reason: dataset.elevationUnits.reason,
                  } as const);
            const visibleOperationalLayerIds = new Set(
              operationalLayersRef.current
                .filter((layer) => layer.visible)
                .map((layer) => layer.id),
            );
            const operationalFeatureFilter = operationalVisibleFeatureIdsRef.current;
            const visibleOperationalFeatures = operationalFeaturesRef.current.filter(
              (feature) =>
                visibleOperationalLayerIds.has(feature.layerId) &&
                (!operationalFeatureFilter || operationalFeatureFilter.has(feature.id)),
            );
            const selectedOperationalFeature = operationalFeaturesRef.current.find(
              (feature) => feature.id === selectedOperationalFeatureIdRef.current,
            );
            const operationalAlternativeText =
              visibleOperationalFeatures.length > 0
                ? ` and ${visibleOperationalFeatures.length.toLocaleString()} visible operational ${visibleOperationalFeatures.length === 1 ? 'feature' : 'features'}${selectedOperationalFeature ? `, highlighting ${selectedOperationalFeature.name}` : ''}`
                : '';
            return {
              projectId,
              projectContentRevision,
              projectSessionGeneration,
              activeTerrainLayerId: dataset.id,
              terrainFingerprint: dataset.source.fingerprint,
              viewMode: actualViewMode,
              cameraFraming: {
                viewMode: actualViewMode,
                orientation,
                position: [position.x, position.y, position.z],
                target: [target.x, target.y, target.z],
                zoom: camera.zoom,
                northUp: northUpForCapture,
              },
              colorRamp: settingsRef.current.colorRamp,
              wireframe: settingsRef.current.wireframe,
              gridVisible: settingsRef.current.gridVisible,
              terrainOpacity: settingsRef.current.terrainOpacity,
              verticalExaggeration: settingsRef.current.verticalExaggeration,
              selectedParcelId: reportSelectedParcelId,
              parcelOverlayVisible: settingsRef.current.parcelOverlayVisible,
              parcelOverlayOpacity: settingsRef.current.parcelOverlayOpacity,
              legend: {
                representedValue: `Elevation presentation for ${dataset.name}`,
                units,
                displayOnly: true,
                noDataAppearance: 'Dark holes without fabricated elevation values',
              },
              capturedAt: new Date().toISOString(),
              width,
              height,
              pngDataUrl,
              alternativeText: `${reportOrientationAlternativeText(orientation)} terrain view of ${dataset.name}, with ${settingsRef.current.colorRamp} display styling${settingsRef.current.parcelOverlayVisible ? ' and project parcel overlays' : ''}${reportParcel && settingsRef.current.parcelOverlayVisible ? `, highlighting ${reportParcel.name}` : ''}${operationalAlternativeText}.`,
            };
          } finally {
            captureCanvas.width = 0;
            captureCanvas.height = 0;
          }
        } catch (error) {
          throw new Error(
            `Terrain capture failed without changing the project: ${error instanceof Error ? error.message : String(error)}`,
          );
        } finally {
          if (reportOverlay) {
            scene.remove(reportOverlay.object);
            disposeParcelOverlay(reportOverlay.object);
          }
          if (visibleOverlay) visibleOverlay.object.visible = true;
        }
      },
    }),
    [loading, projectContentRevision, projectId, projectSessionGeneration, renderError],
  );

  const rebuildParcelOverlay = useCallback(() => {
    const scene = sceneRef.current;
    const result = terrainResultRef.current;
    const dataset = datasetRef.current;
    if (!scene) return;
    if (parcelOverlayRef.current) {
      scene.remove(parcelOverlayRef.current.object);
      disposeParcelOverlay(parcelOverlayRef.current.object);
      parcelOverlayRef.current = null;
    }
    setOverlayWarnings([]);
    setRenderedParcelVertices(0);
    if (!result || !dataset || !settingsRef.current.parcelOverlayVisible) return;
    const overlay = createParcelOverlay(
      parcelsRef.current,
      selectedParcelIdRef.current,
      dataset,
      result.displayGrid,
      result.transform,
      settingsRef.current.parcelOverlayOpacity,
    );
    parcelOverlayRef.current = overlay;
    scene.add(overlay.object);
    setOverlayWarnings(overlay.warnings);
    setRenderedParcelVertices(overlay.vertexCount);
  }, []);

  const rebuildOperationalOverlay = useCallback(() => {
    const scene = sceneRef.current;
    const result = terrainResultRef.current;
    const dataset = datasetRef.current;
    if (!scene) return;
    if (operationalOverlayRef.current) {
      scene.remove(operationalOverlayRef.current.object);
      disposeOperationalOverlay(operationalOverlayRef.current.object);
      operationalOverlayRef.current = null;
    }
    setOperationalOverlayWarnings([]);
    setRenderedOperationalVertices(0);
    if (!result || !dataset || operationalFeaturesRef.current.length === 0) return;
    const overlay = createOperationalOverlay(
      operationalLayersRef.current,
      operationalFeaturesRef.current,
      selectedOperationalFeatureIdRef.current,
      dataset,
      result.displayGrid,
      result.transform,
      { visibleFeatureIds: operationalVisibleFeatureIdsRef.current },
    );
    operationalOverlayRef.current = overlay;
    scene.add(overlay.object);
    setOperationalOverlayWarnings(overlay.warnings);
    setRenderedOperationalVertices(overlay.vertexCount);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    setReportCaptureReady(false);
    let animationFrameId = 0;
    let pointerFrameId = 0;
    let resizeObserver: ResizeObserver | null = null;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x8ab7cc);
    scene.fog = new THREE.Fog(0x8ab7cc, 250, 1_500);
    sceneRef.current = scene;

    try {
      const perspective = new THREE.PerspectiveCamera(55, stageAspect(), 0.1, 2_000);
      const orthographic = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 2_000);
      perspectiveCameraRef.current = perspective;
      orthographicCameraRef.current = orthographic;
      const rendererParameters: THREE.WebGLRendererParameters = {
        antialias: true,
        powerPreference: 'high-performance',
      };
      const renderer = rendererFactoryRef.current
        ? rendererFactoryRef.current(rendererParameters)
        : new THREE.WebGLRenderer(rendererParameters);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.domElement.tabIndex = 0;
      renderer.domElement.setAttribute(
        'aria-label',
        'Interactive terrain surface. Hover to inspect, click to lock a cell or select a parcel, and press Escape to clear.',
      );
      stage.appendChild(renderer.domElement);
      rendererRef.current = renderer;

      const active =
        effectiveViewModeRef.current === 'orthographic-2d' ? orthographic : perspective;
      activeCameraRef.current = active;
      controlsRef.current = createControls(active, renderer.domElement);

      scene.add(new THREE.HemisphereLight(0xffffff, 0x394650, 1.35));
      const directionalLight = new THREE.DirectionalLight(0xffffff, 1.8);
      directionalLight.position.set(80, 140, 60);
      scene.add(directionalLight);
      const grid = new THREE.GridHelper(100, 20, 0x4d6c7c, 0x36505f);
      grid.name = 'terrain-grid';
      gridRef.current = grid;
      scene.add(grid);

      const resize = () => {
        const width = stage.clientWidth;
        const height = stage.clientHeight;
        if (width <= 0 || height <= 0) return;
        const aspect = width / height;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height, false);
        perspective.aspect = aspect;
        perspective.updateProjectionMatrix();
        const bounds = lastBoundsRef.current;
        if (bounds) {
          const dataset = datasetRef.current;
          const terrainResult = terrainResultRef.current;
          if (
            captureOrientationRef.current === 'orthographic-north-up' &&
            dataset &&
            terrainResult &&
            dataset.georeferencing.transform.status === 'known'
          ) {
            try {
              const projection = createTerrainNorthUpProjection(
                dataset,
                terrainResult.transform,
                aspect,
              );
              orthographic.left = -projection.halfWidth;
              orthographic.right = projection.halfWidth;
              orthographic.top = projection.halfHeight;
              orthographic.bottom = -projection.halfHeight;
              orthographic.up.set(projection.up.x, 0, projection.up.z);
              orthographic.lookAt(
                controlsRef.current?.target ??
                  new THREE.Vector3(bounds.center.x, bounds.center.y, bounds.center.z),
              );
              orthographic.updateProjectionMatrix();
            } catch {
              // Preserve the last successfully established affine-aware orientation and framing.
            }
          } else {
            resizeOrthographicCamera(orthographic, bounds, aspect);
          }
        }
      };
      resize();
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(stage);
      }
      window.addEventListener('resize', resize);

      const raycaster = new THREE.Raycaster();
      raycaster.params.Line = { threshold: 1.25 };
      raycaster.params.Points = { threshold: 2.5 };
      const pointer = new THREE.Vector2();
      const updatePointer = (event: PointerEvent) => {
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        return true;
      };
      const probeAtPointer = (event: PointerEvent, lock: boolean) => {
        const camera = activeCameraRef.current;
        const result = terrainResultRef.current;
        const dataset = datasetRef.current;
        if (!camera || !result || !dataset || !updatePointer(event)) return null;
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObject(result.mesh, false)[0];
        if (!hit) {
          if (!lockedProbeRef.current) setProbe(null);
          return null;
        }
        const local = result.mesh.worldToLocal(hit.point.clone());
        const nextProbe = probeTerrainAtLocalPoint(dataset, result.transform, local.x, local.y);
        setProbe(nextProbe);
        if (lock) {
          setProbeLocked(true);
          onProbeSelectionChangeRef.current?.(nextProbe.cell);
        }
        return nextProbe;
      };
      const handlePointerMove = (event: PointerEvent) => {
        if (lockedProbeRef.current || pointerFrameId) return;
        pointerFrameId = requestAnimationFrame(() => {
          pointerFrameId = 0;
          probeAtPointer(event, false);
        });
      };
      const handleClick = (event: PointerEvent) => {
        const camera = activeCameraRef.current;
        if (sessionViewRef.current?.kind === 'operational-edit') {
          const editProbe = probeAtPointer(event, true);
          if (editProbe?.projectCoordinate) {
            onOperationalEditCoordinateRef.current?.([
              editProbe.projectCoordinate.x,
              editProbe.projectCoordinate.y,
            ]);
          }
          return;
        }
        const operationalOverlay = operationalOverlayRef.current;
        if (camera && operationalOverlay && updatePointer(event)) {
          raycaster.setFromCamera(pointer, camera);
          const hit = raycaster.intersectObject(operationalOverlay.object, true)[0];
          const featureId = hit ? operationalFeatureIdFromIntersection(hit) : null;
          if (featureId) {
            const feature = operationalFeaturesRef.current.find(
              (candidate) => candidate.id === featureId,
            );
            if (feature) {
              onSelectOperationalFeatureRef.current?.(feature.layerId, feature.id);
              return;
            }
          }
        }
        const overlay = parcelOverlayRef.current;
        if (camera && overlay && updatePointer(event)) {
          raycaster.setFromCamera(pointer, camera);
          const overlayHit = raycaster.intersectObject(overlay.object, true)[0];
          const parcelId = overlayHit ? parcelIdFromIntersection(overlayHit) : null;
          if (parcelId) {
            onSelectParcelRef.current(parcelId);
            return;
          }
        }
        probeAtPointer(event, true);
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') clearProbe();
      };
      renderer.domElement.addEventListener('pointermove', handlePointerMove);
      renderer.domElement.addEventListener('click', handleClick);
      renderer.domElement.addEventListener('keydown', handleKeyDown);

      const animate = () => {
        animationFrameId = requestAnimationFrame(animate);
        controlsRef.current?.update();
        const camera = activeCameraRef.current;
        if (camera) renderer.render(scene, camera);
      };
      animate();

      return () => {
        setReportCaptureReady(false);
        renderRunRef.current += 1;
        window.removeEventListener('resize', resize);
        resizeObserver?.disconnect();
        cancelAnimationFrame(animationFrameId);
        if (pointerFrameId) cancelAnimationFrame(pointerFrameId);
        renderer.domElement.removeEventListener('pointermove', handlePointerMove);
        renderer.domElement.removeEventListener('click', handleClick);
        renderer.domElement.removeEventListener('keydown', handleKeyDown);
        controlsRef.current?.dispose();
        controlsRef.current = null;
        replaceTerrainObject(scene, null);
        if (parcelOverlayRef.current) {
          scene.remove(parcelOverlayRef.current.object);
          disposeParcelOverlay(parcelOverlayRef.current.object);
          parcelOverlayRef.current = null;
        }
        if (operationalOverlayRef.current) {
          scene.remove(operationalOverlayRef.current.object);
          disposeOperationalOverlay(operationalOverlayRef.current.object);
          operationalOverlayRef.current = null;
        }
        grid.geometry.dispose();
        const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
        for (const material of gridMaterials) material.dispose();
        if (stage.contains(renderer.domElement)) stage.removeChild(renderer.domElement);
        renderer.renderLists.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        scene.clear();
        sceneRef.current = null;
        rendererRef.current = null;
        perspectiveCameraRef.current = null;
        orthographicCameraRef.current = null;
        activeCameraRef.current = null;
        terrainResultRef.current = null;
        gridRef.current = null;
      };
    } catch (error) {
      setReportCaptureReady(false);
      queueMicrotask(() =>
        setRenderError(
          error instanceof Error ? error.message : 'WebGL terrain renderer could not start.',
        ),
      );
      return undefined;
    }
  }, [clearProbe, createControls, setReportCaptureReady, stageAspect]);

  useEffect(() => {
    const renderer = rendererRef.current;
    const nextCamera =
      effectiveViewMode === 'orthographic-2d'
        ? orthographicCameraRef.current
        : perspectiveCameraRef.current;
    if (!renderer || !nextCamera || activeCameraRef.current === nextCamera) return;
    const previousTarget = controlsRef.current?.target.clone();
    controlsRef.current?.dispose();
    activeCameraRef.current = nextCamera;
    controlsRef.current = createControls(nextCamera, renderer.domElement);
    if (previousTarget) controlsRef.current.target.copy(previousTarget);
    fitTerrain();
  }, [createControls, effectiveViewMode, fitTerrain]);

  useEffect(() => {
    const scene = sceneRef.current;
    const runId = ++renderRunRef.current;
    setReportCaptureReady(false);
    replaceTerrainObject(scene ?? new THREE.Scene(), null);
    terrainResultRef.current = null;
    clearProbe();
    setRenderError(null);
    if (!scene || !terrainData || !summary) {
      queueMicrotask(() => setLoading(false));
      rebuildParcelOverlay();
      return undefined;
    }

    setLoading(true);
    const frameId = requestAnimationFrame(() => {
      if (runId !== renderRunRef.current) return;
      let result: TerrainMeshResult | null = null;
      let prepared = false;
      try {
        result = createTerrainMesh(terrainData, summary, settingsRef.current.verticalExaggeration, {
          colorRamp: settingsRef.current.colorRamp,
          wireframe: settingsRef.current.wireframe,
          opacity: settingsRef.current.terrainOpacity,
        });
        if (runId !== renderRunRef.current) {
          disposeTerrainObject(result.mesh);
          return;
        }
        terrainResultRef.current = result;
        replaceTerrainObject(scene, result.mesh);
        onTerrainMeshPreparedRef.current?.(terrainData.id);
        const grid = gridRef.current;
        if (grid) {
          grid.scale.set(result.transform.width / 100, 1, result.transform.height / 100);
          grid.visible = settingsRef.current.gridVisible;
        }
        fitTerrain();
        rebuildParcelOverlay();
        rebuildOperationalOverlay();
        prepared = true;
      } catch (error) {
        if (result) disposeTerrainObject(result.mesh);
        setRenderError(error instanceof Error ? error.message : 'Terrain rendering failed.');
      } finally {
        if (runId === renderRunRef.current) {
          setLoading(false);
          setReportCaptureReady(prepared);
        }
      }
    });
    return () => {
      cancelAnimationFrame(frameId);
      renderRunRef.current += 1;
      setReportCaptureReady(false);
    };
  }, [
    clearProbe,
    fitTerrain,
    rebuildOperationalOverlay,
    rebuildParcelOverlay,
    setReportCaptureReady,
    summary,
    terrainData,
  ]);

  useEffect(() => {
    const result = terrainResultRef.current;
    if (!result || !terrainData || !summary) return;
    const transform = updateTerrainVerticalExaggeration(
      result,
      terrainData,
      summary,
      settings.verticalExaggeration,
    );
    terrainResultRef.current = Object.freeze({ ...result, transform });
    if (gridRef.current) {
      gridRef.current.scale.set(transform.width / 100, 1, transform.height / 100);
    }
    const bounds = viewBoundsFromObject(result.mesh);
    lastBoundsRef.current = bounds;
    const camera = activeCameraRef.current;
    if (camera instanceof THREE.PerspectiveCamera) {
      const fit = applyPerspectiveFit(
        camera.clone() as THREE.PerspectiveCamera,
        bounds,
        stageAspect(),
      );
      camera.near = fit.near;
      camera.far = fit.far;
      camera.updateProjectionMatrix();
    } else if (camera instanceof THREE.OrthographicCamera) {
      const fit = applyOrthographicFit(
        camera.clone() as THREE.OrthographicCamera,
        bounds,
        stageAspect(),
      );
      camera.near = fit.near;
      camera.far = fit.far;
      camera.updateProjectionMatrix();
    }
    rebuildParcelOverlay();
    rebuildOperationalOverlay();
  }, [
    rebuildOperationalOverlay,
    rebuildParcelOverlay,
    settings.verticalExaggeration,
    stageAspect,
    summary,
    terrainData,
  ]);

  useEffect(() => {
    const result = terrainResultRef.current;
    if (!result || !summary) return;
    updateTerrainColors(result, summary, settings.colorRamp);
  }, [settings.colorRamp, summary]);

  useEffect(() => {
    const result = terrainResultRef.current;
    if (!result) return;
    updateTerrainMaterial(result, settings.wireframe, settings.terrainOpacity);
  }, [settings.terrainOpacity, settings.wireframe]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = settings.gridVisible;
  }, [settings.gridVisible]);

  useEffect(() => {
    rebuildParcelOverlay();
  }, [parcels, rebuildParcelOverlay, selectedParcelId, settings.parcelOverlayVisible]);

  useEffect(() => {
    rebuildOperationalOverlay();
  }, [
    operationalFeatures,
    operationalLayers,
    operationalVisibleFeatureIds,
    rebuildOperationalOverlay,
    selectedOperationalFeatureId,
  ]);

  useEffect(() => {
    if (parcelOverlayRef.current) {
      updateParcelOverlayOpacity(parcelOverlayRef.current.object, settings.parcelOverlayOpacity);
    }
  }, [settings.parcelOverlayOpacity]);

  useEffect(() => {
    setReportCaptureReady(false);
    if (!terrainResultRef.current || loading || renderError) return undefined;
    const preparedIdentity = reportCaptureIdentity;
    const frameId = requestAnimationFrame(() => {
      if (
        reportCaptureIdentityRef.current !== preparedIdentity ||
        !terrainResultRef.current ||
        loading ||
        renderError
      ) {
        return;
      }
      setReportCaptureReady(true, preparedIdentity);
    });
    return () => cancelAnimationFrame(frameId);
  }, [loading, renderError, reportCaptureIdentity, setReportCaptureReady]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (controls) controls.enabled = sessionView === null;
    if (!sessionView) return undefined;

    const requestedSessionId = sessionView.sessionId;
    const frameId = requestAnimationFrame(() => {
      const current = sessionViewRef.current;
      if (!current || current.sessionId !== requestedSessionId) return;
      if (!(activeCameraRef.current instanceof THREE.OrthographicCamera)) return;
      if (!terrainResultRef.current || loading || renderError) return;
      if (northUp() !== 'orthographic-north-up') return;
      if (controlsRef.current) controlsRef.current.enabled = false;
      onSessionViewReadyRef.current?.(requestedSessionId);
    });

    return () => cancelAnimationFrame(frameId);
  }, [loading, northUp, renderError, sessionView]);

  const displayResolution = terrainData ? terrainDisplayResolutionLabel(terrainData) : null;
  const displayVertices = terrainResultRef.current
    ? terrainResultRef.current.displayGrid.width * terrainResultRef.current.displayGrid.height
    : 0;
  const aggregateVertices =
    displayVertices +
    renderedParcelVertices +
    renderedOperationalVertices +
    MAX_RENDERER_HELPER_VERTICES;
  const warnings = [...overlayWarnings, ...operationalOverlayWarnings];
  if (aggregateVertices > MAX_RENDERER_AGGREGATE_VERTICES) {
    warnings.push(
      'Renderer aggregate geometry budget was exceeded; auxiliary overlays were limited.',
    );
  }

  return (
    <Workspace
      aria-label={
        surfaceOnly
          ? sessionView?.kind === 'parcel-edit'
            ? 'Active terrain parcel editing surface'
            : sessionView?.kind === 'operational-edit'
              ? 'Active terrain operational editing surface'
              : 'Active terrain graphical editing surface'
          : 'Interactive land inspection workspace'
      }
      data-terrain-view-mode={effectiveViewMode}
      data-terrain-session-view={sessionView?.kind ?? 'none'}
      data-report-capture-orientation={captureOrientation}
      data-operational-rendered-vertices={renderedOperationalVertices}
      data-operational-warning-count={operationalOverlayWarnings.length}
    >
      {!surfaceOnly ? (
        <LayerPanel
          layers={layers}
          activeLayerId={terrainData?.id ?? null}
          settings={settings}
          processingState={processingState}
          acquisitions={acquisitions}
          onSelectLayer={onSelectLayer}
          onRemoveDerived={onRemoveDerived}
          onRecomputeDerived={onRecomputeDerived}
          onSettingsChange={onSettingsChange}
          onFitTerrain={fitTerrain}
          onResetView={fitTerrain}
          onNorthUp={northUp}
        />
      ) : null}
      <ViewerStage ref={stageRef}>
        {!terrainData ? (
          <EmptyState>
            <div>
              <strong>No terrain loaded.</strong>
              <br />
              Import a validated raster or load the clearly labeled sample. Rendering never runs
              interpolation automatically.
            </div>
          </EmptyState>
        ) : null}
        {loading ? (
          <Overlay role="status">Preparing the active terrain base surface…</Overlay>
        ) : null}
        {renderError ? (
          <ErrorPanel role="alert">Terrain render error: {renderError}</ErrorPanel>
        ) : null}
        {terrainData && settings.inspectorVisible && !surfaceOnly ? (
          <TerrainInspector
            dataset={terrainData}
            probe={probe}
            locked={probeLocked}
            displaySampled={terrainResultRef.current?.displayGrid.reduced ?? false}
            onClear={clearProbe}
          />
        ) : null}
        {terrainData && !surfaceOnly ? (
          <ViewerNotice role={warnings.length > 0 ? 'status' : undefined} aria-live="polite">
            <strong>Display:</strong> {displayResolution}. Active base: {terrainData.name} (
            {terrainData.provenance.classification}). Terrain/parcel/helper budget:{' '}
            {aggregateVertices.toLocaleString()} /{' '}
            {MAX_RENDERER_AGGREGATE_VERTICES.toLocaleString()} vertices, including{' '}
            {renderedParcelVertices.toLocaleString()} parcel and{' '}
            {renderedOperationalVertices.toLocaleString()} operational overlay vertices.
            {interpolationResult?.dataset.id === terrainData.id
              ? ` Filled ${interpolationResult.changedCellCount.toLocaleString()} cells; ${interpolationResult.unresolvedCellCount.toLocaleString()} unresolved.`
              : ''}
            {warnings.length > 0 ? ` ${warnings.join(' ')}` : ''}
          </ViewerNotice>
        ) : null}
      </ViewerStage>
    </Workspace>
  );
});

function reportOrientationAlternativeText(orientation: ReportCaptureOrientation): string {
  switch (orientation) {
    case 'perspective':
      return 'Perspective';
    case 'orthographic-grid-up':
      return 'Grid-up orthographic';
    case 'orthographic-north-up':
      return 'North-up orthographic';
  }
}

export default TerrainViewer;
