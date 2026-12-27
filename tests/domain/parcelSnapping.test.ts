import { describe, expect, it } from 'vitest';
import { createParcel } from '../../src/domain/parcel';
import {
  buildParcelVertexSnapIndex,
  displayGridSnapCandidatesNear,
  findParcelSnap,
  MAX_DISPLAY_GRID_SNAP_CANDIDATES_PER_QUERY,
  MAX_PARCEL_SNAP_CANDIDATES,
  mergeBoundedSnapCandidates,
  selectedSourceCellSnapCandidate,
  type ParcelSnapCandidate,
} from '../../src/domain/parcelSnapping';

describe('bounded parcel snapping', () => {
  it('prioritizes selected parcel vertices while enforcing the spatial-index budget', () => {
    const selected = parcel('selected', 100);
    const other = parcel('other', 0);
    const index = buildParcelVertexSnapIndex([other, selected], 'selected', 5);
    expect(index.candidates[0].parcelId).toBe('selected');
    expect(
      index.candidates.slice(0, 4).every((candidate) => candidate.parcelId === 'selected'),
    ).toBe(true);
    expect(index.candidates).toHaveLength(5);
    expect(index.truncated).toBe(true);
  });

  it('builds only a bounded local display-grid neighborhood including edge rows and columns', () => {
    const displayGrid = {
      sourceColumnIndices: [0, 10, 20, 30, 40, 50, 60],
      sourceRowIndices: [0, 5, 10, 15, 20, 25, 30],
    };
    const center = displayGridSnapCandidatesNear(
      displayGrid,
      { values: [2, 0.5, 100, 0.25, -3, 200] },
      { column: 31, row: 14 },
    );
    expect(center.length).toBeLessThanOrEqual(MAX_DISPLAY_GRID_SNAP_CANDIDATES_PER_QUERY);
    expect(center).toHaveLength(25);
    expect(center.map((entry) => entry.sourceCell)).toContainEqual({ column: 30, row: 15 });

    const edge = displayGridSnapCandidatesNear(
      displayGrid,
      { values: [1, 0, 0, 0, 1, 0] },
      { column: -100, row: 1_000 },
    );
    expect(edge.map((entry) => entry.sourceCell)).toContainEqual({ column: 0, row: 30 });
    expect(edge.length).toBeLessThanOrEqual(9);
  });

  it('creates the exact selected full-resolution source-cell candidate', () => {
    const candidate = selectedSourceCellSnapCandidate(
      { values: [2, 0.5, 100, 0.25, -3, 200] },
      7,
      11,
    );
    expect(candidate.kind).toBe('selected-source-cell');
    expect(candidate.sourceCell).toEqual({ column: 7, row: 11 });
    expect(candidate.projectCoordinate).toEqual([119.5, 168.75]);
  });

  it('uses screen-space tolerance and deterministic distance, priority, kind, and ID tie-breaking', () => {
    const candidates: ParcelSnapCandidate[] = [
      snapCandidate('z-parcel', 'parcel-vertex', [10, 10], 10),
      snapCandidate('a-parcel', 'parcel-vertex', [10, 10], 10),
      snapCandidate('source-cell', 'selected-source-cell', [10, 10], 0),
      snapCandidate('nearer', 'display-grid', [9, 10], 30),
    ];
    const result = findParcelSnap(candidates, {
      pointer: { x: 10, y: 10 },
      tolerancePixels: 12,
      enabledKinds: ['parcel-vertex', 'display-grid', 'selected-source-cell'],
      projectToScreen: ([x, y]) => ({ x, y }),
    });
    expect(result?.candidate.id).toBe('source-cell');

    const withoutSource = findParcelSnap(candidates, {
      pointer: { x: 10, y: 10 },
      tolerancePixels: 12,
      enabledKinds: ['parcel-vertex'],
      projectToScreen: ([x, y]) => ({ x, y }),
    });
    expect(withoutSource?.candidate.id).toBe('a-parcel');

    expect(
      findParcelSnap(candidates, {
        pointer: { x: 100, y: 100 },
        tolerancePixels: 2,
        enabledKinds: ['parcel-vertex', 'display-grid', 'selected-source-cell'],
        projectToScreen: ([x, y]) => ({ x, y }),
      }),
    ).toBeNull();
  });

  it('merges candidate sources in explicit priority order and rejects unbounded queries', () => {
    const source = selectedSourceCellSnapCandidate({ values: [1, 0, 0, 0, 1, 0] }, 1, 1);
    const vertices = buildParcelVertexSnapIndex([parcel('p', 0)], null).candidates;
    const merged = mergeBoundedSnapCandidates([[source], vertices], 3);
    expect(merged.candidates[0]).toBe(source);
    expect(merged.candidates).toHaveLength(3);
    expect(merged.truncated).toBe(true);

    expect(() =>
      findParcelSnap(
        Array.from({ length: MAX_PARCEL_SNAP_CANDIDATES + 1 }, () => source),
        {
          pointer: { x: 0, y: 0 },
          enabledKinds: ['selected-source-cell'],
          projectToScreen: () => ({ x: 0, y: 0 }),
        },
      ),
    ).toThrow('candidate budget');
  });
});

function parcel(id: string, offset: number) {
  return createParcel({
    id,
    name: id,
    polygon: [
      [offset, 0],
      [offset + 4, 0],
      [offset + 4, 4],
      [offset, 4],
      [offset, 0],
    ],
    status: 'active',
    createdAt: '2026-08-12T00:00:00.000Z',
    updatedAt: '2026-08-12T00:00:00.000Z',
  });
}

function snapCandidate(
  id: string,
  kind: ParcelSnapCandidate['kind'],
  coordinate: readonly [number, number],
  priority: number,
): ParcelSnapCandidate {
  return Object.freeze({
    id,
    kind,
    projectCoordinate: Object.freeze([...coordinate]) as readonly [number, number],
    parcelId: kind === 'parcel-vertex' ? id : null,
    sourceCell: null,
    priority,
  });
}
