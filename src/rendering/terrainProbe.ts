import { calculateAspectAt, calculateSlopeAt, type CalculationResult } from '../domain/analysis';
import type { TerrainDataset } from '../domain/terrain';
import type { RenderTransform } from './terrainDisplay';
import { gridToProject, type ProjectCoordinate } from './affineTransform';

export interface SourceCell {
  readonly row: number;
  readonly column: number;
  readonly index: number;
}

export interface TerrainProbeResult {
  readonly cell: SourceCell;
  readonly projectCoordinate: ProjectCoordinate | null;
  readonly elevation: number | null;
  readonly noData: boolean;
  readonly slopeDegrees: CalculationResult<number>;
  /** Aspect is the steepest downslope direction, clockwise from project north. */
  readonly aspectDegrees: CalculationResult<number>;
  readonly warnings: readonly string[];
}

export function mapMeshLocalPointToSourceCell(
  localX: number,
  localY: number,
  transform: Pick<RenderTransform, 'width' | 'height'>,
  dataset: Pick<TerrainDataset, 'width' | 'height'>,
): SourceCell {
  const normalizedColumn = clamp01(localX / transform.width + 0.5);
  const normalizedRow = clamp01(0.5 - localY / transform.height);
  const column = Math.round(normalizedColumn * (dataset.width - 1));
  const row = Math.round(normalizedRow * (dataset.height - 1));
  return Object.freeze({ row, column, index: row * dataset.width + column });
}

export function probeTerrainAtLocalPoint(
  dataset: TerrainDataset,
  transform: Pick<RenderTransform, 'width' | 'height'>,
  localX: number,
  localY: number,
): TerrainProbeResult {
  const cell = mapMeshLocalPointToSourceCell(localX, localY, transform, dataset);
  const noData =
    dataset.noData.mask[cell.index] || !Number.isFinite(dataset.elevations[cell.index]);
  const warnings: string[] = [];
  let projectCoordinate: ProjectCoordinate | null = null;

  if (dataset.georeferencing.transform.status === 'known') {
    projectCoordinate = gridToProject(
      dataset.georeferencing.transform.value,
      cell.column,
      cell.row,
    );
  } else {
    warnings.push(
      `Project coordinates are unavailable because the affine transform is ${dataset.georeferencing.transform.status}.`,
    );
  }

  if (dataset.crs.status !== 'known') {
    warnings.push(`CRS is ${dataset.crs.status}; coordinates are not authoritative.`);
  }
  if (dataset.horizontalUnits.status !== 'known') {
    warnings.push(`Horizontal units are ${dataset.horizontalUnits.status}.`);
  }
  if (dataset.elevationUnits.status !== 'known') {
    warnings.push(`Elevation units are ${dataset.elevationUnits.status}.`);
  }

  return Object.freeze({
    cell,
    projectCoordinate,
    elevation: noData ? null : dataset.elevations[cell.index],
    noData,
    slopeDegrees: noData
      ? ({ status: 'unavailable', warning: 'Slope is unavailable at a no-data cell.' } as const)
      : calculateSlopeAt(dataset, cell.column, cell.row),
    aspectDegrees: noData
      ? ({ status: 'unavailable', warning: 'Aspect is unavailable at a no-data cell.' } as const)
      : calculateAspectAt(dataset, cell.column, cell.row),
    warnings: Object.freeze(warnings),
  });
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}
