import { parseGeoTiffTerrain, type TerrainImportResult } from '../../domain/import';
import { USGS_IMAGE_SERVICE, USGS_LIMITS, assertAllowedUsgsUrl } from './constants';
import { nativeUsgsTransport, readBoundedBytes, readBoundedJson } from './boundedFetch';
import {
  assertPlainProviderObject,
  optionalFiniteNumber,
  optionalString,
  requiredString,
} from './providerValidation';
import { fingerprintText } from '../../domain/provenance';
import { buildExportImageUrl } from './acquisitionPlan';
import { validateUsgsExtractAgainstPrepared } from './extractContract';
import type {
  UsgsExportResponse,
  UsgsExtractIntent,
  UsgsPreparedExtract,
  UsgsImageServiceMetadata,
  UsgsTransport,
} from './types';

export async function fetchImageServiceMetadata(
  options: { readonly transport?: UsgsTransport; readonly signal?: AbortSignal } = {},
): Promise<UsgsImageServiceMetadata> {
  const url = new URL(USGS_IMAGE_SERVICE);
  url.searchParams.set('f', 'pjson');
  const response = await (options.transport ?? nativeUsgsTransport).request(url, {
    signal: options.signal,
    timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
    maximumBytes: USGS_LIMITS.exportPlanResponseBytes,
    acceptedContentTypes: ['application/json', 'text/plain'],
  });
  return normalizeImageServiceMetadata(
    await readBoundedJson(response, USGS_LIMITS.exportPlanResponseBytes, {
      signal: options.signal,
      timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
    }),
  );
}

export function normalizeImageServiceMetadata(value: unknown): UsgsImageServiceMetadata {
  const raw = assertPlainProviderObject(value, 'ImageServer metadata');
  if (raw.error) throw new Error('ImageServer returned a provider error.');
  const currentVersion = optionalFiniteNumber(raw, 'currentVersion'),
    maxImageWidth = optionalFiniteNumber(raw, 'maxImageWidth'),
    maxImageHeight = optionalFiniteNumber(raw, 'maxImageHeight');
  if (
    currentVersion === null ||
    maxImageWidth === null ||
    maxImageHeight === null ||
    !Number.isInteger(maxImageWidth) ||
    !Number.isInteger(maxImageHeight) ||
    maxImageWidth < 2 ||
    maxImageHeight < 2
  )
    throw new Error('ImageServer metadata does not provide valid service limits.');
  const capabilities = requiredString(raw, 'capabilities', 'ImageServer capabilities', 2_000)
    .split(',')
    .map((value) => value.trim());
  if (!capabilities.includes('Image'))
    throw new Error('ImageServer does not report the Image capability.');
  const spatialReference = raw.spatialReference
    ? assertPlainProviderObject(raw.spatialReference, 'ImageServer spatial reference')
    : null;
  return Object.freeze({
    name: requiredString(raw, 'name', 'ImageServer name', 200),
    currentVersion,
    capabilities: Object.freeze(capabilities),
    maxImageWidth,
    maxImageHeight,
    pixelType: requiredString(raw, 'pixelType', 'ImageServer pixel type', 40),
    spatialReferenceWkid: spatialReference
      ? (optionalFiniteNumber(spatialReference, 'latestWkid') ??
        optionalFiniteNumber(spatialReference, 'wkid'))
      : null,
    description: optionalString(raw, 'serviceDescription', 4_000) ?? '',
    attribution:
      optionalString(raw, 'copyrightText', 1_000) ??
      'U.S. Geological Survey 3D Elevation Program (3DEP)',
    defaultResamplingMethod: optionalString(raw, 'defaultResamplingMethod', 100),
  });
}

export async function prepareUsgsExtract(
  intent: UsgsExtractIntent,
  options: {
    readonly transport?: UsgsTransport;
    readonly signal?: AbortSignal;
    readonly preparedAt?: string;
  } = {},
): Promise<UsgsPreparedExtract> {
  const transport = options.transport ?? nativeUsgsTransport;
  const response = await transport.request(buildExportImageUrl(intent), {
    signal: options.signal,
    timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
    maximumBytes: USGS_LIMITS.exportPlanResponseBytes,
    acceptedContentTypes: ['application/json', 'text/plain'],
  });
  const exported = normalizeExportResponse(
    await readBoundedJson(response, USGS_LIMITS.exportPlanResponseBytes, {
      signal: options.signal,
      timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
    }),
    intent,
  );
  const preparedAt = options.preparedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(preparedAt)))
    throw new Error('Preparation timestamp is invalid.');
  const actualX = (exported.extent.xmax - exported.extent.xmin) / exported.width;
  const actualY = (exported.extent.ymax - exported.extent.ymin) / exported.height;
  if (!Number.isFinite(actualX) || !Number.isFinite(actualY) || actualX <= 0 || actualY <= 0)
    throw new Error('ImageServer returned invalid physical output spacing.');
  const targetDifference = Math.max(
    Math.abs(actualX - intent.requestedCellSizeMetres),
    Math.abs(actualY - intent.requestedCellSizeMetres),
  );
  const warnings = [...intent.warnings];
  if (targetDifference > Math.max(1e-7, intent.requestedCellSizeMetres * 1e-9))
    warnings.push(
      `The ${intent.requestedCellSizeMetres} metre target was normalized by the provider to ${actualX.toPrecision(10)} × ${actualY.toPrecision(10)} metres. Confirm the actual spacing before download.`,
    );
  const identity = JSON.stringify({ intentId: intent.id, exported });
  return Object.freeze({
    id: `usgs-prepared-${fingerprintText(identity).slice(8)}`,
    intent,
    downloadUrl: exported.href,
    exportResponseId: fingerprintText(exported.href),
    extent: Object.freeze({
      west: exported.extent.xmin,
      south: exported.extent.ymin,
      east: exported.extent.xmax,
      north: exported.extent.ymax,
    }),
    width: exported.width,
    height: exported.height,
    totalCells: exported.width * exported.height,
    actualCellSize: Object.freeze([actualX, actualY]) as readonly [number, number],
    outputCrs: `EPSG:${exported.extent.spatialReferenceWkid}`,
    scale: exported.scale,
    expectedOrigin: assertAllowedUsgsUrl(exported.href).origin,
    preparedAt,
    expiresAt: new Date(Date.parse(preparedAt) + 15 * 60_000).toISOString(),
    warnings: Object.freeze(warnings),
  });
}

export async function acquirePreparedUsgsExtract(
  prepared: UsgsPreparedExtract,
  options: {
    readonly transport?: UsgsTransport;
    readonly signal?: AbortSignal;
    readonly importedAt?: string;
    readonly onProgress?: (progress: {
      readonly transferredBytes: number;
      readonly totalBytes: number | null;
    }) => void;
  } = {},
): Promise<{
  readonly result: TerrainImportResult;
  readonly responseBytes: number;
  readonly finalOrigin: string;
  readonly contractWarnings: readonly string[];
}> {
  if (Date.now() > Date.parse(prepared.expiresAt))
    throw new Error('The prepared extract has expired. Prepare it again before downloading.');
  const transport = options.transport ?? nativeUsgsTransport;
  const href = assertAllowedUsgsUrl(prepared.downloadUrl);
  if (href.origin !== prepared.expectedOrigin)
    throw new Error('The prepared extract download origin changed.');
  const download = await transport.request(href, {
    signal: options.signal,
    timeoutMilliseconds: USGS_LIMITS.downloadTimeoutMilliseconds,
    maximumBytes: prepared.intent.maximumResponseBytes,
    acceptedContentTypes: ['image/tiff', 'image/geotiff', 'application/octet-stream'],
    onProgress: options.onProgress,
  });
  const finalDownloadUrl = assertAllowedUsgsUrl(download.url || href.href);
  const bytes = await readBoundedBytes(
    download,
    prepared.intent.maximumResponseBytes,
    options.onProgress,
    {
      signal: options.signal,
      timeoutMilliseconds: USGS_LIMITS.downloadTimeoutMilliseconds,
    },
  );
  if (!isTiff(bytes)) throw new Error('USGS download is not a TIFF byte stream.');
  const result = await parseGeoTiffTerrain(asExactArrayBuffer(bytes), {
    filename: `USGS-3DEP-${prepared.id}.tif`,
    importedAt: options.importedAt,
  });
  const contract = validateUsgsExtractAgainstPrepared(result.dataset, prepared);
  return Object.freeze({
    result,
    responseBytes: bytes.byteLength,
    finalOrigin: finalDownloadUrl.origin,
    contractWarnings: contract.warnings,
  });
}

export function normalizeExportResponse(
  value: unknown,
  plan: UsgsExtractIntent,
): UsgsExportResponse {
  const raw = assertPlainProviderObject(value, 'ImageServer export response');
  if (raw.error) throw new Error('ImageServer export failed.');
  const width = optionalFiniteNumber(raw, 'width');
  const height = optionalFiniteNumber(raw, 'height');
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height))
    throw new Error('ImageServer export response must include integer width and height.');
  if (width !== plan.width || height !== plan.height)
    throw new Error('ImageServer returned dimensions that do not match the confirmed plan.');
  const extent = assertPlainProviderObject(raw.extent, 'ImageServer export extent');
  const spatialReference = assertPlainProviderObject(
    extent.spatialReference,
    'ImageServer export extent spatial reference',
  );
  const xmin = optionalFiniteNumber(extent, 'xmin');
  const ymin = optionalFiniteNumber(extent, 'ymin');
  const xmax = optionalFiniteNumber(extent, 'xmax');
  const ymax = optionalFiniteNumber(extent, 'ymax');
  const wkid =
    optionalFiniteNumber(spatialReference, 'latestWkid') ??
    optionalFiniteNumber(spatialReference, 'wkid');
  if (
    xmin === null ||
    ymin === null ||
    xmax === null ||
    ymax === null ||
    xmin >= xmax ||
    ymin >= ymax ||
    !Number.isSafeInteger(wkid)
  )
    throw new Error('ImageServer export response extent is invalid.');
  if (`EPSG:${wkid}` !== plan.outputCrs)
    throw new Error('ImageServer export response CRS does not match the confirmed plan.');
  const providerScale = optionalFiniteNumber(raw, 'scale');
  if (providerScale !== null && providerScale < 0)
    throw new Error('ImageServer export scale cannot be negative.');
  // ArcGIS may return zero when no cartographic display scale applies to an
  // export. Spatial acceptance is established from extent, dimensions, CRS,
  // and the downloaded affine transform instead of treating that sentinel as
  // a physical pixel size.
  const scale = providerScale === 0 ? null : providerScale;
  return Object.freeze({
    href: assertAllowedUsgsUrl(requiredString(raw, 'href', 'ImageServer export href', 4_000)).href,
    width,
    height,
    extent: Object.freeze({
      xmin,
      ymin,
      xmax,
      ymax,
      spatialReferenceWkid: wkid as number,
    }),
    scale,
  });
}

function asExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength)
    return bytes.buffer as ArrayBuffer;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function isTiff(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a))
  );
}
