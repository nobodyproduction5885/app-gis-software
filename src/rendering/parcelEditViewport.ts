import type { ProjectCoordinate } from '../domain/parcel';
import type { TerrainDataset } from '../domain/terrain';
import type { ParcelGraphicalEditMapping } from './parcelEditMapping';
import { gridToProject, projectToGrid } from './affineTransform';
import {
  createTerrainNorthUpProjection,
  terrainGridToWorld,
  terrainWorldToGrid,
  type TerrainNorthUpProjection,
} from './terrainNorthUpProjection';

export const PARCEL_EDIT_VIEWBOX_WIDTH = 800;
export const PARCEL_EDIT_VIEWBOX_HEIGHT = 560;
export const PARCEL_EDIT_VIEWPORT_PADDING = 32;

export interface ParcelEditViewport {
  readonly projection: 'project-north-up' | 'terrain-surface';
  readonly width: number;
  readonly height: number;
  readonly padding: number;
  readonly projectBounds: {
    readonly west: number;
    readonly south: number;
    readonly east: number;
    readonly north: number;
  };
  readonly terrainFootprint: readonly ProjectCoordinate[];
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly terrainSurface?: {
    readonly transform: Extract<ParcelGraphicalEditMapping, { status: 'available' }>['transform'];
    readonly sourceWidth: number;
    readonly sourceHeight: number;
    readonly renderedWidth: number;
    readonly renderedHeight: number;
    readonly projection: TerrainNorthUpProjection;
  };
}

/** Creates a north-up (positive project y points up) orthographic edit viewport. */
export function createParcelEditViewport(
  mapping: Extract<ParcelGraphicalEditMapping, { status: 'available' }>,
  width = PARCEL_EDIT_VIEWBOX_WIDTH,
  height = PARCEL_EDIT_VIEWBOX_HEIGHT,
  padding = PARCEL_EDIT_VIEWPORT_PADDING,
): ParcelEditViewport {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Parcel edit viewport dimensions must be positive finite values.');
  }
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= width || padding * 2 >= height) {
    throw new Error('Parcel edit viewport padding must leave a positive drawing area.');
  }
  const maximumColumn = mapping.width - 1;
  const maximumRow = mapping.height - 1;
  const corners = [
    gridToProject(mapping.transform, 0, 0),
    gridToProject(mapping.transform, maximumColumn, 0),
    gridToProject(mapping.transform, maximumColumn, maximumRow),
    gridToProject(mapping.transform, 0, maximumRow),
  ].map(({ x, y }) => Object.freeze([x, y]) as ProjectCoordinate);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const west = Math.min(...xs);
  const east = Math.max(...xs);
  const south = Math.min(...ys);
  const north = Math.max(...ys);
  const projectWidth = east - west;
  const projectHeight = north - south;
  if (!(projectWidth > 0) || !(projectHeight > 0)) {
    throw new Error('Parcel edit terrain footprint must have positive projected extent.');
  }
  const scale = Math.min(
    (width - padding * 2) / projectWidth,
    (height - padding * 2) / projectHeight,
  );
  const renderedWidth = projectWidth * scale;
  const renderedHeight = projectHeight * scale;
  const offsetX = (width - renderedWidth) / 2;
  const offsetY = (height - renderedHeight) / 2;
  return Object.freeze({
    projection: 'project-north-up',
    width,
    height,
    padding,
    projectBounds: Object.freeze({ west, south, east, north }),
    terrainFootprint: Object.freeze(corners),
    scale,
    offsetX,
    offsetY,
  });
}

/**
 * Matches the real TerrainViewer orthographic fit. Project coordinates are
 * converted through the complete affine transform into the renderer's grid
 * plane, so rotated and skewed rasters stay aligned with the visible surface.
 */
export function createTerrainSurfaceParcelEditViewport(
  mapping: Extract<ParcelGraphicalEditMapping, { status: 'available' }>,
  terrain: TerrainDataset,
  surfaceWidth: number,
  surfaceHeight: number,
): ParcelEditViewport {
  if (!(surfaceWidth > 0) || !(surfaceHeight > 0)) {
    throw new Error('Integrated parcel edit surface dimensions must be positive.');
  }
  const columns = Math.max(terrain.width - 1, 1);
  const rows = Math.max(terrain.height - 1, 1);
  const sourceWidth =
    terrain.georeferencing.cellSize.status === 'known'
      ? terrain.georeferencing.cellSize.value.x * columns
      : columns;
  const sourceHeight =
    terrain.georeferencing.cellSize.status === 'known'
      ? terrain.georeferencing.cellSize.value.y * rows
      : rows;
  const maximum = Math.max(sourceWidth, sourceHeight, 1);
  const renderedWidth = (sourceWidth / maximum) * 100;
  const renderedHeight = (sourceHeight / maximum) * 100;
  const projection = createTerrainNorthUpProjection(
    terrain,
    { width: renderedWidth, height: renderedHeight },
    surfaceWidth / surfaceHeight,
  );

  const base = createParcelEditViewport(mapping, surfaceWidth, surfaceHeight, 0);
  return Object.freeze({
    ...base,
    projection: 'terrain-surface',
    width: projection.halfWidth * 2,
    height: projection.halfHeight * 2,
    padding: 0,
    offsetX: 0,
    offsetY: 0,
    scale: 1,
    terrainSurface: Object.freeze({
      transform: mapping.transform,
      sourceWidth: mapping.width,
      sourceHeight: mapping.height,
      renderedWidth,
      renderedHeight,
      projection,
    }),
  });
}

export function projectCoordinateToParcelViewport(
  viewport: ParcelEditViewport,
  coordinate: ProjectCoordinate,
): { readonly x: number; readonly y: number } {
  if (!Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) {
    throw new Error('Parcel project coordinate must contain finite values.');
  }
  if (viewport.projection === 'terrain-surface' && viewport.terrainSurface) {
    const mapped = projectToGrid(viewport.terrainSurface.transform, coordinate[0], coordinate[1]);
    if (mapped.status === 'unavailable') throw new Error(mapped.warning);
    const world = terrainGridToWorld(
      {
        width: viewport.terrainSurface.sourceWidth,
        height: viewport.terrainSurface.sourceHeight,
      },
      {
        width: viewport.terrainSurface.renderedWidth,
        height: viewport.terrainSurface.renderedHeight,
      },
      mapped.value.column,
      mapped.value.row,
    );
    const projection = viewport.terrainSurface.projection;
    return Object.freeze({
      x: projection.halfWidth + world.x * projection.right.x + world.z * projection.right.z,
      y: projection.halfHeight - (world.x * projection.up.x + world.z * projection.up.z),
    });
  }
  return Object.freeze({
    x: viewport.offsetX + (coordinate[0] - viewport.projectBounds.west) * viewport.scale,
    y: viewport.offsetY + (viewport.projectBounds.north - coordinate[1]) * viewport.scale,
  });
}

export function parcelViewportToProjectCoordinate(
  viewport: ParcelEditViewport,
  coordinate: { readonly x: number; readonly y: number },
): ProjectCoordinate {
  if (!Number.isFinite(coordinate.x) || !Number.isFinite(coordinate.y)) {
    throw new Error('Parcel viewport coordinate must contain finite values.');
  }
  if (viewport.projection === 'terrain-surface' && viewport.terrainSurface) {
    const projection = viewport.terrainSurface.projection;
    const horizontal = coordinate.x - projection.halfWidth;
    const vertical = projection.halfHeight - coordinate.y;
    const worldX = horizontal * projection.right.x + vertical * projection.up.x;
    const worldZ = horizontal * projection.right.z + vertical * projection.up.z;
    const { column, row } = terrainWorldToGrid(
      {
        width: viewport.terrainSurface.sourceWidth,
        height: viewport.terrainSurface.sourceHeight,
      },
      {
        width: viewport.terrainSurface.renderedWidth,
        height: viewport.terrainSurface.renderedHeight,
      },
      worldX,
      worldZ,
    );
    const project = gridToProject(viewport.terrainSurface.transform, column, row);
    return Object.freeze([project.x, project.y]);
  }
  return Object.freeze([
    viewport.projectBounds.west + (coordinate.x - viewport.offsetX) / viewport.scale,
    viewport.projectBounds.north - (coordinate.y - viewport.offsetY) / viewport.scale,
  ]);
}

export function parcelProjectPath(
  viewport: ParcelEditViewport,
  coordinates: readonly ProjectCoordinate[],
  closed: boolean,
): string {
  if (coordinates.length === 0) return '';
  const points = coordinates.map((coordinate) =>
    projectCoordinateToParcelViewport(viewport, coordinate),
  );
  return `${points.map(({ x, y }, index) => `${index === 0 ? 'M' : 'L'} ${x} ${y}`).join(' ')}${closed ? ' Z' : ''}`;
}

export function clientPointToParcelProjectCoordinate(
  viewport: ParcelEditViewport,
  client: { readonly x: number; readonly y: number },
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
): ProjectCoordinate {
  if (!(bounds.width > 0) || !(bounds.height > 0)) {
    throw new Error('Parcel edit surface has no measurable drawing area.');
  }
  return parcelViewportToProjectCoordinate(viewport, {
    x: ((client.x - bounds.left) / bounds.width) * viewport.width,
    y: ((client.y - bounds.top) / bounds.height) * viewport.height,
  });
}
