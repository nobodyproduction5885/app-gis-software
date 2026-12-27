import { copyAndFreezeJson } from './immutable';
import {
  OPERATIONAL_FEATURE_BUDGETS,
  fingerprintOperationalGeometry,
  normalizeOperationalGeometry,
  type OperationalFeature,
  type OperationalGeometry,
  type OperationalGeometryKind,
} from './operationalFeature';
import type { ProjectCoordinate } from './parcel';
import { fingerprintText } from './provenance';
import { assertIdentifier } from './records';

export interface OperationalEditDraft {
  readonly kind: OperationalGeometryKind;
  /** Polygon closure is explicit; coordinates never repeat the first vertex in the transient draft. */
  readonly coordinates: readonly ProjectCoordinate[];
  readonly closed: boolean;
}

export interface OperationalEditHistoryEntry {
  readonly draft: OperationalEditDraft;
  readonly operation: string;
}

export interface OperationalEditSession {
  readonly sessionId: string;
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly baseProjectContentRevision: number;
  readonly layerId: string;
  readonly featureId: string;
  readonly originalGeometryFingerprint: string | null;
  readonly draft: OperationalEditDraft;
  readonly history: readonly OperationalEditHistoryEntry[];
  readonly historyIndex: number;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface OperationalEditCommitContext {
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly projectContentRevision: number;
  readonly layerId: string;
  readonly feature: Pick<OperationalFeature, 'id' | 'geometryFingerprint'> | null;
}

export interface OperationalEditAudit {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly coordinateCount: number;
  readonly distinctCoordinateCount: number;
  readonly draftFingerprint: string;
  readonly numericCoordinates: readonly ProjectCoordinate[];
}

export interface OperationalEditCommit {
  readonly sessionId: string;
  readonly featureId: string;
  readonly layerId: string;
  readonly geometry: OperationalGeometry;
  readonly geometryFingerprint: string;
  readonly originalGeometryFingerprint: string | null;
  readonly audit: OperationalEditAudit;
  readonly historyEntriesUsed: number;
}

export function createOperationalEditSession(input: {
  readonly sessionId: string;
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly projectContentRevision: number;
  readonly layerId: string;
  readonly feature: Pick<OperationalFeature, 'id' | 'geometry' | 'geometryFingerprint'> | null;
  readonly newFeatureId?: string;
  readonly geometryKind?: OperationalGeometryKind;
  readonly startedAt: string;
}): OperationalEditSession {
  const featureId = assertIdentifier(
    input.feature?.id ?? input.newFeatureId ?? '',
    'Operational edit feature ID',
  );
  const draft = input.feature
    ? draftFromGeometry(input.feature.geometry)
    : createOperationalEditDraft(input.geometryKind ?? 'Point', [], false);
  const initial = Object.freeze({ draft, operation: 'session-start' });
  return copyAndFreezeJson({
    sessionId: assertIdentifier(input.sessionId, 'Operational edit session ID'),
    projectId: assertIdentifier(input.projectId, 'Operational edit project ID'),
    projectSessionGeneration: nonNegativeInteger(
      input.projectSessionGeneration,
      'Operational edit project-session generation',
    ),
    baseProjectContentRevision: nonNegativeInteger(
      input.projectContentRevision,
      'Operational edit project-content revision',
    ),
    layerId: assertIdentifier(input.layerId, 'Operational edit layer ID'),
    featureId,
    originalGeometryFingerprint: input.feature?.geometryFingerprint ?? null,
    draft,
    history: [initial],
    historyIndex: 0,
    startedAt: input.startedAt,
    updatedAt: input.startedAt,
  });
}

export function createOperationalEditDraft(
  kind: OperationalGeometryKind,
  coordinates: readonly ProjectCoordinate[],
  closed: boolean,
): OperationalEditDraft {
  if (!['Point', 'LineString', 'Polygon'].includes(kind)) {
    throw new Error(`Unsupported operational edit geometry kind: ${String(kind)}.`);
  }
  if (coordinates.length > OPERATIONAL_FEATURE_BUDGETS.maximumCoordinatesPerFeature) {
    throw new Error('Operational edit draft exceeds the per-feature coordinate budget.');
  }
  if (kind !== 'Polygon' && closed)
    throw new Error('Only operational polygon drafts may be closed.');
  if (kind === 'Point' && coordinates.length > 1)
    throw new Error('Operational point drafts contain at most one coordinate.');
  const normalized = coordinates.map((coordinate, index) => copyCoordinate(coordinate, index));
  if (
    kind === 'Polygon' &&
    normalized.length > 1 &&
    sameCoordinate(normalized[0], normalized[normalized.length - 1])
  ) {
    throw new Error(
      'Operational polygon drafts store closure separately; do not repeat the first vertex.',
    );
  }
  return copyAndFreezeJson({ kind, coordinates: normalized, closed });
}

export function appendOperationalEditCoordinate(
  session: OperationalEditSession,
  coordinate: ProjectCoordinate,
  updatedAt: string,
): OperationalEditSession {
  if (session.draft.kind === 'Point') {
    return recordDraft(
      session,
      createOperationalEditDraft('Point', [coordinate], false),
      'place-point',
      updatedAt,
    );
  }
  return recordDraft(
    session,
    createOperationalEditDraft(
      session.draft.kind,
      [...session.draft.coordinates, coordinate],
      session.draft.closed,
    ),
    'append-vertex',
    updatedAt,
  );
}

export function insertOperationalEditCoordinate(
  session: OperationalEditSession,
  index: number,
  coordinate: ProjectCoordinate,
  updatedAt: string,
): OperationalEditSession {
  if (session.draft.kind === 'Point')
    throw new Error('Operational point editing does not support vertex insertion.');
  assertInsertIndex(index, session.draft.coordinates.length);
  const coordinates = [...session.draft.coordinates];
  coordinates.splice(index, 0, coordinate);
  return recordDraft(
    session,
    createOperationalEditDraft(session.draft.kind, coordinates, session.draft.closed),
    'insert-vertex',
    updatedAt,
  );
}

export function moveOperationalEditCoordinate(
  session: OperationalEditSession,
  index: number,
  coordinate: ProjectCoordinate,
  updatedAt: string,
): OperationalEditSession {
  assertCoordinateIndex(index, session.draft.coordinates.length);
  const coordinates = [...session.draft.coordinates];
  coordinates[index] = coordinate;
  return recordDraft(
    session,
    createOperationalEditDraft(session.draft.kind, coordinates, session.draft.closed),
    'move-vertex',
    updatedAt,
  );
}

export function deleteOperationalEditCoordinate(
  session: OperationalEditSession,
  index: number,
  updatedAt: string,
): OperationalEditSession {
  assertCoordinateIndex(index, session.draft.coordinates.length);
  const coordinates = session.draft.coordinates.filter(
    (_, candidateIndex) => candidateIndex !== index,
  );
  return recordDraft(
    session,
    createOperationalEditDraft(session.draft.kind, coordinates, session.draft.closed),
    'delete-vertex',
    updatedAt,
  );
}

export function moveOperationalEditGeometry(
  session: OperationalEditSession,
  deltaX: number,
  deltaY: number,
  updatedAt: string,
): OperationalEditSession {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
    throw new Error('Operational whole-geometry movement requires finite deltas.');
  }
  return recordDraft(
    session,
    createOperationalEditDraft(
      session.draft.kind,
      session.draft.coordinates.map(([x, y]) => Object.freeze([x + deltaX, y + deltaY])),
      session.draft.closed,
    ),
    'move-geometry',
    updatedAt,
  );
}

export function setOperationalEditClosed(
  session: OperationalEditSession,
  closed: boolean,
  updatedAt: string,
): OperationalEditSession {
  if (session.draft.kind !== 'Polygon')
    throw new Error('Only operational polygon drafts support closure.');
  return recordDraft(
    session,
    createOperationalEditDraft('Polygon', session.draft.coordinates, closed),
    closed ? 'close-polygon' : 'open-polygon',
    updatedAt,
  );
}

export function undoOperationalEdit(
  session: OperationalEditSession,
  updatedAt: string,
): OperationalEditSession {
  if (session.historyIndex === 0) return session;
  const historyIndex = session.historyIndex - 1;
  return copyAndFreezeJson({
    ...session,
    draft: session.history[historyIndex].draft,
    historyIndex,
    updatedAt,
  });
}

export function redoOperationalEdit(
  session: OperationalEditSession,
  updatedAt: string,
): OperationalEditSession {
  if (session.historyIndex >= session.history.length - 1) return session;
  const historyIndex = session.historyIndex + 1;
  return copyAndFreezeJson({
    ...session,
    draft: session.history[historyIndex].draft,
    historyIndex,
    updatedAt,
  });
}

export function auditOperationalEditDraft(draftInput: OperationalEditDraft): OperationalEditAudit {
  const draft = createOperationalEditDraft(
    draftInput.kind,
    draftInput.coordinates,
    draftInput.closed,
  );
  const errors: string[] = [];
  const warnings: string[] = [];
  const distinct = new Set(draft.coordinates.map(coordinateKey));
  if (draft.kind === 'Point' && draft.coordinates.length !== 1) {
    errors.push('A Point requires exactly one coordinate.');
  }
  if (draft.kind === 'LineString') {
    if (draft.coordinates.length < 2 || distinct.size < 2) {
      errors.push('A LineString requires at least two distinct coordinates.');
    }
    for (let index = 1; index < draft.coordinates.length; index += 1) {
      if (sameCoordinate(draft.coordinates[index - 1], draft.coordinates[index])) {
        errors.push(`Line vertices ${index} and ${index + 1} are consecutive duplicates.`);
      }
    }
  }
  if (draft.kind === 'Polygon') {
    if (!draft.closed) errors.push('A Polygon must be deliberately closed before Save.');
    if (distinct.size < 3) errors.push('A Polygon requires at least three distinct coordinates.');
  }
  let geometry: OperationalGeometry | null = null;
  if (errors.length === 0) {
    try {
      geometry = geometryFromDraft(draft);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (draft.coordinates.length > OPERATIONAL_FEATURE_BUDGETS.maximumCoordinatesPerFeature * 0.9) {
    warnings.push('The edit draft is within ten percent of the per-feature coordinate budget.');
  }
  return copyAndFreezeJson({
    valid: errors.length === 0 && geometry !== null,
    errors,
    warnings,
    coordinateCount: draft.coordinates.length,
    distinctCoordinateCount: distinct.size,
    draftFingerprint: fingerprintDraft(draft),
    numericCoordinates: draft.coordinates,
  });
}

export function commitOperationalEditSession(
  session: OperationalEditSession,
  context: OperationalEditCommitContext,
): OperationalEditCommit {
  if (
    session.projectId !== context.projectId ||
    session.projectSessionGeneration !== context.projectSessionGeneration ||
    session.baseProjectContentRevision !== context.projectContentRevision ||
    session.layerId !== context.layerId
  ) {
    throw new Error(
      'Operational edit session is stale for the active project/layer/session/revision.',
    );
  }
  if (session.originalGeometryFingerprint === null) {
    if (context.feature !== null) {
      throw new Error('New operational edit session collided with an existing feature.');
    }
  } else if (
    !context.feature ||
    context.feature.id !== session.featureId ||
    context.feature.geometryFingerprint !== session.originalGeometryFingerprint
  ) {
    throw new Error('Operational feature changed after editing began; Save was rejected.');
  }
  const audit = auditOperationalEditDraft(session.draft);
  if (!audit.valid) throw new Error(`Operational edit cannot be saved: ${audit.errors.join(' ')}`);
  const geometry = geometryFromDraft(session.draft);
  return copyAndFreezeJson({
    sessionId: session.sessionId,
    featureId: session.featureId,
    layerId: session.layerId,
    geometry,
    geometryFingerprint: fingerprintOperationalGeometry(geometry),
    originalGeometryFingerprint: session.originalGeometryFingerprint,
    audit,
    historyEntriesUsed: session.history.length,
  });
}

function geometryFromDraft(draft: OperationalEditDraft): OperationalGeometry {
  switch (draft.kind) {
    case 'Point':
      return normalizeOperationalGeometry({ type: 'Point', coordinates: draft.coordinates[0] });
    case 'LineString':
      return normalizeOperationalGeometry({ type: 'LineString', coordinates: draft.coordinates });
    case 'Polygon':
      return normalizeOperationalGeometry({
        type: 'Polygon',
        coordinates: [[...draft.coordinates, draft.coordinates[0]]],
      });
  }
}

function draftFromGeometry(geometryInput: OperationalGeometry): OperationalEditDraft {
  const geometry = normalizeOperationalGeometry(geometryInput);
  switch (geometry.type) {
    case 'Point':
      return createOperationalEditDraft('Point', [geometry.coordinates], false);
    case 'LineString':
      return createOperationalEditDraft('LineString', geometry.coordinates, false);
    case 'Polygon':
      return createOperationalEditDraft('Polygon', geometry.coordinates[0].slice(0, -1), true);
  }
}

function recordDraft(
  session: OperationalEditSession,
  draft: OperationalEditDraft,
  operation: string,
  updatedAt: string,
): OperationalEditSession {
  const retained = session.history.slice(0, session.historyIndex + 1);
  retained.push(Object.freeze({ draft, operation }));
  const maximum = OPERATIONAL_FEATURE_BUDGETS.maximumEditHistoryEntries;
  const history = retained.length > maximum ? retained.slice(retained.length - maximum) : retained;
  return copyAndFreezeJson({
    ...session,
    draft,
    history,
    historyIndex: history.length - 1,
    updatedAt,
  });
}

function fingerprintDraft(draft: OperationalEditDraft): string {
  return fingerprintText(
    `operational-edit:v1:${draft.kind}:${draft.closed}:${draft.coordinates
      .map(([x, y]) => `${normalizeZero(x)},${normalizeZero(y)}`)
      .join(';')}`,
  );
}

function copyCoordinate(value: ProjectCoordinate, index: number): ProjectCoordinate {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1])
  ) {
    throw new Error(`Operational edit coordinate ${index + 1} must contain two finite values.`);
  }
  return Object.freeze([normalizeZero(value[0]), normalizeZero(value[1])]);
}

function coordinateKey([x, y]: ProjectCoordinate): string {
  return `${normalizeZero(x)}\u0000${normalizeZero(y)}`;
}

function sameCoordinate(first: ProjectCoordinate, second: ProjectCoordinate): boolean {
  return first[0] === second[0] && first[1] === second[1];
}

function assertCoordinateIndex(index: number, length: number): void {
  if (!Number.isSafeInteger(index) || index < 0 || index >= length) {
    throw new Error('Operational edit vertex index is outside the draft.');
  }
}

function assertInsertIndex(index: number, length: number): void {
  if (!Number.isSafeInteger(index) || index < 0 || index > length) {
    throw new Error('Operational edit insertion index is outside the draft.');
  }
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(`${label} must be a non-negative safe integer.`);
  return value;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}
