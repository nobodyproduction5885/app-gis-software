import type { TerrainDataset } from '../domain/terrain';
import { isSingularAffine } from './affineTransform';
import type { RenderTransform } from './terrainDisplay';

export interface TerrainNorthUpProjection {
  readonly right: Readonly<{ x: number; z: number }>;
  readonly up: Readonly<{ x: number; z: number }>;
  readonly halfWidth: number;
  readonly halfHeight: number;
}

/**
 * Creates the shared screen basis used by the real orthographic camera and
 * its parcel interaction overlay. Project +Y is screen up, including rotated
 * and skewed affine rasters; the full rendered rectangle is fitted with the
 * same ten-percent margin used by the ordinary terrain fit.
 */
export function createTerrainNorthUpProjection(
  dataset: TerrainDataset,
  renderTransform: Pick<RenderTransform, 'width' | 'height'>,
  aspect: number,
): TerrainNorthUpProjection {
  if (dataset.georeferencing.transform.status !== 'known') {
    throw new Error('North-up terrain projection requires a known affine transform.');
  }
  const affine = dataset.georeferencing.transform.value;
  if (isSingularAffine(affine)) {
    throw new Error('North-up terrain projection requires an invertible affine transform.');
  }
  const [a, b, , d, e] = affine.values;
  const determinant = a * e - b * d;
  const columnForNorth = -b / determinant;
  const rowForNorth = a / determinant;
  const worldNorthX = (columnForNorth * renderTransform.width) / (dataset.width - 1);
  const worldNorthZ = (rowForNorth * renderTransform.height) / (dataset.height - 1);
  const magnitude = Math.hypot(worldNorthX, worldNorthZ);
  if (!(magnitude > Number.EPSILON) || !Number.isFinite(magnitude)) {
    throw new Error('North-up terrain projection could not establish a finite north direction.');
  }
  const up = Object.freeze({ x: worldNorthX / magnitude, z: worldNorthZ / magnitude });
  const right = Object.freeze({ x: -up.z, z: up.x });
  const corners = [
    [-renderTransform.width / 2, -renderTransform.height / 2],
    [renderTransform.width / 2, -renderTransform.height / 2],
    [renderTransform.width / 2, renderTransform.height / 2],
    [-renderTransform.width / 2, renderTransform.height / 2],
  ] as const;
  const horizontal = corners.map(([x, z]) => x * right.x + z * right.z);
  const vertical = corners.map(([x, z]) => x * up.x + z * up.z);
  let halfWidth = ((Math.max(...horizontal) - Math.min(...horizontal)) / 2) * 1.1;
  let halfHeight = ((Math.max(...vertical) - Math.min(...vertical)) / 2) * 1.1;
  const safeAspect = Math.max(aspect, 0.05);
  halfWidth = Math.max(halfWidth, 0.5);
  halfHeight = Math.max(halfHeight, 0.5);
  if (halfWidth / halfHeight < safeAspect) halfWidth = halfHeight * safeAspect;
  else halfHeight = halfWidth / safeAspect;
  return Object.freeze({ right, up, halfWidth, halfHeight });
}

export function terrainGridToWorld(
  dataset: Pick<TerrainDataset, 'width' | 'height'>,
  renderTransform: Pick<RenderTransform, 'width' | 'height'>,
  column: number,
  row: number,
): Readonly<{ x: number; z: number }> {
  return Object.freeze({
    x: (column / (dataset.width - 1) - 0.5) * renderTransform.width,
    z: (row / (dataset.height - 1) - 0.5) * renderTransform.height,
  });
}

export function terrainWorldToGrid(
  dataset: Pick<TerrainDataset, 'width' | 'height'>,
  renderTransform: Pick<RenderTransform, 'width' | 'height'>,
  x: number,
  z: number,
): Readonly<{ column: number; row: number }> {
  return Object.freeze({
    column: (x / renderTransform.width + 0.5) * (dataset.width - 1),
    row: (z / renderTransform.height + 0.5) * (dataset.height - 1),
  });
}
