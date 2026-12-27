import type { Parcel, ProjectCoordinate } from './parcel';
import type { AffineTransform } from './terrain';
import { gridToProject } from '../rendering/affineTransform';
import type { TerrainDisplayGrid } from '../rendering/terrainDisplay';

export const MAX_PARCEL_SNAP_CANDIDATES = 4_096;
export const MAX_DISPLAY_GRID_SNAP_CANDIDATES_PER_QUERY = 25;
export const DEFAULT_PARCEL_SNAP_TOLERANCE_PIXELS = 12;
export const MAX_PARCEL_SNAP_TOLERANCE_PIXELS = 48;

export type ParcelSnapKind = 'parcel-vertex' | 'display-grid' | 'selected-source-cell';

export interface ParcelSnapCandidate {
  readonly id: string;
  readonly kind: ParcelSnapKind;
  readonly projectCoordinate: ProjectCoordinate;
  readonly parcelId: string | null;
  readonly sourceCell: { readonly column: number; readonly row: number } | null;
  readonly priority: number;
}

export interface ParcelSnapIndex {
  readonly candidates: readonly ParcelSnapCandidate[];
  readonly truncated: boolean;
  readonly candidateBudget: number;
}

export interface ParcelSnapQuery {
  readonly pointer: { readonly x: number; readonly y: number };
  readonly tolerancePixels?: number;
  readonly enabledKinds: readonly ParcelSnapKind[];
  readonly projectToScreen: (
    coordinate: ProjectCoordinate,
  ) => { readonly x: number; readonly y: number } | null;
}

export interface ParcelSnapResult {
  readonly candidate: ParcelSnapCandidate;
  readonly distancePixels: number;
}

export function buildParcelVertexSnapIndex(
  parcels: readonly Pick<Parcel, 'id' | 'polygon'>[],
  selectedParcelId: string | null,
  candidateBudget = MAX_PARCEL_SNAP_CANDIDATES,
): ParcelSnapIndex {
  validateCandidateBudget(candidateBudget);
  const orderedParcels = selectedParcelId
    ? [
        ...parcels.filter((parcel) => parcel.id === selectedParcelId),
        ...parcels.filter((parcel) => parcel.id !== selectedParcelId),
      ]
    : parcels;
  const candidates: ParcelSnapCandidate[] = [];
  let availableCount = 0;
  for (const parcel of orderedParcels) {
    const uniqueVertices =
      parcel.polygon.length > 1 &&
      sameCoordinate(parcel.polygon[0], parcel.polygon[parcel.polygon.length - 1])
        ? parcel.polygon.slice(0, -1)
        : parcel.polygon;
    availableCount += uniqueVertices.length;
    for (
      let index = 0;
      index < uniqueVertices.length && candidates.length < candidateBudget;
      index += 1
    ) {
      candidates.push(
        candidate(
          `parcel:${parcel.id}:vertex:${index}`,
          'parcel-vertex',
          uniqueVertices[index],
          parcel.id,
          null,
          parcel.id === selectedParcelId ? 10 : 20,
        ),
      );
    }
  }
  return Object.freeze({
    candidates: Object.freeze(candidates),
    truncated: availableCount > candidates.length,
    candidateBudget,
  });
}

/**
 * Produces at most a 5x5 neighborhood around the pointer's continuous source-grid
 * coordinate. It never scans the display grid or the full-resolution source grid.
 */
export function displayGridSnapCandidatesNear(
  displayGrid: Pick<TerrainDisplayGrid, 'sourceColumnIndices' | 'sourceRowIndices'>,
  transform: AffineTransform,
  pointerGridCoordinate: { readonly column: number; readonly row: number },
): readonly ParcelSnapCandidate[] {
  if (
    !Number.isFinite(pointerGridCoordinate.column) ||
    !Number.isFinite(pointerGridCoordinate.row)
  ) {
    throw new Error('Snap pointer grid coordinate must contain finite values.');
  }
  const columnCenter = nearestSortedIndex(
    displayGrid.sourceColumnIndices,
    pointerGridCoordinate.column,
  );
  const rowCenter = nearestSortedIndex(displayGrid.sourceRowIndices, pointerGridCoordinate.row);
  if (columnCenter === null || rowCenter === null) return Object.freeze([]);

  const columns = boundedNeighborhood(displayGrid.sourceColumnIndices, columnCenter, 2);
  const rows = boundedNeighborhood(displayGrid.sourceRowIndices, rowCenter, 2);
  const candidates: ParcelSnapCandidate[] = [];
  for (const row of rows) {
    for (const column of columns) {
      const project = gridToProject(transform, column, row);
      candidates.push(
        candidate(
          `display-grid:${column}:${row}`,
          'display-grid',
          [project.x, project.y],
          null,
          { column, row },
          30,
        ),
      );
    }
  }
  if (candidates.length > MAX_DISPLAY_GRID_SNAP_CANDIDATES_PER_QUERY) {
    throw new Error('Display-grid snap candidate neighborhood exceeded its fixed budget.');
  }
  return Object.freeze(candidates);
}

export function selectedSourceCellSnapCandidate(
  transform: AffineTransform,
  column: number,
  row: number,
): ParcelSnapCandidate {
  if (!Number.isInteger(column) || column < 0 || !Number.isInteger(row) || row < 0) {
    throw new Error('Selected source-cell coordinates must be non-negative integers.');
  }
  const project = gridToProject(transform, column, row);
  return candidate(
    `selected-source-cell:${column}:${row}`,
    'selected-source-cell',
    [project.x, project.y],
    null,
    { column, row },
    0,
  );
}

export function findParcelSnap(
  candidates: readonly ParcelSnapCandidate[],
  query: ParcelSnapQuery,
): ParcelSnapResult | null {
  if (candidates.length > MAX_PARCEL_SNAP_CANDIDATES) {
    throw new Error(
      `Snap query exceeds the ${MAX_PARCEL_SNAP_CANDIDATES.toLocaleString()}-candidate budget.`,
    );
  }
  if (!Number.isFinite(query.pointer.x) || !Number.isFinite(query.pointer.y)) {
    throw new Error('Snap pointer must contain finite screen coordinates.');
  }
  const tolerance = query.tolerancePixels ?? DEFAULT_PARCEL_SNAP_TOLERANCE_PIXELS;
  if (
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    tolerance > MAX_PARCEL_SNAP_TOLERANCE_PIXELS
  ) {
    throw new Error(
      `Snap tolerance must be between 0 and ${MAX_PARCEL_SNAP_TOLERANCE_PIXELS} pixels.`,
    );
  }
  const enabledKinds = new Set(query.enabledKinds);
  let best: ParcelSnapResult | null = null;
  for (const entry of candidates) {
    if (!enabledKinds.has(entry.kind)) continue;
    const screen = query.projectToScreen(entry.projectCoordinate);
    if (!screen || !Number.isFinite(screen.x) || !Number.isFinite(screen.y)) continue;
    const distancePixels = Math.hypot(screen.x - query.pointer.x, screen.y - query.pointer.y);
    if (distancePixels > tolerance) continue;
    const result = Object.freeze({ candidate: entry, distancePixels });
    if (!best || compareSnapResults(result, best) < 0) best = result;
  }
  return best;
}

export function mergeBoundedSnapCandidates(
  groups: readonly (readonly ParcelSnapCandidate[])[],
  candidateBudget = MAX_PARCEL_SNAP_CANDIDATES,
): ParcelSnapIndex {
  validateCandidateBudget(candidateBudget);
  const candidates: ParcelSnapCandidate[] = [];
  let availableCount = 0;
  for (const group of groups) {
    availableCount += group.length;
    for (const entry of group) {
      if (candidates.length >= candidateBudget) break;
      candidates.push(entry);
    }
  }
  return Object.freeze({
    candidates: Object.freeze(candidates),
    truncated: availableCount > candidates.length,
    candidateBudget,
  });
}

function candidate(
  id: string,
  kind: ParcelSnapKind,
  coordinate: ProjectCoordinate,
  parcelId: string | null,
  sourceCell: { readonly column: number; readonly row: number } | null,
  priority: number,
): ParcelSnapCandidate {
  if (!Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) {
    throw new Error('Snap candidate project coordinate must contain finite values.');
  }
  return Object.freeze({
    id,
    kind,
    projectCoordinate: Object.freeze([coordinate[0], coordinate[1]]) as ProjectCoordinate,
    parcelId,
    sourceCell: sourceCell ? Object.freeze({ ...sourceCell }) : null,
    priority,
  });
}

function compareSnapResults(first: ParcelSnapResult, second: ParcelSnapResult): number {
  const distanceDifference = first.distancePixels - second.distancePixels;
  if (Math.abs(distanceDifference) > Number.EPSILON * 64) return distanceDifference;
  if (first.candidate.priority !== second.candidate.priority) {
    return first.candidate.priority - second.candidate.priority;
  }
  const kindOrder: readonly ParcelSnapKind[] = [
    'selected-source-cell',
    'parcel-vertex',
    'display-grid',
  ];
  const kindDifference =
    kindOrder.indexOf(first.candidate.kind) - kindOrder.indexOf(second.candidate.kind);
  if (kindDifference !== 0) return kindDifference;
  return first.candidate.id.localeCompare(second.candidate.id);
}

function validateCandidateBudget(value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > MAX_PARCEL_SNAP_CANDIDATES) {
    throw new Error(
      `Snap candidate budget must be an integer from 1 to ${MAX_PARCEL_SNAP_CANDIDATES.toLocaleString()}.`,
    );
  }
}

function nearestSortedIndex(values: readonly number[], target: number): number | null {
  if (values.length === 0) return null;
  let low = 0;
  let high = values.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (values[middle] < target) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return 0;
  const previous = low - 1;
  return Math.abs(values[previous] - target) <= Math.abs(values[low] - target) ? previous : low;
}

function boundedNeighborhood(
  values: readonly number[],
  centerIndex: number,
  radius: number,
): readonly number[] {
  return values.slice(
    Math.max(0, centerIndex - radius),
    Math.min(values.length, centerIndex + radius + 1),
  );
}

function sameCoordinate(first: ProjectCoordinate, second: ProjectCoordinate): boolean {
  return first[0] === second[0] && first[1] === second[1];
}
