import { describe, expect, it } from 'vitest';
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
} from '../../src/domain/operationalEditSession';
import { createOperationalFeatureFixture } from '../helpers/operationalFixture';

const startedAt = '2026-08-28T12:00:00.000Z';

describe('explicit operational graphical edit sessions', () => {
  it('edits a line with bounded history, numeric audit, undo/redo, and atomic commit', () => {
    const feature = createOperationalFeatureFixture();
    let session = createOperationalEditSession({
      sessionId: 'operational-edit-1',
      projectId: 'project-fixture',
      projectSessionGeneration: 2,
      projectContentRevision: 8,
      layerId: feature.layerId,
      feature,
      startedAt,
    });
    session = insertOperationalEditCoordinate(session, 1, [500_005, 4_099_995], startedAt);
    session = moveOperationalEditCoordinate(session, 1, [500_006, 4_099_994], startedAt);
    session = moveOperationalEditGeometry(session, 1, -1, startedAt);
    expect(session.draft.coordinates).toEqual([
      [500_001, 4_099_999],
      [500_007, 4_099_993],
      [500_011, 4_099_989],
    ]);
    const undone = undoOperationalEdit(session, startedAt);
    expect(undone.draft.coordinates[0]).toEqual([500_000, 4_100_000]);
    session = redoOperationalEdit(undone, startedAt);
    expect(session.draft.coordinates[0]).toEqual([500_001, 4_099_999]);

    const commit = commitOperationalEditSession(session, {
      projectId: 'project-fixture',
      projectSessionGeneration: 2,
      projectContentRevision: 8,
      layerId: feature.layerId,
      feature,
    });
    expect(commit.audit.valid).toBe(true);
    expect(commit.audit.numericCoordinates).toEqual(session.draft.coordinates);
    expect(commit.geometry.type).toBe('LineString');
    expect(commit.geometryFingerprint).not.toBe(feature.geometryFingerprint);
  });

  it('requires explicit polygon closure and rejects degenerate or stale saves', () => {
    let session = createOperationalEditSession({
      sessionId: 'operational-edit-polygon',
      projectId: 'project-fixture',
      projectSessionGeneration: 2,
      projectContentRevision: 8,
      layerId: 'operational-layer-access',
      feature: null,
      newFeatureId: 'operational-feature-zone',
      geometryKind: 'Polygon',
      startedAt,
    });
    for (const coordinate of [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ] as const) {
      session = appendOperationalEditCoordinate(session, coordinate, startedAt);
    }
    expect(auditOperationalEditDraft(session.draft)).toMatchObject({
      valid: false,
      errors: [expect.stringContaining('deliberately closed')],
    });
    session = setOperationalEditClosed(session, true, startedAt);
    const commit = commitOperationalEditSession(session, {
      projectId: 'project-fixture',
      projectSessionGeneration: 2,
      projectContentRevision: 8,
      layerId: 'operational-layer-access',
      feature: null,
    });
    expect(commit.geometry).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    });
    expect(() =>
      commitOperationalEditSession(session, {
        projectId: 'project-fixture',
        projectSessionGeneration: 2,
        projectContentRevision: 9,
        layerId: 'operational-layer-access',
        feature: null,
      }),
    ).toThrow(/stale/);
  });

  it('supports point placement and line deletion without mutating prior sessions', () => {
    const initial = createOperationalEditSession({
      sessionId: 'operational-edit-point',
      projectId: 'project-fixture',
      projectSessionGeneration: 1,
      projectContentRevision: 1,
      layerId: 'operational-layer-access',
      feature: null,
      newFeatureId: 'operational-feature-gate',
      geometryKind: 'Point',
      startedAt,
    });
    const placed = appendOperationalEditCoordinate(initial, [1, 2], startedAt);
    expect(initial.draft.coordinates).toEqual([]);
    expect(placed.draft.coordinates).toEqual([[1, 2]]);

    const line = createOperationalEditSession({
      sessionId: 'operational-edit-line',
      projectId: 'project-fixture',
      projectSessionGeneration: 1,
      projectContentRevision: 1,
      layerId: 'operational-layer-access',
      feature: createOperationalFeatureFixture(),
      startedAt,
    });
    const degenerate = deleteOperationalEditCoordinate(line, 1, startedAt);
    expect(auditOperationalEditDraft(degenerate.draft).valid).toBe(false);
    expect(() =>
      commitOperationalEditSession(degenerate, {
        projectId: 'project-fixture',
        projectSessionGeneration: 1,
        projectContentRevision: 1,
        layerId: 'operational-layer-access',
        feature: createOperationalFeatureFixture(),
      }),
    ).toThrow(/cannot be saved/);
  });
});
