import { describe, expect, it } from 'vitest';
import { createParcel } from '../../src/domain/parcel';
import {
  appendParcelEditVertex,
  applyParcelSnapToVertex,
  beginParcelPolygonMove,
  beginParcelVertexDrag,
  cancelParcelEditSession,
  cancelParcelPointerInteraction,
  closeParcelEditGeometry,
  configureParcelSnapping,
  deleteParcelEditVertex,
  finishParcelPointerInteraction,
  insertParcelEditVertex,
  MAX_PARCEL_EDIT_HISTORY_COORDINATES,
  MAX_PARCEL_EDIT_HISTORY_ENTRIES,
  MAX_PARCEL_EDIT_SESSION_COORDINATES,
  moveEntireParcelGeometry,
  parcelEditSessionStoredCoordinateCount,
  parcelEditStaleReason,
  prepareParcelEditCommit,
  previewParcelPolygonMove,
  previewParcelSnapCandidate,
  previewParcelVertexDrag,
  redoParcelEdit,
  restoreOriginalParcelGeometry,
  selectParcelEditVertex,
  startParcelEditSession,
  undoParcelEdit,
  updateParcelEditVertex,
} from '../../src/domain/parcelEditSession';
import { selectedSourceCellSnapCandidate } from '../../src/domain/parcelSnapping';

describe('transient parcel edit sessions', () => {
  it('draws, deliberately closes, inserts, edits, deletes, moves, restores, and prepares commit', () => {
    let session = startNewSession();
    session = appendParcelEditVertex(session, [0, 0]);
    session = appendParcelEditVertex(session, [4, 0]);
    session = appendParcelEditVertex(session, [4, 4]);
    session = appendParcelEditVertex(session, [0, 4]);
    expect(session.mode).toBe('drawing');
    session = closeParcelEditGeometry(session);
    expect(session.mode).toBe('ready-to-commit');

    session = insertParcelEditVertex(session, 0, [2, 0]);
    expect(session.geometry.vertices[1]).toEqual([2, 0]);
    session = updateParcelEditVertex(session, 1, [2, -1]);
    expect(session.geometry.vertices[1]).toEqual([2, -1]);
    session = deleteParcelEditVertex(session, 1);
    session = moveEntireParcelGeometry(session, 10, 20);
    expect(session.geometry.vertices[0]).toEqual([10, 20]);
    session = restoreOriginalParcelGeometry(session);
    expect(session.geometry.vertices).toEqual([]);
    expect(session.geometry.closed).toBe(false);

    session = redoParcelEdit(undoParcelEdit(session));
    expect(session.geometry.vertices).toEqual([]);

    session = undoParcelEdit(session);
    const commit = prepareParcelEditCommit(session, currentFor(session));
    expect(commit.parcelId).toBe('new-parcel');
    expect(commit.isNewParcel).toBe(true);
    expect(commit.polygon[0]).toEqual(commit.polygon[commit.polygon.length - 1]);
  });

  it('coalesces multiple vertex-drag previews into one logical undo step', () => {
    let session = startExistingSession();
    const originalGeometry = session.geometry;
    session = beginParcelVertexDrag(session, 1);
    expect(Object.isFrozen(session.interaction)).toBe(true);
    session = previewParcelVertexDrag(session, [5, 0]);
    session = previewParcelVertexDrag(session, [6, 0]);
    session = previewParcelVertexDrag(session, [7, 0]);
    expect(session.history.past).toHaveLength(0);
    session = finishParcelPointerInteraction(session);
    expect(session.history.past).toHaveLength(1);
    expect(session.geometry.vertices[1]).toEqual([7, 0]);

    session = undoParcelEdit(session);
    expect(session.geometry).toBe(originalGeometry);
    session = redoParcelEdit(session);
    expect(session.geometry.vertices[1]).toEqual([7, 0]);
  });

  it('coalesces polygon movement and can cancel a pointer interaction without history', () => {
    let session = startExistingSession();
    const original = session.geometry;
    session = beginParcelPolygonMove(session);
    session = previewParcelPolygonMove(session, 2, -3);
    session = previewParcelPolygonMove(session, 4, -5);
    expect(session.geometry.vertices[0]).toEqual([4, -5]);
    session = cancelParcelPointerInteraction(session);
    expect(session.geometry).toBe(original);
    expect(session.history.past).toHaveLength(0);

    session = beginParcelPolygonMove(session);
    session = previewParcelPolygonMove(session, 4, -5);
    session = finishParcelPointerInteraction(session);
    expect(session.history.past).toHaveLength(1);
    expect(session.geometry.vertices[0]).toEqual([4, -5]);
  });

  it('bounds immutable history by entry and coordinate budgets and invalidates redo', () => {
    let session = startExistingSession();
    for (let index = 0; index < 100; index += 1) {
      session = updateParcelEditVertex(session, 1, [4 + index + 1, 0]);
    }
    expect(session.history.past.length).toBeLessThanOrEqual(MAX_PARCEL_EDIT_HISTORY_ENTRIES);
    expect(session.history.storedCoordinateCount).toBeLessThanOrEqual(
      MAX_PARCEL_EDIT_HISTORY_COORDINATES,
    );
    expect(parcelEditSessionStoredCoordinateCount(session)).toBeLessThanOrEqual(
      MAX_PARCEL_EDIT_SESSION_COORDINATES,
    );
    expect(Object.isFrozen(session.history.past)).toBe(true);

    session = undoParcelEdit(session);
    expect(session.history.future.length).toBe(1);
    session = updateParcelEditVertex(session, 1, [500, 0]);
    expect(session.history.future).toHaveLength(0);
  });

  it('uses opt-in snap modes, visible preview state, and reversible snapped geometry', () => {
    let session = startExistingSession();
    const snap = selectedSourceCellSnapCandidate({ values: [2, 0, 10, 0, -2, 20] }, 3, 4);
    expect(() => applyParcelSnapToVertex(session, 0, snap)).toThrow('not enabled');
    session = configureParcelSnapping(session, ['selected-source-cell'], 10);
    session = previewParcelSnapCandidate(session, snap);
    expect(session.mode).toBe('snap-preview');
    expect(session.snapping.previewCandidateId).toBe(snap.id);
    session = applyParcelSnapToVertex(session, 0, snap);
    expect(session.geometry.vertices[0]).toEqual([16, 12]);
    expect(session.snapping.previewCandidateId).toBeNull();
    session = undoParcelEdit(session);
    expect(session.geometry.vertices[0]).toEqual([0, 0]);
  });

  it('rejects stale project, same-ID reopen, revision, parcel, and mapping states', () => {
    const session = startExistingSession();
    const current = currentFor(session, existingParcel());
    expect(parcelEditStaleReason(session, current)).toBeNull();
    expect(parcelEditStaleReason(session, { ...current, projectId: 'other' })).toContain(
      'active project changed',
    );
    expect(
      parcelEditStaleReason(session, {
        ...current,
        projectSessionGeneration: current.projectSessionGeneration + 1,
      }),
    ).toContain('reopened or replaced');
    expect(
      parcelEditStaleReason(session, {
        ...current,
        projectContentRevision: current.projectContentRevision + 1,
      }),
    ).toContain('project changed');
    expect(
      parcelEditStaleReason(session, { ...current, mappingCompatibilityFingerprint: 'different' }),
    ).toContain('mapping became incompatible');
    expect(parcelEditStaleReason(session, { ...current, parcel: null })).toContain('deleted');

    const changed = createParcel({
      ...existingParcel(),
      polygon: [
        [0, 0],
        [5, 0],
        [4, 4],
        [0, 4],
        [0, 0],
      ],
    });
    expect(parcelEditStaleReason(session, { ...current, parcel: changed })).toContain(
      'geometry changed',
    );
    expect(() => prepareParcelEditCommit(session, { ...current, parcel: null })).toThrow(
      'deleted or replaced',
    );
  });

  it('keeps the caller-owned parcel byte-equivalent when editing is cancelled', () => {
    const parcel = existingParcel();
    const before = JSON.stringify(parcel);
    let session = startExistingSession(parcel);
    session = updateParcelEditVertex(session, 1, [20, 0]);
    session = deleteParcelEditVertex(session, 2);
    const result = cancelParcelEditSession(session);

    expect(result.status).toBe('cancelled');
    expect(JSON.stringify(parcel)).toBe(before);
    expect(parcel.polygon[1]).toEqual([4, 0]);
  });

  it('preserves selection-only state without adding geometry history', () => {
    let session = startExistingSession();
    session = selectParcelEditVertex(session, 2);
    expect(session.selectedVertexIndex).toBe(2);
    expect(session.mode).toBe('vertex-select');
    expect(session.history.past).toHaveLength(0);
  });
});

function startNewSession() {
  return startParcelEditSession({
    editSessionId: 'edit-new',
    projectId: 'project-1',
    projectSessionGeneration: 7,
    startingProjectContentRevision: 11,
    mapping: {
      startedTerrainLayerId: 'terrain-source',
      compatibilityFingerprint: 'fnv1a64:mapping',
    },
    newParcelDraftId: 'new-parcel',
  });
}

function startExistingSession(parcel = existingParcel()) {
  return startParcelEditSession({
    editSessionId: 'edit-existing',
    projectId: 'project-1',
    projectSessionGeneration: 7,
    startingProjectContentRevision: 11,
    mapping: {
      startedTerrainLayerId: 'terrain-source',
      compatibilityFingerprint: 'fnv1a64:mapping',
    },
    parcel,
  });
}

function currentFor(
  session: ReturnType<typeof startParcelEditSession>,
  parcel: ReturnType<typeof existingParcel> | null = null,
) {
  return {
    projectId: session.projectId,
    projectSessionGeneration: session.projectSessionGeneration,
    projectContentRevision: session.startingProjectContentRevision,
    mappingCompatibilityFingerprint: session.mapping.compatibilityFingerprint,
    parcel,
  };
}

function existingParcel() {
  return createParcel({
    id: 'parcel-existing',
    name: 'Existing parcel',
    polygon: [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ],
    status: 'active',
    createdAt: '2026-08-12T00:00:00.000Z',
    updatedAt: '2026-08-12T00:00:00.000Z',
  });
}
