import { normalizeTags } from '../domain/immutable';
import {
  operationalExportBindingKey,
  prepareOperationalExportSnapshot,
  type OperationalExportSnapshot,
} from '../domain/operationalExportSnapshot';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import styled from 'styled-components';
import {
  OPERATIONAL_CATEGORY_SUGGESTIONS,
  OPERATIONAL_FEATURE_BUDGETS,
  OPERATIONAL_STYLE_BOUNDS,
  fingerprintOperationalGeometry,
  operationalGeometryCoordinates,
  type OperationalFeature,
  type OperationalFeatureInput,
  type OperationalFeatureStatus,
  type OperationalGeometryKind,
  type OperationalLayerStyle,
} from '../domain/operationalFeature';
import {
  exportOperationalGeoJson,
  operationalImportContextForProject,
  type GeoJsonSourceContract,
  type OperationalGeoJsonImportReview,
  type OperationalImportCollisionStrategy,
} from '../domain/operationalGeoJson';
import {
  appendOperationalEditCoordinate,
  auditOperationalEditDraft,
  commitOperationalEditSession,
  createOperationalEditSession,
  deleteOperationalEditCoordinate,
  insertOperationalEditCoordinate,
  moveOperationalEditCoordinate,
  moveOperationalEditGeometry,
  redoOperationalEdit,
  setOperationalEditClosed,
  undoOperationalEdit,
  type OperationalEditSession,
} from '../domain/operationalEditSession';
import {
  buildOperationalTerrainProfile,
  measureOperationalFeature,
} from '../domain/operationalMeasurements';
import {
  buildOperationalSnapIndex,
  findOperationalSnap,
  type OperationalSnapResult,
} from '../domain/operationalSnapping';
import type { ProjectCoordinate } from '../domain/parcel';
import {
  knownOperationalCrsKind,
  projectOperationalCrs,
  transformOperationalGeometry,
} from '../domain/projectionAdapter';
import type { LandProject } from '../domain/project';
import type { TerrainDataset } from '../domain/terrain';
import {
  nativeDocumentBridge,
  readNativeTransfer,
  writeNativeTransfer,
} from '../native/nativeDocumentBridge';
import { gridToProject } from '../rendering/affineTransform';
import type { TerrainDisplayGrid } from '../rendering/terrainDisplay';
import { useProjectActions, useProjectState } from '../state/ProjectContext';
import {
  buildOperationalImportReviewInWorker,
  isOperationalImportCancellation,
  type OperationalImportWorkerLifecycleEvent,
  type OperationalImportWorkerLike,
  type OperationalImportWorkerMetrics,
} from '../services/operationalImportWorkerClient';

const Workspace = styled.section`
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(390px, 460px) minmax(0, 1fr);
  overflow: hidden;
  background: #101820;
  color: #eef5f8;

  @media (max-width: 980px) {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(330px, 48%) minmax(0, 1fr);
  }
`;

const Controls = styled.aside`
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 16px;
  border-right: 1px solid #42515c;
  background: #18232c;
`;

const Surface = styled.div`
  min-width: 0;
  min-height: 0;
  position: relative;
`;

const Section = styled.section`
  margin: 0 0 14px;
  padding: 13px;
  border: 1px solid #455560;
  border-radius: 8px;
  background: #222e37;

  h2,
  h3 {
    margin: 0 0 8px;
  }

  p {
    margin: 5px 0;
    color: #c4d0d7;
    line-height: 1.4;
  }
`;

const FormGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;

  .wide {
    grid-column: 1 / -1;
  }

  label {
    display: grid;
    gap: 4px;
    color: #dce7ec;
    font-size: 12px;
  }

  input,
  select,
  textarea {
    min-width: 0;
    min-height: 38px;
    padding: 7px 8px;
    border: 1px solid #677780;
    border-radius: 5px;
    background: #101820;
    color: #fff;
  }

  textarea {
    min-height: 70px;
    resize: vertical;
  }
`;

const ButtonRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 9px;
`;

const Button = styled.button`
  min-height: 38px;
  padding: 6px 10px;
  border: 1px solid #687984;
  border-radius: 5px;
  background: #34434d;
  color: #fff;

  &:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }

  &:disabled {
    opacity: 0.5;
  }
`;

const PrimaryButton = styled(Button)`
  border-color: #5cb8ff;
  background: #176ca8;
`;

const DangerButton = styled(Button)`
  border-color: #ba7067;
  background: #6c2924;
`;

const LayerList = styled.ol`
  margin: 8px 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 6px;
`;

const LayerButton = styled.button<{ $selected: boolean }>`
  width: 100%;
  min-height: 44px;
  padding: 7px 9px;
  border: 1px solid ${(props) => (props.$selected ? '#51b8ff' : '#52626d')};
  border-left: 6px solid ${(props) => (props.$selected ? '#00d9ff' : '#71808a')};
  border-radius: 5px;
  background: ${(props) => (props.$selected ? '#214d67' : '#2b3841')};
  color: #fff;
  text-align: left;
`;

const FeatureList = styled.ol`
  max-height: 310px;
  margin: 8px 0 0;
  padding: 0;
  overflow: auto;
  list-style: none;
  display: grid;
  gap: 5px;
`;

const FeatureButton = styled.button<{ $selected: boolean }>`
  width: 100%;
  min-height: 46px;
  padding: 7px 9px;
  border: 1px solid ${(props) => (props.$selected ? '#00d9ff' : '#52626d')};
  border-radius: 5px;
  background: ${(props) => (props.$selected ? '#17506c' : '#27343d')};
  color: #fff;
  text-align: left;

  span {
    display: block;
    margin-top: 2px;
    color: #b9c7cf;
    font-size: 11px;
  }
`;

const Status = styled.div<{ $tone: 'info' | 'success' | 'error' }>`
  margin: 9px 0;
  padding: 9px 10px;
  border: 1px solid
    ${(props) =>
      props.$tone === 'error' ? '#c06a60' : props.$tone === 'success' ? '#59a971' : '#64879b'};
  border-radius: 5px;
  background: ${(props) =>
    props.$tone === 'error' ? '#552520' : props.$tone === 'success' ? '#1f4d2d' : '#243c49'};
  color: #fff;
  line-height: 1.4;
`;

const HiddenFile = styled.input`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
`;

const AuditTable = styled.table`
  width: 100%;
  margin-top: 8px;
  border-collapse: collapse;
  font-size: 12px;

  th,
  td {
    padding: 5px;
    border-bottom: 1px solid #44545f;
    text-align: left;
  }

  input {
    width: 100%;
    min-width: 80px;
    padding: 5px;
    border: 1px solid #657681;
    border-radius: 4px;
    background: #101820;
    color: #fff;
  }
`;

const EditCanvas = styled.svg`
  width: 100%;
  min-height: 220px;
  margin-top: 10px;
  border: 1px solid #5c6d78;
  border-radius: 6px;
  background: #0c141a;
  touch-action: none;

  &:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }
`;

const Compact = styled.small`
  display: block;
  margin-top: 5px;
  color: #aebdc5;
  line-height: 1.35;
`;

export interface OperationalTerrainSurfaceRequest {
  readonly visibleFeatureIds: ReadonlySet<string>;
  readonly editSession: {
    readonly sessionId: string;
    readonly onCoordinate: (coordinate: ProjectCoordinate) => void;
  } | null;
}

interface OperationalMappingPanelProps {
  readonly activeTerrain: TerrainDataset | null;
  readonly displayGrid: Pick<TerrainDisplayGrid, 'sourceColumnIndices' | 'sourceRowIndices'> | null;
  readonly selectedTerrainCoordinate: ProjectCoordinate | null;
  readonly onRequestEdit: (sessionId: string) => boolean;
  readonly onReleaseEdit: (sessionId: string) => void;
  readonly renderTerrainSurface: (request: OperationalTerrainSurfaceRequest) => ReactNode;
  readonly operationalImportWorkerFactory?: () => OperationalImportWorkerLike;
}

type EditorTool = 'append' | 'move' | 'insert' | 'delete' | 'move-all';

interface FeatureDraft {
  readonly name: string;
  readonly category: string;
  readonly description: string;
  readonly status: OperationalFeatureStatus;
  readonly tags: readonly string[];
  readonly newTag: string;
}

interface LocalStatus {
  readonly tone: 'info' | 'success' | 'error';
  readonly message: string;
}

interface LayerDraft {
  readonly layerId: string;
  readonly name: string;
  readonly description: string;
  readonly style: OperationalLayerStyle;
}

const EMPTY_FEATURE_DRAFT: FeatureDraft = {
  name: '',
  category: 'custom',
  description: '',
  status: 'planned',
  tags: Object.freeze([]),
  newTag: '',
};

let transientIdCounter = 0;

export default function OperationalMappingPanel({
  activeTerrain,
  displayGrid,
  selectedTerrainCoordinate,
  onRequestEdit,
  onReleaseEdit,
  renderTerrainSurface,
  operationalImportWorkerFactory,
}: OperationalMappingPanelProps) {
  const {
    project,
    contentRevision,
    projectSessionGeneration,
    nativeAvailable,
    nativeSessionId,
    nativeSessionGeneration,
  } = useProjectState();
  const actions = useProjectActions();
  const importInputRef = useRef<HTMLInputElement>(null);
  const importRunRef = useRef(0);
  const importAbortRef = useRef<AbortController | null>(null);
  const [exportSnapshot, setExportSnapshot] = useState<OperationalExportSnapshot | null>(null);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [newLayerName, setNewLayerName] = useState('Operational context');
  const [newLayerDescription, setNewLayerDescription] = useState('');
  const [layerDraft, setLayerDraft] = useState<LayerDraft | null>(null);
  const [textFilter, setTextFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | OperationalFeatureStatus>('all');
  const [linkFilter, setLinkFilter] = useState<'all' | 'linked' | 'unlinked'>('all');
  const [markedFeatureIds, setMarkedFeatureIds] = useState<ReadonlySet<string>>(new Set());
  const [storedEditSession, setEditSession] = useState<OperationalEditSession | null>(null);
  const [featureDraft, setFeatureDraft] = useState<FeatureDraft>(EMPTY_FEATURE_DRAFT);
  const [newGeometryKind, setNewGeometryKind] = useState<OperationalGeometryKind>('Point');
  const [editorTool, setEditorTool] = useState<EditorTool>('append');
  const [activeVertexIndex, setActiveVertexIndex] = useState<number | null>(null);
  const [moveAllAnchor, setMoveAllAnchor] = useState<ProjectCoordinate | null>(null);
  const [snappingEnabled, setSnappingEnabled] = useState(true);
  const [lastSnap, setLastSnap] = useState<OperationalSnapResult | null>(null);
  const [localStatus, setLocalStatus] = useState<LocalStatus | null>(null);
  const [sourceContract, setSourceContract] = useState<GeoJsonSourceContract>('rfc7946-wgs84');
  const [importReview, setImportReview] = useState<OperationalGeoJsonImportReview | null>(null);
  const [importWorkerMetrics, setImportWorkerMetrics] =
    useState<OperationalImportWorkerMetrics | null>(null);
  const [importing, setImporting] = useState(false);
  const [importWorkerStage, setImportWorkerStage] = useState<
    'idle' | 'allocated' | 'started' | 'completed' | 'cancelled' | 'failed' | 'stale'
  >('idle');
  const [rendererHeartbeatCount, setRendererHeartbeatCount] = useState(0);
  const [rendererHeartbeatMaximumLatencyMs, setRendererHeartbeatMaximumLatencyMs] = useState(0);
  const [collisionStrategy, setCollisionStrategy] =
    useState<OperationalImportCollisionStrategy>('reject');
  const [importLayerName, setImportLayerName] = useState('Imported operational features');
  const [exportTarget, setExportTarget] = useState<'project-crs' | 'wgs84'>('project-crs');
  const [exportScope, setExportScope] = useState<
    'selected-feature' | 'marked-features' | 'selected-layer'
  >('selected-layer');

  const layers = useMemo(
    () =>
      project
        ? [...project.operationalFeatureLayers].sort(
            (left, right) => left.order - right.order || left.id.localeCompare(right.id),
          )
        : [],
    [project],
  );
  const effectiveSelectedLayerId =
    selectedLayerId ?? project?.settings.selectedOperationalLayerId ?? layers[0]?.id ?? null;
  const selectedLayer =
    layers.find((layer) => layer.id === effectiveSelectedLayerId) ?? layers[0] ?? null;
  const effectiveLayerDraft = selectedLayer
    ? layerDraft?.layerId === selectedLayer.id
      ? layerDraft
      : {
          layerId: selectedLayer.id,
          name: selectedLayer.name,
          description: selectedLayer.description,
          style: selectedLayer.style,
        }
    : null;
  const staleEditSession =
    storedEditSession &&
    (!project ||
      storedEditSession.projectId !== project.id ||
      storedEditSession.projectSessionGeneration !== projectSessionGeneration)
      ? storedEditSession
      : null;
  const editSession = staleEditSession ? null : storedEditSession;
  const selectedFeature =
    project?.operationalFeatures.find(
      (feature) => feature.id === project.settings.selectedOperationalFeatureId,
    ) ?? null;
  const exportBinding = {
    projectId: project?.id ?? '',
    projectSessionGeneration,
    contentRevision,
    exportTarget,
    exportScope,
    selectedLayerId: selectedLayer?.id ?? null,
    selectedFeatureId: selectedFeature?.id ?? null,
    markedFeatureIds: [...markedFeatureIds],
  };
  const exportBindingKey = operationalExportBindingKey(exportBinding);
  useEffect(() => () => exportSnapshot?.invalidate(), [exportBindingKey, exportSnapshot]);
  const linkedFeatureIds = useMemo(
    () => (project ? collectLinkedOperationalFeatureIds(project) : new Set<string>()),
    [project],
  );
  const filteredFeatures = useMemo(() => {
    if (!project) return [];
    const query = textFilter.trim().toLowerCase();
    return project.operationalFeatures.filter((feature) => {
      if (selectedLayer && feature.layerId !== selectedLayer.id) return false;
      if (categoryFilter !== 'all' && feature.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && feature.status !== statusFilter) return false;
      const linked = linkedFeatureIds.has(feature.id);
      if (linkFilter === 'linked' && !linked) return false;
      if (linkFilter === 'unlinked' && linked) return false;
      return (
        !query ||
        [feature.name, feature.category, feature.status, feature.description, ...feature.tags]
          .join(' ')
          .toLowerCase()
          .includes(query)
      );
    });
  }, [
    categoryFilter,
    linkFilter,
    linkedFeatureIds,
    project,
    selectedLayer,
    statusFilter,
    textFilter,
  ]);
  const visibleFeatureIds = useMemo(
    () => new Set(filteredFeatures.map((feature) => feature.id)),
    [filteredFeatures],
  );
  const categories = useMemo(
    () =>
      project
        ? [...new Set(project.operationalFeatures.map((feature) => feature.category))].sort()
        : [],
    [project],
  );
  const editAvailability = project ? operationalEditAvailability(project) : 'Open a project first.';
  const bounds = useMemo(() => workspaceBounds(project, activeTerrain), [activeTerrain, project]);
  const projectToScreen = useMemo(() => coordinateProjector(bounds), [bounds]);
  const gridCoordinates = useMemo(
    () => boundedDisplayGridCoordinates(activeTerrain, displayGrid),
    [activeTerrain, displayGrid],
  );
  const snapIndex = useMemo(() => {
    if (!project || !editSession) return null;
    return buildOperationalSnapIndex({
      features: project.operationalFeatures.filter(
        (feature) => feature.id !== editSession.featureId,
      ),
      parcels: project.parcels,
      selectedFeatureId: project.settings.selectedOperationalFeatureId,
      projectToScreen,
      displayGridCoordinates: gridCoordinates,
      selectedTerrainCellCoordinate: selectedTerrainCoordinate,
    });
  }, [editSession, gridCoordinates, project, projectToScreen, selectedTerrainCoordinate]);
  const editAudit = editSession ? auditOperationalEditDraft(editSession.draft) : null;
  const measurements =
    project && selectedFeature
      ? measureOperationalFeature(selectedFeature, project.spatialReference)
      : null;
  const terrainProfile =
    project && selectedFeature && activeTerrain
      ? buildOperationalTerrainProfile(selectedFeature, project.spatialReference, activeTerrain)
      : null;

  useEffect(() => {
    if (staleEditSession) onReleaseEdit(staleEditSession.sessionId);
  }, [onReleaseEdit, staleEditSession]);

  useEffect(() => {
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    importRunRef.current += 1;
    const reset = globalThis.setTimeout(() => {
      setImporting(false);
      setImportReview(null);
      setImportWorkerMetrics(null);
      setImportWorkerStage('idle');
      setRendererHeartbeatCount(0);
      setRendererHeartbeatMaximumLatencyMs(0);
    }, 0);
    return () => {
      globalThis.clearTimeout(reset);
      importAbortRef.current?.abort();
      importAbortRef.current = null;
    };
  }, [contentRevision, project?.id, projectSessionGeneration]);

  useEffect(() => {
    if (!importing) return;
    const intervalMilliseconds = 16;
    let expectedAt = performance.now() + intervalMilliseconds;
    const interval = globalThis.setInterval(() => {
      const now = performance.now();
      const latency = Math.max(0, now - expectedAt);
      expectedAt = now + intervalMilliseconds;
      setRendererHeartbeatCount((count) => count + 1);
      setRendererHeartbeatMaximumLatencyMs((maximum) => Math.max(maximum, latency));
    }, intervalMilliseconds);
    return () => globalThis.clearInterval(interval);
  }, [importing]);

  if (!project) {
    return (
      <Workspace aria-label="Operational mapping workspace">
        <Controls>
          <Section>
            <h2>Operational mapping</h2>
            <p>Open or create a project before adding bounded operational features.</p>
          </Section>
        </Controls>
        <Surface>{renderTerrainSurface({ visibleFeatureIds, editSession: null })}</Surface>
      </Workspace>
    );
  }

  const beginEdit = (feature: OperationalFeature | null, kind: OperationalGeometryKind) => {
    if (editAvailability !== null || !selectedLayer) {
      setLocalStatus({ tone: 'error', message: editAvailability ?? 'Select a layer first.' });
      return;
    }
    const startedAt = new Date().toISOString();
    const sessionId = transientId('operational-edit');
    const session = createOperationalEditSession({
      sessionId,
      projectId: project.id,
      projectSessionGeneration,
      projectContentRevision: contentRevision,
      layerId: selectedLayer.id,
      feature,
      newFeatureId: feature ? undefined : transientId('operational-feature'),
      geometryKind: kind,
      startedAt,
    });
    if (!onRequestEdit(sessionId)) return;
    setEditSession(session);
    setFeatureDraft(
      feature
        ? featureDraftFrom(feature)
        : { ...EMPTY_FEATURE_DRAFT, category: kind === 'Polygon' ? 'custom' : 'custom' },
    );
    setEditorTool('append');
    setActiveVertexIndex(null);
    setMoveAllAnchor(null);
    setLastSnap(null);
    setLocalStatus({
      tone: 'info',
      message: `Editing ${kind} in a transient north-up session. Terrain clicks and the numeric audit remain unpersisted until Save.`,
    });
  };

  const releaseEdit = (message?: string) => {
    if (!editSession) return;
    onReleaseEdit(editSession.sessionId);
    setEditSession(null);
    setActiveVertexIndex(null);
    setMoveAllAnchor(null);
    setLastSnap(null);
    if (message) setLocalStatus({ tone: 'info', message });
  };

  const updateSession = (next: OperationalEditSession, preserveLastSnap = false) => {
    setEditSession(next);
    if (!preserveLastSnap) setLastSnap(null);
  };

  const resolveEditCoordinate = (coordinate: ProjectCoordinate): ProjectCoordinate => {
    if (!snappingEnabled || !snapIndex) return coordinate;
    const snap = findOperationalSnap(snapIndex, projectToScreen(coordinate), 12);
    setLastSnap(snap);
    return snap?.candidate.projectCoordinate ?? coordinate;
  };

  const handleEditCoordinate = (rawCoordinate: ProjectCoordinate) => {
    if (!editSession) return;
    try {
      const coordinate = resolveEditCoordinate(rawCoordinate);
      const updatedAt = new Date().toISOString();
      if (editorTool === 'append') {
        updateSession(appendOperationalEditCoordinate(editSession, coordinate, updatedAt), true);
        return;
      }
      if (editorTool === 'move') {
        if (activeVertexIndex === null) {
          setActiveVertexIndex(nearestVertexIndex(editSession, coordinate, projectToScreen));
          setLocalStatus({ tone: 'info', message: 'Vertex selected. Click its new coordinate.' });
        } else {
          updateSession(
            moveOperationalEditCoordinate(editSession, activeVertexIndex, coordinate, updatedAt),
            true,
          );
          setActiveVertexIndex(null);
        }
        return;
      }
      if (editorTool === 'insert') {
        if (editSession.draft.kind === 'Point') throw new Error('Point geometry has no segments.');
        updateSession(
          insertOperationalEditCoordinate(
            editSession,
            nearestInsertIndex(editSession, coordinate, projectToScreen),
            coordinate,
            updatedAt,
          ),
          true,
        );
        return;
      }
      if (editorTool === 'delete') {
        updateSession(
          deleteOperationalEditCoordinate(
            editSession,
            nearestVertexIndex(editSession, coordinate, projectToScreen),
            updatedAt,
          ),
          true,
        );
        return;
      }
      if (!moveAllAnchor) {
        setMoveAllAnchor(coordinate);
        setLocalStatus({ tone: 'info', message: 'Move origin set. Click the destination.' });
      } else {
        updateSession(
          moveOperationalEditGeometry(
            editSession,
            coordinate[0] - moveAllAnchor[0],
            coordinate[1] - moveAllAnchor[1],
            updatedAt,
          ),
          true,
        );
        setMoveAllAnchor(null);
      }
    } catch (error) {
      setLocalStatus({ tone: 'error', message: errorMessage(error) });
    }
  };

  const saveEdit = () => {
    if (!editSession || !selectedLayer) return;
    try {
      const editedAt = new Date().toISOString();
      const currentFeature = project.operationalFeatures.find(
        (feature) => feature.id === editSession.featureId,
      );
      const commit = commitOperationalEditSession(editSession, {
        projectId: project.id,
        projectSessionGeneration,
        projectContentRevision: contentRevision,
        layerId: selectedLayer.id,
        feature: currentFeature ?? null,
      });
      const input = operationalFeatureInput(
        currentFeature ?? null,
        commit.featureId,
        selectedLayer.id,
        commit.geometry,
        featureDraft,
        editedAt,
        contentRevision,
      );
      const saved = currentFeature
        ? actions.updateOperationalFeature(currentFeature.id, input)
        : actions.addOperationalFeature(input);
      if (!saved) throw new Error('The project rejected the operational edit commit.');
      releaseEdit();
      setLocalStatus({
        tone: 'success',
        message: `Saved ${commit.geometry.type} with ${commit.audit.coordinateCount.toLocaleString()} audited coordinates and ${commit.historyEntriesUsed.toLocaleString()} bounded history entries.`,
      });
    } catch (error) {
      setLocalStatus({ tone: 'error', message: errorMessage(error) });
    }
  };

  const addLayer = (event: FormEvent) => {
    event.preventDefault();
    const id = actions.addOperationalLayer(newLayerName, newLayerDescription);
    if (!id) return;
    setSelectedLayerId(id);
    setNewLayerName('Operational context');
    setNewLayerDescription('');
  };

  const updateLayer = () => {
    if (!selectedLayer || !effectiveLayerDraft) return;
    const styleError = operationalStyleError(effectiveLayerDraft.style);
    if (styleError) {
      setLocalStatus({ tone: 'error', message: styleError });
      return;
    }
    if (
      actions.updateOperationalLayer(selectedLayer.id, {
        name: effectiveLayerDraft.name,
        description: effectiveLayerDraft.description,
        style: effectiveLayerDraft.style,
      })
    ) {
      setLocalStatus({ tone: 'success', message: 'Layer metadata and display style updated.' });
    }
  };

  const moveLayer = (direction: -1 | 1) => {
    if (!selectedLayer) return;
    const index = layers.findIndex((layer) => layer.id === selectedLayer.id);
    const target = index + direction;
    if (target < 0 || target >= layers.length) return;
    const ordered = layers.map((layer) => layer.id);
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    actions.reorderOperationalLayers(ordered);
  };

  const startImportReview = async (filename: string, bytes: Uint8Array, runId: number) => {
    if (runId !== importRunRef.current) return;
    importAbortRef.current?.abort();
    const controller = new AbortController();
    importAbortRef.current = controller;
    setImporting(true);
    setImportReview(null);
    setImportWorkerMetrics(null);
    setImportWorkerStage('idle');
    setRendererHeartbeatCount(0);
    setRendererHeartbeatMaximumLatencyMs(0);
    setLocalStatus({
      tone: 'info',
      message: 'Bounded worker review is running; the project remains responsive and unchanged.',
    });
    try {
      const result = await buildOperationalImportReviewInWorker({
        filename,
        bytes,
        sourceContract,
        importRunId: runId,
        signal: controller.signal,
        workerFactory: operationalImportWorkerFactory,
        onLifecycle: (event: OperationalImportWorkerLifecycleEvent) => {
          if (runId !== importRunRef.current) return;
          setImportWorkerStage(event.stage === 'terminated' ? event.outcome : event.stage);
        },
        context: operationalImportContextForProject(
          project,
          projectSessionGeneration,
          contentRevision,
        ),
      });
      if (runId !== importRunRef.current || controller.signal.aborted) return;
      setImportReview(result.review);
      setImportWorkerMetrics(result.metrics);
      setImportLayerName(
        filename.replace(/\.(?:geo)?json$/iu, '') || 'Imported operational features',
      );
      setCollisionStrategy('reject');
      setLocalStatus({
        tone: 'info',
        message: `Worker review prepared for ${result.review.normalizedFeatureCount.toLocaleString()} normalized features. No project mutation has occurred.`,
      });
    } catch (error) {
      if (runId !== importRunRef.current) return;
      setLocalStatus({
        tone: isOperationalImportCancellation(error) ? 'info' : 'error',
        message: isOperationalImportCancellation(error)
          ? 'Operational import worker cancelled; no review or project mutation was retained.'
          : errorMessage(error),
      });
    } finally {
      if (importAbortRef.current === controller) importAbortRef.current = null;
      if (runId === importRunRef.current) setImporting(false);
    }
  };

  const importBrowserFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const runId = ++importRunRef.current;
    if (file.size > OPERATIONAL_FEATURE_BUDGETS.maximumFileBytes) {
      setLocalStatus({ tone: 'error', message: 'GeoJSON exceeds the 16 MiB import bound.' });
      return;
    }
    try {
      const bytes = new Uint8Array(await readBrowserFileBytes(file));
      await startImportReview(file.name, bytes, runId);
    } catch (error) {
      setLocalStatus({ tone: 'error', message: errorMessage(error) });
    }
  };

  const importNativeFile = async () => {
    const bridge = nativeDocumentBridge();
    if (!bridge || !nativeSessionId || nativeSessionGeneration === null) return;
    const runId = ++importRunRef.current;
    try {
      const session = { sessionId: nativeSessionId, generation: nativeSessionGeneration };
      const response = nativeResponse(await bridge.chooseOperationalImport(session));
      if (response.status === 'cancelled') return;
      const sourceId = nativeText(response.sourceId, 'operational import source ID');
      const filename = nativeText(response.displayFilename, 'operational import filename');
      const transferred = await readNativeTransfer(
        bridge,
        session,
        sourceId,
        'operational-geojson-import',
      );
      await startImportReview(filename, transferred.bytes, runId);
    } catch (error) {
      setLocalStatus({ tone: 'error', message: errorMessage(error) });
    }
  };

  const commitImport = async () => {
    if (!importReview) return;
    if (
      await actions.commitOperationalGeoJsonImport(importReview, collisionStrategy, importLayerName)
    ) {
      setImportReview(null);
      setLocalStatus({
        tone: 'success',
        message: 'Reviewed GeoJSON committed atomically to the active schema-6 project.',
      });
    }
  };

  const buildExport = (generatedAt: string) => {
    if (!selectedLayer) throw new Error('Select an operational layer to export.');
    if (exportScope === 'selected-feature' && !selectedFeature) {
      throw new Error('Select an operational feature to export.');
    }
    if (exportScope === 'marked-features' && markedFeatureIds.size === 0) {
      throw new Error('Mark one or more operational features to export.');
    }
    return exportOperationalGeoJson({
      layers: project.operationalFeatureLayers,
      features: project.operationalFeatures,
      projectCrs: projectOperationalCrs(project.spatialReference),
      selectedLayerIds: exportScope === 'selected-layer' ? [selectedLayer.id] : undefined,
      selectedFeatureIds:
        exportScope === 'selected-feature' && selectedFeature
          ? [selectedFeature.id]
          : exportScope === 'marked-features'
            ? [...markedFeatureIds]
            : undefined,
      target: exportTarget,
      generatedAt,
      sourceProjectUpdatedAt: project.updatedAt,
      filename:
        exportScope === 'selected-feature' && selectedFeature
          ? `${safeFilename(selectedFeature.name)}.geojson`
          : exportScope === 'marked-features'
            ? 'marked-operational-features.geojson'
            : `${safeFilename(selectedLayer.name)}.geojson`,
    });
  };

  const prepareExport = () => {
    try {
      setExportSnapshot(
        prepareOperationalExportSnapshot(exportBinding, buildExport(new Date().toISOString())),
      );
      setLocalStatus({
        tone: 'info',
        message:
          'Export snapshot prepared. Each destination may export it once. Changes require a new snapshot.',
      });
    } catch (error) {
      setLocalStatus({ tone: 'error', message: errorMessage(error) });
    }
  };
  const consumeExport = (destination: 'browser' | 'native') => {
    if (!exportSnapshot) throw new Error('Prepare an export snapshot first.');
    const exported = exportSnapshot.consume(exportBinding, destination);
    setLocalStatus({ tone: 'info', message: 'Exporting prepared snapshot…' });
    return exported;
  };

  const exportBrowserFile = () => {
    try {
      const exported = consumeExport('browser');
      const url = URL.createObjectURL(
        new Blob([exported.bytes.slice().buffer as ArrayBuffer], {
          type: 'application/geo+json',
        }),
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = exported.filename;
      anchor.click();
      queueMicrotask(() => URL.revokeObjectURL(url));
      setLocalStatus({
        tone: 'success',
        message: `Exported ${exported.featureCount.toLocaleString()} features with SHA-256 ${exported.sha256}.`,
      });
    } catch (error) {
      setLocalStatus({ tone: 'error', message: errorMessage(error) });
    }
  };

  const exportNativeFile = async () => {
    const bridge = nativeDocumentBridge();
    if (!bridge || !nativeSessionId || nativeSessionGeneration === null) return;
    try {
      const exported = consumeExport('native');
      const session = { sessionId: nativeSessionId, generation: nativeSessionGeneration };
      const selected = nativeResponse(
        await bridge.chooseOperationalExport({
          ...session,
          suggestedFilename: exported.filename,
        }),
      );
      if (selected.status === 'cancelled') return;
      await writeNativeTransfer(bridge, session, {
        bytes: exported.bytes,
        purpose: 'operational-geojson-export',
        destinationId: nativeText(selected.destinationId, 'operational export destination ID'),
      });
      setLocalStatus({
        tone: 'success',
        message: `Exported ${exported.featureCount.toLocaleString()} features with SHA-256 ${exported.sha256}; no native path was exposed.`,
      });
    } catch (error) {
      setLocalStatus({ tone: 'error', message: errorMessage(error) });
    }
  };

  return (
    <Workspace
      aria-label="Operational mapping workspace"
      data-project-schema-version={project.schemaVersion}
      data-operational-layer-count={layers.length}
      data-operational-feature-count={project.operationalFeatures.length}
      data-operational-content-revision={contentRevision}
      data-operational-selected-layer-id={selectedLayer?.id ?? ''}
      data-operational-selected-feature-id={selectedFeature?.id ?? ''}
      data-operational-filtered-feature-count={filteredFeatures.length}
      data-operational-importing={importing}
      data-operational-import-worker-stage={importWorkerStage}
      data-operational-import-heartbeat-count={rendererHeartbeatCount}
      data-operational-import-heartbeat-maximum-latency-ms={Number(
        rendererHeartbeatMaximumLatencyMs.toFixed(3),
      )}
    >
      <Controls>
        <Section aria-labelledby="operational-heading">
          <h2 id="operational-heading">Operational mapping</h2>
          <p>
            Project-owned points, lines, and simple zones. These are contextual records—not survey,
            cadastral, engineering, routing, or navigation evidence.
          </p>
          <Compact>
            Schema 6 · {layers.length}/{OPERATIONAL_FEATURE_BUDGETS.maximumLayers} layers ·{' '}
            {project.operationalFeatures.length.toLocaleString()}/
            {OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject.toLocaleString()} features ·{' '}
            {projectOperationalCrsLabel(project)}
          </Compact>
          {staleEditSession || localStatus ? (
            <Status
              $tone={staleEditSession ? 'error' : localStatus!.tone}
              role={staleEditSession || localStatus!.tone === 'error' ? 'alert' : 'status'}
            >
              {staleEditSession
                ? 'The operational edit was cancelled because the active project session changed.'
                : localStatus!.message}
            </Status>
          ) : null}
        </Section>

        <Section aria-labelledby="layers-heading">
          <h3 id="layers-heading">Layers</h3>
          <form onSubmit={addLayer}>
            <FormGrid>
              <label>
                New layer name
                <input
                  value={newLayerName}
                  maxLength={200}
                  disabled={Boolean(editSession)}
                  onChange={(event) => setNewLayerName(event.target.value)}
                />
              </label>
              <label>
                Description
                <input
                  value={newLayerDescription}
                  maxLength={20_000}
                  disabled={Boolean(editSession)}
                  onChange={(event) => setNewLayerDescription(event.target.value)}
                />
              </label>
            </FormGrid>
            <ButtonRow>
              <PrimaryButton type="submit" disabled={Boolean(editSession)}>
                Create layer
              </PrimaryButton>
            </ButtonRow>
          </form>
          <LayerList aria-label="Operational layers">
            {layers.map((layer) => (
              <li key={layer.id}>
                <LayerButton
                  type="button"
                  $selected={layer.id === selectedLayer?.id}
                  disabled={Boolean(editSession)}
                  onClick={() => {
                    setSelectedLayerId(layer.id);
                    setLayerDraft({
                      layerId: layer.id,
                      name: layer.name,
                      description: layer.description,
                      style: layer.style,
                    });
                    actions.selectOperationalFeature(layer.id, null);
                  }}
                >
                  {layer.visible ? '●' : '○'} {layer.name}
                  <Compact>
                    {layer.featureIds.length.toLocaleString()} features · {layer.provenance} · order{' '}
                    {layer.order + 1}
                  </Compact>
                </LayerButton>
              </li>
            ))}
          </LayerList>
          {selectedLayer && effectiveLayerDraft ? (
            <>
              <FormGrid>
                <label className="wide">
                  Layer name
                  <input
                    value={effectiveLayerDraft.name}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({ ...effectiveLayerDraft, name: event.target.value })
                    }
                  />
                </label>
                <label className="wide">
                  Description
                  <textarea
                    value={effectiveLayerDraft.description}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({ ...effectiveLayerDraft, description: event.target.value })
                    }
                  />
                </label>
                <label>
                  Line color
                  <input
                    type="color"
                    value={effectiveLayerDraft.style.color}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({
                        ...effectiveLayerDraft,
                        style: { ...effectiveLayerDraft.style, color: event.target.value },
                      })
                    }
                  />
                </label>
                <label>
                  Fill color
                  <input
                    type="color"
                    value={effectiveLayerDraft.style.fillColor}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({
                        ...effectiveLayerDraft,
                        style: { ...effectiveLayerDraft.style, fillColor: event.target.value },
                      })
                    }
                  />
                </label>
                <label>
                  Line width
                  <input
                    type="number"
                    min={OPERATIONAL_STYLE_BOUNDS.lineWidth.minimum}
                    max={OPERATIONAL_STYLE_BOUNDS.lineWidth.maximum}
                    step={OPERATIONAL_STYLE_BOUNDS.lineWidth.step}
                    value={effectiveLayerDraft.style.lineWidth}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({
                        ...effectiveLayerDraft,
                        style: {
                          ...effectiveLayerDraft.style,
                          lineWidth: Number(event.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label>
                  Point size
                  <input
                    type="number"
                    min={OPERATIONAL_STYLE_BOUNDS.pointSize.minimum}
                    max={OPERATIONAL_STYLE_BOUNDS.pointSize.maximum}
                    step={OPERATIONAL_STYLE_BOUNDS.pointSize.step}
                    value={effectiveLayerDraft.style.pointSize}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({
                        ...effectiveLayerDraft,
                        style: {
                          ...effectiveLayerDraft.style,
                          pointSize: Number(event.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label>
                  Fill opacity
                  <input
                    type="number"
                    min={OPERATIONAL_STYLE_BOUNDS.fillOpacity.minimum}
                    max={OPERATIONAL_STYLE_BOUNDS.fillOpacity.maximum}
                    step={OPERATIONAL_STYLE_BOUNDS.fillOpacity.step}
                    value={effectiveLayerDraft.style.fillOpacity}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({
                        ...effectiveLayerDraft,
                        style: {
                          ...effectiveLayerDraft.style,
                          fillOpacity: Number(event.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label>
                  Line pattern
                  <select
                    value={effectiveLayerDraft.style.linePattern}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({
                        ...effectiveLayerDraft,
                        style: {
                          ...effectiveLayerDraft.style,
                          linePattern: event.target.value as OperationalLayerStyle['linePattern'],
                        },
                      })
                    }
                  >
                    <option value="solid">Solid</option>
                    <option value="dashed">Dashed</option>
                  </select>
                </label>
                <label>
                  Labels
                  <select
                    value={effectiveLayerDraft.style.labelMode}
                    disabled={Boolean(editSession)}
                    onChange={(event) =>
                      setLayerDraft({
                        ...effectiveLayerDraft,
                        style: {
                          ...effectiveLayerDraft.style,
                          labelMode: event.target.value as OperationalLayerStyle['labelMode'],
                        },
                      })
                    }
                  >
                    <option value="none">None</option>
                    <option value="name">Name</option>
                    <option value="category">Category</option>
                  </select>
                </label>
              </FormGrid>
              <ButtonRow>
                <Button type="button" disabled={Boolean(editSession)} onClick={updateLayer}>
                  Apply metadata/style
                </Button>
                <Button
                  type="button"
                  disabled={Boolean(editSession)}
                  onClick={() =>
                    actions.updateOperationalLayer(selectedLayer.id, {
                      visible: !selectedLayer.visible,
                    })
                  }
                >
                  {selectedLayer.visible ? 'Hide layer' : 'Show layer'}
                </Button>
                <Button type="button" disabled={Boolean(editSession)} onClick={() => moveLayer(-1)}>
                  Move up
                </Button>
                <Button type="button" disabled={Boolean(editSession)} onClick={() => moveLayer(1)}>
                  Move down
                </Button>
                <Button
                  type="button"
                  disabled={Boolean(editSession)}
                  onClick={() => actions.duplicateOperationalLayer(selectedLayer.id)}
                >
                  Duplicate layer
                </Button>
                <DangerButton
                  type="button"
                  disabled={Boolean(editSession)}
                  onClick={() => actions.deleteOperationalLayer(selectedLayer.id)}
                >
                  Delete layer
                </DangerButton>
              </ButtonRow>
              <Compact>
                Source {selectedLayer.source.format}
                {selectedLayer.source.filename ? ` (${selectedLayer.source.filename})` : ''} ·
                source CRS {selectedLayer.sourceCrs?.identifier ?? 'not applicable'} · project CRS{' '}
                {selectedLayer.projectCrs?.identifier ?? 'unavailable'} · transform{' '}
                {selectedLayer.transform?.method ?? 'none'}@
                {selectedLayer.transform?.version ?? 'n/a'}
                {selectedLayer.warnings.length > 0 ? ` · ${selectedLayer.warnings.join(' ')}` : ''}
              </Compact>
            </>
          ) : null}
        </Section>

        <Section aria-labelledby="features-heading">
          <h3 id="features-heading">Features and transient filters</h3>
          <FormGrid>
            <label className="wide">
              Text/name/tag filter
              <input value={textFilter} onChange={(event) => setTextFilter(event.target.value)} />
            </label>
            <label>
              Category
              <select
                value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}
              >
                <option value="all">All categories</option>
                {categories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select
                value={statusFilter}
                onChange={(event) =>
                  setStatusFilter(event.target.value as 'all' | OperationalFeatureStatus)
                }
              >
                <option value="all">All statuses</option>
                <option value="planned">Planned</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="archived">Archived</option>
              </select>
            </label>
            <label>
              Record linkage
              <select
                value={linkFilter}
                onChange={(event) =>
                  setLinkFilter(event.target.value as 'all' | 'linked' | 'unlinked')
                }
              >
                <option value="all">All</option>
                <option value="linked">Linked</option>
                <option value="unlinked">Unlinked</option>
              </select>
            </label>
          </FormGrid>
          <Compact>
            {filteredFeatures.length.toLocaleString()} visible in this presentation filter.
            Filtering, hover, selection, order, and style do not rewrite geometry.
          </Compact>
          <FeatureList aria-label="Filtered operational features">
            {filteredFeatures.map((feature) => (
              <li key={feature.id}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Mark ${feature.name}`}
                    checked={markedFeatureIds.has(feature.id)}
                    disabled={Boolean(editSession)}
                    onChange={(event) => {
                      const next = new Set(markedFeatureIds);
                      if (event.target.checked) next.add(feature.id);
                      else next.delete(feature.id);
                      setMarkedFeatureIds(next);
                    }}
                  />{' '}
                  Mark for grouped duplicate/export
                </label>
                <FeatureButton
                  type="button"
                  $selected={feature.id === selectedFeature?.id}
                  disabled={Boolean(editSession)}
                  onClick={() => actions.selectOperationalFeature(feature.layerId, feature.id)}
                >
                  {feature.name}
                  <span>
                    {feature.geometry.type} · {feature.category} · {feature.status} ·{' '}
                    {operationalGeometryCoordinates(feature.geometry).length.toLocaleString()}{' '}
                    coords · {linkedFeatureIds.has(feature.id) ? 'linked' : 'unlinked'}
                  </span>
                </FeatureButton>
              </li>
            ))}
          </FeatureList>
          <ButtonRow>
            <select
              aria-label="New operational geometry kind"
              value={newGeometryKind}
              disabled={Boolean(editSession)}
              onChange={(event) =>
                setNewGeometryKind(event.target.value as OperationalGeometryKind)
              }
            >
              <option value="Point">Point</option>
              <option value="LineString">Line</option>
              <option value="Polygon">Polygon zone</option>
            </select>
            <PrimaryButton
              type="button"
              disabled={Boolean(editSession) || editAvailability !== null || !selectedLayer}
              title={editAvailability ?? undefined}
              onClick={() => beginEdit(null, newGeometryKind)}
            >
              New feature
            </PrimaryButton>
            <Button
              type="button"
              disabled={Boolean(editSession) || !selectedFeature || editAvailability !== null}
              onClick={() =>
                selectedFeature && beginEdit(selectedFeature, selectedFeature.geometry.type)
              }
            >
              Edit selected
            </Button>
            <Button
              type="button"
              disabled={Boolean(editSession) || (!selectedFeature && markedFeatureIds.size === 0)}
              onClick={() => {
                const ids =
                  markedFeatureIds.size > 0
                    ? [...markedFeatureIds]
                    : selectedFeature
                      ? [selectedFeature.id]
                      : [];
                if (ids.length > 0) actions.duplicateOperationalFeatures(ids);
              }}
            >
              Duplicate marked/selected
            </Button>
            <DangerButton
              type="button"
              disabled={Boolean(editSession) || !selectedFeature}
              onClick={() =>
                selectedFeature && actions.deleteOperationalFeature(selectedFeature.id)
              }
            >
              Delete selected
            </DangerButton>
          </ButtonRow>
          {editAvailability ? <Compact>Editing unavailable: {editAvailability}</Compact> : null}
        </Section>

        {editSession ? (
          <OperationalEditor
            session={editSession}
            draft={featureDraft}
            audit={editAudit!}
            bounds={bounds}
            tool={editorTool}
            snappingEnabled={snappingEnabled}
            snapCandidateCount={snapIndex?.candidateCount ?? 0}
            lastSnap={lastSnap}
            activeVertexIndex={activeVertexIndex}
            onDraftChange={setFeatureDraft}
            onToolChange={(tool) => {
              setEditorTool(tool);
              setActiveVertexIndex(null);
              setMoveAllAnchor(null);
            }}
            onCoordinate={handleEditCoordinate}
            onMoveCoordinate={(index, coordinate) => {
              try {
                updateSession(
                  moveOperationalEditCoordinate(
                    editSession,
                    index,
                    coordinate,
                    new Date().toISOString(),
                  ),
                );
              } catch (error) {
                setLocalStatus({ tone: 'error', message: errorMessage(error) });
              }
            }}
            onToggleClosed={() =>
              updateSession(
                setOperationalEditClosed(
                  editSession,
                  !editSession.draft.closed,
                  new Date().toISOString(),
                ),
              )
            }
            onUndo={() => updateSession(undoOperationalEdit(editSession, new Date().toISOString()))}
            onRedo={() => updateSession(redoOperationalEdit(editSession, new Date().toISOString()))}
            onSnappingChange={setSnappingEnabled}
            onSave={saveEdit}
            onCancel={() =>
              releaseEdit('Operational edit cancelled; no draft geometry was persisted.')
            }
          />
        ) : null}

        {selectedFeature && measurements ? (
          <MeasurementSection
            feature={selectedFeature}
            measurements={measurements}
            terrainProfile={terrainProfile}
          />
        ) : null}

        <Section aria-labelledby="import-export-heading">
          <h3 id="import-export-heading">Reviewed GeoJSON interchange</h3>
          <FormGrid>
            <label>
              Source contract
              <select
                value={sourceContract}
                disabled={Boolean(importReview) || importing || Boolean(editSession)}
                onChange={(event) => setSourceContract(event.target.value as GeoJsonSourceContract)}
              >
                <option value="rfc7946-wgs84">RFC 7946 — WGS84 lon/lat</option>
                <option value="matching-project-crs">Explicit matching project CRS</option>
              </select>
            </label>
            <label>
              Export target
              <select
                value={exportTarget}
                disabled={Boolean(editSession)}
                onChange={(event) => setExportTarget(event.target.value as 'project-crs' | 'wgs84')}
              >
                <option value="project-crs">Project CRS</option>
                <option value="wgs84">WGS84</option>
              </select>
            </label>
            <label>
              Export scope
              <select
                value={exportScope}
                disabled={Boolean(editSession)}
                onChange={(event) =>
                  setExportScope(
                    event.target.value as 'selected-feature' | 'marked-features' | 'selected-layer',
                  )
                }
              >
                <option value="selected-layer">Selected layer</option>
                <option value="selected-feature">Selected feature</option>
                <option value="marked-features">Marked features</option>
              </select>
            </label>
          </FormGrid>
          <HiddenFile
            ref={importInputRef}
            type="file"
            accept=".geojson,.json,application/geo+json,application/json"
            aria-label="Choose operational GeoJSON file"
            onChange={importBrowserFile}
          />
          <ButtonRow>
            <Button
              type="button"
              disabled={Boolean(importReview) || importing || Boolean(editSession)}
              onClick={() => importInputRef.current?.click()}
            >
              Choose browser GeoJSON
            </Button>
            {nativeAvailable && nativeSessionId ? (
              <Button
                type="button"
                disabled={Boolean(importReview) || importing || Boolean(editSession)}
                onClick={() => void importNativeFile()}
              >
                Choose native GeoJSON
              </Button>
            ) : null}
            {importing ? (
              <Button
                type="button"
                onClick={() => {
                  importAbortRef.current?.abort();
                  importAbortRef.current = null;
                  importRunRef.current += 1;
                  setImporting(false);
                  setImportWorkerStage('cancelled');
                }}
              >
                Cancel worker review
              </Button>
            ) : null}
            <Button type="button" disabled={Boolean(editSession)} onClick={prepareExport}>
              Prepare export snapshot
            </Button>
            <Button
              type="button"
              disabled={
                Boolean(editSession) || !exportSnapshot?.canConsume(exportBinding, 'browser')
              }
              onClick={exportBrowserFile}
            >
              Export to browser
            </Button>
            {nativeAvailable && nativeSessionId ? (
              <Button
                type="button"
                disabled={
                  Boolean(editSession) || !exportSnapshot?.canConsume(exportBinding, 'native')
                }
                onClick={() => void exportNativeFile()}
              >
                Export with native dialog
              </Button>
            ) : null}
          </ButtonRow>
          {importReview ? (
            <ImportReview
              review={importReview}
              workerMetrics={importWorkerMetrics}
              layerName={importLayerName}
              collisionStrategy={collisionStrategy}
              onLayerNameChange={setImportLayerName}
              onCollisionStrategyChange={setCollisionStrategy}
              onCommit={() => void commitImport()}
              onCancel={() => {
                importRunRef.current += 1;
                importAbortRef.current?.abort();
                importAbortRef.current = null;
                setImportReview(null);
                setImportWorkerMetrics(null);
                setLocalStatus({
                  tone: 'info',
                  message: 'GeoJSON review cancelled; the project remains unchanged.',
                });
              }}
            />
          ) : null}
        </Section>
      </Controls>
      <Surface>
        {renderTerrainSurface({
          visibleFeatureIds,
          editSession: editSession
            ? { sessionId: editSession.sessionId, onCoordinate: handleEditCoordinate }
            : null,
        })}
      </Surface>
    </Workspace>
  );
}

function OperationalEditor({
  session,
  draft,
  audit,
  bounds,
  tool,
  snappingEnabled,
  snapCandidateCount,
  lastSnap,
  activeVertexIndex,
  onDraftChange,
  onToolChange,
  onCoordinate,
  onMoveCoordinate,
  onToggleClosed,
  onUndo,
  onRedo,
  onSnappingChange,
  onSave,
  onCancel,
}: {
  readonly session: OperationalEditSession;
  readonly draft: FeatureDraft;
  readonly audit: ReturnType<typeof auditOperationalEditDraft>;
  readonly bounds: WorkspaceBounds;
  readonly tool: EditorTool;
  readonly snappingEnabled: boolean;
  readonly snapCandidateCount: number;
  readonly lastSnap: OperationalSnapResult | null;
  readonly activeVertexIndex: number | null;
  readonly onDraftChange: (draft: FeatureDraft) => void;
  readonly onToolChange: (tool: EditorTool) => void;
  readonly onCoordinate: (coordinate: ProjectCoordinate) => void;
  readonly onMoveCoordinate: (index: number, coordinate: ProjectCoordinate) => void;
  readonly onToggleClosed: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onSnappingChange: (enabled: boolean) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}) {
  const projector = coordinateProjector(bounds);
  const inverse = screenToProjector(bounds);
  const [keyboardCursor, setKeyboardCursor] = useState({ x: 400, y: 260 });
  const [keyboardStatus, setKeyboardStatus] = useState(
    'Keyboard cursor centered. Arrow keys move 4 pixels; hold Shift for 20-pixel coarse movement.',
  );
  const points = session.draft.coordinates.map(projector);
  const path = points.map((point) => `${point.x},${point.y}`).join(' ');
  const keyboardProjectCoordinate = inverse(keyboardCursor);
  const changeTool = (nextTool: EditorTool) => {
    onToolChange(nextTool);
    setKeyboardStatus(
      `${editorToolLabel(nextTool)} selected. Arrow keys move the cursor 4 pixels; Shift moves 20 pixels; Enter applies the tool.`,
    );
  };
  const handleCanvasClick = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const screenCoordinate = {
      x: ((event.clientX - rect.left) / rect.width) * 800,
      y: ((event.clientY - rect.top) / rect.height) * 520,
    };
    setKeyboardCursor(screenCoordinate);
    onCoordinate(inverse(screenCoordinate));
  };
  return (
    <Section
      aria-labelledby="operational-edit-heading"
      data-operational-edit-session-id={session.sessionId}
      data-operational-edit-kind={session.draft.kind}
      data-operational-edit-coordinate-count={audit.coordinateCount}
      data-operational-edit-fingerprint={audit.draftFingerprint}
      data-operational-edit-history-index={session.historyIndex}
      data-operational-edit-history-count={session.history.length}
      data-operational-edit-valid={audit.valid}
    >
      <h3 id="operational-edit-heading">Transient {session.draft.kind} edit</h3>
      <FormGrid>
        <label>
          Feature name
          <input
            value={draft.name}
            maxLength={200}
            onChange={(event) => onDraftChange({ ...draft, name: event.target.value })}
          />
        </label>
        <label>
          Category
          <input
            list="operational-category-suggestions"
            value={draft.category}
            maxLength={120}
            onChange={(event) => onDraftChange({ ...draft, category: event.target.value })}
          />
          <datalist id="operational-category-suggestions">
            {OPERATIONAL_CATEGORY_SUGGESTIONS.map((category) => (
              <option key={category} value={category} />
            ))}
          </datalist>
        </label>
        <label>
          Status
          <select
            value={draft.status}
            onChange={(event) =>
              onDraftChange({ ...draft, status: event.target.value as OperationalFeatureStatus })
            }
          >
            <option value="planned">Planned</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="archived">Archived</option>
          </select>
        </label>
        <div className="wide">
          <label>
            New feature tag
            <input
              value={draft.newTag}
              maxLength={80}
              onChange={(event) => onDraftChange({ ...draft, newTag: event.target.value })}
            />
          </label>
          <Button
            type="button"
            disabled={!draft.newTag.trim() || draft.tags.length >= 50}
            onClick={() =>
              onDraftChange({
                ...draft,
                tags: normalizeTags([...draft.tags, draft.newTag]),
                newTag: '',
              })
            }
          >
            Add tag
          </Button>
          <ul aria-label="Feature tags">
            {draft.tags.map((tag) => (
              <li key={tag}>
                <span>{tag}</span>{' '}
                <Button
                  type="button"
                  aria-label={`Remove tag ${tag}`}
                  onClick={() =>
                    onDraftChange({
                      ...draft,
                      tags: normalizeTags(draft.tags.filter((entry) => entry !== tag)),
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>
        <label className="wide">
          Description
          <textarea
            value={draft.description}
            maxLength={20_000}
            onChange={(event) => onDraftChange({ ...draft, description: event.target.value })}
          />
        </label>
      </FormGrid>
      <ButtonRow role="toolbar" aria-label="Operational geometry editing tools">
        {(['append', 'move', 'insert', 'delete', 'move-all'] as const).map((candidate) => (
          <Button
            key={candidate}
            type="button"
            aria-pressed={tool === candidate}
            disabled={session.draft.kind === 'Point' && ['insert', 'move-all'].includes(candidate)}
            onClick={() => changeTool(candidate)}
          >
            {editorToolLabel(candidate)}
          </Button>
        ))}
        {session.draft.kind === 'Polygon' ? (
          <Button type="button" aria-pressed={session.draft.closed} onClick={onToggleClosed}>
            {session.draft.closed ? 'Reopen ring' : 'Close ring'}
          </Button>
        ) : null}
        <Button type="button" disabled={session.historyIndex === 0} onClick={onUndo}>
          Undo
        </Button>
        <Button
          type="button"
          disabled={session.historyIndex >= session.history.length - 1}
          onClick={onRedo}
        >
          Redo
        </Button>
      </ButtonRow>
      <label>
        <input
          type="checkbox"
          checked={snappingEnabled}
          onChange={(event) => onSnappingChange(event.target.checked)}
        />{' '}
        Visible bounded snapping ({snapCandidateCount.toLocaleString()}/
        {OPERATIONAL_FEATURE_BUDGETS.maximumSnapTargets.toLocaleString()} targets)
      </label>
      <Compact>
        Tool: {editorToolInstruction(tool, activeVertexIndex)} Click either the north-up terrain
        surface or this keyboard-focusable audit map. Arrow keys move the visible cursor 4 pixels;
        hold Shift for 20 pixels, Enter applies the active tool with the same deterministic
        snapping, and Escape cancels. Pointer or cursor motion never changes the project.
        {lastSnap
          ? ` Snapped ${lastSnap.screenDistancePixels.toFixed(1)} px to ${lastSnap.candidate.label}.`
          : ''}
      </Compact>
      <EditCanvas
        viewBox="0 0 800 520"
        role="application"
        tabIndex={0}
        aria-label={`Operational ${session.draft.kind} graphical editor with visible keyboard cursor`}
        aria-describedby="operational-keyboard-cursor-status"
        onClick={handleCanvasClick}
        onFocus={() =>
          setKeyboardStatus(
            'Graphical editor focused. Arrow keys move the cursor; Enter applies the active tool; Escape cancels.',
          )
        }
        onKeyDown={(event) => {
          const step = event.shiftKey ? 20 : 4;
          const movement =
            event.key === 'ArrowLeft'
              ? { x: -step, y: 0 }
              : event.key === 'ArrowRight'
                ? { x: step, y: 0 }
                : event.key === 'ArrowUp'
                  ? { x: 0, y: -step }
                  : event.key === 'ArrowDown'
                    ? { x: 0, y: step }
                    : null;
          if (movement) {
            event.preventDefault();
            const next = {
              x: Math.max(30, Math.min(770, keyboardCursor.x + movement.x)),
              y: Math.max(30, Math.min(490, keyboardCursor.y + movement.y)),
            };
            setKeyboardCursor(next);
            const coordinate = inverse(next);
            setKeyboardStatus(
              `Keyboard cursor at X ${coordinate[0].toFixed(3)}, Y ${coordinate[1].toFixed(3)}.`,
            );
            return;
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            onCoordinate(keyboardProjectCoordinate);
            setKeyboardStatus(
              `${editorToolLabel(tool)} applied at X ${keyboardProjectCoordinate[0].toFixed(3)}, Y ${keyboardProjectCoordinate[1].toFixed(3)}; geometry remains transient until Save.`,
            );
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
      >
        <title>Transient projected-coordinate operational edit</title>
        <desc>
          Geometry remains transient until Save. The map is a deterministic projected-coordinate
          audit view and is not survey evidence.
        </desc>
        {session.draft.kind === 'Polygon' && session.draft.closed && points.length >= 3 ? (
          <polygon points={path} fill="rgba(31,182,255,0.22)" stroke="none" />
        ) : null}
        {session.draft.kind !== 'Point' && points.length >= 2 ? (
          <polyline
            points={path}
            fill="none"
            stroke="#1fb6ff"
            strokeWidth="4"
            strokeLinejoin="round"
          />
        ) : null}
        {session.draft.kind === 'Polygon' && session.draft.closed && points.length >= 3 ? (
          <line
            x1={points[points.length - 1].x}
            y1={points[points.length - 1].y}
            x2={points[0].x}
            y2={points[0].y}
            stroke="#1fb6ff"
            strokeWidth="4"
          />
        ) : null}
        {points.map((point, index) => (
          <g key={`${index}:${session.draft.coordinates[index].join(':')}`}>
            <circle
              cx={point.x}
              cy={point.y}
              r={activeVertexIndex === index ? 10 : 7}
              fill={activeVertexIndex === index ? '#f2c14e' : '#00d9ff'}
              stroke="#071118"
              strokeWidth="2"
            />
            <text x={point.x + 10} y={point.y - 10} fill="#fff" fontSize="17">
              {index + 1}
            </text>
          </g>
        ))}
        <g aria-hidden="true" data-operational-keyboard-cursor="true">
          <line
            x1={keyboardCursor.x - 14}
            y1={keyboardCursor.y}
            x2={keyboardCursor.x + 14}
            y2={keyboardCursor.y}
            stroke="#f2c14e"
            strokeWidth="3"
          />
          <line
            x1={keyboardCursor.x}
            y1={keyboardCursor.y - 14}
            x2={keyboardCursor.x}
            y2={keyboardCursor.y + 14}
            stroke="#f2c14e"
            strokeWidth="3"
          />
          <circle
            cx={keyboardCursor.x}
            cy={keyboardCursor.y}
            r="9"
            fill="none"
            stroke="#f2c14e"
            strokeWidth="2"
          />
        </g>
      </EditCanvas>
      <p id="operational-keyboard-cursor-status" role="status" aria-live="polite">
        {keyboardStatus} Current project coordinate: X {keyboardProjectCoordinate[0].toFixed(3)}, Y{' '}
        {keyboardProjectCoordinate[1].toFixed(3)}.
      </p>
      <p>
        <strong>Numeric audit:</strong> {audit.coordinateCount.toLocaleString()} coordinates ·{' '}
        {audit.distinctCoordinateCount.toLocaleString()} distinct · fingerprint{' '}
        {audit.draftFingerprint} · history {session.historyIndex + 1}/{session.history.length} (max{' '}
        {OPERATIONAL_FEATURE_BUDGETS.maximumEditHistoryEntries})
      </p>
      {audit.errors.length > 0 ? (
        <Status $tone="error" role="alert">
          {audit.errors.join(' ')}
        </Status>
      ) : null}
      <AuditTable>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">X / Easting</th>
            <th scope="col">Y / Northing</th>
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>
          {session.draft.coordinates.map((coordinate, index) => (
            <CoordinateAuditRow
              key={`${index}:${coordinate[0]}:${coordinate[1]}`}
              index={index}
              coordinate={coordinate}
              onApply={(next) => onMoveCoordinate(index, next)}
            />
          ))}
        </tbody>
      </AuditTable>
      <ButtonRow>
        <PrimaryButton
          type="button"
          disabled={!audit.valid || !draft.name.trim() || !draft.category.trim()}
          onClick={onSave}
        >
          Save feature
        </PrimaryButton>
        <Button type="button" onClick={onCancel}>
          Cancel without saving
        </Button>
      </ButtonRow>
    </Section>
  );
}

function CoordinateAuditRow({
  index,
  coordinate,
  onApply,
}: {
  readonly index: number;
  readonly coordinate: ProjectCoordinate;
  readonly onApply: (coordinate: ProjectCoordinate) => void;
}) {
  const [x, setX] = useState(String(coordinate[0]));
  const [y, setY] = useState(String(coordinate[1]));
  const valid = Number.isFinite(Number(x)) && Number.isFinite(Number(y));
  return (
    <tr>
      <th scope="row">{index + 1}</th>
      <td>
        <input
          aria-label={`Coordinate ${index + 1} X`}
          inputMode="decimal"
          value={x}
          onChange={(event) => setX(event.target.value)}
        />
      </td>
      <td>
        <input
          aria-label={`Coordinate ${index + 1} Y`}
          inputMode="decimal"
          value={y}
          onChange={(event) => setY(event.target.value)}
        />
      </td>
      <td>
        <Button
          type="button"
          disabled={!valid}
          onClick={() => onApply(Object.freeze([Number(x), Number(y)]))}
        >
          Apply
        </Button>
      </td>
    </tr>
  );
}

function MeasurementSection({
  feature,
  measurements,
  terrainProfile,
}: {
  readonly feature: OperationalFeature;
  readonly measurements: ReturnType<typeof measureOperationalFeature>;
  readonly terrainProfile: ReturnType<typeof buildOperationalTerrainProfile> | null;
}) {
  return (
    <Section
      aria-labelledby="operational-measurements-heading"
      aria-label="Operational feature measurements"
      data-operational-measurement-feature-id={feature.id}
      data-operational-measurement-kind={feature.geometry.type}
      data-operational-profile-status={terrainProfile?.status ?? 'not-applicable'}
    >
      <h3 id="operational-measurements-heading">Defensible measurements</h3>
      <p>
        <strong>{feature.name}</strong> · {feature.geometryFingerprint}
      </p>
      {measurements.coordinates.status === 'available' ? (
        <p>
          Coordinates: {measurements.coordinates.x.toFixed(3)},{' '}
          {measurements.coordinates.y.toFixed(3)} {measurements.coordinates.unit} ·{' '}
          {measurements.coordinates.crs} · {measurements.coordinates.method}
        </p>
      ) : null}
      <MeasurementValue label="Length" value={measurements.length} />
      <MeasurementValue label="Perimeter" value={measurements.perimeter} />
      <MeasurementValue label="Area" value={measurements.area} />
      {terrainProfile?.status === 'available' ? (
        <>
          <p>
            Terrain profile: {terrainProfile.sampleCount.toLocaleString()} samples at{' '}
            {terrainProfile.sampleSpacing.toFixed(3)} {terrainProfile.horizontalUnit}; resolved{' '}
            {terrainProfile.resolvedDistance.toFixed(3)} / {terrainProfile.totalDistance.toFixed(3)}{' '}
            {terrainProfile.horizontalUnit}.
          </p>
          <p>
            Terrain {terrainProfile.terrainLayerId} · source{' '}
            {terrainProfile.terrainSourceFingerprint} · {terrainProfile.method}@
            {terrainProfile.methodVersion} · ascent{' '}
            {terrainProfile.ascent === null
              ? 'unavailable'
              : `${terrainProfile.ascent.toFixed(3)} ${terrainProfile.elevationUnit}`}{' '}
            · descent{' '}
            {terrainProfile.descent === null
              ? 'unavailable'
              : `${terrainProfile.descent.toFixed(3)} ${terrainProfile.elevationUnit}`}
          </p>
          <Compact>{[...terrainProfile.warnings, ...terrainProfile.limitations].join(' ')}</Compact>
        </>
      ) : terrainProfile ? (
        <Compact>Terrain profile unavailable: {terrainProfile.reason}</Compact>
      ) : null}
      <Compact>
        Planar projected-CRS calculations and terrain sampling do not claim survey accuracy,
        navigation, route access, drainage, engineering, cadastral, or suitability meaning.
      </Compact>
    </Section>
  );
}

function MeasurementValue({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReturnType<typeof measureOperationalFeature>['length'];
}) {
  return value.status === 'available' ? (
    <p>
      {label}: {value.value.toFixed(3)} {value.unit} · {value.method}
    </p>
  ) : (
    <Compact>
      {label} unavailable: {value.reason}
    </Compact>
  );
}

function ImportReview({
  review,
  workerMetrics,
  layerName,
  collisionStrategy,
  onLayerNameChange,
  onCollisionStrategyChange,
  onCommit,
  onCancel,
}: {
  readonly review: OperationalGeoJsonImportReview;
  readonly workerMetrics: OperationalImportWorkerMetrics | null;
  readonly layerName: string;
  readonly collisionStrategy: OperationalImportCollisionStrategy;
  readonly onLayerNameChange: (name: string) => void;
  readonly onCollisionStrategyChange: (strategy: OperationalImportCollisionStrategy) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <Section
      aria-labelledby="geojson-review-heading"
      aria-label="Operational GeoJSON import review"
      data-operational-import-source-features={review.sourceFeatureCount}
      data-operational-import-normalized-features={review.normalizedFeatureCount}
      data-operational-import-source-crs={review.sourceCrs.identifier}
      data-operational-import-project-crs={review.projectCrs.identifier}
      data-operational-import-reprojection={review.reprojectionRequired}
      data-operational-import-source-fingerprint={review.sourceFingerprint}
      data-operational-import-worker-duration-ms={workerMetrics?.workerDurationMs}
      data-operational-import-transferred-bytes={workerMetrics?.transferredBytes}
      data-operational-import-estimated-peak-allocation-bytes={
        workerMetrics?.estimatedPeakAllocationBytes
      }
      data-operational-import-project-coordinate-count={review.budget.projectCoordinateCount}
      data-operational-import-source-coordinate-count={review.budget.sourceCoordinateCount}
      data-operational-import-total-stored-coordinate-count={
        review.budget.totalStoredCoordinateCount
      }
    >
      <h3 id="geojson-review-heading">Non-mutating import review</h3>
      <p>
        <strong>{review.filename}</strong> · {review.format} · source SHA/fingerprint{' '}
        {review.sourceFingerprint}
      </p>
      <p>
        Source {review.sourceCrs.identifier} ({review.sourceCrs.axisOrder}) → project{' '}
        {review.projectCrs.identifier} ({review.projectCrs.axisOrder}).{' '}
        {review.transformDescription}
      </p>
      <p>
        {review.sourceFeatureCount.toLocaleString()} source features →{' '}
        {review.normalizedFeatureCount.toLocaleString()} normalized: Point{' '}
        {review.geometryCounts.Point.toLocaleString()}, LineString{' '}
        {review.geometryCounts.LineString.toLocaleString()}, Polygon{' '}
        {review.geometryCounts.Polygon.toLocaleString()}.
      </p>
      <p>
        Bounds [{review.bounds.map((value) => value.toFixed(6)).join(', ')}] · categories{' '}
        {review.categories.join(', ') || 'none'}.
      </p>
      <p>
        Retained properties: {review.retainedPropertyNames.join(', ') || 'none'}. Omitted:{' '}
        {review.omittedPropertyNames.join(', ') || 'none'}.
      </p>
      <p>
        Budget: {review.budget.fileBytes.toLocaleString()}/
        {review.budget.maximumFileBytes.toLocaleString()} file bytes ·{' '}
        {review.budget.decodedBytes.toLocaleString()} decoded bytes · project{' '}
        {review.budget.projectCoordinateCount.toLocaleString()}/
        {review.budget.maximumProjectCoordinates.toLocaleString()} · source{' '}
        {review.budget.sourceCoordinateCount.toLocaleString()}/
        {review.budget.maximumSourceCoordinates.toLocaleString()} · total stored{' '}
        {review.budget.totalStoredCoordinateCount.toLocaleString()}/
        {review.budget.maximumTotalStoredCoordinates.toLocaleString()} coordinates · allocation{' '}
        {review.budget.estimatedDecodedAllocationBytes.toLocaleString()}/
        {review.budget.maximumDecodedAllocationBytes.toLocaleString()} bytes ·{' '}
        {review.budget.propertyBytes.toLocaleString()}/
        {review.budget.maximumPropertyBytes.toLocaleString()} property bytes.
      </p>
      {workerMetrics ? (
        <p role="status">
          Static worker: {workerMetrics.workerDurationMs.toFixed(1)} ms · transferred{' '}
          {workerMetrics.transferredBytes.toLocaleString()} bytes · estimated peak allocation{' '}
          {workerMetrics.estimatedPeakAllocationBytes.toLocaleString()} bytes.
        </p>
      ) : null}
      {review.collisions.length > 0 ? (
        <Status $tone="error" role="status">
          Stable-ID collisions: {review.collisions.join(', ')}. Choose an explicit policy below.
        </Status>
      ) : null}
      {[...review.warnings, ...review.limitations].length > 0 ? (
        <Compact>{[...review.warnings, ...review.limitations].join(' ')}</Compact>
      ) : null}
      <FormGrid>
        <label>
          Layer name
          <input value={layerName} onChange={(event) => onLayerNameChange(event.target.value)} />
        </label>
        <label>
          Collision handling
          <select
            value={collisionStrategy}
            onChange={(event) =>
              onCollisionStrategyChange(event.target.value as OperationalImportCollisionStrategy)
            }
          >
            <option value="reject">Reject collisions</option>
            <option value="replace-layer">Replace colliding layer</option>
            <option value="keep-both">Keep both with deterministic new IDs</option>
          </select>
        </label>
      </FormGrid>
      <ButtonRow>
        <PrimaryButton type="button" disabled={!layerName.trim()} onClick={onCommit}>
          Confirm atomic import
        </PrimaryButton>
        <Button type="button" onClick={onCancel}>
          Cancel review
        </Button>
      </ButtonRow>
    </Section>
  );
}

interface WorkspaceBounds {
  readonly minimumX: number;
  readonly minimumY: number;
  readonly maximumX: number;
  readonly maximumY: number;
}

function workspaceBounds(
  project: LandProject | null,
  terrain: TerrainDataset | null,
): WorkspaceBounds {
  const coordinates: ProjectCoordinate[] = [];
  if (project) {
    for (const feature of project.operationalFeatures) {
      coordinates.push(...operationalGeometryCoordinates(feature.geometry));
    }
    for (const parcel of project.parcels) coordinates.push(...parcel.polygon);
  }
  if (terrain?.georeferencing.transform.status === 'known') {
    for (const [column, row] of [
      [0, 0],
      [terrain.width - 1, 0],
      [terrain.width - 1, terrain.height - 1],
      [0, terrain.height - 1],
    ] as const) {
      const mapped = gridToProject(terrain.georeferencing.transform.value, column, row);
      coordinates.push(Object.freeze([mapped.x, mapped.y]));
    }
  }
  if (coordinates.length === 0) {
    return { minimumX: -50, minimumY: -50, maximumX: 50, maximumY: 50 };
  }
  const minimumX = Math.min(...coordinates.map((coordinate) => coordinate[0]));
  const minimumY = Math.min(...coordinates.map((coordinate) => coordinate[1]));
  const maximumX = Math.max(...coordinates.map((coordinate) => coordinate[0]));
  const maximumY = Math.max(...coordinates.map((coordinate) => coordinate[1]));
  const width = Math.max(1, maximumX - minimumX);
  const height = Math.max(1, maximumY - minimumY);
  const padding = Math.max(width, height) * 0.08;
  return {
    minimumX: minimumX - padding,
    minimumY: minimumY - padding,
    maximumX: maximumX + padding,
    maximumY: maximumY + padding,
  };
}

function coordinateProjector(bounds: WorkspaceBounds) {
  const width = Math.max(Number.EPSILON, bounds.maximumX - bounds.minimumX);
  const height = Math.max(Number.EPSILON, bounds.maximumY - bounds.minimumY);
  return ([x, y]: ProjectCoordinate) =>
    Object.freeze({
      x: 30 + ((x - bounds.minimumX) / width) * 740,
      y: 30 + (1 - (y - bounds.minimumY) / height) * 460,
    });
}

function screenToProjector(bounds: WorkspaceBounds) {
  const width = Math.max(Number.EPSILON, bounds.maximumX - bounds.minimumX);
  const height = Math.max(Number.EPSILON, bounds.maximumY - bounds.minimumY);
  return ({ x, y }: Readonly<{ x: number; y: number }>): ProjectCoordinate =>
    Object.freeze([
      bounds.minimumX + ((x - 30) / 740) * width,
      bounds.minimumY + (1 - (y - 30) / 460) * height,
    ]);
}

function boundedDisplayGridCoordinates(
  terrain: TerrainDataset | null,
  displayGrid: Pick<TerrainDisplayGrid, 'sourceColumnIndices' | 'sourceRowIndices'> | null,
): readonly ProjectCoordinate[] {
  if (!terrain || !displayGrid || terrain.georeferencing.transform.status !== 'known') return [];
  const maximum = 512;
  const total = displayGrid.sourceColumnIndices.length * displayGrid.sourceRowIndices.length;
  const stride = Math.max(1, Math.ceil(Math.sqrt(total / maximum)));
  const coordinates: ProjectCoordinate[] = [];
  for (let row = 0; row < displayGrid.sourceRowIndices.length; row += stride) {
    for (let column = 0; column < displayGrid.sourceColumnIndices.length; column += stride) {
      if (coordinates.length >= maximum) return Object.freeze(coordinates);
      const mapped = gridToProject(
        terrain.georeferencing.transform.value,
        displayGrid.sourceColumnIndices[column],
        displayGrid.sourceRowIndices[row],
      );
      coordinates.push(Object.freeze([mapped.x, mapped.y]));
    }
  }
  return Object.freeze(coordinates);
}

function operationalEditAvailability(project: LandProject): string | null {
  try {
    const crs = projectOperationalCrs(project.spatialReference);
    if (crs.kind !== 'projected') {
      return 'Graphical editing requires a declared projected CRS; geographic degree editing is disabled.';
    }
    if (knownOperationalCrsKind(crs.identifier) !== 'projected') {
      return 'Graphical editing requires a known projected CRS definition; matching-project interchange alone does not prove editing semantics.';
    }
    if (
      project.spatialReference.horizontalUnits.status !== 'known' ||
      !['metre', 'foot'].includes(project.spatialReference.horizontalUnits.value.code)
    ) {
      return 'Graphical editing requires known metre or foot project units.';
    }
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

function projectOperationalCrsLabel(project: LandProject): string {
  try {
    const crs = projectOperationalCrs(project.spatialReference);
    return `${crs.identifier} (${crs.axisOrder})`;
  } catch {
    return 'operational CRS unavailable';
  }
}

function featureDraftFrom(feature: OperationalFeature): FeatureDraft {
  return {
    name: feature.name,
    category: feature.category,
    description: feature.description,
    status: feature.status,
    tags: feature.tags,
    newTag: '',
  };
}

function operationalFeatureInput(
  existing: OperationalFeature | null,
  id: string,
  layerId: string,
  geometry: OperationalFeature['geometry'],
  draft: FeatureDraft,
  editedAt: string,
  projectContentRevision: number,
): OperationalFeatureInput {
  const geometryChanged = Boolean(
    existing && fingerprintOperationalGeometry(geometry) !== existing.geometryFingerprint,
  );
  const manuallyEditedImportedGeometry = Boolean(existing?.sourceGeometry && geometryChanged);
  return {
    id,
    layerId,
    geometry,
    sourceGeometry: existing?.sourceGeometry ?? null,
    category: draft.category,
    name: draft.name,
    description: draft.description,
    status: draft.status,
    tags: draft.tags,
    properties: existing?.properties ?? {},
    styleOverride: existing?.styleOverride ?? {},
    provenance: existing
      ? {
          ...existing.provenance,
          classification:
            manuallyEditedImportedGeometry || (geometryChanged && existing.provenance.copyAudit)
              ? ('Derived' as const)
              : existing.provenance.classification,
          warnings: manuallyEditedImportedGeometry
            ? [
                ...existing.provenance.warnings,
                'Project geometry was manually edited after import; preserved source geometry remains the import reference.',
              ]
            : existing.provenance.warnings,
          editLineage:
            manuallyEditedImportedGeometry && existing?.sourceGeometry && existing.transform
              ? {
                  method: 'ltw-manual-geometry-edit' as const,
                  version: '1.0.0' as const,
                  baseTransformedGeometryFingerprint: fingerprintOperationalGeometry(
                    transformOperationalGeometry(existing.sourceGeometry, existing.transform),
                  ),
                  resultGeometryFingerprint: fingerprintOperationalGeometry(geometry),
                  editedAt,
                  projectContentRevision,
                  warnings: [
                    'Project geometry was manually edited after deterministic source reprojection.',
                  ],
                  limitations: [
                    'The preserved source geometry remains immutable; the edited project geometry is Derived and is not survey evidence.',
                  ],
                }
              : (existing.provenance.editLineage ?? null),
        }
      : {
          classification: 'Observed',
          sourceFeatureIndex: null,
          sourcePartIndex: null,
          warnings: [],
          limitations: [
            'User-entered operational geometry is contextual and is not survey, legal-boundary, engineering, routing, or navigation evidence.',
          ],
          editLineage: null,
        },
    transform: existing?.transform ?? null,
  };
}

function collectLinkedOperationalFeatureIds(project: LandProject): Set<string> {
  const ids = new Set<string>();
  for (const record of [...project.notes, ...project.observations, ...project.workItems]) {
    if (record.target?.kind === 'operational-feature') ids.add(record.target.id);
  }
  for (const attachment of project.attachments) {
    if (attachment.linkedRecord.type === 'operational-feature') ids.add(attachment.linkedRecord.id);
  }
  return ids;
}

function nearestVertexIndex(
  session: OperationalEditSession,
  coordinate: ProjectCoordinate,
  projectToScreen: ReturnType<typeof coordinateProjector>,
): number {
  if (session.draft.coordinates.length === 0) throw new Error('Place a vertex first.');
  const query = projectToScreen(coordinate);
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  session.draft.coordinates.forEach((candidate, index) => {
    const screen = projectToScreen(candidate);
    const distance = Math.hypot(screen.x - query.x, screen.y - query.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });
  return bestIndex;
}

function nearestInsertIndex(
  session: OperationalEditSession,
  coordinate: ProjectCoordinate,
  projectToScreen: ReturnType<typeof coordinateProjector>,
): number {
  if (session.draft.coordinates.length < 2) return session.draft.coordinates.length;
  const query = projectToScreen(coordinate);
  let bestIndex = 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  const segmentCount =
    session.draft.kind === 'Polygon' && session.draft.closed
      ? session.draft.coordinates.length
      : session.draft.coordinates.length - 1;
  for (let index = 0; index < segmentCount; index += 1) {
    const start = projectToScreen(session.draft.coordinates[index]);
    const end = projectToScreen(
      session.draft.coordinates[(index + 1) % session.draft.coordinates.length],
    );
    const distance = pointSegmentDistance(query, start, end);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index + 1;
    }
  }
  return Math.min(bestIndex, session.draft.coordinates.length);
}

function pointSegmentDistance(
  point: Readonly<{ x: number; y: number }>,
  start: Readonly<{ x: number; y: number }>,
  end: Readonly<{ x: number; y: number }>,
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const projection =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared),
        );
  return Math.hypot(point.x - (start.x + projection * dx), point.y - (start.y + projection * dy));
}

function editorToolLabel(tool: EditorTool): string {
  switch (tool) {
    case 'append':
      return 'Place/append';
    case 'move':
      return 'Move vertex';
    case 'insert':
      return 'Insert vertex';
    case 'delete':
      return 'Delete vertex';
    case 'move-all':
      return 'Move whole line/zone';
  }
}

function operationalStyleError(style: OperationalLayerStyle): string | null {
  if (
    !Number.isFinite(style.lineWidth) ||
    style.lineWidth < OPERATIONAL_STYLE_BOUNDS.lineWidth.minimum ||
    style.lineWidth > OPERATIONAL_STYLE_BOUNDS.lineWidth.maximum
  ) {
    return `Line width must be between ${OPERATIONAL_STYLE_BOUNDS.lineWidth.minimum} and ${OPERATIONAL_STYLE_BOUNDS.lineWidth.maximum}.`;
  }
  if (
    !Number.isFinite(style.pointSize) ||
    style.pointSize < OPERATIONAL_STYLE_BOUNDS.pointSize.minimum ||
    style.pointSize > OPERATIONAL_STYLE_BOUNDS.pointSize.maximum
  ) {
    return `Point size must be between ${OPERATIONAL_STYLE_BOUNDS.pointSize.minimum} and ${OPERATIONAL_STYLE_BOUNDS.pointSize.maximum}.`;
  }
  if (
    !Number.isFinite(style.fillOpacity) ||
    style.fillOpacity < OPERATIONAL_STYLE_BOUNDS.fillOpacity.minimum ||
    style.fillOpacity > OPERATIONAL_STYLE_BOUNDS.fillOpacity.maximum
  ) {
    return `Fill opacity must be between ${OPERATIONAL_STYLE_BOUNDS.fillOpacity.minimum} and ${OPERATIONAL_STYLE_BOUNDS.fillOpacity.maximum}.`;
  }
  return null;
}

function editorToolInstruction(tool: EditorTool, activeVertexIndex: number | null): string {
  if (tool === 'move') {
    return activeVertexIndex === null
      ? 'Click near a vertex to select it.'
      : `Click the destination for vertex ${activeVertexIndex + 1}.`;
  }
  if (tool === 'move-all') return 'Click an origin, then a destination.';
  if (tool === 'insert') return 'Click a coordinate; it is inserted in the nearest segment.';
  if (tool === 'delete') return 'Click near the vertex to delete.';
  return 'Click to place a point or append a vertex.';
}

function transientId(prefix: string): string {
  transientIdCounter += 1;
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${transientIdCounter.toString(36)}`;
  return `${prefix}-${random}`;
}

function nativeResponse(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Native operational file response is invalid.');
  }
  return value as Record<string, unknown>;
}

function nativeText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${label} is invalid.`);
  return value;
}

function safeFilename(value: string): string {
  const normalized = value
    .normalize('NFKC')
    .replace(/[^a-z0-9._-]+/giu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 120);
  return normalized || 'operational-features';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readBrowserFileBytes(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('Could not read the selected GeoJSON bytes.'));
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error('Could not read the selected GeoJSON.'));
    reader.readAsArrayBuffer(file);
  });
}
