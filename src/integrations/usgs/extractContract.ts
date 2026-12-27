import type { TerrainDataset } from '../../domain/terrain';
import { USGS_LIMITS } from './constants';
import type { UsgsPreparedExtract } from './types';

const MAXIMUM_CELL_FRACTION_TOLERANCE = 0.01;

export interface UsgsExtractContractValidation {
  readonly warnings: readonly string[];
  readonly actualCellSize: readonly [number, number];
  readonly tolerance: number;
}

export function validateUsgsExtractAgainstPrepared(
  dataset: TerrainDataset,
  prepared: UsgsPreparedExtract,
): UsgsExtractContractValidation {
  if (dataset.width !== prepared.width || dataset.height !== prepared.height)
    throw new Error('Returned GeoTIFF dimensions do not match the confirmed prepared extract.');
  const cells = dataset.width * dataset.height;
  if (!Number.isSafeInteger(cells) || cells > USGS_LIMITS.maximumTerrainCells)
    throw new Error('Returned GeoTIFF exceeds the terrain-cell limit.');

  if (dataset.crs.status !== 'known')
    throw new Error(
      'Returned GeoTIFF CRS is unknown; the confirmed spatial contract cannot be verified.',
    );
  if (normalizeEpsg(dataset.crs.value.identifier) !== normalizeEpsg(prepared.outputCrs))
    throw new Error(
      `Returned GeoTIFF CRS ${dataset.crs.value.identifier} does not match confirmed ${prepared.outputCrs}.`,
    );
  if (dataset.horizontalUnits.status !== 'known' || dataset.horizontalUnits.value.code !== 'metre')
    throw new Error('Returned GeoTIFF must use known projected metre horizontal units.');
  if (dataset.georeferencing.transform.status !== 'known')
    throw new Error('Returned GeoTIFF has no known affine transform.');
  if (dataset.georeferencing.cellSize.status !== 'known')
    throw new Error('Returned GeoTIFF has no known physical cell spacing.');

  const transform = dataset.georeferencing.transform.value.values;
  if (transform.some((value) => !Number.isFinite(value)))
    throw new Error('Returned GeoTIFF affine transform contains non-finite values.');
  const determinant = transform[0] * transform[4] - transform[1] * transform[3];
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= Number.EPSILON)
    throw new Error('Returned GeoTIFF affine transform is singular.');
  const { x, y } = dataset.georeferencing.cellSize.value;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0)
    throw new Error('Returned GeoTIFF cell spacing must be finite and positive.');
  if (dataset.bounds.status !== 'known') throw new Error('Returned GeoTIFF bounds are unknown.');
  if (
    dataset.source.selectedBand !== 1 ||
    dataset.source.sampleType.status !== 'known' ||
    dataset.source.sampleType.value !== '32-bit floating point'
  )
    throw new Error('Returned GeoTIFF must contain Float32 elevation samples in band 1.');

  for (let index = 0; index < cells; index += 1) {
    const missing = dataset.noData.mask[index];
    const elevation = dataset.elevations[index];
    if (missing !== !Number.isFinite(elevation))
      throw new Error('Returned GeoTIFF no-data mask and elevation values are inconsistent.');
    if (!missing && !Number.isFinite(elevation))
      throw new Error('Returned GeoTIFF contains a non-finite valid elevation.');
  }

  const tolerance = Math.max(1e-7, Math.max(x, y) * MAXIMUM_CELL_FRACTION_TOLERANCE);
  const affineBounds = boundsFromTransform(transform, dataset.width, dataset.height);
  assertBoundsClose(dataset.bounds.value, affineBounds, tolerance, 'affine transform');
  const exportBounds = prepared.extent;
  assertBoundsClose(dataset.bounds.value, exportBounds, tolerance, 'ImageServer export response');

  assertSpacingClose(x, prepared.actualCellSize[0], tolerance, 'prepared x cell size');
  assertSpacingClose(y, prepared.actualCellSize[1], tolerance, 'prepared y cell size');

  const warnings: string[] = [];
  const exactValues = [
    ...Object.values(dataset.bounds.value).map(
      (value, index) => value - Object.values(exportBounds)[index],
    ),
    x - prepared.actualCellSize[0],
    y - prepared.actualCellSize[1],
  ];
  if (exactValues.some((difference) => Math.abs(difference) > 1e-9))
    warnings.push(
      `Provider extent or spacing rounding was accepted within ${MAXIMUM_CELL_FRACTION_TOLERANCE} of one output cell.`,
    );
  return Object.freeze({
    warnings: Object.freeze(warnings),
    actualCellSize: Object.freeze([x, y]) as readonly [number, number],
    tolerance,
  });
}

function normalizeEpsg(value: string): string {
  const match = value.trim().match(/^EPSG:(\d+)$/i);
  if (!match)
    throw new Error(`Unsupported CRS identifier ${value}; an EPSG identifier is required.`);
  return `EPSG:${Number(match[1])}`;
}

function boundsFromTransform(
  transform: readonly [number, number, number, number, number, number],
  width: number,
  height: number,
) {
  const [a, b, c, d, e, f] = transform;
  const corners = [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].map(([column, row]) => [a * column + b * row + c, d * column + e * row + f]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return {
    west: Math.min(...xs),
    south: Math.min(...ys),
    east: Math.max(...xs),
    north: Math.max(...ys),
  };
}

function assertBoundsClose(
  actual: {
    readonly west: number;
    readonly south: number;
    readonly east: number;
    readonly north: number;
  },
  expected: {
    readonly west: number;
    readonly south: number;
    readonly east: number;
    readonly north: number;
  },
  tolerance: number,
  label: string,
): void {
  for (const key of ['west', 'south', 'east', 'north'] as const) {
    if (Math.abs(actual[key] - expected[key]) > tolerance)
      throw new Error(`Returned GeoTIFF ${key} bound does not match the ${label}.`);
  }
}

function assertSpacingClose(
  actual: number,
  expected: number,
  tolerance: number,
  label: string,
): void {
  if (!Number.isFinite(expected) || expected <= 0 || Math.abs(actual - expected) > tolerance)
    throw new Error(`Returned GeoTIFF cell spacing does not match ${label}.`);
}
