import { USGS_LIMITS, USGS_PRODUCT_ORIGIN, USGS_TNM_API, assertAllowedUsgsUrl } from './constants';
import { readBoundedJson, nativeUsgsTransport } from './boundedFetch';
import {
  assertPlainProviderObject,
  boundedProviderMetadata,
  optionalFiniteNumber,
  optionalString,
  requiredString,
} from './providerValidation';
import type { UsgsProduct, UsgsTransport, Wgs84BoundingBox } from './types';

export async function searchUsgsProducts(
  aoi: Wgs84BoundingBox,
  options: {
    readonly signal?: AbortSignal;
    readonly transport?: UsgsTransport;
    readonly maximumPages?: number;
  } = {},
): Promise<readonly UsgsProduct[]> {
  const transport = options.transport ?? nativeUsgsTransport;
  const maximumPages = Math.min(
    options.maximumPages ?? USGS_LIMITS.maximumCatalogPages,
    USGS_LIMITS.maximumCatalogPages,
  );
  const results = new Map<string, UsgsProduct>();
  let offset = 0;
  for (let page = 0; page < maximumPages; page += 1) {
    const url = new URL(`${USGS_TNM_API}/products`);
    url.searchParams.set('bbox', `${aoi.west},${aoi.south},${aoi.east},${aoi.north}`);
    url.searchParams.set(
      'datasets',
      'Digital Elevation Model (DEM) 1 meter,National Elevation Dataset (NED) 1/3 arc-second,National Elevation Dataset (NED) 1 arc-second',
    );
    url.searchParams.set('prodFormats', 'GeoTIFF');
    url.searchParams.set('outputFormat', 'JSON');
    url.searchParams.set('max', String(USGS_LIMITS.defaultCatalogPageSize));
    url.searchParams.set('offset', String(offset));
    const response = await transport.request(url, {
      signal: options.signal,
      timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
      maximumBytes: USGS_LIMITS.catalogResponseBytes,
      acceptedContentTypes: ['application/json'],
    });
    const raw = assertPlainProviderObject(
      await readBoundedJson(response, USGS_LIMITS.catalogResponseBytes, {
        signal: options.signal,
        timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
      }),
      'TNMAccess response',
    );
    if (raw.error) throw new Error(`TNMAccess provider error: ${providerError(raw.error)}.`);
    if (!Array.isArray(raw.items)) throw new Error('TNMAccess response items must be an array.');
    if (raw.items.length > USGS_LIMITS.maximumCatalogResults)
      throw new Error('TNMAccess page exceeds the result-count limit.');
    for (const item of raw.items) {
      const normalized = normalizeUsgsProduct(item);
      if (!results.has(normalized.id)) results.set(normalized.id, normalized);
      if (results.size > USGS_LIMITS.maximumCatalogResults)
        throw new Error('TNMAccess search exceeds the aggregate result-count limit.');
    }
    const total =
      typeof raw.total === 'number' && Number.isSafeInteger(raw.total)
        ? raw.total
        : raw.items.length;
    offset += raw.items.length;
    if (raw.items.length === 0 || offset >= total) break;
    if (page === maximumPages - 1)
      throw new Error('TNMAccess pagination exceeds the configured page limit. Narrow the AOI.');
  }
  return Object.freeze(
    [...results.values()].sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.byteSize ?? Infinity) - (b.byteSize ?? Infinity) ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id),
    ),
  );
}

export function normalizeUsgsProduct(value: unknown): UsgsProduct {
  const item = assertPlainProviderObject(value, 'TNMAccess product');
  const id = requiredString(item, 'sourceId', 'TNMAccess source ID', 200);
  const title = requiredString(item, 'title', 'TNMAccess title', 500);
  const format = requiredString(item, 'format', 'TNMAccess format', 100);
  const downloadUrl = requiredString(item, 'downloadURL', 'TNMAccess download URL', 4_000);
  const warnings: string[] = [];
  const download = assertAllowedUsgsUrl(downloadUrl);
  if (download.origin !== USGS_PRODUCT_ORIGIN)
    warnings.push(
      `Published product origin ${download.origin} is official but not the expected primary product bucket.`,
    );
  const family = classifyProduct(title);
  const publicationDate = optionalString(item, 'publicationDate', 100);
  const acquisitionDate = optionalString(item, 'acquisitionDate', 100);
  const byteSize = optionalFiniteNumber(item, 'sizeInBytes');
  if (!publicationDate) warnings.push('Publication date was not supplied by TNMAccess.');
  if (byteSize === null)
    warnings.push('Published byte size was not supplied; direct in-app import is unavailable.');
  if (!/^(geotiff|tiff)$/i.test(format))
    warnings.push(`Format ${format} is not a supported GeoTIFF product.`);
  const box =
    item.boundingBox === null || item.boundingBox === undefined
      ? null
      : normalizeBoundingBox(item.boundingBox);
  const supportedFormat = /^(geotiff|tiff)$/i.test(format);
  const withinBytes = byteSize !== null && byteSize <= USGS_LIMITS.geotiffDownloadBytes;
  const directStatus = supportedFormat && withinBytes ? 'eligible-for-preflight' : 'unavailable';
  const directReason =
    directStatus === 'eligible-for-preflight'
      ? 'Declared GeoTIFF size is within the byte cap; remote dimension preflight is still required.'
      : !supportedFormat
        ? 'Only GeoTIFF products are supported.'
        : byteSize === null
          ? 'Declared size is missing; use a bounded extract or external download.'
          : 'Published product exceeds the in-app download cap; use a bounded extract.';
  const rank =
    family === 'one-metre' ? 1 : family === 'ten-metre' ? 2 : family === 'thirty-metre' ? 3 : 4;
  return Object.freeze({
    id,
    title,
    family,
    nominalResolutionMetres:
      family === 'one-metre'
        ? 1
        : family === 'ten-metre'
          ? 10
          : family === 'thirty-metre'
            ? 30
            : null,
    format,
    boundingBox: box,
    publicationDate,
    acquisitionDate,
    downloadUrl: download.href,
    metadataUrl: safeOptionalUrl(optionalString(item, 'metaUrl', 4_000)),
    thumbnailUrl: safeOptionalUrl(optionalString(item, 'previewGraphicURL', 4_000)),
    byteSize,
    source: optionalString(item, 'sourceName', 200) ?? 'USGS TNMAccess',
    attribution: 'U.S. Geological Survey 3D Elevation Program (3DEP)',
    warnings: Object.freeze(warnings),
    providerMetadata: boundedProviderMetadata(item, [
      'extent',
      'lastUpdated',
      'dateCreated',
      'modificationInfo',
    ]),
    rank,
    rankExplanation:
      rank === 1
        ? 'Manageable one-metre DEM products are ranked first.'
        : rank === 2
          ? 'Approximately ten-metre DEM products rank after one-metre products.'
          : rank === 3
            ? 'Approximately thirty-metre DEM products rank after ten-metre products.'
            : 'Other supported DEM products rank last.',
    directImport: Object.freeze({ status: directStatus, reason: directReason }),
  });
}

function classifyProduct(title: string): UsgsProduct['family'] {
  const v = title.toLowerCase();
  if (/\b1\s*(meter|metre|m)\b/.test(v)) return 'one-metre';
  if (/1\/3\s*arc[- ]?second/.test(v)) return 'ten-metre';
  if (/\b1\s*arc[- ]?second/.test(v)) return 'thirty-metre';
  return 'other-dem';
}
function normalizeBoundingBox(value: unknown): Wgs84BoundingBox {
  const box = assertPlainProviderObject(value, 'TNMAccess bounding box');
  const west = optionalFiniteNumber(box, 'minX'),
    south = optionalFiniteNumber(box, 'minY'),
    east = optionalFiniteNumber(box, 'maxX'),
    north = optionalFiniteNumber(box, 'maxY');
  if (
    west === null ||
    south === null ||
    east === null ||
    north === null ||
    west >= east ||
    south >= north
  )
    throw new Error('TNMAccess product bounding box is invalid.');
  return Object.freeze({ west, south, east, north });
}
function safeOptionalUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    return assertAllowedUsgsUrl(value).href;
  } catch {
    return null;
  }
}
function providerError(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 500);
  if (value && typeof value === 'object' && 'message' in value && typeof value.message === 'string')
    return value.message.slice(0, 500);
  return 'unknown provider error';
}
