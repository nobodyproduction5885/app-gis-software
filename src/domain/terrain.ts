import {
  createTerrainProvenance,
  deterministicLayerId,
  type ProvenanceClassification,
  type TerrainProvenance,
} from './provenance';

export const TERRAIN_MODEL_VERSION = 1;
/** Complete source cells accepted and preserved by the import domain. */
export const MAX_IMPORTABLE_TERRAIN_CELLS = 4_000_000;
/** @deprecated Prefer the explicit import-budget name. */
export const MAX_TERRAIN_CELLS = MAX_IMPORTABLE_TERRAIN_CELLS;
export const MAX_ABSOLUTE_ELEVATION = 10_000_000;
export const TERRAIN_SURFACE_DIMENSIONS_ERROR =
  'Terrain surfaces require at least 2 columns and 2 rows. One-dimensional profiles are not supported yet.';

export type MetadataValue<T> =
  | { readonly status: 'known'; readonly value: T }
  | { readonly status: 'unknown'; readonly reason: string }
  | { readonly status: 'unsupported'; readonly reason: string; readonly raw?: unknown };

export interface BoundingBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export interface AffineTransform {
  /** x = a * column + b * row + c; y = d * column + e * row + f */
  readonly values: readonly [number, number, number, number, number, number];
}

export interface CellSize {
  readonly x: number;
  readonly y: number;
}

export interface GridGeoreferencing {
  readonly transform: MetadataValue<AffineTransform>;
  readonly cellSize: MetadataValue<CellSize>;
}

export type UnitCode = 'metre' | 'foot' | 'degree';

export interface UnitDefinition {
  readonly code: UnitCode;
  readonly label: string;
}

export interface CrsMetadata {
  readonly identifier: string;
  readonly name?: string;
  readonly raw?: Readonly<Record<string, unknown>>;
}

export type TerrainSourceFormat =
  'custom-json' | 'geojson-elevation-grid' | 'geotiff' | 'sample' | 'derived';

export interface NoDataDefinition {
  readonly mask: readonly boolean[];
  readonly sourceValue: number | null;
}

export interface TerrainSource {
  readonly filename: string;
  readonly format: TerrainSourceFormat;
  readonly importedAt: string;
  readonly fingerprint: string;
  readonly selectedBand: number | null;
  readonly sampleType: MetadataValue<string>;
}

export interface TerrainDataset {
  readonly id: string;
  readonly modelVersion: typeof TERRAIN_MODEL_VERSION;
  readonly name: string;
  readonly source: TerrainSource;
  readonly width: number;
  readonly height: number;
  readonly elevations: readonly number[];
  readonly noData: NoDataDefinition;
  readonly bounds: MetadataValue<BoundingBox>;
  readonly georeferencing: GridGeoreferencing;
  readonly horizontalUnits: MetadataValue<UnitDefinition>;
  readonly elevationUnits: MetadataValue<UnitDefinition>;
  readonly crs: MetadataValue<CrsMetadata>;
  readonly warnings: readonly string[];
  readonly unsupportedMetadata: readonly string[];
  readonly provenance: TerrainProvenance;
}

export interface TerrainStatistics {
  readonly totalCellCount: number;
  readonly validCellCount: number;
  readonly missingCellCount: number;
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly mean: number | null;
  readonly relief: number | null;
}

export interface TerrainDatasetInput extends Omit<
  TerrainDataset,
  'id' | 'modelVersion' | 'elevations' | 'noData' | 'warnings' | 'unsupportedMetadata'
> {
  readonly id?: string;
  readonly elevations: readonly number[];
  readonly noData: {
    readonly mask: readonly boolean[];
    readonly sourceValue?: number | null;
  };
  readonly warnings?: readonly string[];
  readonly unsupportedMetadata?: readonly string[];
}

const VALIDATED_TERRAIN_IDENTITIES = new WeakSet<object>();

export function knownMetadata<T>(value: T): MetadataValue<T> {
  return deepCopyAndFreeze({ status: 'known' as const, value }, 'metadata');
}

export function unknownMetadata<T>(reason: string): MetadataValue<T> {
  return deepCopyAndFreeze({ status: 'unknown' as const, reason }, 'metadata');
}

export function unsupportedMetadata<T>(reason: string, raw?: unknown): MetadataValue<T> {
  return deepCopyAndFreeze(
    raw === undefined
      ? { status: 'unsupported' as const, reason }
      : { status: 'unsupported' as const, reason, raw },
    'metadata',
  ) as MetadataValue<T>;
}

export function createTerrainDataset(input: TerrainDatasetInput): TerrainDataset {
  validateDimensions(input.width, input.height);
  const expectedCells = input.width * input.height;

  const source = { ...input.source };
  const candidateId =
    input.id ??
    deterministicLayerId(
      'terrain',
      `${source.fingerprint}:${source.selectedBand ?? 'none'}:${input.name}`,
    );
  if (typeof candidateId !== 'string' || !candidateId.trim() || candidateId.length > 200) {
    throw new Error('Terrain layer ID must contain between 1 and 200 characters.');
  }
  if (candidateId !== candidateId.trim()) {
    throw new Error('Terrain layer ID cannot contain surrounding whitespace.');
  }
  const id = candidateId;
  const provenance = createTerrainProvenance(input.provenance, {
    layerId: id,
    cellCount: expectedCells,
  });
  if ((provenance.classification === 'Derived') !== (source.format === 'derived')) {
    throw new Error(
      'Terrain provenance classification and source format must agree on Derived identity.',
    );
  }

  if (input.elevations.length !== expectedCells) {
    throw new Error(
      `Terrain has ${input.elevations.length} elevation values but expected ${expectedCells}.`,
    );
  }

  if (input.noData.mask.length !== expectedCells) {
    throw new Error(
      `Terrain has ${input.noData.mask.length} no-data flags but expected ${expectedCells}.`,
    );
  }

  const elevations = input.elevations.map((value, index) => {
    if (input.noData.mask[index]) {
      if (provenance.classification === 'Derived' && Number.isFinite(value)) {
        throw new Error(
          `Derived terrain no-data cell ${index} cannot retain a fabricated finite value.`,
        );
      }
      return Number.NaN;
    }

    if (!Number.isFinite(value)) {
      throw new Error(
        `Terrain elevation at cell ${index} must be finite or explicitly marked no-data.`,
      );
    }

    if (Math.abs(value) > MAX_ABSOLUTE_ELEVATION) {
      throw new Error(`Terrain elevation at cell ${index} exceeds the supported numeric range.`);
    }

    return value;
  });

  if (input.bounds.status === 'known') {
    validateBounds(input.bounds.value);
  }

  const mask = [...input.noData.mask];

  const dataset = Object.freeze({
    id,
    modelVersion: TERRAIN_MODEL_VERSION,
    name: input.name,
    source: deepCopyAndFreeze(source, 'terrain dataset.source'),
    width: input.width,
    height: input.height,
    elevations: Object.freeze(elevations),
    noData: Object.freeze({
      mask: Object.freeze(mask),
      sourceValue: input.noData.sourceValue ?? null,
    }),
    bounds: deepCopyAndFreeze(input.bounds, 'terrain dataset.bounds'),
    georeferencing: deepCopyAndFreeze(input.georeferencing, 'terrain dataset.georeferencing'),
    horizontalUnits: deepCopyAndFreeze(input.horizontalUnits, 'terrain dataset.horizontalUnits'),
    elevationUnits: deepCopyAndFreeze(input.elevationUnits, 'terrain dataset.elevationUnits'),
    crs: deepCopyAndFreeze(input.crs, 'terrain dataset.crs'),
    warnings: deepCopyAndFreeze(input.warnings ?? [], 'terrain dataset.warnings'),
    unsupportedMetadata: deepCopyAndFreeze(
      input.unsupportedMetadata ?? [],
      'terrain dataset.unsupportedMetadata',
    ),
    provenance,
  });
  VALIDATED_TERRAIN_IDENTITIES.add(dataset);
  return dataset;
}

/** Internal trust-brand check; it never validates caller-forged objects by shape alone. */
export function isValidatedTerrainDatasetIdentity(dataset: TerrainDataset): boolean {
  return VALIDATED_TERRAIN_IDENTITIES.has(dataset);
}

/** Revalidates and defensively copies a terrain layer without changing its stable identity. */
export function cloneTerrainDataset(dataset: TerrainDataset): TerrainDataset {
  return createTerrainDataset({
    id: dataset.id,
    name: dataset.name,
    source: dataset.source,
    width: dataset.width,
    height: dataset.height,
    elevations: dataset.elevations,
    noData: dataset.noData,
    bounds: dataset.bounds,
    georeferencing: dataset.georeferencing,
    horizontalUnits: dataset.horizontalUnits,
    elevationUnits: dataset.elevationUnits,
    crs: dataset.crs,
    warnings: dataset.warnings,
    unsupportedMetadata: dataset.unsupportedMetadata,
    provenance: dataset.provenance,
  });
}

export function summarizeTerrain(dataset: TerrainDataset): TerrainStatistics {
  let validCellCount = 0;
  let missingCellCount = 0;
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  let sum = 0;

  for (let index = 0; index < dataset.elevations.length; index += 1) {
    const elevation = dataset.elevations[index];

    if (dataset.noData.mask[index] || !Number.isFinite(elevation)) {
      missingCellCount += 1;
      continue;
    }

    validCellCount += 1;
    minimum = Math.min(minimum, elevation);
    maximum = Math.max(maximum, elevation);
    sum += elevation;
  }

  if (validCellCount === 0) {
    return Object.freeze({
      totalCellCount: dataset.elevations.length,
      validCellCount,
      missingCellCount,
      minimum: null,
      maximum: null,
      mean: null,
      relief: null,
    });
  }

  return Object.freeze({
    totalCellCount: dataset.elevations.length,
    validCellCount,
    missingCellCount,
    minimum,
    maximum,
    mean: sum / validCellCount,
    relief: maximum - minimum,
  });
}

export function provenanceLabel(dataset: TerrainDataset): ProvenanceClassification {
  return dataset.provenance.classification;
}

export function metadataLabel<T>(
  metadata: MetadataValue<T>,
  formatter: (value: T) => string,
): string {
  return metadata.status === 'known' ? formatter(metadata.value) : `Unknown (${metadata.reason})`;
}

export function validateDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('Terrain width and height must be positive integers.');
  }

  if (width < 2 || height < 2) {
    throw new Error(TERRAIN_SURFACE_DIMENSIONS_ERROR);
  }

  const cellCount = width * height;
  if (!Number.isSafeInteger(cellCount) || cellCount > MAX_IMPORTABLE_TERRAIN_CELLS) {
    throw new Error(
      `Terrain exceeds the import limit of ${MAX_IMPORTABLE_TERRAIN_CELLS.toLocaleString()} cells.`,
    );
  }
}

export function validateBounds(bounds: BoundingBox): void {
  const values = [bounds.west, bounds.south, bounds.east, bounds.north];
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error('Terrain bounds must contain finite numbers.');
  }

  if (bounds.west >= bounds.east || bounds.south >= bounds.north) {
    throw new Error('Terrain bounds must be ordered west < east and south < north.');
  }
}

/**
 * Copies and freezes the JSON-like metadata supported by the terrain model.
 * Cyclic and non-plain objects are rejected instead of being retained by reference.
 */
function deepCopyAndFreeze<T>(
  value: T,
  path: string,
  ancestors: WeakSet<object> = new WeakSet(),
): T {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (typeof value !== 'object') {
    throw new Error(`${path} contains unsupported ${typeof value} metadata.`);
  }

  const object = value as object;
  if (ancestors.has(object)) {
    throw new Error(`${path} contains cyclic metadata.`);
  }
  ancestors.add(object);

  if (Array.isArray(value)) {
    const copy = value.map((entry, index) =>
      deepCopyAndFreeze(entry, `${path}[${index}]`, ancestors),
    );
    ancestors.delete(object);
    return Object.freeze(copy) as T;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.prototype.toString.call(value) !== '[object Object]') {
    ancestors.delete(object);
    throw new Error(`${path} contains unsupported non-plain metadata.`);
  }

  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      ancestors.delete(object);
      throw new Error(`${path} contains forbidden object key ${key}.`);
    }
    if (entry === undefined) {
      ancestors.delete(object);
      throw new Error(`${path}.${key} contains unsupported undefined metadata.`);
    }
    copy[key] = deepCopyAndFreeze(entry, `${path}.${key}`, ancestors);
  }
  ancestors.delete(object);
  return Object.freeze(copy) as T;
}
