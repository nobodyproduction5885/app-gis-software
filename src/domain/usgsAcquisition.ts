import { assertIdentifier, type DomainFactories } from './records';
import { assertIsoTimestamp, assertNonEmptyText, copyAndFreezeJson } from './immutable';
import type { Wgs84BoundingBox } from '../integrations/usgs/types';
import {
  USGS_ALLOWED_ORIGINS,
  USGS_EPQS_ENDPOINT,
  USGS_EPQS_WARNING,
  USGS_IMAGE_SERVICE,
  USGS_LIMITS,
  USGS_PRODUCT_ORIGIN,
  USGS_TNM_API,
} from '../integrations/usgs/constants';

export type UsgsAcquisitionMode = 'published-product' | 'bounded-3dep-extract';
export const MAX_TERRAIN_ACQUISITION_RECORDS = 64;
export const MAX_TERRAIN_VERIFICATIONS_PER_LAYER = 32;

export type TerrainAcquisitionRequest =
  | {
      readonly kind: 'bounded-3dep-extract';
      readonly planId: string;
      readonly bbox: readonly [number, number, number, number];
      readonly outputCrs: string;
      readonly reportedServiceCrs: string;
      readonly width: number;
      readonly height: number;
      readonly cellSizeMetres: number;
      readonly resampling: 'bilinear';
    }
  | {
      readonly kind: 'published-product';
      readonly productId: string;
      readonly origin: typeof USGS_PRODUCT_ORIGIN;
      readonly pathname: string;
      readonly declaredBytes: number;
      readonly width: number;
      readonly height: number;
    };

export interface TerrainAcquisitionRecord {
  readonly id: string;
  readonly schemaVersion: 1;
  readonly terrainLayerId: string;
  readonly provider: 'USGS';
  readonly mode: UsgsAcquisitionMode;
  readonly endpoint: string;
  readonly serviceIdentity: string;
  readonly productId: string | null;
  readonly productTitle: string | null;
  readonly productFamily: string | null;
  readonly productFormat: 'GeoTIFF';
  readonly sourceFootprint: Wgs84BoundingBox | null;
  readonly queryAoi: Wgs84BoundingBox;
  readonly requestedCellSize: number | null;
  readonly dimensions: readonly [number, number];
  readonly requestedOutputCrs: string | null;
  readonly actualOutputCrs: string | null;
  readonly resamplingMethod: string;
  readonly acquiredAt: string;
  readonly publicationDate: string | null;
  readonly sourceAcquisitionDate: string | null;
  readonly responseBytes: number;
  readonly finalOrigin: string;
  readonly sourceFingerprint: string;
  readonly attribution: string;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
  readonly request: TerrainAcquisitionRequest;
  readonly providerMetadataVersion: 1;
}

export type TerrainAcquisitionInput = Omit<
  TerrainAcquisitionRecord,
  'id' | 'schemaVersion' | 'provider' | 'productFormat' | 'providerMetadataVersion'
> & { readonly id?: string };

export interface TerrainVerificationRecord {
  readonly id: string;
  readonly schemaVersion: 1;
  readonly terrainLayerId: string;
  readonly provenance: 'Estimated';
  readonly endpoint: string;
  readonly queriedAt: string;
  readonly longitude: number;
  readonly latitude: number;
  readonly returnedLongitude: number;
  readonly returnedLatitude: number;
  readonly elevation: number;
  readonly units: 'metres' | 'feet';
  readonly rasterId: string | null;
  readonly resolution: number | null;
  readonly sourceDate: string | null;
  readonly sourceCell: readonly [number, number] | null;
  readonly terrainElevation: number | null;
  readonly warning: typeof USGS_EPQS_WARNING;
}

export type TerrainVerificationInput = Omit<
  TerrainVerificationRecord,
  'id' | 'schemaVersion' | 'provenance' | 'warning'
> & { readonly id?: string };

export function createTerrainAcquisition(
  input: TerrainAcquisitionInput,
  factories: DomainFactories = {},
): TerrainAcquisitionRecord {
  assertAcquisitionInputKeys(input as TerrainAcquisitionInput & Record<string, unknown>);
  if (input.mode !== 'published-product' && input.mode !== 'bounded-3dep-extract')
    throw new Error(`Unsupported USGS acquisition mode: ${String(input.mode)}.`);
  const endpoint = validateAcquisitionEndpoint(input.endpoint, input.mode);
  assertKnownOrigin(input.finalOrigin, 'Acquisition final origin');
  assertDimensions(input.dimensions, 'Acquisition dimensions');
  if (
    !Number.isSafeInteger(input.responseBytes) ||
    input.responseBytes <= 0 ||
    input.responseBytes > USGS_LIMITS.geotiffDownloadBytes
  )
    throw new Error('Acquisition response byte count must be a positive safe integer.');
  if (
    input.requestedCellSize !== null &&
    (!Number.isFinite(input.requestedCellSize) || input.requestedCellSize <= 0)
  )
    throw new Error('Acquisition requested cell size must be positive when supplied.');
  const request = validateAcquisitionRequest(input.request, input.mode);
  validateRequestConsistency(request, input);
  return copyAndFreezeJson({
    id: assertIdentifier(input.id ?? factories.id?.() ?? crypto.randomUUID(), 'Acquisition ID'),
    schemaVersion: 1 as const,
    provider: 'USGS' as const,
    productFormat: 'GeoTIFF' as const,
    terrainLayerId: assertIdentifier(input.terrainLayerId, 'Acquisition terrain layer ID'),
    mode: input.mode,
    endpoint,
    serviceIdentity: assertNonEmptyText(input.serviceIdentity, 'Acquisition service identity', 500),
    productId: optionalText(input.productId, 'Acquisition product ID', 500),
    productTitle: optionalText(input.productTitle, 'Acquisition product title', 1_000),
    productFamily: optionalText(input.productFamily, 'Acquisition product family', 500),
    sourceFootprint:
      input.sourceFootprint === null
        ? null
        : validateWgs84Bounds(input.sourceFootprint, 'Acquisition source footprint'),
    queryAoi: validateWgs84Bounds(input.queryAoi, 'Acquisition query AOI'),
    requestedCellSize: input.requestedCellSize,
    dimensions: input.dimensions,
    requestedOutputCrs:
      input.requestedOutputCrs === null
        ? null
        : validateEpsgIdentifier(input.requestedOutputCrs, 'Acquisition requested output CRS'),
    actualOutputCrs:
      input.actualOutputCrs === null
        ? null
        : validateEpsgIdentifier(input.actualOutputCrs, 'Acquisition actual output CRS'),
    resamplingMethod: assertNonEmptyText(
      input.resamplingMethod,
      'Acquisition resampling method',
      200,
    ),
    acquiredAt: assertIsoTimestamp(input.acquiredAt, 'Acquisition timestamp'),
    publicationDate: optionalText(input.publicationDate, 'Acquisition publication date', 200),
    sourceAcquisitionDate: optionalText(
      input.sourceAcquisitionDate,
      'Acquisition source date',
      200,
    ),
    responseBytes: input.responseBytes,
    finalOrigin: validateOriginOnly(input.finalOrigin, 'Acquisition final origin'),
    sourceFingerprint: assertNonEmptyText(
      input.sourceFingerprint,
      'Acquisition source fingerprint',
      500,
    ),
    attribution: assertNonEmptyText(input.attribution, 'Acquisition attribution', 2_000),
    warnings: boundedTextArray(input.warnings, 'Acquisition warnings'),
    limitations: boundedTextArray(input.limitations, 'Acquisition limitations'),
    request,
    providerMetadataVersion: 1 as const,
  });
}

function assertAcquisitionInputKeys(input: Record<string, unknown>): void {
  const allowed = new Set([
    'id',
    'schemaVersion',
    'provider',
    'providerMetadataVersion',
    'productFormat',
    'terrainLayerId',
    'mode',
    'endpoint',
    'serviceIdentity',
    'productId',
    'productTitle',
    'productFamily',
    'sourceFootprint',
    'queryAoi',
    'requestedCellSize',
    'dimensions',
    'requestedOutputCrs',
    'actualOutputCrs',
    'resamplingMethod',
    'acquiredAt',
    'publicationDate',
    'sourceAcquisitionDate',
    'responseBytes',
    'finalOrigin',
    'sourceFingerprint',
    'attribution',
    'warnings',
    'limitations',
    'request',
  ]);
  const unknown = Object.keys(input).filter((key) => !allowed.has(key));
  if (unknown.length)
    throw new Error(
      `Acquisition record contains unsupported field(s): ${unknown.sort().join(', ')}.`,
    );
}

function validateRequestConsistency(
  request: TerrainAcquisitionRequest,
  input: TerrainAcquisitionInput,
): void {
  if (request.width !== input.dimensions[0] || request.height !== input.dimensions[1]) {
    throw new Error('Acquisition request dimensions do not match the recorded request.');
  }
  if (request.kind === 'bounded-3dep-extract') {
    if (
      input.mode !== 'bounded-3dep-extract' ||
      input.endpoint !== USGS_IMAGE_SERVICE ||
      input.finalOrigin !== new URL(USGS_IMAGE_SERVICE).origin ||
      input.resamplingMethod !== 'bilinear' ||
      input.productId !== null ||
      input.productTitle !== null ||
      input.requestedOutputCrs === null ||
      input.actualOutputCrs !== input.requestedOutputCrs ||
      request.outputCrs !== input.requestedOutputCrs ||
      request.cellSizeMetres !== input.requestedCellSize ||
      request.bbox.some(
        (value, index) =>
          value !==
          [input.queryAoi.west, input.queryAoi.south, input.queryAoi.east, input.queryAoi.north][
            index
          ],
      )
    ) {
      throw new Error('Bounded acquisition request does not match its confirmed spatial contract.');
    }
    return;
  }
  if (
    input.mode !== 'published-product' ||
    input.endpoint !== USGS_TNM_API ||
    input.finalOrigin !== USGS_PRODUCT_ORIGIN ||
    input.resamplingMethod !== 'none' ||
    input.requestedOutputCrs !== null ||
    request.productId !== input.productId ||
    request.declaredBytes !== input.responseBytes ||
    input.requestedCellSize !== null
  ) {
    throw new Error('Published-product request does not match its recorded product identity.');
  }
}

export function createTerrainVerification(
  input: TerrainVerificationInput,
  factories: DomainFactories = {},
): TerrainVerificationRecord {
  const endpoint = validateStableEndpoint(
    input.endpoint,
    USGS_EPQS_ENDPOINT,
    'Verification endpoint',
  );
  for (const [value, label, minimum, maximum] of [
    [input.longitude, 'longitude', -180, 180],
    [input.returnedLongitude, 'returned longitude', -180, 180],
    [input.latitude, 'latitude', -90, 90],
    [input.returnedLatitude, 'returned latitude', -90, 90],
  ] as const)
    if (!Number.isFinite(value) || value < minimum || value > maximum)
      throw new Error(`Verification ${label} is invalid.`);
  if (!Number.isFinite(input.elevation)) throw new Error('Verification elevation must be finite.');
  if (input.units !== 'metres' && input.units !== 'feet')
    throw new Error(`Unsupported verification units: ${String(input.units)}.`);
  if (input.resolution !== null && (!Number.isFinite(input.resolution) || input.resolution <= 0))
    throw new Error('Verification resolution must be positive when supplied.');
  if (input.terrainElevation !== null && !Number.isFinite(input.terrainElevation))
    throw new Error('Compared terrain elevation must be finite when supplied.');
  const sourceCell = validateSourceCell(input.sourceCell);
  return copyAndFreezeJson({
    id: assertIdentifier(input.id ?? factories.id?.() ?? crypto.randomUUID(), 'Verification ID'),
    schemaVersion: 1 as const,
    provenance: 'Estimated' as const,
    terrainLayerId: assertIdentifier(input.terrainLayerId, 'Verification terrain layer ID'),
    endpoint,
    queriedAt: assertIsoTimestamp(input.queriedAt, 'Verification query timestamp'),
    longitude: input.longitude,
    latitude: input.latitude,
    returnedLongitude: input.returnedLongitude,
    returnedLatitude: input.returnedLatitude,
    elevation: input.elevation,
    units: input.units,
    rasterId: optionalText(input.rasterId, 'Verification raster ID', 500),
    resolution: input.resolution,
    sourceDate: optionalText(input.sourceDate, 'Verification source date', 200),
    sourceCell,
    terrainElevation: input.terrainElevation,
    warning: USGS_EPQS_WARNING,
  });
}

function assertDimensions(value: readonly [number, number], label: string) {
  if (
    value.length !== 2 ||
    !Number.isSafeInteger(value[0]) ||
    !Number.isSafeInteger(value[1]) ||
    value[0] < 2 ||
    value[1] < 2
  )
    throw new Error(`${label} must contain two terrain-surface dimensions.`);
  if (value[0] * value[1] > USGS_LIMITS.maximumTerrainCells)
    throw new Error(`${label} exceed the supported terrain-cell limit.`);
}
function assertKnownOrigin(value: string, label: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) ||
    !USGS_ALLOWED_ORIGINS.includes(url.origin as (typeof USGS_ALLOWED_ORIGINS)[number])
  )
    throw new Error(`${label} is outside the USGS allowlist.`);
  return url;
}

function validateStableEndpoint(value: string, expected: string, label: string): string {
  const url = assertKnownOrigin(value, label);
  const stable = new URL(expected);
  if (url.origin !== stable.origin || url.pathname !== stable.pathname || url.search || url.hash) {
    throw new Error(`${label} must be the stable approved endpoint without query or fragment.`);
  }
  return stable.href.replace(/\/$/, '');
}

function validateAcquisitionEndpoint(value: string, mode: UsgsAcquisitionMode): string {
  return validateStableEndpoint(
    value,
    mode === 'bounded-3dep-extract' ? USGS_IMAGE_SERVICE : USGS_TNM_API,
    'Acquisition endpoint',
  );
}

function validateOriginOnly(value: string, label: string): string {
  const url = assertKnownOrigin(value, label);
  if (url.pathname !== '/' || url.search || url.hash)
    throw new Error(`${label} must contain only an approved origin.`);
  return url.origin;
}

function optionalText(value: unknown, label: string, maximumLength: number): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`${label} must be text or null.`);
  return assertNonEmptyText(value, label, maximumLength);
}

function validateEpsgIdentifier(value: string, label: string): string {
  const normalized = assertNonEmptyText(value, label, 100);
  if (!/^EPSG:[1-9]\d{3,5}$/.test(normalized))
    throw new Error(`${label} must be a normalized EPSG identifier.`);
  return normalized;
}

function boundedTextArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 100)
    throw new Error(`${label} must contain at most 100 entries.`);
  return Object.freeze(
    value.map((entry) => {
      if (typeof entry !== 'string') throw new Error(`${label} entries must be text.`);
      return assertNonEmptyText(entry, label, 2_000);
    }),
  );
}

function validateWgs84Bounds(value: unknown, label: string): Wgs84BoundingBox {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label} must be a WGS84 bounding box.`);
  const bounds = value as Record<string, unknown>;
  const west = bounds.west,
    south = bounds.south,
    east = bounds.east,
    north = bounds.north;
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(north) ||
    (west as number) < -180 ||
    (east as number) > 180 ||
    (south as number) < -90 ||
    (north as number) > 90 ||
    (west as number) >= (east as number) ||
    (south as number) >= (north as number)
  )
    throw new Error(`${label} is invalid.`);
  return Object.freeze({
    west: west as number,
    south: south as number,
    east: east as number,
    north: north as number,
  });
}

function validateAcquisitionRequest(
  value: unknown,
  mode: UsgsAcquisitionMode,
): TerrainAcquisitionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Acquisition request description must be a plain object.');
  const request = value as Record<string, unknown>;
  if (mode === 'bounded-3dep-extract') {
    assertExactKeys(request, [
      'kind',
      'planId',
      'bbox',
      'outputCrs',
      'reportedServiceCrs',
      'width',
      'height',
      'cellSizeMetres',
      'resampling',
    ]);
    if (request.kind !== 'bounded-3dep-extract')
      throw new Error('Bounded acquisition requires a bounded extract request descriptor.');
    const bbox = validateBboxTuple(request.bbox);
    const dimensions = validateRequestDimensions(request.width, request.height);
    if (!Number.isFinite(request.cellSizeMetres) || (request.cellSizeMetres as number) <= 0)
      throw new Error('Bounded acquisition cell size must be positive.');
    if (request.resampling !== 'bilinear')
      throw new Error('Bounded acquisition resampling must be bilinear.');
    if (
      typeof request.planId !== 'string' ||
      typeof request.outputCrs !== 'string' ||
      typeof request.reportedServiceCrs !== 'string'
    )
      throw new Error('Bounded acquisition plan ID and CRS metadata must be text.');
    return copyAndFreezeJson({
      kind: 'bounded-3dep-extract' as const,
      planId: assertIdentifier(request.planId, 'Acquisition plan ID'),
      bbox,
      outputCrs: validateEpsgIdentifier(request.outputCrs, 'Acquisition output CRS'),
      reportedServiceCrs: validateEpsgIdentifier(
        request.reportedServiceCrs,
        'Provider-reported service CRS',
      ),
      width: dimensions[0],
      height: dimensions[1],
      cellSizeMetres: request.cellSizeMetres as number,
      resampling: 'bilinear' as const,
    });
  }

  assertExactKeys(request, [
    'kind',
    'productId',
    'origin',
    'pathname',
    'declaredBytes',
    'width',
    'height',
  ]);
  if (request.kind !== 'published-product')
    throw new Error('Published acquisition requires a published-product request descriptor.');
  if (request.origin !== USGS_PRODUCT_ORIGIN)
    throw new Error('Published-product locator origin is not approved.');
  if (typeof request.productId !== 'string') throw new Error('Published-product ID must be text.');
  const pathname = validateProductPathname(request.pathname);
  const dimensions = validateRequestDimensions(request.width, request.height);
  if (
    !Number.isSafeInteger(request.declaredBytes) ||
    (request.declaredBytes as number) <= 0 ||
    (request.declaredBytes as number) > USGS_LIMITS.geotiffDownloadBytes
  )
    throw new Error('Published-product declared bytes must be a positive bounded safe integer.');
  return copyAndFreezeJson({
    kind: 'published-product' as const,
    productId: assertIdentifier(request.productId, 'Published product ID'),
    origin: USGS_PRODUCT_ORIGIN,
    pathname,
    declaredBytes: request.declaredBytes as number,
    width: dimensions[0],
    height: dimensions[1],
  });
}

function assertExactKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort();
  const allowed = [...expected].sort();
  if (actual.length !== allowed.length || actual.some((key, index) => key !== allowed[index]))
    throw new Error('Acquisition request description contains unknown or missing fields.');
}

function validateRequestDimensions(width: unknown, height: unknown): readonly [number, number] {
  const value = [width, height] as const;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    (width as number) < 2 ||
    (height as number) < 2 ||
    (width as number) * (height as number) > USGS_LIMITS.maximumTerrainCells
  )
    throw new Error('Acquisition request dimensions are invalid.');
  return value as readonly [number, number];
}

function validateBboxTuple(value: unknown): readonly [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4)
    throw new Error('Acquisition request bbox must contain four WGS84 values.');
  const bounds = validateWgs84Bounds(
    { west: value[0], south: value[1], east: value[2], north: value[3] },
    'Acquisition request bbox',
  );
  return Object.freeze([bounds.west, bounds.south, bounds.east, bounds.north]);
}

function validateProductPathname(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 2_000)
    throw new Error('Published-product pathname is invalid.');
  if (!value.startsWith('/StagedProducts/Elevation/') || /[?#]/.test(value))
    throw new Error('Published-product pathname is outside the approved elevation path.');
  const url = new URL(value, USGS_PRODUCT_ORIGIN);
  if (url.pathname !== value || url.search || url.hash)
    throw new Error('Published-product pathname must be stable and query-free.');
  return value;
}

function validateSourceCell(value: unknown): readonly [number, number] | null {
  if (value === null) return null;
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !Number.isSafeInteger(value[0]) ||
    !Number.isSafeInteger(value[1]) ||
    value[0] < 0 ||
    value[1] < 0
  )
    throw new Error('Verification source cell must contain a non-negative row and column.');
  return Object.freeze([value[0], value[1]]);
}
