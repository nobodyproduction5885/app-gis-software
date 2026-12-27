export const USGS_TNM_ORIGIN = 'https://tnmaccess.nationalmap.gov';
export const USGS_ELEVATION_ORIGIN = 'https://elevation.nationalmap.gov';
export const USGS_EPQS_ORIGIN = 'https://epqs.nationalmap.gov';
export const USGS_PRODUCT_ORIGIN = 'https://prd-tnm.s3.amazonaws.com';

export const USGS_TNM_API = `${USGS_TNM_ORIGIN}/api/v1`;
export const USGS_IMAGE_SERVICE = `${USGS_ELEVATION_ORIGIN}/arcgis/rest/services/3DEPElevation/ImageServer`;
export const USGS_EPQS_ENDPOINT = `${USGS_EPQS_ORIGIN}/v1/json`;

export const USGS_ALLOWED_ORIGINS = Object.freeze([
  USGS_TNM_ORIGIN,
  USGS_ELEVATION_ORIGIN,
  USGS_EPQS_ORIGIN,
  USGS_PRODUCT_ORIGIN,
] as const);

export const USGS_LIMITS = Object.freeze({
  maximumAoiLongitudeSpanDegrees: 2,
  maximumAoiLatitudeSpanDegrees: 2,
  catalogResponseBytes: 2 * 1024 * 1024,
  exportPlanResponseBytes: 256 * 1024,
  epqsResponseBytes: 64 * 1024,
  geotiffDownloadBytes: 128 * 1024 * 1024,
  requestTimeoutMilliseconds: 30_000,
  downloadTimeoutMilliseconds: 120_000,
  maximumRedirects: 0,
  maximumCatalogPages: 5,
  maximumCatalogResults: 200,
  defaultCatalogPageSize: 50,
  maximumTerrainCells: 4_000_000,
  defaultExtractCells: 1_000_000,
  maximumOutputDimension: 8_000,
  maximumProviderMetadataBytes: 16_384,
  maximumAcquisitionRecords: 64,
  maximumVerificationRecordsPerTerrain: 32,
  maximumConcurrentOperations: 1,
  retryAttempts: 0,
});

export const USGS_EPQS_WARNING =
  'USGS EPQS returns an interpolated reference elevation. It is not a monumented survey elevation and must not be used for legal, engineering, or survey decisions.';

export function assertAllowedUsgsUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) ||
    !USGS_ALLOWED_ORIGINS.includes(url.origin as (typeof USGS_ALLOWED_ORIGINS)[number])
  ) {
    throw new Error(`USGS request origin is not approved: ${url.origin}.`);
  }
  return url;
}

export function stablePublishedProductLocator(value: string): {
  readonly origin: typeof USGS_PRODUCT_ORIGIN;
  readonly pathname: string;
} {
  const url = assertAllowedUsgsUrl(value);
  if (
    url.origin !== USGS_PRODUCT_ORIGIN ||
    !url.pathname.startsWith('/StagedProducts/Elevation/') ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Published-product persistence requires a stable, query-free USGS elevation pathname.',
    );
  }
  return Object.freeze({ origin: USGS_PRODUCT_ORIGIN, pathname: url.pathname });
}
