import { copyAndFreezeJson } from './immutable';
import type { Parcel, ProjectCoordinate } from './parcel';
import {
  auditParcelGeometry,
  createParcelEditGeometry,
  fingerprintParcelGeometry,
  fingerprintParcelRing,
  MAX_PARCEL_EDIT_VERTICES,
  parcelEditGeometryFromRing,
  parcelEditGeometryToRing,
  type ParcelEditGeometry,
  type ParcelGeometryAuditOptions,
} from './parcelGeometry';
import {
  DEFAULT_PARCEL_SNAP_TOLERANCE_PIXELS,
  MAX_PARCEL_SNAP_TOLERANCE_PIXELS,
  type ParcelSnapCandidate,
  type ParcelSnapKind,
} from './parcelSnapping';
import { assertIdentifier } from './records';

export const MAX_PARCEL_EDIT_HISTORY_ENTRIES = 64;
export const MAX_PARCEL_EDIT_HISTORY_COORDINATES = 16_000;
export const MAX_PARCEL_EDIT_POINTER_UPDATES_PER_SECOND = 60;
export const MAX_PARCEL_EDIT_TEMPORARY_OVERLAY_VERTICES = (MAX_PARCEL_EDIT_VERTICES + 1) * 2;
export const MAX_PARCEL_EDIT_CONTEXT_VERTICES = 4_096;
export const MAX_PARCEL_EDIT_SESSION_COORDINATES =
  MAX_PARCEL_EDIT_HISTORY_COORDINATES + MAX_PARCEL_EDIT_VERTICES * 3;

export type ParcelEditMode =
  | 'drawing'
  | 'vertex-select'
  | 'vertex-drag'
  | 'vertex-insert'
  | 'polygon-move'
  | 'snap-preview'
  | 'geometry-invalid'
  | 'ready-to-commit';

export interface ParcelEditMappingBinding {
  readonly startedTerrainLayerId: string;
  readonly compatibilityFingerprint: string;
}

export interface ParcelEditSessionInput {
  readonly editSessionId: string;
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly startingProjectContentRevision: number;
  readonly mapping: ParcelEditMappingBinding;
  readonly parcel?: Pick<Parcel, 'id' | 'polygon'>;
  readonly newParcelDraftId?: string;
}

export interface ParcelEditSnapshot {
  readonly geometry: ParcelEditGeometry;
  readonly selectedVertexIndex: number | null;
}

export interface ParcelEditHistory {
  readonly past: readonly ParcelEditSnapshot[];
  readonly future: readonly ParcelEditSnapshot[];
  readonly storedCoordinateCount: number;
}

export interface ParcelEditInteraction {
  readonly kind: 'vertex-drag' | 'polygon-move';
  readonly origin: ParcelEditSnapshot;
  readonly vertexIndex: number | null;
}

export interface ParcelSnapConfiguration {
  readonly enabledKinds: readonly ParcelSnapKind[];
  readonly tolerancePixels: number;
  readonly previewCandidateId: string | null;
}

export interface ParcelEditSession {
  readonly editSessionId: string;
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly startingProjectContentRevision: number;
  readonly parcelId: string;
  readonly isNewParcel: boolean;
  readonly startingGeometryFingerprint: string | null;
  readonly mapping: ParcelEditMappingBinding;
  readonly originalGeometry: ParcelEditGeometry;
  readonly geometry: ParcelEditGeometry;
  readonly selectedVertexIndex: number | null;
  readonly mode: ParcelEditMode;
  readonly history: ParcelEditHistory;
  readonly interaction: ParcelEditInteraction | null;
  readonly snapping: ParcelSnapConfiguration;
  readonly editRevision: number;
}

export interface ParcelEditCurrentState {
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly projectContentRevision: number;
  readonly mappingCompatibilityFingerprint: string;
  readonly parcel: Pick<Parcel, 'id' | 'polygon'> | null;
}

export interface ParcelEditCommit {
  readonly editSessionId: string;
  readonly parcelId: string;
  readonly isNewParcel: boolean;
  readonly expectedProjectContentRevision: number;
  readonly startingGeometryFingerprint: string | null;
  readonly geometryFingerprint: string;
  readonly polygon: readonly ProjectCoordinate[];
}

export interface ParcelEditCancellation {
  readonly status: 'cancelled';
  readonly editSessionId: string;
  readonly parcelId: string;
  readonly originalGeometryFingerprint: string | null;
}

export function startParcelEditSession(input: ParcelEditSessionInput): ParcelEditSession {
  assertNonNegativeInteger(input.projectSessionGeneration, 'Project-session generation');
  assertNonNegativeInteger(input.startingProjectContentRevision, 'Project content revision');
  if ((input.parcel === undefined) === (input.newParcelDraftId === undefined)) {
    throw new Error('Parcel editing requires exactly one existing parcel or new draft ID.');
  }
  const geometry = input.parcel
    ? parcelEditGeometryFromRing(input.parcel.polygon)
    : createParcelEditGeometry([], false);
  const originalGeometry = createParcelEditGeometry(geometry.vertices, geometry.closed);
  const isNewParcel = input.parcel === undefined;
  const parcelId = assertIdentifier(
    input.parcel?.id ?? input.newParcelDraftId!,
    isNewParcel ? 'Parcel draft ID' : 'Parcel ID',
  );
  return freezeSession({
    editSessionId: assertIdentifier(input.editSessionId, 'Parcel edit-session ID'),
    projectId: assertIdentifier(input.projectId, 'Project ID'),
    projectSessionGeneration: input.projectSessionGeneration,
    startingProjectContentRevision: input.startingProjectContentRevision,
    parcelId,
    isNewParcel,
    startingGeometryFingerprint: input.parcel ? fingerprintParcelRing(input.parcel.polygon) : null,
    mapping: normalizeMapping(input.mapping),
    originalGeometry,
    geometry,
    selectedVertexIndex: geometry.vertices.length > 0 ? 0 : null,
    mode: geometry.closed ? modeForGeometry(geometry) : 'drawing',
    history: emptyHistory(),
    interaction: null,
    snapping: defaultSnapping(),
    editRevision: 0,
  });
}

export function appendParcelEditVertex(
  session: ParcelEditSession,
  coordinate: ProjectCoordinate,
): ParcelEditSession {
  assertNoInteraction(session);
  if (session.geometry.closed) {
    throw new Error('Open the parcel geometry before adding a drawing vertex.');
  }
  assertVertexCapacity(session.geometry.vertices.length + 1);
  return applyLogicalGeometryChange(
    session,
    createParcelEditGeometry([...session.geometry.vertices, coordinate], false),
    session.geometry.vertices.length,
    'drawing',
  );
}

export function closeParcelEditGeometry(session: ParcelEditSession): ParcelEditSession {
  assertNoInteraction(session);
  if (session.geometry.closed) return session;
  if (session.geometry.vertices.length === 0) {
    throw new Error('Add at least one vertex before requesting polygon closure.');
  }
  const geometry = createParcelEditGeometry(session.geometry.vertices, true);
  return applyLogicalGeometryChange(
    session,
    geometry,
    session.selectedVertexIndex,
    modeForGeometry(geometry),
  );
}

export function reopenParcelEditGeometry(session: ParcelEditSession): ParcelEditSession {
  assertNoInteraction(session);
  if (!session.geometry.closed) return session;
  const geometry = createParcelEditGeometry(session.geometry.vertices, false);
  return applyLogicalGeometryChange(session, geometry, session.selectedVertexIndex, 'drawing');
}

export function selectParcelEditVertex(
  session: ParcelEditSession,
  vertexIndex: number | null,
): ParcelEditSession {
  assertNoInteraction(session);
  if (vertexIndex !== null) assertVertexIndex(session.geometry, vertexIndex);
  return freezeSession({
    ...session,
    selectedVertexIndex: vertexIndex,
    mode: vertexIndex === null ? modeForGeometry(session.geometry) : 'vertex-select',
    snapping: { ...session.snapping, previewCandidateId: null },
  });
}

export function insertParcelEditVertex(
  session: ParcelEditSession,
  segmentIndex: number,
  coordinate: ProjectCoordinate,
): ParcelEditSession {
  assertNoInteraction(session);
  const segmentCount = session.geometry.closed
    ? session.geometry.vertices.length
    : Math.max(0, session.geometry.vertices.length - 1);
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= segmentCount) {
    throw new Error(`Parcel segment index ${segmentIndex} is outside the editable geometry.`);
  }
  assertVertexCapacity(session.geometry.vertices.length + 1);
  const insertionIndex = segmentIndex + 1;
  const vertices = [...session.geometry.vertices];
  vertices.splice(insertionIndex, 0, coordinate);
  return applyLogicalGeometryChange(
    session,
    createParcelEditGeometry(vertices, session.geometry.closed),
    insertionIndex,
    'vertex-insert',
  );
}

export function updateParcelEditVertex(
  session: ParcelEditSession,
  vertexIndex: number,
  coordinate: ProjectCoordinate,
): ParcelEditSession {
  assertNoInteraction(session);
  assertVertexIndex(session.geometry, vertexIndex);
  const vertices = replaceVertex(session.geometry.vertices, vertexIndex, coordinate);
  const geometry = createParcelEditGeometry(vertices, session.geometry.closed);
  return applyLogicalGeometryChange(session, geometry, vertexIndex, modeForGeometry(geometry));
}

export function deleteParcelEditVertex(
  session: ParcelEditSession,
  vertexIndex: number,
): ParcelEditSession {
  assertNoInteraction(session);
  assertVertexIndex(session.geometry, vertexIndex);
  const vertices = [...session.geometry.vertices];
  vertices.splice(vertexIndex, 1);
  const geometry = createParcelEditGeometry(vertices, session.geometry.closed);
  const selection = vertices.length === 0 ? null : Math.min(vertexIndex, vertices.length - 1);
  return applyLogicalGeometryChange(session, geometry, selection, modeForGeometry(geometry));
}

export function moveEntireParcelGeometry(
  session: ParcelEditSession,
  deltaX: number,
  deltaY: number,
): ParcelEditSession {
  assertNoInteraction(session);
  assertFiniteDelta(deltaX, deltaY);
  const geometry = translatedGeometry(session.geometry, deltaX, deltaY);
  return applyLogicalGeometryChange(
    session,
    geometry,
    session.selectedVertexIndex,
    modeForGeometry(geometry),
  );
}

export function restoreOriginalParcelGeometry(session: ParcelEditSession): ParcelEditSession {
  assertNoInteraction(session);
  const geometry = createParcelEditGeometry(
    session.originalGeometry.vertices,
    session.originalGeometry.closed,
  );
  return applyLogicalGeometryChange(
    session,
    geometry,
    geometry.vertices.length > 0 ? 0 : null,
    modeForGeometry(geometry),
  );
}

export function beginParcelVertexDrag(
  session: ParcelEditSession,
  vertexIndex: number,
): ParcelEditSession {
  assertNoInteraction(session);
  assertVertexIndex(session.geometry, vertexIndex);
  return freezeSession({
    ...session,
    selectedVertexIndex: vertexIndex,
    mode: 'vertex-drag',
    interaction: {
      kind: 'vertex-drag',
      origin: snapshot(session.geometry, session.selectedVertexIndex),
      vertexIndex,
    },
  });
}

export function previewParcelVertexDrag(
  session: ParcelEditSession,
  coordinate: ProjectCoordinate,
): ParcelEditSession {
  const interaction = assertInteraction(session, 'vertex-drag');
  const vertexIndex = interaction.vertexIndex;
  if (vertexIndex === null) throw new Error('Vertex drag has no selected vertex.');
  const geometry = createParcelEditGeometry(
    replaceVertex(session.geometry.vertices, vertexIndex, coordinate),
    session.geometry.closed,
  );
  return freezeSession({ ...session, geometry, selectedVertexIndex: vertexIndex });
}

export function beginParcelPolygonMove(session: ParcelEditSession): ParcelEditSession {
  assertNoInteraction(session);
  if (session.geometry.vertices.length === 0)
    throw new Error('There is no parcel geometry to move.');
  return freezeSession({
    ...session,
    mode: 'polygon-move',
    interaction: {
      kind: 'polygon-move',
      origin: snapshot(session.geometry, session.selectedVertexIndex),
      vertexIndex: null,
    },
  });
}

export function previewParcelPolygonMove(
  session: ParcelEditSession,
  deltaX: number,
  deltaY: number,
): ParcelEditSession {
  const interaction = assertInteraction(session, 'polygon-move');
  assertFiniteDelta(deltaX, deltaY);
  const geometry = translatedGeometry(interaction.origin.geometry, deltaX, deltaY);
  return freezeSession({ ...session, geometry });
}

/** Commits every pointer preview in the interaction as one undoable history entry. */
export function finishParcelPointerInteraction(session: ParcelEditSession): ParcelEditSession {
  if (!session.interaction) return session;
  const origin = session.interaction.origin;
  if (fingerprintParcelGeometry(origin.geometry) === fingerprintParcelGeometry(session.geometry)) {
    return freezeSession({
      ...session,
      selectedVertexIndex: origin.selectedVertexIndex,
      mode: modeForGeometry(session.geometry),
      interaction: null,
    });
  }
  const history = historyWithPast(session.history, origin);
  return freezeSession({
    ...session,
    mode: modeForGeometry(session.geometry),
    history,
    interaction: null,
    editRevision: session.editRevision + 1,
  });
}

export function cancelParcelPointerInteraction(session: ParcelEditSession): ParcelEditSession {
  if (!session.interaction) return session;
  return freezeSession({
    ...session,
    geometry: session.interaction.origin.geometry,
    selectedVertexIndex: session.interaction.origin.selectedVertexIndex,
    mode: modeForGeometry(session.interaction.origin.geometry),
    interaction: null,
    snapping: { ...session.snapping, previewCandidateId: null },
  });
}

export function undoParcelEdit(session: ParcelEditSession): ParcelEditSession {
  assertNoInteraction(session);
  const target = session.history.past[session.history.past.length - 1];
  if (!target) return session;
  const past = session.history.past.slice(0, -1);
  const future = [
    ...session.history.future,
    snapshot(session.geometry, session.selectedVertexIndex),
  ];
  return freezeSession({
    ...session,
    geometry: target.geometry,
    selectedVertexIndex: target.selectedVertexIndex,
    mode: modeForGeometry(target.geometry),
    history: normalizeHistory(past, future),
    snapping: { ...session.snapping, previewCandidateId: null },
    editRevision: session.editRevision + 1,
  });
}

export function redoParcelEdit(session: ParcelEditSession): ParcelEditSession {
  assertNoInteraction(session);
  const target = session.history.future[session.history.future.length - 1];
  if (!target) return session;
  const future = session.history.future.slice(0, -1);
  const past = [...session.history.past, snapshot(session.geometry, session.selectedVertexIndex)];
  return freezeSession({
    ...session,
    geometry: target.geometry,
    selectedVertexIndex: target.selectedVertexIndex,
    mode: modeForGeometry(target.geometry),
    history: normalizeHistory(past, future),
    snapping: { ...session.snapping, previewCandidateId: null },
    editRevision: session.editRevision + 1,
  });
}

export function configureParcelSnapping(
  session: ParcelEditSession,
  enabledKinds: readonly ParcelSnapKind[],
  tolerancePixels = session.snapping.tolerancePixels,
): ParcelEditSession {
  assertNoInteraction(session);
  if (
    !Number.isFinite(tolerancePixels) ||
    tolerancePixels < 0 ||
    tolerancePixels > MAX_PARCEL_SNAP_TOLERANCE_PIXELS
  ) {
    throw new Error(
      `Snap tolerance must be between 0 and ${MAX_PARCEL_SNAP_TOLERANCE_PIXELS} pixels.`,
    );
  }
  const allowed: readonly ParcelSnapKind[] = [
    'parcel-vertex',
    'display-grid',
    'selected-source-cell',
  ];
  const normalized = [...new Set(enabledKinds)];
  if (normalized.some((kind) => !allowed.includes(kind))) {
    throw new Error('Parcel snapping contains an unsupported candidate kind.');
  }
  return freezeSession({
    ...session,
    snapping: {
      enabledKinds: normalized,
      tolerancePixels,
      previewCandidateId: null,
    },
  });
}

export function previewParcelSnapCandidate(
  session: ParcelEditSession,
  candidate: ParcelSnapCandidate | null,
): ParcelEditSession {
  assertNoInteraction(session);
  if (candidate && !session.snapping.enabledKinds.includes(candidate.kind)) {
    throw new Error(`Snap mode ${candidate.kind} is not enabled.`);
  }
  return freezeSession({
    ...session,
    mode: candidate ? 'snap-preview' : modeForGeometry(session.geometry),
    snapping: { ...session.snapping, previewCandidateId: candidate?.id ?? null },
  });
}

export function applyParcelSnapToVertex(
  session: ParcelEditSession,
  vertexIndex: number,
  candidate: ParcelSnapCandidate,
): ParcelEditSession {
  if (!session.snapping.enabledKinds.includes(candidate.kind)) {
    throw new Error(`Snap mode ${candidate.kind} is not enabled.`);
  }
  const updated = updateParcelEditVertex(session, vertexIndex, candidate.projectCoordinate);
  return freezeSession({
    ...updated,
    snapping: { ...updated.snapping, previewCandidateId: null },
  });
}

export function parcelEditStaleReason(
  session: ParcelEditSession,
  current: ParcelEditCurrentState,
): string | null {
  if (current.projectId !== session.projectId) {
    return 'The active project changed while the parcel editor was open.';
  }
  if (current.projectSessionGeneration !== session.projectSessionGeneration) {
    return 'The project workspace was reopened or replaced while the parcel editor was open.';
  }
  if (current.projectContentRevision !== session.startingProjectContentRevision) {
    return 'The project changed while the parcel editor was open. Review the latest project before saving geometry.';
  }
  if (current.mappingCompatibilityFingerprint !== session.mapping.compatibilityFingerprint) {
    return 'The active terrain mapping became incompatible with this parcel edit session.';
  }
  if (session.isNewParcel) {
    if (current.parcel !== null) {
      return 'A parcel now occupies the new parcel draft ID.';
    }
    return null;
  }
  if (!current.parcel || current.parcel.id !== session.parcelId) {
    return 'The parcel being edited was deleted or replaced.';
  }
  if (fingerprintParcelRing(current.parcel.polygon) !== session.startingGeometryFingerprint) {
    return 'The parcel geometry changed after this edit session began.';
  }
  return null;
}

export function prepareParcelEditCommit(
  session: ParcelEditSession,
  current: ParcelEditCurrentState,
  auditOptions: ParcelGeometryAuditOptions = {},
): ParcelEditCommit {
  assertNoInteraction(session);
  const staleReason = parcelEditStaleReason(session, current);
  if (staleReason) throw new Error(staleReason);
  const audit = auditParcelGeometry(session.geometry, auditOptions);
  if (!audit.isDomainValid) {
    throw new Error(
      `Parcel geometry cannot be saved: ${audit.domainValidationMessage ?? 'domain validation failed'}`,
    );
  }
  const polygon = parcelEditGeometryToRing(session.geometry);
  return copyAndFreezeJson({
    editSessionId: session.editSessionId,
    parcelId: session.parcelId,
    isNewParcel: session.isNewParcel,
    expectedProjectContentRevision: session.startingProjectContentRevision,
    startingGeometryFingerprint: session.startingGeometryFingerprint,
    geometryFingerprint: fingerprintParcelGeometry(session.geometry),
    polygon,
  });
}

export function cancelParcelEditSession(session: ParcelEditSession): ParcelEditCancellation {
  return Object.freeze({
    status: 'cancelled',
    editSessionId: session.editSessionId,
    parcelId: session.parcelId,
    originalGeometryFingerprint: session.startingGeometryFingerprint,
  });
}

export function parcelEditSessionStoredCoordinateCount(session: ParcelEditSession): number {
  return (
    session.originalGeometry.vertices.length +
    session.geometry.vertices.length +
    session.history.storedCoordinateCount +
    (session.interaction?.origin.geometry.vertices.length ?? 0)
  );
}

function applyLogicalGeometryChange(
  session: ParcelEditSession,
  geometry: ParcelEditGeometry,
  selectedVertexIndex: number | null,
  mode: ParcelEditMode,
): ParcelEditSession {
  if (fingerprintParcelGeometry(session.geometry) === fingerprintParcelGeometry(geometry)) {
    return session;
  }
  return freezeSession({
    ...session,
    geometry,
    selectedVertexIndex,
    mode,
    history: historyWithPast(
      session.history,
      snapshot(session.geometry, session.selectedVertexIndex),
    ),
    interaction: null,
    snapping: { ...session.snapping, previewCandidateId: null },
    editRevision: session.editRevision + 1,
  });
}

function historyWithPast(history: ParcelEditHistory, entry: ParcelEditSnapshot): ParcelEditHistory {
  return normalizeHistory([...history.past, entry], []);
}

function normalizeHistory(
  rawPast: readonly ParcelEditSnapshot[],
  rawFuture: readonly ParcelEditSnapshot[],
): ParcelEditHistory {
  const past = [...rawPast];
  const future = [...rawFuture];
  while (
    past.length + future.length > MAX_PARCEL_EDIT_HISTORY_ENTRIES ||
    historyCoordinates(past, future) > MAX_PARCEL_EDIT_HISTORY_COORDINATES
  ) {
    if (past.length > 0) past.shift();
    else if (future.length > 0) future.shift();
    else break;
  }
  return Object.freeze({
    past: Object.freeze(past),
    future: Object.freeze(future),
    storedCoordinateCount: historyCoordinates(past, future),
  });
}

function historyCoordinates(
  past: readonly ParcelEditSnapshot[],
  future: readonly ParcelEditSnapshot[],
): number {
  return [...past, ...future].reduce((sum, entry) => sum + entry.geometry.vertices.length, 0);
}

function snapshot(
  geometry: ParcelEditGeometry,
  selectedVertexIndex: number | null,
): ParcelEditSnapshot {
  return Object.freeze({ geometry, selectedVertexIndex });
}

function emptyHistory(): ParcelEditHistory {
  return Object.freeze({
    past: Object.freeze([]),
    future: Object.freeze([]),
    storedCoordinateCount: 0,
  });
}

function defaultSnapping(): ParcelSnapConfiguration {
  return Object.freeze({
    enabledKinds: Object.freeze([]),
    tolerancePixels: DEFAULT_PARCEL_SNAP_TOLERANCE_PIXELS,
    previewCandidateId: null,
  });
}

function freezeSession(session: ParcelEditSession): ParcelEditSession {
  const normalized = Object.freeze({
    ...session,
    mapping: normalizeMapping(session.mapping),
    interaction: session.interaction
      ? Object.freeze({
          ...session.interaction,
          origin: session.interaction.origin,
        })
      : null,
    snapping: Object.freeze({
      ...session.snapping,
      enabledKinds: Object.freeze([...session.snapping.enabledKinds]),
    }),
  });
  if (parcelEditSessionStoredCoordinateCount(normalized) > MAX_PARCEL_EDIT_SESSION_COORDINATES) {
    throw new Error('Parcel edit session exceeded its bounded coordinate-memory budget.');
  }
  return normalized;
}

function normalizeMapping(mapping: ParcelEditMappingBinding): ParcelEditMappingBinding {
  return Object.freeze({
    startedTerrainLayerId: assertIdentifier(
      mapping.startedTerrainLayerId,
      'Parcel edit terrain layer ID',
    ),
    compatibilityFingerprint: assertIdentifier(
      mapping.compatibilityFingerprint,
      'Parcel edit mapping fingerprint',
    ),
  });
}

function modeForGeometry(geometry: ParcelEditGeometry): ParcelEditMode {
  if (!geometry.closed) return 'drawing';
  return auditParcelGeometry(geometry).isDomainValid ? 'ready-to-commit' : 'geometry-invalid';
}

function translatedGeometry(
  geometry: ParcelEditGeometry,
  deltaX: number,
  deltaY: number,
): ParcelEditGeometry {
  return createParcelEditGeometry(
    geometry.vertices.map(([x, y]) => [x + deltaX, y + deltaY] as ProjectCoordinate),
    geometry.closed,
  );
}

function replaceVertex(
  vertices: readonly ProjectCoordinate[],
  index: number,
  coordinate: ProjectCoordinate,
): readonly ProjectCoordinate[] {
  const copy = [...vertices];
  copy[index] = coordinate;
  return copy;
}

function assertNoInteraction(session: ParcelEditSession): void {
  if (session.interaction) {
    throw new Error('Finish or cancel the active pointer interaction before another edit action.');
  }
}

function assertInteraction(
  session: ParcelEditSession,
  expected: ParcelEditInteraction['kind'],
): ParcelEditInteraction {
  if (session.interaction?.kind !== expected) {
    throw new Error(`Parcel edit session does not own a ${expected} interaction.`);
  }
  return session.interaction;
}

function assertVertexIndex(geometry: ParcelEditGeometry, index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= geometry.vertices.length) {
    throw new Error(`Parcel vertex index ${index} is outside the editable geometry.`);
  }
}

function assertVertexCapacity(count: number): void {
  if (count > MAX_PARCEL_EDIT_VERTICES) {
    throw new Error(
      `Parcel editing supports at most ${MAX_PARCEL_EDIT_VERTICES.toLocaleString()} vertices.`,
    );
  }
}

function assertFiniteDelta(deltaX: number, deltaY: number): void {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
    throw new Error('Parcel movement delta must contain two finite values.');
  }
}

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
}
