import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import styled from 'styled-components';
import type { Parcel, ProjectCoordinate } from '../domain/parcel';
import {
  appendParcelEditVertex,
  beginParcelPolygonMove,
  beginParcelVertexDrag,
  cancelParcelEditSession,
  cancelParcelPointerInteraction,
  closeParcelEditGeometry,
  configureParcelSnapping,
  deleteParcelEditVertex,
  finishParcelPointerInteraction,
  insertParcelEditVertex,
  MAX_PARCEL_EDIT_POINTER_UPDATES_PER_SECOND,
  moveEntireParcelGeometry,
  parcelEditStaleReason,
  prepareParcelEditCommit,
  previewParcelPolygonMove,
  previewParcelVertexDrag,
  redoParcelEdit,
  restoreOriginalParcelGeometry,
  selectParcelEditVertex,
  startParcelEditSession,
  undoParcelEdit,
  updateParcelEditVertex,
  type ParcelEditCommit,
  type ParcelEditCurrentState,
  type ParcelEditSession,
} from '../domain/parcelEditSession';
import { auditParcelGeometry } from '../domain/parcelGeometry';
import {
  buildParcelVertexSnapIndex,
  displayGridSnapCandidatesNear,
  findParcelSnap,
  mergeBoundedSnapCandidates,
  selectedSourceCellSnapCandidate,
  type ParcelSnapCandidate,
  type ParcelSnapKind,
} from '../domain/parcelSnapping';
import type { ProjectSpatialReference } from '../domain/spatialReference';
import type { TerrainDataset } from '../domain/terrain';
import { projectToGrid } from '../rendering/affineTransform';
import {
  createParcelGraphicalEditMapping,
  type ParcelGraphicalEditMapping,
} from '../rendering/parcelEditMapping';
import { selectBoundedParcelEditContext } from '../rendering/parcelEditContext';
import {
  clientPointToParcelProjectCoordinate,
  createParcelEditViewport,
  createTerrainSurfaceParcelEditViewport,
  parcelProjectPath,
  projectCoordinateToParcelViewport,
  type ParcelEditViewport,
} from '../rendering/parcelEditViewport';
import type { TerrainDisplayGrid } from '../rendering/terrainDisplay';

const Shell = styled.section`
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: #eef5f8;
  background: #11171b;
`;

const Header = styled.header`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 18px;
  border-bottom: 1px solid #47545d;
  background: #1b2328;

  h2 {
    margin: 0;
    font-size: 1.15rem;
  }

  p {
    margin: 5px 0 0;
    color: #b9c7cf;
    line-height: 1.35;
  }
`;

const Layout = styled.div`
  display: grid;
  grid-template-columns: minmax(430px, 1.8fr) minmax(310px, 1fr);
  min-width: 0;
  min-height: 0;
  overflow: hidden;

  @media (max-width: 900px) {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(330px, 55vh) minmax(0, 1fr);
  }
`;

const CanvasRegion = styled.div`
  position: relative;
  min-width: 0;
  min-height: 0;
  padding: 12px;
  overflow: hidden;
  background: #0c1114;
`;

const TerrainSurfaceLayer = styled.div`
  position: absolute;
  inset: 12px;
  z-index: 1;
  overflow: hidden;
  border: 1px solid #51616b;
  border-radius: 6px;
`;

const Surface = styled.svg<{ $integrated: boolean }>`
  position: relative;
  z-index: 2;
  display: block;
  width: 100%;
  height: 100%;
  min-height: 300px;
  border: 1px solid #51616b;
  border-radius: 6px;
  background: ${({ $integrated }) => ($integrated ? 'transparent' : '#10181c')};
  touch-action: none;

  &:focus-visible {
    outline: 3px solid #7fc7ff;
    outline-offset: 2px;
  }
`;

const NorthArrow = styled.div`
  position: absolute;
  top: 24px;
  right: 26px;
  display: grid;
  justify-items: center;
  padding: 5px 8px;
  border-radius: 4px;
  color: #f4f8fa;
  background: rgb(10 16 19 / 82%);
  font-weight: 700;
  pointer-events: none;

  span:last-child {
    font-size: 1.25rem;
    line-height: 0.9;
  }
`;

const Sidebar = styled.aside`
  min-width: 0;
  min-height: 0;
  padding: 12px 14px 22px;
  overflow: auto;
  border-left: 1px solid #47545d;
  background: #171f24;

  @media (max-width: 900px) {
    border-top: 1px solid #47545d;
    border-left: 0;
  }
`;

const Section = styled.section`
  margin-bottom: 14px;
  padding: 12px;
  border: 1px solid #46545d;
  border-radius: 6px;
  background: #20292f;

  h3 {
    margin: 0 0 9px;
    font-size: 1rem;
  }

  p {
    margin: 6px 0;
    color: #c3d0d6;
    line-height: 1.4;
  }
`;

const Toolbar = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
`;

const Button = styled.button<{ $active?: boolean }>`
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid ${({ $active }) => ($active ? '#81c9ff' : '#65747d')};
  border-radius: 5px;
  color: #fff;
  background: ${({ $active }) => ($active ? '#17699e' : '#333e45')};
  font: inherit;

  &:disabled {
    color: #84929a;
    background: #252d32;
    cursor: not-allowed;
  }

  &:focus-visible {
    outline: 3px solid #9fd8ff;
    outline-offset: 2px;
  }
`;

const PrimaryButton = styled(Button)`
  border-color: #75c8ff;
  background: #1478b7;
`;

const FieldGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;

  label {
    display: grid;
    gap: 4px;
    color: #d6e1e6;
    font-size: 0.88rem;
  }

  input {
    width: 100%;
    min-width: 0;
    min-height: 36px;
    padding: 6px 8px;
    border: 1px solid #697881;
    border-radius: 4px;
    color: #fff;
    background: #11181c;
    font: inherit;
  }
`;

const VertexList = styled.ol`
  display: grid;
  gap: 7px;
  margin: 0;
  padding: 0;
  list-style: none;
`;

const VertexRow = styled.li<{ $selected: boolean }>`
  display: grid;
  grid-template-columns: auto minmax(76px, 1fr) minmax(76px, 1fr);
  gap: 6px;
  align-items: end;
  padding: 7px;
  border: 1px solid ${({ $selected }) => ($selected ? '#7fc7ff' : '#52616a')};
  border-radius: 5px;
  background: ${({ $selected }) => ($selected ? '#17384d' : '#182126')};

  label {
    display: grid;
    gap: 3px;
    font-size: 0.8rem;
  }

  input {
    width: 100%;
    min-width: 0;
    min-height: 34px;
    padding: 5px 6px;
    border: 1px solid #65747d;
    border-radius: 4px;
    color: #fff;
    background: #10171b;
  }
`;

const CheckList = styled.div`
  display: grid;
  gap: 8px;

  label {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    line-height: 1.35;
  }
`;

const AuditList = styled.ul`
  margin: 7px 0 0;
  padding-left: 20px;

  li {
    margin: 5px 0;
    line-height: 1.35;
  }
`;

const Notice = styled.div<{ $tone: 'info' | 'warning' | 'error' | 'success' }>`
  margin: 8px 0;
  padding: 9px 10px;
  border: 1px solid
    ${({ $tone }) =>
      $tone === 'error'
        ? '#ef7777'
        : $tone === 'warning'
          ? '#e1b75b'
          : $tone === 'success'
            ? '#74cb91'
            : '#65a9d6'};
  border-radius: 5px;
  color: #f4f8fa;
  background: ${({ $tone }) =>
    $tone === 'error'
      ? '#4a2428'
      : $tone === 'warning'
        ? '#493d23'
        : $tone === 'success'
          ? '#1f442d'
          : '#183a50'};
  line-height: 1.4;
`;

const Footer = styled.footer`
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px;
  align-items: center;
  padding: 11px 18px;
  border-top: 1px solid #47545d;
  background: #1b2328;
`;

const ScreenReaderOnly = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
`;

export type ParcelEditorTool = 'draw' | 'select' | 'insert' | 'move';

export interface ParcelEditorSelectedSourceCell {
  readonly column: number;
  readonly row: number;
}

export interface ParcelEditorCancelEvent {
  readonly editSessionId: string;
  readonly parcelId: string;
  readonly reason: 'user' | 'escape' | 'stale' | 'unavailable';
  readonly message: string;
}

/** Minimal coordinator contract; persistence is invoked only through `onSave`. */
export interface ParcelGraphicalEditorProps {
  readonly editSessionId: string;
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly projectContentRevision: number;
  readonly activeTerrain: TerrainDataset;
  readonly projectSpatialReference: ProjectSpatialReference;
  readonly parcel: Parcel | null;
  readonly newParcelDraftId?: string;
  readonly parcels: readonly Parcel[];
  readonly displayGrid?: Pick<
    TerrainDisplayGrid,
    'sourceColumnIndices' | 'sourceRowIndices'
  > | null;
  readonly selectedSourceCell?: ParcelEditorSelectedSourceCell | null;
  readonly viewMode: 'perspective-3d' | 'orthographic-2d';
  readonly northUp: boolean;
  /** The actual active TerrainViewer surface, supplied by the workspace coordinator. */
  readonly terrainSurface?: ReactNode;
  readonly onRequestOrthographicNorthUp: () => void;
  readonly onSave: (commit: ParcelEditCommit) => boolean | Promise<boolean>;
  readonly onCancel: (event: ParcelEditorCancelEvent) => void;
}

const SNAP_LABELS: Readonly<Record<ParcelSnapKind, string>> = Object.freeze({
  'parcel-vertex': 'Existing parcel vertices',
  'display-grid': 'Active display-grid intersections',
  'selected-source-cell': 'Explicitly selected full-resolution source cell',
});

export default function ParcelGraphicalEditor(props: ParcelGraphicalEditorProps) {
  const {
    editSessionId,
    projectId,
    projectSessionGeneration,
    projectContentRevision,
    activeTerrain,
    projectSpatialReference,
    parcel,
    newParcelDraftId,
    parcels,
    displayGrid = null,
    selectedSourceCell = null,
    viewMode,
    northUp,
    terrainSurface,
    onRequestOrthographicNorthUp,
    onSave,
    onCancel,
  } = props;
  const mapping = useMemo(
    () => createParcelGraphicalEditMapping(activeTerrain, projectSpatialReference),
    [activeTerrain, projectSpatialReference],
  );
  const [session, setSession] = useState<ParcelEditSession | null>(() =>
    mapping.status === 'available' ? createSession(props, mapping) : null,
  );
  const startedRef = useRef(session !== null);
  const cancelledRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const canvasRegionRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const moveStartRef = useRef<ProjectCoordinate | null>(null);
  const lastPointerUpdateRef = useRef(Number.NEGATIVE_INFINITY);
  const [tool, setTool] = useState<ParcelEditorTool>(parcel ? 'select' : 'draw');
  const [entryX, setEntryX] = useState('0');
  const [entryY, setEntryY] = useState('0');
  const [moveX, setMoveX] = useState('0');
  const [moveY, setMoveY] = useState('0');
  const [hoverSnap, setHoverSnap] = useState<ParcelSnapCandidate | null>(null);
  const [hoverPointer, setHoverPointer] = useState<ProjectCoordinate | null>(null);
  const [status, setStatus] = useState<string>('Parcel edit session ready.');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [surfaceSize, setSurfaceSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>(Object.freeze({ width: 800, height: 560 }));

  const editViewReady = viewMode === 'orthographic-2d' && northUp;
  const rejectLockedMutation = useCallback(
    (action: string): boolean => {
      if (editViewReady) return false;
      setStatus(
        `${action} was blocked. Enter orthographic 2D north-up view before changing the transient parcel draft.`,
      );
      return true;
    },
    [editViewReady],
  );
  const viewport = useMemo(() => {
    if (mapping.status !== 'available') return null;
    return terrainSurface
      ? createTerrainSurfaceParcelEditViewport(
          mapping,
          activeTerrain,
          surfaceSize.width,
          surfaceSize.height,
        )
      : createParcelEditViewport(mapping);
  }, [activeTerrain, mapping, surfaceSize.height, surfaceSize.width, terrainSurface]);

  useEffect(() => {
    if (!terrainSurface) return undefined;
    const region = canvasRegionRef.current;
    if (!region) return undefined;
    const updateSize = () => {
      const bounds = region.getBoundingClientRect();
      if (!(bounds.width > 24) || !(bounds.height > 24)) return;
      const width = bounds.width - 24;
      const height = bounds.height - 24;
      setSurfaceSize((current) =>
        current.width === width && current.height === height
          ? current
          : Object.freeze({ width, height }),
      );
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(updateSize);
    observer.observe(region);
    return () => observer.disconnect();
  }, [terrainSurface]);
  const currentState = useMemo<ParcelEditCurrentState | null>(
    () =>
      session && mapping.status === 'available'
        ? {
            projectId,
            projectSessionGeneration,
            projectContentRevision,
            mappingCompatibilityFingerprint: mapping.compatibilityFingerprint,
            parcel,
          }
        : null,
    [mapping, parcel, projectContentRevision, projectId, projectSessionGeneration, session],
  );
  const staleReason = session && currentState ? parcelEditStaleReason(session, currentState) : null;
  const audit = useMemo(
    () =>
      session
        ? auditParcelGeometry(session.geometry, {
            spatialReference: projectSpatialReference,
            ...(mapping.status === 'available'
              ? {
                  terrainExtent: {
                    transform: mapping.transform,
                    width: mapping.width,
                    height: mapping.height,
                  },
                }
              : {}),
          })
        : null,
    [mapping, projectSpatialReference, session],
  );
  const vertexSnapIndex = useMemo(
    () => buildParcelVertexSnapIndex(parcels, parcel?.id ?? null),
    [parcel?.id, parcels],
  );
  const context = useMemo(
    () => selectBoundedParcelEditContext(parcels, parcel?.id ?? null),
    [parcel?.id, parcels],
  );

  const emitCancel = useCallback(
    (reason: ParcelEditorCancelEvent['reason'], message: string) => {
      if (cancelledRef.current) return;
      cancelledRef.current = true;
      setSession((current) => {
        if (current) cancelParcelEditSession(current);
        return null;
      });
      onCancel({
        editSessionId,
        parcelId: parcel?.id ?? newParcelDraftId ?? 'unavailable-draft',
        reason,
        message,
      });
    },
    [editSessionId, newParcelDraftId, onCancel, parcel?.id],
  );

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!startedRef.current && mapping.status === 'available' && !cancelledRef.current) {
      const next = createSession(props, mapping);
      startedRef.current = true;
      setSession(next);
      setStatus('Parcel edit session ready.');
    }
  }, [mapping, props]);

  useEffect(() => {
    if (!session || cancelledRef.current) return;
    if (mapping.status === 'unavailable') {
      emitCancel('unavailable', mapping.reason);
      return;
    }
    if (
      projectId !== session.projectId ||
      projectSessionGeneration !== session.projectSessionGeneration ||
      mapping.compatibilityFingerprint !== session.mapping.compatibilityFingerprint ||
      (!session.isNewParcel && (!parcel || parcel.id !== session.parcelId))
    ) {
      emitCancel(
        'stale',
        'The parcel edit session was cancelled because the project, parcel, or compatible terrain mapping changed.',
      );
    }
  }, [emitCancel, mapping, parcel, projectId, projectSessionGeneration, session]);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!session) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        emitCancel('escape', 'Parcel editing was cancelled with Escape.');
        return;
      }
      if (isEditableKeyboardTarget(event.target)) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (rejectLockedMutation('Undo')) return;
        setSession((current) => (current ? undoParcelEdit(current) : current));
        setStatus('Undid the last parcel geometry action.');
      } else if (event.key.toLowerCase() === 'y') {
        event.preventDefault();
        if (rejectLockedMutation('Redo')) return;
        setSession((current) => (current ? redoParcelEdit(current) : current));
        setStatus('Redid the last parcel geometry action.');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [emitCancel, rejectLockedMutation, session]);

  const calculatePointerCoordinate = useCallback(
    (event: Pick<ReactPointerEvent<SVGSVGElement>, 'clientX' | 'clientY'>) => {
      if (!viewport || !svgRef.current) return null;
      return clientPointToParcelProjectCoordinate(
        viewport,
        { x: event.clientX, y: event.clientY },
        svgRef.current.getBoundingClientRect(),
      );
    },
    [viewport],
  );

  const snapForCoordinate = useCallback(
    (coordinate: ProjectCoordinate, current: ParcelEditSession): ParcelSnapCandidate | null => {
      if (mapping.status !== 'available' || !viewport) return null;
      const groups: ParcelSnapCandidate[][] = [];
      if (current.snapping.enabledKinds.includes('selected-source-cell') && selectedSourceCell) {
        if (
          selectedSourceCell.column >= 0 &&
          selectedSourceCell.row >= 0 &&
          selectedSourceCell.column < mapping.width &&
          selectedSourceCell.row < mapping.height
        ) {
          groups.push([
            selectedSourceCellSnapCandidate(
              mapping.transform,
              selectedSourceCell.column,
              selectedSourceCell.row,
            ),
          ]);
        }
      }
      if (current.snapping.enabledKinds.includes('parcel-vertex')) {
        groups.push([...vertexSnapIndex.candidates]);
      }
      if (current.snapping.enabledKinds.includes('display-grid') && displayGrid) {
        const grid = projectToGrid(mapping.transform, coordinate[0], coordinate[1]);
        if (grid.status === 'available') {
          groups.push([
            ...displayGridSnapCandidatesNear(displayGrid, mapping.transform, grid.value),
          ]);
        }
      }
      const merged = mergeBoundedSnapCandidates(groups);
      const pointer = projectCoordinateToParcelViewport(viewport, coordinate);
      return (
        findParcelSnap(merged.candidates, {
          pointer,
          tolerancePixels: current.snapping.tolerancePixels,
          enabledKinds: current.snapping.enabledKinds,
          projectToScreen: (candidate) => projectCoordinateToParcelViewport(viewport, candidate),
        })?.candidate ?? null
      );
    },
    [displayGrid, mapping, selectedSourceCell, vertexSnapIndex.candidates, viewport],
  );

  const handleSurfacePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const minimumInterval = 1_000 / MAX_PARCEL_EDIT_POINTER_UPDATES_PER_SECOND;
    if (event.timeStamp - lastPointerUpdateRef.current < minimumInterval) return;
    lastPointerUpdateRef.current = event.timeStamp;
    const coordinate = calculatePointerCoordinate(event);
    if (!coordinate || !session || !editViewReady) return;
    setHoverPointer(coordinate);
    const snap = snapForCoordinate(coordinate, session);
    setHoverSnap(snap);
    if (session.interaction?.kind === 'vertex-drag') {
      setSession((current) =>
        current ? previewParcelVertexDrag(current, snap?.projectCoordinate ?? coordinate) : current,
      );
      return;
    }
    if (session.interaction?.kind === 'polygon-move' && moveStartRef.current) {
      setSession((current) =>
        current
          ? previewParcelPolygonMove(
              current,
              coordinate[0] - moveStartRef.current![0],
              coordinate[1] - moveStartRef.current![1],
            )
          : current,
      );
    }
  };

  const finishPointerInteraction = () => {
    if (rejectLockedMutation('Pointer editing')) return;
    setSession((current) => (current ? finishParcelPointerInteraction(current) : current));
    moveStartRef.current = null;
    setHoverSnap(null);
    setStatus('Pointer edit committed to transient history. Save is still required.');
  };

  const cancelPointerInteraction = () => {
    if (rejectLockedMutation('Pointer editing')) return;
    setSession((current) => (current ? cancelParcelPointerInteraction(current) : current));
    moveStartRef.current = null;
    setHoverSnap(null);
    setStatus('Pointer edit cancelled.');
  };

  const handleSurfaceClick = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.target !== event.currentTarget || tool !== 'draw' || !editViewReady || !session)
      return;
    const coordinate = calculatePointerCoordinate(event);
    if (!coordinate) return;
    const snap = snapForCoordinate(coordinate, session);
    setSession(appendParcelEditVertex(session, snap?.projectCoordinate ?? coordinate));
    setStatus(`Added vertex ${session.geometry.vertices.length + 1}.`);
  };

  const handleVertexPointerDown = (
    event: ReactPointerEvent<SVGCircleElement>,
    vertexIndex: number,
  ) => {
    event.stopPropagation();
    if (!session || !editViewReady || tool !== 'select') return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    lastPointerUpdateRef.current = Number.NEGATIVE_INFINITY;
    setSession(beginParcelVertexDrag(session, vertexIndex));
    setStatus(`Dragging vertex ${vertexIndex + 1}; release to create one undo step.`);
  };

  const handlePolygonPointerDown = (event: ReactPointerEvent<SVGPathElement>) => {
    event.stopPropagation();
    if (!session || !editViewReady || tool !== 'move') return;
    const coordinate = calculatePointerCoordinate(
      event as unknown as ReactPointerEvent<SVGSVGElement>,
    );
    if (!coordinate) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    lastPointerUpdateRef.current = Number.NEGATIVE_INFINITY;
    moveStartRef.current = coordinate;
    setSession(beginParcelPolygonMove(session));
    setStatus('Moving the entire parcel; release to create one undo step.');
  };

  const handleSegmentInsert = (event: ReactPointerEvent<SVGLineElement>, segmentIndex: number) => {
    event.stopPropagation();
    if (!session || !editViewReady || tool !== 'insert') return;
    const raw = calculatePointerCoordinate(event as unknown as ReactPointerEvent<SVGSVGElement>);
    if (!raw) return;
    const start = session.geometry.vertices[segmentIndex];
    const end = session.geometry.vertices[(segmentIndex + 1) % session.geometry.vertices.length];
    const onSegment = closestPointOnSegment(raw, start, end);
    const snap = snapForCoordinate(onSegment, session);
    setSession(insertParcelEditVertex(session, segmentIndex, snap?.projectCoordinate ?? onSegment));
    setTool('select');
    setStatus(`Inserted a vertex on segment ${segmentIndex + 1}.`);
  };

  const addNumericVertex = () => {
    if (!session || rejectLockedMutation('Numeric vertex insertion')) return;
    try {
      const coordinate = numericCoordinate(entryX, entryY, 'New vertex');
      setSession(appendParcelEditVertex(session, coordinate));
      setSaveError(null);
      setStatus(`Added vertex ${session.geometry.vertices.length + 1} from numeric coordinates.`);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'The numeric vertex is invalid.');
    }
  };

  const applyNumericMove = () => {
    if (!session || rejectLockedMutation('Numeric polygon movement')) return;
    try {
      const [deltaX, deltaY] = numericCoordinate(moveX, moveY, 'Polygon movement');
      setSession(moveEntireParcelGeometry(session, deltaX, deltaY));
      setSaveError(null);
      setStatus('Moved the entire transient parcel geometry.');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'The polygon movement is invalid.');
    }
  };

  const save = async () => {
    if (!session || !currentState || rejectLockedMutation('Saving parcel geometry')) return;
    setSaveError(null);
    try {
      const commit = prepareParcelEditCommit(session, currentState, {
        spatialReference: projectSpatialReference,
        ...(mapping.status === 'available'
          ? {
              terrainExtent: {
                transform: mapping.transform,
                width: mapping.width,
                height: mapping.height,
              },
            }
          : {}),
      });
      setSaving(true);
      const accepted = await onSave(commit);
      if (!accepted) {
        throw new Error(
          'The project rejected the parcel changes. The transient draft remains open and unchanged.',
        );
      }
      setSession(null);
      setStatus('Parcel changes were handed to the project command.');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Parcel changes could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  if (mapping.status === 'unavailable') {
    return (
      <Shell aria-labelledby="parcel-editor-heading">
        <Header>
          <div>
            <h2 id="parcel-editor-heading" ref={headingRef} tabIndex={-1}>
              Graphical parcel editor unavailable
            </h2>
            <p>Coordinate-text editing remains available and the parcel is preserved.</p>
          </div>
        </Header>
        <Notice $tone="warning" role="status">
          {mapping.reason}
        </Notice>
        <Footer>
          <Button type="button" onClick={() => emitCancel('unavailable', mapping.reason)}>
            Close graphical editor
          </Button>
        </Footer>
      </Shell>
    );
  }

  if (!session || !viewport || !audit) {
    return (
      <Shell aria-label="Parcel graphical editor closed">
        <Notice $tone="info" role="status">
          Parcel edit session closed.
        </Notice>
      </Shell>
    );
  }

  const terrainPath = parcelProjectPath(viewport, viewport.terrainFootprint, true);
  const editPath = parcelProjectPath(viewport, session.geometry.vertices, session.geometry.closed);
  const segmentCount = session.geometry.closed
    ? session.geometry.vertices.length
    : Math.max(0, session.geometry.vertices.length - 1);
  const selectedIndex = session.selectedVertexIndex;
  const selectedCoordinate =
    selectedIndex === null ? null : (session.geometry.vertices[selectedIndex] ?? null);
  const canSave = editViewReady && audit.isDomainValid && !staleReason && !saving;

  return (
    <Shell aria-labelledby="parcel-editor-heading">
      <Header>
        <div>
          <h2 id="parcel-editor-heading" ref={headingRef} tabIndex={-1}>
            Graphical parcel editor — orthographic 2D north up
          </h2>
          <p>
            Active terrain: {activeTerrain.name} ({activeTerrain.provenance.classification}). Draft
            geometry is transient until Save parcel changes.
          </p>
        </div>
        <div aria-label="Edit mode">
          Mode: <strong>{session.mode}</strong>
        </div>
      </Header>

      {!editViewReady ? (
        <Notice $tone="warning" role="status">
          Graphical editing requires a real orthographic 2D, north-up view. Entering this mode does
          not persist a viewer preference unless you choose to retain it elsewhere.{' '}
          <Button type="button" onClick={onRequestOrthographicNorthUp}>
            Enter orthographic 2D north up
          </Button>
        </Notice>
      ) : null}
      {staleReason ? (
        <Notice $tone="error" role="alert">
          {staleReason} Save is disabled so newer project state cannot be overwritten.
        </Notice>
      ) : null}

      <Layout>
        <CanvasRegion ref={canvasRegionRef}>
          {terrainSurface ? (
            <TerrainSurfaceLayer aria-label="Rendered terrain beneath parcel edit overlay">
              {terrainSurface}
            </TerrainSurfaceLayer>
          ) : null}
          <Surface
            ref={svgRef}
            $integrated={Boolean(terrainSurface)}
            viewBox={`0 0 ${viewport.width} ${viewport.height}`}
            role="application"
            aria-label="North-up parcel drawing surface"
            aria-describedby="parcel-editor-instructions parcel-editor-live"
            aria-disabled={!editViewReady}
            data-pointer-project-x={hoverPointer?.[0] ?? ''}
            data-pointer-project-y={hoverPointer?.[1] ?? ''}
            data-snap-tolerance-pixels={session.snapping.tolerancePixels}
            tabIndex={0}
            onPointerMove={handleSurfacePointerMove}
            onPointerUp={finishPointerInteraction}
            onPointerCancel={cancelPointerInteraction}
            onClick={handleSurfaceClick}
            onKeyDown={(event) =>
              handleSurfaceKeyDown(event, session, editViewReady, setSession, setStatus)
            }
          >
            <path
              d={terrainPath}
              fill={terrainSurface ? 'transparent' : '#203b32'}
              stroke="#76a88f"
              strokeWidth="2"
              aria-label="Active terrain footprint"
              pointerEvents="none"
            />
            {context.parcels.map((entry) => (
              <path
                key={entry.id}
                d={parcelProjectPath(viewport, entry.polygon.slice(0, -1), true)}
                fill="rgb(109 148 171 / 12%)"
                stroke="#617f91"
                strokeWidth="1.5"
                pointerEvents="none"
                aria-label={`Existing parcel ${entry.name}`}
              />
            ))}
            {editPath ? (
              <path
                d={editPath}
                fill={session.geometry.closed ? 'rgb(66 153 214 / 22%)' : 'none'}
                stroke={audit.isDomainValid ? '#7dccff' : '#ff8d8d'}
                strokeWidth="3"
                pointerEvents={editViewReady ? 'auto' : 'none'}
                onPointerDown={handlePolygonPointerDown}
                aria-label="Transient parcel geometry"
              />
            ) : null}
            {Array.from({ length: segmentCount }, (_, segmentIndex) => {
              const start = projectCoordinateToParcelViewport(
                viewport,
                session.geometry.vertices[segmentIndex],
              );
              const end = projectCoordinateToParcelViewport(
                viewport,
                session.geometry.vertices[(segmentIndex + 1) % session.geometry.vertices.length],
              );
              return (
                <line
                  key={`segment-${segmentIndex}`}
                  x1={start.x}
                  y1={start.y}
                  x2={end.x}
                  y2={end.y}
                  stroke="transparent"
                  strokeWidth="16"
                  pointerEvents={editViewReady && tool === 'insert' ? 'stroke' : 'none'}
                  onPointerDown={(event) => handleSegmentInsert(event, segmentIndex)}
                  aria-label={`Insert vertex on segment ${segmentIndex + 1}`}
                />
              );
            })}
            {session.geometry.vertices.map((coordinate, index) => {
              const point = projectCoordinateToParcelViewport(viewport, coordinate);
              return (
                <circle
                  key={`vertex-${index}`}
                  cx={point.x}
                  cy={point.y}
                  r={selectedIndex === index ? 7 : 5}
                  fill={selectedIndex === index ? '#fff3a1' : '#f3fbff'}
                  stroke={selectedIndex === index ? '#9f7400' : '#126b9e'}
                  strokeWidth="2"
                  tabIndex={editViewReady ? 0 : -1}
                  role="button"
                  aria-label={`Parcel vertex ${index + 1}`}
                  aria-disabled={!editViewReady}
                  pointerEvents={editViewReady ? 'auto' : 'none'}
                  onFocus={() => {
                    if (rejectLockedMutation('Vertex selection')) return;
                    setSession(selectParcelEditVertex(session, index));
                  }}
                  onPointerDown={(event) => handleVertexPointerDown(event, index)}
                />
              );
            })}
            {selectedSourceCell ? (
              <SourceCellMarker
                mapping={mapping}
                viewport={viewport}
                selectedSourceCell={selectedSourceCell}
              />
            ) : null}
            {hoverSnap ? <SnapMarker candidate={hoverSnap} viewport={viewport} /> : null}
          </Surface>
          {terrainSurface ? (
            <ScreenReaderOnly role="status">
              The transient parcel overlay is aligned to the active rendered terrain surface. The
              orthographic edit view is session-local and does not change saved viewer settings.
            </ScreenReaderOnly>
          ) : null}
          <NorthArrow aria-hidden="true">
            <span>N</span>
            <span>↑</span>
          </NorthArrow>
          <ScreenReaderOnly id="parcel-editor-instructions">
            Use Draw to add vertices, Select to drag vertices, Insert to click a segment, or Move to
            drag the entire polygon. The coordinate list provides a complete keyboard alternative.
          </ScreenReaderOnly>
        </CanvasRegion>

        <Sidebar aria-label="Parcel editor controls">
          <Section aria-labelledby="parcel-tool-heading">
            <h3 id="parcel-tool-heading">Tools</h3>
            <Toolbar role="toolbar" aria-label="Parcel geometry tools">
              {(['draw', 'select', 'insert', 'move'] as const).map((entry) => (
                <Button
                  key={entry}
                  type="button"
                  $active={tool === entry}
                  aria-pressed={tool === entry}
                  disabled={!editViewReady}
                  onClick={() => {
                    if (rejectLockedMutation('Tool selection')) return;
                    setTool(entry);
                    setStatus(`${capitalize(entry)} tool selected.`);
                  }}
                >
                  {capitalize(entry)}
                </Button>
              ))}
            </Toolbar>
            <Toolbar>
              <Button
                type="button"
                disabled={
                  !editViewReady ||
                  session.geometry.closed ||
                  session.geometry.vertices.length === 0
                }
                onClick={() => {
                  if (rejectLockedMutation('Polygon closure')) return;
                  setSession(closeParcelEditGeometry(session));
                  setTool('select');
                  setStatus('Parcel closure requested. Review geometry audit before saving.');
                }}
              >
                Close polygon
              </Button>
              <Button
                type="button"
                disabled={
                  !editViewReady ||
                  session.history.past.length === 0 ||
                  Boolean(session.interaction)
                }
                onClick={() => {
                  if (rejectLockedMutation('Undo')) return;
                  setSession(undoParcelEdit(session));
                  setStatus('Undid the last parcel geometry action.');
                }}
              >
                Undo
              </Button>
              <Button
                type="button"
                disabled={
                  !editViewReady ||
                  session.history.future.length === 0 ||
                  Boolean(session.interaction)
                }
                onClick={() => {
                  if (rejectLockedMutation('Redo')) return;
                  setSession(redoParcelEdit(session));
                  setStatus('Redid the last parcel geometry action.');
                }}
              >
                Redo
              </Button>
              <Button
                type="button"
                disabled={!editViewReady || Boolean(session.interaction)}
                onClick={() => {
                  if (rejectLockedMutation('Restore original')) return;
                  setSession(restoreOriginalParcelGeometry(session));
                  setStatus('Restored the geometry present when this edit session began.');
                }}
              >
                Restore original
              </Button>
            </Toolbar>
          </Section>

          <Section aria-labelledby="numeric-add-heading">
            <h3 id="numeric-add-heading">Keyboard coordinate entry</h3>
            <FieldGrid>
              <label>
                New vertex x
                <input
                  aria-label="New vertex x"
                  inputMode="decimal"
                  value={entryX}
                  disabled={!editViewReady || session.geometry.closed}
                  onChange={(event) => {
                    if (rejectLockedMutation('Numeric vertex entry')) return;
                    setEntryX(event.target.value);
                  }}
                />
              </label>
              <label>
                New vertex y
                <input
                  aria-label="New vertex y"
                  inputMode="decimal"
                  value={entryY}
                  disabled={!editViewReady || session.geometry.closed}
                  onChange={(event) => {
                    if (rejectLockedMutation('Numeric vertex entry')) return;
                    setEntryY(event.target.value);
                  }}
                />
              </label>
            </FieldGrid>
            <Button
              type="button"
              disabled={!editViewReady || session.geometry.closed}
              onClick={addNumericVertex}
            >
              Add numeric vertex
            </Button>
          </Section>

          <Section aria-labelledby="vertex-list-heading">
            <h3 id="vertex-list-heading">Vertices ({session.geometry.vertices.length})</h3>
            <Toolbar>
              <Button
                type="button"
                disabled={selectedIndex === null || session.geometry.vertices.length === 0}
                onClick={() =>
                  setSession(
                    selectParcelEditVertex(
                      session,
                      selectedIndex === null
                        ? 0
                        : (selectedIndex - 1 + session.geometry.vertices.length) %
                            session.geometry.vertices.length,
                    ),
                  )
                }
              >
                Previous vertex
              </Button>
              <Button
                type="button"
                disabled={selectedIndex === null || session.geometry.vertices.length === 0}
                onClick={() =>
                  setSession(
                    selectParcelEditVertex(
                      session,
                      selectedIndex === null
                        ? 0
                        : (selectedIndex + 1) % session.geometry.vertices.length,
                    ),
                  )
                }
              >
                Next vertex
              </Button>
              <Button
                type="button"
                disabled={!editViewReady || selectedIndex === null || segmentCount === 0}
                onClick={() => {
                  if (selectedIndex === null || rejectLockedMutation('Vertex insertion')) return;
                  const end =
                    session.geometry.vertices[
                      (selectedIndex + 1) % session.geometry.vertices.length
                    ];
                  const start = session.geometry.vertices[selectedIndex];
                  setSession(
                    insertParcelEditVertex(session, selectedIndex, [
                      (start[0] + end[0]) / 2,
                      (start[1] + end[1]) / 2,
                    ]),
                  );
                  setStatus(`Inserted a midpoint after vertex ${selectedIndex + 1}.`);
                }}
              >
                Insert after selected
              </Button>
              <Button
                type="button"
                disabled={!editViewReady || selectedIndex === null}
                onClick={() => {
                  if (selectedIndex === null || rejectLockedMutation('Vertex deletion')) return;
                  setSession(deleteParcelEditVertex(session, selectedIndex));
                  setStatus(`Deleted vertex ${selectedIndex + 1}.`);
                }}
              >
                Delete selected
              </Button>
            </Toolbar>
            <VertexList>
              {session.geometry.vertices.map(([x, y], index) => (
                <VertexRow key={index} $selected={selectedIndex === index}>
                  <Button
                    type="button"
                    aria-pressed={selectedIndex === index}
                    onClick={() => setSession(selectParcelEditVertex(session, index))}
                  >
                    {index + 1}
                  </Button>
                  <label>
                    X
                    <input
                      aria-label={`Vertex ${index + 1} x`}
                      inputMode="decimal"
                      value={x}
                      disabled={!editViewReady}
                      onChange={(event) => {
                        if (rejectLockedMutation('Numeric vertex editing')) return;
                        if (!event.target.value.trim()) return;
                        const value = Number(event.target.value);
                        if (Number.isFinite(value)) {
                          setSession(updateParcelEditVertex(session, index, [value, y]));
                        }
                      }}
                    />
                  </label>
                  <label>
                    Y
                    <input
                      aria-label={`Vertex ${index + 1} y`}
                      inputMode="decimal"
                      value={y}
                      disabled={!editViewReady}
                      onChange={(event) => {
                        if (rejectLockedMutation('Numeric vertex editing')) return;
                        if (!event.target.value.trim()) return;
                        const value = Number(event.target.value);
                        if (Number.isFinite(value)) {
                          setSession(updateParcelEditVertex(session, index, [x, value]));
                        }
                      }}
                    />
                  </label>
                </VertexRow>
              ))}
            </VertexList>
          </Section>

          <Section aria-labelledby="move-heading">
            <h3 id="move-heading">Move entire polygon numerically</h3>
            <FieldGrid>
              <label>
                Delta x
                <input
                  aria-label="Polygon delta x"
                  inputMode="decimal"
                  value={moveX}
                  disabled={!editViewReady}
                  onChange={(event) => {
                    if (rejectLockedMutation('Numeric polygon movement')) return;
                    setMoveX(event.target.value);
                  }}
                />
              </label>
              <label>
                Delta y
                <input
                  aria-label="Polygon delta y"
                  inputMode="decimal"
                  value={moveY}
                  disabled={!editViewReady}
                  onChange={(event) => {
                    if (rejectLockedMutation('Numeric polygon movement')) return;
                    setMoveY(event.target.value);
                  }}
                />
              </label>
            </FieldGrid>
            <Button
              type="button"
              disabled={!editViewReady || session.geometry.vertices.length === 0}
              onClick={applyNumericMove}
            >
              Apply polygon movement
            </Button>
          </Section>

          <Section aria-labelledby="snap-heading">
            <h3 id="snap-heading">Opt-in snapping</h3>
            <p>
              Snapping uses a visible screen-space tolerance and is an editing aid, not a survey or
              legal-boundary claim.
            </p>
            <CheckList>
              {(Object.keys(SNAP_LABELS) as ParcelSnapKind[]).map((kind) => {
                const unavailable =
                  (kind === 'display-grid' && !displayGrid) ||
                  (kind === 'selected-source-cell' && !selectedSourceCell);
                return (
                  <label
                    key={kind}
                    title={unavailable ? 'This snap source is not currently available.' : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={session.snapping.enabledKinds.includes(kind)}
                      disabled={!editViewReady || unavailable}
                      onChange={(event) => {
                        if (rejectLockedMutation('Snapping configuration')) return;
                        const kinds = event.target.checked
                          ? [...session.snapping.enabledKinds, kind]
                          : session.snapping.enabledKinds.filter((entry) => entry !== kind);
                        setSession(configureParcelSnapping(session, kinds));
                        setHoverSnap(null);
                        setStatus(
                          `${SNAP_LABELS[kind]} snapping ${event.target.checked ? 'enabled' : 'disabled'}.`,
                        );
                      }}
                    />
                    {SNAP_LABELS[kind]}
                  </label>
                );
              })}
            </CheckList>
            <label>
              Screen-space tolerance: {session.snapping.tolerancePixels} pixels
              <input
                aria-label="Snap tolerance pixels"
                type="range"
                min="0"
                max="48"
                step="1"
                value={session.snapping.tolerancePixels}
                disabled={!editViewReady}
                onChange={(event) => {
                  if (rejectLockedMutation('Snapping tolerance')) return;
                  setSession(
                    configureParcelSnapping(
                      session,
                      session.snapping.enabledKinds,
                      Number(event.target.value),
                    ),
                  );
                }}
              />
            </label>
            <p aria-live="polite">
              {hoverSnap
                ? `Snap candidate: ${SNAP_LABELS[hoverSnap.kind]} at ${formatCoordinate(hoverSnap.projectCoordinate)}.`
                : 'No snap candidate highlighted.'}
            </p>
            {vertexSnapIndex.truncated ? (
              <Notice $tone="warning">
                Existing parcel snap candidates reached the bounded index limit; selected parcel
                vertices were prioritized.
              </Notice>
            ) : null}
            {context.truncated ? (
              <Notice $tone="warning">
                Context parcel outlines reached the bounded editor overlay budget. The active parcel
                remains available and existing project geometry is unchanged.
              </Notice>
            ) : null}
          </Section>

          <Section aria-labelledby="audit-heading">
            <h3 id="audit-heading">Geometry audit</h3>
            <p aria-live="polite">
              Domain status: <strong>{audit.isDomainValid ? 'valid' : 'invalid'}</strong>. Geometry
              issues: {audit.issues.length}. Geometry fingerprint:{' '}
              <code>{audit.geometryFingerprint}</code>
            </p>
            <p>
              Perimeter: {formatLength(audit.perimeter)}. Area: {formatArea(audit.area)}.
            </p>
            <p>
              Segment lengths:{' '}
              {audit.segmentMeasurements.length === 0
                ? 'Unavailable until segments exist.'
                : audit.segmentMeasurements
                    .map((entry) => `${entry.segmentIndex + 1}: ${formatLength(entry.length)}`)
                    .join(' · ')}
            </p>
            {audit.issues.length === 0 ? (
              <Notice $tone="success">No geometry defects detected.</Notice>
            ) : (
              <AuditList aria-label="Parcel geometry issues">
                {audit.issues.map((issue, index) => (
                  <li key={`${issue.code}-${index}`}>
                    <strong>{issue.severity}:</strong> {issue.message}
                  </li>
                ))}
              </AuditList>
            )}
            {audit.mappingWarnings.map((warning) => (
              <Notice key={warning} $tone="warning">
                {warning}
              </Notice>
            ))}
            {audit.measurementUnavailableReasons.map((reason) => (
              <Notice key={reason} $tone="info">
                {reason}
              </Notice>
            ))}
          </Section>
        </Sidebar>
      </Layout>

      <Footer>
        <div>
          <span id="parcel-editor-live" role="status" aria-live="polite">
            {saveError ?? status}
          </span>
          {selectedCoordinate ? (
            <span> Selected vertex: {formatCoordinate(selectedCoordinate)}.</span>
          ) : null}
        </div>
        <Toolbar>
          <PrimaryButton
            type="button"
            disabled={!canSave}
            title={
              staleReason ??
              (!editViewReady
                ? 'Enter orthographic 2D north-up view before saving.'
                : !audit.isDomainValid
                  ? (audit.domainValidationMessage ?? 'Correct geometry errors before saving.')
                  : undefined)
            }
            onClick={() => void save()}
          >
            {saving ? 'Saving parcel changes…' : 'Save parcel changes'}
          </PrimaryButton>
          <Button
            type="button"
            onClick={() =>
              emitCancel('user', 'Parcel editing was cancelled without project mutation.')
            }
          >
            Cancel
          </Button>
        </Toolbar>
      </Footer>
    </Shell>
  );
}

function createSession(
  props: ParcelGraphicalEditorProps,
  mapping: Extract<ParcelGraphicalEditMapping, { status: 'available' }>,
): ParcelEditSession {
  return startParcelEditSession({
    editSessionId: props.editSessionId,
    projectId: props.projectId,
    projectSessionGeneration: props.projectSessionGeneration,
    startingProjectContentRevision: props.projectContentRevision,
    mapping: {
      startedTerrainLayerId: props.activeTerrain.id,
      compatibilityFingerprint: mapping.compatibilityFingerprint,
    },
    ...(props.parcel
      ? { parcel: props.parcel }
      : { newParcelDraftId: requireDraftId(props.newParcelDraftId) }),
  });
}

function requireDraftId(value: string | undefined): string {
  if (!value) throw new Error('New graphical parcel editing requires a stable draft ID.');
  return value;
}

function SourceCellMarker({
  mapping,
  viewport,
  selectedSourceCell,
}: {
  readonly mapping: Extract<ParcelGraphicalEditMapping, { status: 'available' }>;
  readonly viewport: ParcelEditViewport;
  readonly selectedSourceCell: ParcelEditorSelectedSourceCell;
}) {
  if (
    selectedSourceCell.column < 0 ||
    selectedSourceCell.row < 0 ||
    selectedSourceCell.column >= mapping.width ||
    selectedSourceCell.row >= mapping.height
  ) {
    return null;
  }
  const candidate = selectedSourceCellSnapCandidate(
    mapping.transform,
    selectedSourceCell.column,
    selectedSourceCell.row,
  );
  const point = projectCoordinateToParcelViewport(viewport, candidate.projectCoordinate);
  return (
    <g pointerEvents="none" aria-label="Selected full-resolution source cell">
      <line x1={point.x - 8} y1={point.y} x2={point.x + 8} y2={point.y} stroke="#ffb347" />
      <line x1={point.x} y1={point.y - 8} x2={point.x} y2={point.y + 8} stroke="#ffb347" />
    </g>
  );
}

function SnapMarker({
  candidate,
  viewport,
}: {
  readonly candidate: ParcelSnapCandidate;
  readonly viewport: ParcelEditViewport;
}) {
  const point = projectCoordinateToParcelViewport(viewport, candidate.projectCoordinate);
  return (
    <circle
      cx={point.x}
      cy={point.y}
      r="10"
      fill="none"
      stroke="#ffb347"
      strokeWidth="3"
      pointerEvents="none"
      aria-label={`Visible ${candidate.kind} snap candidate`}
      data-snap-kind={candidate.kind}
      data-project-x={candidate.projectCoordinate[0]}
      data-project-y={candidate.projectCoordinate[1]}
      data-candidate-id={candidate.id}
    />
  );
}

function handleSurfaceKeyDown(
  event: ReactKeyboardEvent<SVGSVGElement>,
  session: ParcelEditSession,
  editViewReady: boolean,
  setSession: (session: ParcelEditSession) => void,
  setStatus: (status: string) => void,
): void {
  if (!editViewReady) {
    if (
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowRight' ||
      event.key === 'ArrowDown'
    ) {
      event.preventDefault();
      setStatus(
        'Keyboard geometry interaction was blocked. Enter orthographic 2D north-up view before editing.',
      );
    }
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (session.geometry.vertices.length === 0) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    event.preventDefault();
    const selected = session.selectedVertexIndex ?? 0;
    setSession(
      selectParcelEditVertex(
        session,
        (selected - 1 + session.geometry.vertices.length) % session.geometry.vertices.length,
      ),
    );
    setStatus('Selected previous parcel vertex.');
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    event.preventDefault();
    const selected = session.selectedVertexIndex ?? 0;
    setSession(selectParcelEditVertex(session, (selected + 1) % session.geometry.vertices.length));
    setStatus('Selected next parcel vertex.');
  }
}

function closestPointOnSegment(
  point: ProjectCoordinate,
  start: ProjectCoordinate,
  end: ProjectCoordinate,
): ProjectCoordinate {
  const deltaX = end[0] - start[0];
  const deltaY = end[1] - start[1];
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  if (lengthSquared === 0) return Object.freeze([start[0], start[1]]);
  const projection =
    ((point[0] - start[0]) * deltaX + (point[1] - start[1]) * deltaY) / lengthSquared;
  const bounded = Math.max(0, Math.min(1, projection));
  return Object.freeze([start[0] + bounded * deltaX, start[1] + bounded * deltaY]);
}

function numericCoordinate(x: string, y: string, label: string): ProjectCoordinate {
  if (!x.trim() || !y.trim()) {
    throw new Error(`${label} requires both x and y values.`);
  }
  const parsedX = Number(x);
  const parsedY = Number(y);
  if (!Number.isFinite(parsedX) || !Number.isFinite(parsedY)) {
    throw new Error(`${label} requires finite x and y values.`);
  }
  return Object.freeze([parsedX, parsedY]);
}

function formatCoordinate([x, y]: ProjectCoordinate): string {
  return `${formatNumber(x)}, ${formatNumber(y)}`;
}

function formatLength(value: ReturnType<typeof auditParcelGeometry>['perimeter']): string {
  return value.status === 'available'
    ? `${formatNumber(value.value)} ${value.unitLabel} (projected planar)`
    : `Unavailable — ${value.reason}`;
}

function formatArea(value: ReturnType<typeof auditParcelGeometry>['area']): string {
  return value.status === 'available'
    ? `${formatNumber(value.squareUnits)} ${value.squareUnitLabel}; ${value.acres.toFixed(3)} acres (projected planar)`
    : `Unavailable — ${value.reason}`;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(3);
}

function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.matches('input, textarea, select') ||
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}
