import { copyAndFreezeJson } from './immutable';
import { validatePolygonRing, type ProjectCoordinate } from './parcel';
import { OPERATIONAL_FEATURE_BUDGETS } from './operationalPolicy';
import { fingerprintText } from './provenance';

export const OPERATIONAL_GEOMETRY_FINGERPRINT_VERSION = 1;

export type OperationalGeometryKind = 'Point' | 'LineString' | 'Polygon';

export interface OperationalPointGeometry {
  readonly type: 'Point';
  readonly coordinates: ProjectCoordinate;
}

export interface OperationalLineStringGeometry {
  readonly type: 'LineString';
  readonly coordinates: readonly ProjectCoordinate[];
}

/** v0.7 deliberately supports one simple exterior ring and rejects polygon holes. */
export interface OperationalPolygonGeometry {
  readonly type: 'Polygon';
  readonly coordinates: readonly [readonly ProjectCoordinate[]];
}

export type OperationalGeometry =
  OperationalPointGeometry | OperationalLineStringGeometry | OperationalPolygonGeometry;

export function normalizeOperationalGeometry(value: unknown): OperationalGeometry {
  const input = plainRecord(value, 'Operational geometry');
  exactKeys(input, ['type', 'coordinates'], 'Operational geometry');
  if (input.type === 'Point') {
    return copyAndFreezeJson({
      type: 'Point' as const,
      coordinates: coordinate(input.coordinates, 1),
    });
  }
  if (input.type === 'LineString') {
    const coordinates = coordinateArray(input.coordinates, 'Operational line coordinates');
    if (coordinates.length < 2)
      throw new Error('Operational lines require at least two coordinates.');
    for (let index = 1; index < coordinates.length; index += 1) {
      if (sameCoordinate(coordinates[index - 1], coordinates[index])) {
        throw new Error('Operational lines cannot contain consecutive duplicate coordinates.');
      }
    }
    if (new Set(coordinates.map(coordinateKey)).size < 2) {
      throw new Error('Operational lines require at least two distinct coordinates.');
    }
    return copyAndFreezeJson({ type: 'LineString' as const, coordinates });
  }
  if (input.type === 'Polygon') {
    if (!Array.isArray(input.coordinates))
      throw new Error('Operational polygon coordinates must be an array.');
    if (input.coordinates.length !== 1) {
      throw new Error(
        'v0.7 operational polygons support exactly one simple exterior ring; holes are unsupported.',
      );
    }
    const ring = validatePolygonRing(
      coordinateArray(input.coordinates[0], 'Operational polygon exterior ring'),
    );
    if (ring.length > OPERATIONAL_FEATURE_BUDGETS.maximumCoordinatesPerFeature) {
      throw new Error('Operational polygon exceeds the per-feature coordinate budget.');
    }
    return copyAndFreezeJson({ type: 'Polygon' as const, coordinates: [ring] as const });
  }
  throw new Error(`Unsupported operational geometry type: ${String(input.type)}.`);
}

export function countOperationalGeometryCoordinates(geometry: OperationalGeometry): number {
  switch (geometry.type) {
    case 'Point':
      return 1;
    case 'LineString':
      return geometry.coordinates.length;
    case 'Polygon':
      return geometry.coordinates[0].length;
  }
}

export function operationalGeometryCoordinates(
  geometry: OperationalGeometry,
): readonly ProjectCoordinate[] {
  switch (geometry.type) {
    case 'Point':
      return Object.freeze([geometry.coordinates]);
    case 'LineString':
      return geometry.coordinates;
    case 'Polygon':
      return geometry.coordinates[0];
  }
}

export function fingerprintOperationalGeometry(geometry: OperationalGeometry): string {
  const normalized = normalizeOperationalGeometry(geometry);
  const coordinates = operationalGeometryCoordinates(normalized)
    .map(([x, y]) => `${canonicalNumber(x)},${canonicalNumber(y)}`)
    .join(';');
  return fingerprintText(
    `operational-geometry:v${OPERATIONAL_GEOMETRY_FINGERPRINT_VERSION}:${normalized.type}:${coordinates}`,
  );
}

export function equalOperationalGeometry(
  left: OperationalGeometry,
  right: OperationalGeometry,
): boolean {
  const first = normalizeOperationalGeometry(left);
  const second = normalizeOperationalGeometry(right);
  if (first.type !== second.type) return false;
  const firstCoordinates = operationalGeometryCoordinates(first);
  const secondCoordinates = operationalGeometryCoordinates(second);
  return (
    firstCoordinates.length === secondCoordinates.length &&
    firstCoordinates.every((coordinate, index) =>
      sameCoordinate(coordinate, secondCoordinates[index]),
    )
  );
}

function coordinateArray(value: unknown, label: string): readonly ProjectCoordinate[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  if (value.length > OPERATIONAL_FEATURE_BUDGETS.maximumCoordinatesPerFeature) {
    throw new Error(
      `${label} exceeds the ${OPERATIONAL_FEATURE_BUDGETS.maximumCoordinatesPerFeature.toLocaleString()}-coordinate feature budget.`,
    );
  }
  return Object.freeze(value.map((entry, index) => coordinate(entry, index + 1)));
}

function coordinate(value: unknown, index: number): ProjectCoordinate {
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) {
    throw new Error(`Operational coordinate ${index} must contain two numbers.`);
  }
  if (value.length === 3 && value[2] !== null && value[2] !== undefined) {
    throw new Error('Operational v0.7 geometry is two-dimensional; Z values are unsupported.');
  }
  const x = value[0];
  const y = value[1];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    throw new Error(`Operational coordinate ${index} must contain finite numbers.`);
  }
  return Object.freeze([normalizeNegativeZero(x), normalizeNegativeZero(y)]);
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.prototype.toString.call(value) !== '[object Object]') {
    throw new Error(`${label} must be a plain object.`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  input: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unexpected = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unexpected.length > 0)
    throw new Error(`${label} contains unsupported fields: ${unexpected.join(', ')}.`);
}

function sameCoordinate(left: ProjectCoordinate, right: ProjectCoordinate): boolean {
  return left[0] === right[0] && left[1] === right[1];
}

function coordinateKey([x, y]: ProjectCoordinate): string {
  return `${canonicalNumber(x)},${canonicalNumber(y)}`;
}

function canonicalNumber(value: number): string {
  return normalizeNegativeZero(value).toString();
}

function normalizeNegativeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}
