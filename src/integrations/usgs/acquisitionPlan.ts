import { fingerprintText } from '../../domain/provenance';
import { approximateAoiSizeMetres } from './aoi';
import { USGS_IMAGE_SERVICE, USGS_LIMITS } from './constants';
import type { UsgsExtractIntent, UsgsImageServiceMetadata, Wgs84BoundingBox } from './types';

export function createUsgsExtractIntent(input: {
  readonly aoi: Wgs84BoundingBox;
  readonly outputCrs: string;
  readonly requestedCellSizeMetres: number;
  readonly service: UsgsImageServiceMetadata;
  readonly advancedMaximum?: boolean;
}): UsgsExtractIntent {
  if (!/^EPSG:\d{4,6}$/.test(input.outputCrs))
    throw new Error('A confirmed EPSG output CRS is required.');
  if (!Number.isFinite(input.requestedCellSizeMetres) || input.requestedCellSizeMetres <= 0)
    throw new Error('Requested output cell size must be positive and finite.');
  const size = approximateAoiSizeMetres(input.aoi);
  const width = Math.max(2, Math.ceil(size.width / input.requestedCellSizeMetres));
  const height = Math.max(2, Math.ceil(size.height / input.requestedCellSizeMetres));
  const serverMaxWidth = Math.min(input.service.maxImageWidth, USGS_LIMITS.maximumOutputDimension);
  const serverMaxHeight = Math.min(
    input.service.maxImageHeight,
    USGS_LIMITS.maximumOutputDimension,
  );
  if (width > serverMaxWidth || height > serverMaxHeight)
    throw new Error(
      `Extract dimensions ${width} × ${height} exceed the effective service limits ${serverMaxWidth} × ${serverMaxHeight}. Increase cell size or reduce the AOI.`,
    );
  const totalCells = width * height;
  const cap = input.advancedMaximum
    ? USGS_LIMITS.maximumTerrainCells
    : USGS_LIMITS.defaultExtractCells;
  if (!Number.isSafeInteger(totalCells) || totalCells > cap)
    throw new Error(
      `Extract contains ${totalCells.toLocaleString()} cells, above the ${cap.toLocaleString()}-cell ${input.advancedMaximum ? 'terrain' : 'default interactive'} limit.`,
    );
  const identity = JSON.stringify({
    aoi: input.aoi,
    outputCrs: input.outputCrs,
    cell: input.requestedCellSizeMetres,
    width,
    height,
    service: input.service.name,
    serviceVersion: input.service.currentVersion,
    method: 'bilinear',
    intentVersion: 1,
  });
  return Object.freeze({
    id: `usgs-intent-${fingerprintText(identity).slice(8)}`,
    aoi: Object.freeze({ ...input.aoi }),
    outputCrs: input.outputCrs,
    requestedCellSizeMetres: input.requestedCellSizeMetres,
    width,
    height,
    totalCells,
    estimatedFloat32Bytes: totalCells * 4,
    maximumResponseBytes: USGS_LIMITS.geotiffDownloadBytes,
    maximumTerrainCells: USGS_LIMITS.maximumTerrainCells,
    serverMaxWidth,
    serverMaxHeight,
    format: 'tiff',
    pixelType: 'F32',
    resamplingMethod: 'bilinear',
    noDataBehavior: 'preserve-service-nodata',
    sourceService: USGS_IMAGE_SERVICE,
    warnings: Object.freeze([
      'This is a server-generated, projected and bilinearly resampled project-area extract—not an untouched published product tile.',
      'Requested cell size is a target. The server-normalized extent and actual x/y spacing require a second confirmation before TIFF transfer.',
    ]),
  });
}

export function buildExportImageUrl(plan: UsgsExtractIntent): URL {
  const url = new URL(`${USGS_IMAGE_SERVICE}/exportImage`);
  const wkid = plan.outputCrs.slice('EPSG:'.length);
  const parameters = {
    bbox: `${plan.aoi.west},${plan.aoi.south},${plan.aoi.east},${plan.aoi.north}`,
    bboxSR: '4326',
    imageSR: wkid,
    size: `${plan.width},${plan.height}`,
    format: 'tiff',
    pixelType: 'F32',
    interpolation: 'RSP_BilinearInterpolation',
    adjustAspectRatio: 'true',
    f: 'json',
  };
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  return url;
}
