import {
  MAX_TERRAIN_CELLS,
  createTerrainDataset,
  knownMetadata,
  unknownMetadata,
  unsupportedMetadata,
  validateBounds,
  validateDimensions,
  type AffineTransform,
  type BoundingBox,
  type CrsMetadata,
  type GridGeoreferencing,
  type MetadataValue,
  type TerrainDataset,
  type TerrainSourceFormat,
  type TerrainStatistics,
  type UnitDefinition,
} from './terrain';
import { fingerprintBytes, fingerprintText } from './provenance';
import { terrainStatisticsFor } from './terrainStatisticsCache';

export interface TerrainImportSummary extends TerrainStatistics {
  readonly dimensions: string;
  readonly sourceFormat: TerrainSourceFormat;
  readonly bounds: MetadataValue<BoundingBox>;
  readonly crs: MetadataValue<CrsMetadata>;
  readonly cellSize: GridGeoreferencing['cellSize'];
  readonly transform: GridGeoreferencing['transform'];
  readonly horizontalUnits: MetadataValue<UnitDefinition>;
  readonly elevationUnits: MetadataValue<UnitDefinition>;
  readonly warnings: readonly string[];
  readonly unsupportedMetadata: readonly string[];
}

export interface TerrainImportResult {
  readonly dataset: TerrainDataset;
  readonly summary: TerrainImportSummary;
}

export interface ImportOptions {
  readonly filename?: string;
  readonly importedAt?: string;
  readonly fingerprint?: string;
}

interface TerrainJson {
  readonly schemaVersion?: unknown;
  readonly type?: unknown;
  readonly name?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly elevations?: unknown;
  readonly noDataValue?: unknown;
  readonly bounds?: unknown;
  readonly transform?: unknown;
  readonly crs?: unknown;
  readonly horizontalUnits?: unknown;
  readonly elevationUnits?: unknown;
}

interface GeoTiffImageLike {
  getWidth(): number;
  getHeight(): number;
  readRasters(options: {
    samples: number[];
    interleave: true;
  }): Promise<ArrayLike<number> | Array<ArrayLike<number>>>;
  getGDALNoData(): string | null | undefined;
  getBoundingBox(): number[];
  getOrigin(): number[];
  getResolution(): number[];
  getGeoKeys(): Record<string, unknown>;
  getFileDirectory(): Record<string, unknown>;
}

interface GeoJsonPoint {
  readonly x: number;
  readonly y: number;
  readonly elevation: number;
}

const ELEVATION_PROPERTY_NAMES = ['elevation', 'elev', 'z', 'height'] as const;

export async function parseTerrainFile(file: File): Promise<TerrainImportResult> {
  const fileName = file.name.toLowerCase();
  const importedAt = new Date().toISOString();

  if (fileName.endsWith('.geojson')) {
    const source = await readFileText(file);
    return parseGeoJsonTerrain(source, { filename: file.name, importedAt });
  }

  if (fileName.endsWith('.json')) {
    const source = await readFileText(file);
    return parseTerrainJson(source, { filename: file.name, importedAt });
  }

  if (fileName.endsWith('.tif') || fileName.endsWith('.tiff')) {
    const source = await readFileArrayBuffer(file);
    return parseGeoTiffTerrain(source, { filename: file.name, importedAt });
  }

  throw new Error(
    'Unsupported terrain file type. Terrain import accepts custom JSON, explicit elevation-grid GeoJSON, or GeoTIFF.',
  );
}

export function parseTerrainJson(source: string, options: ImportOptions = {}): TerrainImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    throw new Error('Terrain JSON is malformed and could not be parsed.');
  }

  const payload = getTerrainPayload(parsed);
  const filename = options.filename ?? 'terrain.json';
  const warnings: string[] = [];
  const unsupported: string[] = [];
  const nestedRows = readElevationRows(payload.elevations);
  const width = readPositiveInteger(payload.width, 'width') ?? nestedRows?.width;
  const height = readPositiveInteger(payload.height, 'height') ?? nestedRows?.height;

  if (!width || !height) {
    throw new Error(
      'Terrain JSON needs explicit positive width and height, or an unambiguous rectangular nested elevation array.',
    );
  }
  validateDimensions(width, height);

  const flattened = nestedRows?.values ?? readFlatElevationArray(payload.elevations);
  if (flattened.length !== width * height) {
    throw new Error(
      `Terrain data has ${flattened.length} elevations but expected ${width * height}.`,
    );
  }

  const sourceNoData = readNoDataValue(payload.noDataValue);
  const { elevations, mask } = normalizeElevationValues(flattened, sourceNoData);
  const bounds = parseBounds(payload.bounds, warnings);
  const transform = parseTransform(payload.transform, unsupported);
  const cellSize = cellSizeFromTransform(transform);
  const crs = parseCrs(payload.crs, warnings, unsupported);
  const horizontalUnits = parseUnit(payload.horizontalUnits, 'horizontal', warnings, unsupported);
  const elevationUnits = parseUnit(payload.elevationUnits, 'elevation', warnings, unsupported);

  if (payload.schemaVersion === undefined || payload.type === undefined) {
    warnings.push(
      'Legacy custom JSON accepted; add schemaVersion: 1 and type: "terrain-grid" for an explicit schema.',
    );
  } else {
    if (payload.schemaVersion !== 1) {
      throw new Error(
        'Unsupported custom terrain JSON schemaVersion. This build supports schemaVersion 1.',
      );
    }
    if (payload.type !== 'terrain-grid') {
      throw new Error('Custom terrain JSON type must be "terrain-grid".');
    }
  }

  if (bounds.status === 'known' && transform.status !== 'known') {
    warnings.push(
      'Bounds are known, but cell spacing remains unknown because no affine transform was supplied.',
    );
  }

  const dataset = createTerrainDataset({
    name:
      typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : stripExtension(filename),
    source: {
      filename,
      format: 'custom-json',
      importedAt: options.importedAt ?? new Date().toISOString(),
      fingerprint: options.fingerprint ?? fingerprintText(source),
      selectedBand: null,
      sampleType: knownMetadata('JSON number'),
    },
    width,
    height,
    elevations,
    noData: { mask, sourceValue: sourceNoData },
    bounds,
    georeferencing: { transform, cellSize },
    horizontalUnits,
    elevationUnits,
    crs,
    warnings,
    unsupportedMetadata: unsupported,
    provenance: {
      classification: 'Imported',
      warnings,
      limitations: [
        'Custom JSON spatial metadata is trusted only when explicitly supplied and validated.',
      ],
    },
  });

  return importResult(dataset);
}

export function parseGeoJsonTerrain(
  source: string,
  options: ImportOptions = {},
): TerrainImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    throw new Error('GeoJSON is malformed and could not be parsed.');
  }

  if (!isRecord(parsed) || parsed.type !== 'FeatureCollection') {
    throw new Error(
      'GeoJSON terrain import requires a FeatureCollection explicitly marked as a regular elevation point grid.',
    );
  }

  const marker = isRecord(parsed.terrainGrid) ? parsed.terrainGrid : null;
  if (!marker || marker.type !== 'regular-elevation-grid') {
    throw new Error(
      'This is vector GeoJSON, not an explicitly recognized terrain raster. Vector-layer import is not implemented yet.',
    );
  }

  if (!Array.isArray(parsed.features) || parsed.features.length === 0) {
    throw new Error('Elevation-grid GeoJSON must contain Point features.');
  }

  const points: GeoJsonPoint[] = [];
  const seen = new Map<string, number>();
  for (const feature of parsed.features) {
    const point = readGeoJsonPoint(feature);
    const key = `${point.x}\u0000${point.y}`;
    const previous = seen.get(key);
    if (previous !== undefined) {
      if (previous !== point.elevation) {
        throw new Error(`GeoJSON contains conflicting elevations at (${point.x}, ${point.y}).`);
      }
      throw new Error(`GeoJSON contains a duplicate point at (${point.x}, ${point.y}).`);
    }
    seen.set(key, point.elevation);
    points.push(point);
  }

  const xs = uniqueSorted(points.map((point) => point.x));
  const ys = uniqueSorted(points.map((point) => point.y));
  validateRegularAxis(xs, 'x');
  validateRegularAxis(ys, 'y');
  validateDimensions(xs.length, ys.length);

  const expectedCells = xs.length * ys.length;
  const allowSparse = marker.allowSparse === true;
  if (!allowSparse && points.length !== expectedCells) {
    throw new Error(
      `GeoJSON elevation grid is incomplete: found ${points.length} points but expected ${expectedCells}. Set terrainGrid.allowSparse to true only for intentional gaps.`,
    );
  }

  const xIndex = new Map(xs.map((value, index) => [value, index]));
  const yIndex = new Map(ys.map((value, index) => [value, index]));
  const elevations = Array<number>(expectedCells).fill(Number.NaN);
  const mask = Array<boolean>(expectedCells).fill(true);
  for (const point of points) {
    const index = (yIndex.get(point.y) as number) * xs.length + (xIndex.get(point.x) as number);
    elevations[index] = point.elevation;
    mask[index] = false;
  }

  const warnings: string[] = [];
  const unsupported: string[] = [];
  if (allowSparse && points.length !== expectedCells) {
    warnings.push(
      `${expectedCells - points.length} intentionally sparse grid cells are marked no-data.`,
    );
  }
  const horizontalUnits = parseUnit(marker.horizontalUnits, 'horizontal', warnings, unsupported);
  const elevationUnits = parseUnit(marker.elevationUnits, 'elevation', warnings, unsupported);
  const crs = parseCrs(marker.crs ?? parsed.crs, warnings, unsupported);
  const xSpacing = xs.length > 1 ? xs[1] - xs[0] : null;
  const ySpacing = ys.length > 1 ? ys[1] - ys[0] : null;
  const cellSize =
    xSpacing !== null && ySpacing !== null
      ? knownMetadata({ x: Math.abs(xSpacing), y: Math.abs(ySpacing) })
      : unknownMetadata<{ x: number; y: number }>(
          'At least two coordinates are required on each axis to establish cell spacing.',
        );
  const transform =
    xSpacing !== null && ySpacing !== null
      ? knownMetadata<AffineTransform>({ values: [xSpacing, 0, xs[0], 0, ySpacing, ys[0]] })
      : unknownMetadata<AffineTransform>(
          'At least two coordinates are required on each axis to establish an affine transform.',
        );
  const filename = options.filename ?? 'terrain.geojson';
  const bounds =
    xs.length > 1 && ys.length > 1
      ? knownMetadata({
          west: xs[0],
          east: xs[xs.length - 1],
          south: ys[0],
          north: ys[ys.length - 1],
        })
      : unknownMetadata<BoundingBox>(
          'A one-row or one-column grid does not establish two-dimensional bounds.',
        );

  const dataset = createTerrainDataset({
    name:
      typeof marker.name === 'string' && marker.name.trim()
        ? marker.name.trim()
        : stripExtension(filename),
    source: {
      filename,
      format: 'geojson-elevation-grid',
      importedAt: options.importedAt ?? new Date().toISOString(),
      fingerprint: options.fingerprint ?? fingerprintText(source),
      selectedBand: null,
      sampleType: knownMetadata('GeoJSON number'),
    },
    width: xs.length,
    height: ys.length,
    elevations,
    noData: { mask, sourceValue: null },
    bounds,
    georeferencing: { transform, cellSize },
    horizontalUnits,
    elevationUnits,
    crs,
    warnings,
    unsupportedMetadata: unsupported,
    provenance: {
      classification: 'Imported',
      warnings,
      limitations: ['Only explicitly marked, regular Point grids are treated as terrain.'],
    },
  });

  return importResult(dataset);
}

export async function parseGeoTiffTerrain(
  arrayBuffer: ArrayBuffer,
  options: ImportOptions = {},
): Promise<TerrainImportResult> {
  const { fromArrayBuffer } = await import('geotiff');
  const tiff = await fromArrayBuffer(arrayBuffer);
  const image = await tiff.getImage();
  return parseGeoTiffImage(image as unknown as GeoTiffImageLike, {
    ...options,
    filename: options.filename ?? 'terrain.tif',
    fingerprint: options.fingerprint ?? fingerprintBytes(new Uint8Array(arrayBuffer)),
  });
}

export async function parseGeoTiffImage(
  image: GeoTiffImageLike,
  options: ImportOptions = {},
): Promise<TerrainImportResult> {
  const width = image.getWidth();
  const height = image.getHeight();
  validateDimensions(width, height);

  const warnings: string[] = [];
  const unsupported: string[] = [];
  const fileDirectory = safeCall(() => image.getFileDirectory(), {});
  const geoKeys = safeCall(() => image.getGeoKeys(), {}) ?? {};
  const bits = firstNumber(fileDirectory.BitsPerSample);
  const sampleFormatCode = firstNumber(fileDirectory.SampleFormat) ?? 1;
  const sampleType = describeSampleType(sampleFormatCode, bits);
  if (sampleType.status === 'unsupported') {
    throw new Error(sampleType.reason);
  }

  const raster = await image.readRasters({ samples: [0], interleave: true });
  const values =
    Array.isArray(raster) && raster.length === 1 && typeof raster[0] !== 'number'
      ? raster[0]
      : (raster as ArrayLike<number>);
  if (values.length !== width * height) {
    throw new Error(
      `GeoTIFF band 1 returned ${values.length} samples but expected ${width * height}.`,
    );
  }

  const noData = parseGeoTiffNoData(
    safeCall(() => image.getGDALNoData(), undefined),
    warnings,
  );
  const elevations: number[] = [];
  const mask: boolean[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = Number(values[index]);
    const missing = !Number.isFinite(value) || (noData !== null && value === noData);
    elevations.push(missing ? Number.NaN : value);
    mask.push(missing);
  }

  const bounds = parseGeoTiffBounds(
    safeCall(() => image.getBoundingBox(), []),
    warnings,
  );
  const origin = safeCall(() => image.getOrigin(), []);
  const resolution = safeCall(() => image.getResolution(), []);
  const georeferencing = parseGeoTiffGeoreferencing(origin, resolution, warnings);
  const { crs, horizontalUnits } = parseGeoTiffCrsAndUnits(geoKeys, warnings, unsupported);
  const elevationUnits = parseGeoTiffElevationUnits(geoKeys, warnings, unsupported);
  const filename = options.filename ?? 'terrain.tif';

  const dataset = createTerrainDataset({
    name: stripExtension(filename),
    source: {
      filename,
      format: 'geotiff',
      importedAt: options.importedAt ?? new Date().toISOString(),
      fingerprint:
        options.fingerprint ?? fingerprintText(`${filename}:${width}:${height}:${values.length}`),
      selectedBand: 1,
      sampleType,
    },
    width,
    height,
    elevations,
    noData: { mask, sourceValue: noData },
    bounds,
    georeferencing,
    horizontalUnits,
    elevationUnits,
    crs,
    warnings,
    unsupportedMetadata: unsupported,
    provenance: {
      classification: 'Imported',
      warnings,
      limitations: [
        'Only the first supported GeoTIFF sample band is imported. No reprojection is performed.',
      ],
    },
  });

  return importResult(dataset);
}

export function buildImportSummary(
  dataset: TerrainDataset,
  statistics: TerrainStatistics = terrainStatisticsFor(dataset),
): TerrainImportSummary {
  return Object.freeze({
    ...statistics,
    dimensions: `${dataset.width} × ${dataset.height}`,
    sourceFormat: dataset.source.format,
    bounds: dataset.bounds,
    crs: dataset.crs,
    cellSize: dataset.georeferencing.cellSize,
    transform: dataset.georeferencing.transform,
    horizontalUnits: dataset.horizontalUnits,
    elevationUnits: dataset.elevationUnits,
    warnings: dataset.warnings,
    unsupportedMetadata: dataset.unsupportedMetadata,
  });
}

function importResult(dataset: TerrainDataset): TerrainImportResult {
  return Object.freeze({ dataset, summary: buildImportSummary(dataset) });
}

function getTerrainPayload(input: unknown): TerrainJson {
  if (!isRecord(input)) {
    throw new Error('Terrain JSON must be an object.');
  }
  return isRecord(input.terrain) ? input.terrain : input;
}

function readElevationRows(
  value: unknown,
): { width: number; height: number; values: unknown[] } | null {
  if (!Array.isArray(value) || value.length === 0 || !value.every(Array.isArray)) {
    return null;
  }

  const rows = value as unknown[][];
  const width = rows[0].length;
  if (width === 0 || rows.some((row) => row.length !== width)) {
    throw new Error('Terrain elevation rows must be non-empty and all have the same length.');
  }
  return { width, height: rows.length, values: rows.flat() };
}

function readFlatElevationArray(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.some(Array.isArray)) {
    throw new Error(
      'Terrain data needs a flat elevation array or a rectangular nested elevation array.',
    );
  }
  return value;
}

function readPositiveInteger(value: unknown, fieldName: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || Number(value) <= 0) {
    throw new Error(`Terrain ${fieldName} must be a positive integer.`);
  }
  return Number(value);
}

function readNoDataValue(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Terrain noDataValue must be a finite number when supplied.');
  }
  return value;
}

function normalizeElevationValues(
  values: readonly unknown[],
  noDataValue: number | null,
): { elevations: number[]; mask: boolean[] } {
  const elevations: number[] = [];
  const mask: boolean[] = [];

  values.forEach((value, index) => {
    const missing =
      value === null || value === undefined || (noDataValue !== null && value === noDataValue);
    if (missing) {
      elevations.push(Number.NaN);
      mask.push(true);
      return;
    }

    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(
        `Terrain elevation at cell ${index} must be a finite number, null, or the declared no-data value.`,
      );
    }
    elevations.push(value);
    mask.push(false);
  });
  return { elevations, mask };
}

function parseBounds(value: unknown, warnings: string[]): MetadataValue<BoundingBox> {
  if (value === undefined) {
    warnings.push('Bounding box is unknown because the source did not provide bounds.');
    return unknownMetadata('not supplied by source');
  }
  if (!isRecord(value)) {
    throw new Error('Terrain bounds must be an object.');
  }
  const bounds = {
    west: Number(value.west),
    south: Number(value.south),
    east: Number(value.east),
    north: Number(value.north),
  };
  validateBounds(bounds);
  return knownMetadata(bounds);
}

function parseTransform(value: unknown, unsupported: string[]): MetadataValue<AffineTransform> {
  if (value === undefined) return unknownMetadata('not supplied by source');
  if (
    !Array.isArray(value) ||
    value.length !== 6 ||
    value.some((item) => typeof item !== 'number' || !Number.isFinite(item))
  ) {
    unsupported.push('Affine transform was supplied but is not a finite six-number array.');
    return unsupportedMetadata('invalid affine transform', value);
  }
  return knownMetadata({ values: value as [number, number, number, number, number, number] });
}

function cellSizeFromTransform(
  transform: MetadataValue<AffineTransform>,
): GridGeoreferencing['cellSize'] {
  if (transform.status !== 'known') {
    return unknownMetadata('affine transform is not known');
  }
  const [a, b, , d, e] = transform.value.values;
  const x = Math.hypot(a, d);
  const y = Math.hypot(b, e);
  return x > 0 && y > 0
    ? knownMetadata({ x, y })
    : unsupportedMetadata(
        'affine transform does not define positive cell spacing',
        transform.value,
      );
}

function parseCrs(
  value: unknown,
  warnings: string[],
  unsupported: string[],
): MetadataValue<CrsMetadata> {
  if (value === undefined) {
    warnings.push('CRS is unknown because the source did not provide one.');
    return unknownMetadata('not supplied by source');
  }
  if (typeof value === 'string' && value.trim()) {
    return knownMetadata({ identifier: value.trim() });
  }
  if (isRecord(value) && typeof value.identifier === 'string' && value.identifier.trim()) {
    const raw = Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== 'identifier' && key !== 'name'),
    );
    const name =
      typeof value.name === 'string' && value.name.trim() ? value.name.trim() : undefined;
    return knownMetadata({
      identifier: value.identifier.trim(),
      ...(name ? { name } : {}),
      raw,
    });
  }
  unsupported.push('CRS metadata was supplied but its identifier is not supported.');
  return unsupportedMetadata('unrecognized CRS metadata', value);
}

function parseUnit(
  value: unknown,
  kind: 'horizontal' | 'elevation',
  warnings: string[],
  unsupported: string[],
): MetadataValue<UnitDefinition> {
  if (value === undefined) {
    warnings.push(`${capitalize(kind)} units are unknown because the source did not provide them.`);
    return unknownMetadata('not supplied by source');
  }
  const unit = normalizeUnit(value);
  if (unit) return knownMetadata(unit);
  unsupported.push(`${capitalize(kind)} unit "${String(value)}" is unsupported.`);
  return unsupportedMetadata(`unsupported ${kind} unit`, value);
}

function normalizeUnit(value: unknown): UnitDefinition | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (['m', 'meter', 'meters', 'metre', 'metres'].includes(normalized)) {
    return { code: 'metre', label: 'metres' };
  }
  if (['ft', 'foot', 'feet', 'international foot'].includes(normalized)) {
    return { code: 'foot', label: 'feet' };
  }
  if (['degree', 'degrees', '°'].includes(normalized)) {
    return { code: 'degree', label: 'degrees' };
  }
  return null;
}

function readGeoJsonPoint(feature: unknown): GeoJsonPoint {
  if (!isRecord(feature) || feature.type !== 'Feature' || !isRecord(feature.geometry)) {
    throw new Error('Elevation-grid GeoJSON may contain only Point features.');
  }
  if (feature.geometry.type !== 'Point' || !Array.isArray(feature.geometry.coordinates)) {
    throw new Error(
      'Ordinary lines, polygons, and irregular geometries are vector data and cannot be imported as terrain.',
    );
  }

  const coordinates = feature.geometry.coordinates;
  const x = coordinates[0];
  const y = coordinates[1];
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y)
  ) {
    throw new Error('GeoJSON elevation-grid Point coordinates must contain finite x and y values.');
  }
  const properties = isRecord(feature.properties) ? feature.properties : {};
  let elevation: unknown = coordinates[2];
  if (typeof elevation !== 'number' || !Number.isFinite(elevation)) {
    elevation = ELEVATION_PROPERTY_NAMES.map((name) => properties[name]).find(
      (value) => typeof value === 'number' && Number.isFinite(value),
    );
  }
  if (typeof elevation !== 'number' || !Number.isFinite(elevation)) {
    throw new Error(
      'Every GeoJSON elevation-grid Point needs a finite z coordinate or elevation property.',
    );
  }
  return { x, y, elevation };
}

function validateRegularAxis(values: readonly number[], axis: 'x' | 'y'): void {
  if (values.length < 2) return;
  const spacing = values[1] - values[0];
  if (!(spacing > 0)) throw new Error(`GeoJSON ${axis}-axis spacing must be positive.`);
  const tolerance = Math.max(Math.abs(spacing) * 1e-9, Number.EPSILON * 100);
  for (let index = 2; index < values.length; index += 1) {
    const difference = values[index] - values[index - 1];
    if (Math.abs(difference - spacing) > tolerance) {
      throw new Error(`GeoJSON elevation points do not form a regular ${axis}-axis grid.`);
    }
  }
}

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right);
}

function parseGeoTiffNoData(value: string | null | undefined, warnings: string[]): number | null {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  warnings.push(
    `GeoTIFF no-data metadata "${value}" is unsupported; non-finite samples are still treated as missing.`,
  );
  return null;
}

function parseGeoTiffBounds(values: number[], warnings: string[]): MetadataValue<BoundingBox> {
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) {
    warnings.push('GeoTIFF bounding box is unavailable.');
    return unknownMetadata('not present in GeoTIFF metadata');
  }
  const bounds = { west: values[0], south: values[1], east: values[2], north: values[3] };
  validateBounds(bounds);
  return knownMetadata(bounds);
}

function parseGeoTiffGeoreferencing(
  origin: number[],
  resolution: number[],
  warnings: string[],
): GridGeoreferencing {
  if (
    origin.length >= 2 &&
    resolution.length >= 2 &&
    [origin[0], origin[1], resolution[0], resolution[1]].every(Number.isFinite) &&
    resolution[0] !== 0 &&
    resolution[1] !== 0
  ) {
    return {
      transform: knownMetadata({
        values: [resolution[0], 0, origin[0], 0, resolution[1], origin[1]],
      }),
      cellSize: knownMetadata({ x: Math.abs(resolution[0]), y: Math.abs(resolution[1]) }),
    };
  }
  warnings.push('GeoTIFF origin/resolution is unavailable; physical cell spacing is unknown.');
  return {
    transform: unknownMetadata('not present in GeoTIFF metadata'),
    cellSize: unknownMetadata('not present in GeoTIFF metadata'),
  };
}

function parseGeoTiffCrsAndUnits(
  geoKeys: Record<string, unknown>,
  warnings: string[],
  unsupported: string[],
): { crs: MetadataValue<CrsMetadata>; horizontalUnits: MetadataValue<UnitDefinition> } {
  const projectedCode = finiteNumber(geoKeys.ProjectedCSTypeGeoKey);
  const geographicCode = finiteNumber(geoKeys.GeographicTypeGeoKey);
  const raw = Object.freeze({ ...geoKeys });

  if (projectedCode && projectedCode !== 32767) {
    const unitCode = finiteNumber(geoKeys.ProjLinearUnitsGeoKey);
    const unit = geoTiffLinearUnit(unitCode);
    if (!unit) {
      warnings.push('Projected CRS is known, but its linear unit is unknown or unsupported.');
      if (unitCode) unsupported.push(`Unsupported GeoTIFF projected linear unit code ${unitCode}.`);
    }
    return {
      crs: knownMetadata({ identifier: `EPSG:${projectedCode}`, raw }),
      horizontalUnits: unit
        ? knownMetadata(unit)
        : unknownMetadata('projected linear unit not established'),
    };
  }

  if (geographicCode && geographicCode !== 32767) {
    warnings.push(
      'GeoTIFF uses a geographic CRS; degree spacing is not valid for authoritative slope without reprojection.',
    );
    return {
      crs: knownMetadata({ identifier: `EPSG:${geographicCode}`, raw }),
      horizontalUnits: knownMetadata({ code: 'degree', label: 'degrees' }),
    };
  }

  warnings.push('GeoTIFF CRS is unknown because no supported EPSG GeoKey was found.');
  return {
    crs: unknownMetadata('no supported projected or geographic CRS GeoKey'),
    horizontalUnits: unknownMetadata('cannot establish units without a supported CRS/unit GeoKey'),
  };
}

function parseGeoTiffElevationUnits(
  geoKeys: Record<string, unknown>,
  warnings: string[],
  unsupported: string[],
): MetadataValue<UnitDefinition> {
  const code = finiteNumber(geoKeys.VerticalUnitsGeoKey);
  if (!code) {
    warnings.push('GeoTIFF elevation units are unknown because no vertical unit GeoKey was found.');
    return unknownMetadata('no vertical unit GeoKey');
  }
  const unit = geoTiffLinearUnit(code);
  if (unit) return knownMetadata(unit);
  unsupported.push(`Unsupported GeoTIFF vertical unit code ${code}.`);
  return unsupportedMetadata('unsupported vertical unit GeoKey', code);
}

function geoTiffLinearUnit(code: number | null): UnitDefinition | null {
  if (code === 9001) return { code: 'metre', label: 'metres' };
  if (code === 9002 || code === 9003 || code === 9005 || code === 9006) {
    return { code: 'foot', label: 'feet' };
  }
  return null;
}

function describeSampleType(sampleFormat: number, bits: number | null): MetadataValue<string> {
  if (![1, 2, 3].includes(sampleFormat)) {
    return unsupportedMetadata(`GeoTIFF sample format ${sampleFormat} is unsupported.`);
  }
  if (bits !== null && ![8, 16, 32, 64].includes(bits)) {
    return unsupportedMetadata(`GeoTIFF ${bits}-bit samples are unsupported.`);
  }
  const kind =
    sampleFormat === 1
      ? 'unsigned integer'
      : sampleFormat === 2
        ? 'signed integer'
        : 'floating point';
  return knownMetadata(bits ? `${bits}-bit ${kind}` : kind);
}

function firstNumber(value: unknown): number | null {
  if (Array.isArray(value)) return finiteNumber(value[0]);
  if (ArrayBuffer.isView(value)) return finiteNumber((value as unknown as ArrayLike<unknown>)[0]);
  return finiteNumber(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeCall<T>(operation: () => T, fallback: T): T {
  try {
    return operation();
  } catch {
    return fallback;
  }
}

function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '') || 'Terrain';
}

function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export { MAX_TERRAIN_CELLS };

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read terrain file.'));
    reader.readAsText(file);
  });
}

function readFileArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('Unable to read terrain file as binary data.'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read terrain file.'));
    reader.readAsArrayBuffer(file);
  });
}
