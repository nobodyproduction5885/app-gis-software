import * as THREE from 'three';
import type { Parcel } from '../domain/parcel';
import type { TerrainDataset } from '../domain/terrain';
import type { RenderTransform, TerrainDisplayGrid } from './terrainDisplay';
import { projectToGrid } from './affineTransform';

export const PARCEL_OVERLAY_OBJECT_NAME = 'parcel-overlay';
export const MAX_PARCEL_OVERLAY_VERTICES = 50_000;
export const MAX_RENDERER_HELPER_VERTICES = 10_000;
export const MAX_RENDERER_AGGREGATE_VERTICES = 220_000;
export const PARCEL_DRAPE_OFFSET = 0.35;

export interface MappedParcel {
  readonly id: string;
  readonly positions: Float32Array;
  readonly outsideTerrain: boolean;
  readonly partiallyUnavailable: boolean;
}

export interface ParcelOverlayMapping {
  readonly parcels: readonly MappedParcel[];
  readonly warnings: readonly string[];
  readonly vertexCount: number;
  readonly truncated: boolean;
}

export interface ParcelOverlayResult extends ParcelOverlayMapping {
  readonly object: THREE.Group;
}

export function mapParcelsToTerrain(
  parcels: readonly Parcel[],
  dataset: TerrainDataset,
  displayGrid: TerrainDisplayGrid,
  renderTransform: RenderTransform,
  selectedParcelId: string | null = null,
  vertexBudget = MAX_PARCEL_OVERLAY_VERTICES,
): ParcelOverlayMapping {
  if (dataset.georeferencing.transform.status !== 'known') {
    return Object.freeze({
      parcels: Object.freeze([]),
      warnings: Object.freeze([
        `Parcel overlay is unavailable because the terrain affine transform is ${dataset.georeferencing.transform.status}.`,
      ]),
      vertexCount: 0,
      truncated: false,
    });
  }

  const mapped: MappedParcel[] = [];
  const warnings: string[] = [];
  let vertexCount = 0;
  let truncated = false;

  const prioritized = selectedParcelId
    ? [
        ...parcels.filter((parcel) => parcel.id === selectedParcelId),
        ...parcels.filter((parcel) => parcel.id !== selectedParcelId),
      ]
    : parcels;

  for (const parcel of prioritized) {
    const remainingVertices = vertexBudget - vertexCount;
    if (remainingVertices < 2) {
      truncated = true;
      break;
    }
    const positions = new Float32Array(remainingVertices * 3);
    let positionOffset = 0;
    let outsideTerrain = false;
    let partiallyUnavailable = false;
    let unavailableReason: string | null = null;
    const gridRing: Array<{ column: number; row: number }> = [];
    for (const [x, y] of parcel.polygon) {
      const mapped = projectToGrid(dataset.georeferencing.transform.value, x, y);
      if (mapped.status === 'unavailable') {
        unavailableReason = mapped.warning;
        break;
      }
      gridRing.push(mapped.value);
    }

    if (unavailableReason) {
      warnings.push(unavailableReason);
      continue;
    }

    for (let edgeIndex = 0; edgeIndex < gridRing.length - 1; edgeIndex += 1) {
      const start = gridRing[edgeIndex];
      const end = gridRing[edgeIndex + 1];
      const clipped = clipGridSegment(start, end, dataset.width - 1, dataset.height - 1);
      if (!clipped) {
        outsideTerrain = true;
        continue;
      }
      outsideTerrain ||= clipped.clipped;
      const startDisplay = sourceToDisplayCoordinate(displayGrid, clipped.start);
      const endDisplay = sourceToDisplayCoordinate(displayGrid, clipped.end);
      const subdivisions = Math.max(
        1,
        Math.ceil(
          Math.max(
            Math.abs(endDisplay.column - startDisplay.column),
            Math.abs(endDisplay.row - startDisplay.row),
          ) * 2,
        ),
      );
      let previous: ReturnType<typeof displayedTerrainPoint> = null;
      for (let step = 0; step <= subdivisions; step += 1) {
        const fraction = step / subdivisions;
        const point = displayedTerrainPoint(
          displayGrid,
          renderTransform,
          clipped.start.column + (clipped.end.column - clipped.start.column) * fraction,
          clipped.start.row + (clipped.end.row - clipped.start.row) * fraction,
        );
        if (!point) {
          partiallyUnavailable = true;
          previous = null;
          continue;
        }
        if (previous) {
          if (positionOffset / 3 + 2 > remainingVertices) {
            truncated = true;
            break;
          }
          for (const endpoint of [previous, point]) {
            positions[positionOffset] = endpoint.x;
            positions[positionOffset + 1] = endpoint.y;
            positions[positionOffset + 2] = endpoint.z;
            positionOffset += 3;
          }
        }
        previous = point;
      }
      if (truncated) break;
    }

    if (outsideTerrain) {
      warnings.push(
        `Parcel ${parcel.name} extends outside the active terrain extent; outside portions were omitted without changing its stored coordinates.`,
      );
    }
    if (partiallyUnavailable) {
      warnings.push(
        `Parcel ${parcel.name} is partially unavailable where the displayed terrain has no-data; visible spans were split around holes.`,
      );
    }
    if (positionOffset > 0) {
      const parcelPositions = positions.slice(0, positionOffset);
      mapped.push(
        Object.freeze({
          id: parcel.id,
          positions: parcelPositions,
          outsideTerrain,
          partiallyUnavailable,
        }),
      );
      vertexCount += parcelPositions.length / 3;
    }
    if (truncated) break;
  }

  if (truncated) {
    warnings.push(
      `Parcel overlay reached its ${vertexBudget.toLocaleString()}-vertex budget; selected geometry was prioritized and omitted geometry remains in project records.`,
    );
  }

  return Object.freeze({
    parcels: Object.freeze(mapped),
    warnings: Object.freeze([...new Set(warnings)]),
    vertexCount,
    truncated,
  });
}

export function createParcelOverlay(
  parcels: readonly Parcel[],
  selectedParcelId: string | null,
  dataset: TerrainDataset,
  displayGrid: TerrainDisplayGrid,
  renderTransform: RenderTransform,
  opacity: number,
): ParcelOverlayResult {
  const mapping = mapParcelsToTerrain(
    parcels,
    dataset,
    displayGrid,
    renderTransform,
    selectedParcelId,
  );
  const group = new THREE.Group();
  group.name = PARCEL_OVERLAY_OBJECT_NAME;
  group.rotation.x = -Math.PI / 2;

  const normal = mapping.parcels.filter((parcel) => parcel.id !== selectedParcelId);
  const selected = mapping.parcels.filter((parcel) => parcel.id === selectedParcelId);
  const normalObject = createBatchedLineSegments(normal, 0xf4d35e, opacity, 'parcel-lines');
  const selectedObject = createBatchedLineSegments(
    selected,
    0x00d9ff,
    Math.min(1, opacity + 0.1),
    'selected-parcel-lines',
  );
  if (normalObject) group.add(normalObject);
  if (selectedObject) group.add(selectedObject);

  return Object.freeze({ ...mapping, object: group });
}

export function parcelIdFromIntersection(intersection: THREE.Intersection): string | null {
  if (!(intersection.object instanceof THREE.LineSegments)) return null;
  const segmentIds = intersection.object.userData.segmentParcelIds as readonly string[] | undefined;
  if (!segmentIds || intersection.index === undefined) return null;
  return segmentIds[Math.floor(intersection.index / 2)] ?? null;
}

export function updateParcelOverlayOpacity(object: THREE.Object3D, opacity: number): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.LineSegments)) return;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) {
      material.opacity = opacity;
      material.transparent = opacity < 1;
      material.needsUpdate = true;
    }
  });
}

export function disposeParcelOverlay(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.LineSegments)) return;
    child.geometry.dispose();
    child.geometry.deleteAttribute('position');
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) material.dispose();
    child.material = [] as unknown as THREE.Material;
    child.userData.segmentParcelIds = [];
  });
}

function createBatchedLineSegments(
  parcels: readonly MappedParcel[],
  color: number,
  opacity: number,
  name: string,
): THREE.LineSegments | null {
  if (parcels.length === 0) return null;
  const totalComponents = parcels.reduce((sum, parcel) => sum + parcel.positions.length, 0);
  const positions = new Float32Array(totalComponents);
  const segmentParcelIds: string[] = [];
  let offset = 0;
  for (const parcel of parcels) {
    positions.set(parcel.positions, offset);
    offset += parcel.positions.length;
    const segmentCount = parcel.positions.length / 6;
    for (let index = 0; index < segmentCount; index += 1) segmentParcelIds.push(parcel.id);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.LineBasicMaterial({
    color,
    opacity,
    transparent: opacity < 1,
    depthTest: true,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geometry, material);
  lines.name = name;
  lines.userData.segmentParcelIds = Object.freeze(segmentParcelIds);
  lines.renderOrder = 4;
  return lines;
}

interface GridCoordinate {
  readonly column: number;
  readonly row: number;
}

function sourceToDisplayCoordinate(
  displayGrid: TerrainDisplayGrid,
  source: GridCoordinate,
): GridCoordinate {
  return {
    column: locateAxis(displayGrid.sourceColumnIndices, source.column).continuousIndex,
    row: locateAxis(displayGrid.sourceRowIndices, source.row).continuousIndex,
  };
}

function displayedTerrainPoint(
  displayGrid: TerrainDisplayGrid,
  transform: RenderTransform,
  sourceColumn: number,
  sourceRow: number,
): { readonly x: number; readonly y: number; readonly z: number } | null {
  const column = locateAxis(displayGrid.sourceColumnIndices, sourceColumn);
  const row = locateAxis(displayGrid.sourceRowIndices, sourceRow);
  const topLeft = row.lower * displayGrid.width + column.lower;
  const topRight = topLeft + 1;
  const bottomLeft = (row.lower + 1) * displayGrid.width + column.lower;
  const bottomRight = bottomLeft + 1;
  const tx = column.fraction;
  const ty = row.fraction;
  const triangle =
    tx + ty <= 1
      ? [
          [topLeft, 1 - tx - ty],
          [bottomLeft, ty],
          [topRight, tx],
        ]
      : [
          [bottomLeft, 1 - tx],
          [bottomRight, tx + ty - 1],
          [topRight, 1 - ty],
        ];
  if (
    triangle.some(
      ([index, weight]) =>
        weight > Number.EPSILON &&
        (displayGrid.noDataMask[index] || !Number.isFinite(displayGrid.elevations[index])),
    )
  ) {
    return null;
  }
  const elevation = triangle.reduce(
    (sum, [index, weight]) => sum + displayGrid.elevations[index] * weight,
    0,
  );
  return {
    x: (sourceColumn / (displayGrid.sourceWidth - 1) - 0.5) * transform.width,
    y: (0.5 - sourceRow / (displayGrid.sourceHeight - 1)) * transform.height,
    z: (elevation - transform.elevationOffset) * transform.elevationScale + PARCEL_DRAPE_OFFSET,
  };
}

function locateAxis(
  indices: readonly number[],
  value: number,
): { readonly lower: number; readonly fraction: number; readonly continuousIndex: number } {
  if (value <= indices[0]) return { lower: 0, fraction: 0, continuousIndex: 0 };
  const last = indices.length - 1;
  if (value >= indices[last]) {
    return { lower: last - 1, fraction: 1, continuousIndex: last };
  }
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (indices[middle] <= value) low = middle;
    else high = middle;
  }
  const fraction = (value - indices[low]) / (indices[high] - indices[low]);
  return { lower: low, fraction, continuousIndex: low + fraction };
}

function clipGridSegment(
  start: GridCoordinate,
  end: GridCoordinate,
  maximumColumn: number,
  maximumRow: number,
): {
  readonly start: GridCoordinate;
  readonly end: GridCoordinate;
  readonly clipped: boolean;
} | null {
  const deltaColumn = end.column - start.column;
  const deltaRow = end.row - start.row;
  let entering = 0;
  let leaving = 1;
  for (const [p, q] of [
    [-deltaColumn, start.column],
    [deltaColumn, maximumColumn - start.column],
    [-deltaRow, start.row],
    [deltaRow, maximumRow - start.row],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const ratio = q / p;
    if (p < 0) entering = Math.max(entering, ratio);
    else leaving = Math.min(leaving, ratio);
    if (entering > leaving) return null;
  }
  return {
    start: {
      column: start.column + deltaColumn * entering,
      row: start.row + deltaRow * entering,
    },
    end: {
      column: start.column + deltaColumn * leaving,
      row: start.row + deltaRow * leaving,
    },
    clipped: entering > 0 || leaving < 1,
  };
}
