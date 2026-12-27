import { PROJECT_SPATIAL_REFERENCE_ID, type ProjectSpatialReference } from './spatialReference';
import type { UnitCode } from './terrain';
import {
  assertIsoTimestamp,
  assertNonEmptyText,
  copyAndFreezeJson,
  normalizeOptionalText,
  normalizeTags,
} from './immutable';
import { assertIdentifier, type DomainFactories } from './records';

export type ParcelStatus = 'planned' | 'active' | 'inactive' | 'archived';
export type ProjectCoordinate = readonly [number, number];

export interface Parcel {
  readonly id: string;
  readonly name: string;
  readonly polygon: readonly ProjectCoordinate[];
  readonly spatialReferenceId: typeof PROJECT_SPATIAL_REFERENCE_ID;
  readonly description?: string;
  readonly tags: readonly string[];
  readonly status: ParcelStatus;
  readonly soilObservations: readonly string[];
  readonly ecosystemObservations: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ParcelInput extends Omit<
  Parcel,
  | 'id'
  | 'description'
  | 'tags'
  | 'soilObservations'
  | 'ecosystemObservations'
  | 'createdAt'
  | 'updatedAt'
  | 'spatialReferenceId'
> {
  readonly id?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly soilObservations?: readonly string[];
  readonly ecosystemObservations?: readonly string[];
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly spatialReferenceId?: typeof PROJECT_SPATIAL_REFERENCE_ID;
}

export type ParcelAreaResult =
  | {
      readonly status: 'available';
      readonly squareUnits: number;
      readonly squareUnitLabel: 'square metres' | 'square feet';
      readonly acres: number;
      readonly method: 'planar-shoelace';
      readonly warning: string;
    }
  | { readonly status: 'unavailable'; readonly reason: string };

const SQUARE_METRES_PER_ACRE = 4_046.8564224;
const SQUARE_FEET_PER_ACRE = 43_560;
export const MAX_PARCEL_VERTICES = 500;

export function createParcel(input: ParcelInput, factories: DomainFactories = {}): Parcel {
  const statuses: readonly ParcelStatus[] = ['planned', 'active', 'inactive', 'archived'];
  if (!statuses.includes(input.status)) {
    throw new Error(`Unsupported parcel status: ${String(input.status)}.`);
  }
  const polygon = validatePolygonRing(input.polygon);
  const createdAt = assertIsoTimestamp(
    input.createdAt ?? factories.clock?.() ?? new Date().toISOString(),
    'Parcel created timestamp',
  );
  const updatedAt = assertIsoTimestamp(
    input.updatedAt ?? factories.clock?.() ?? createdAt,
    'Parcel updated timestamp',
  );
  if (Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error('Parcel updated timestamp cannot be earlier than its created timestamp.');
  }

  return copyAndFreezeJson({
    id: assertIdentifier(input.id ?? factories.id?.() ?? defaultId(), 'Parcel ID'),
    name: assertNonEmptyText(input.name, 'Parcel name', 200),
    polygon,
    spatialReferenceId: input.spatialReferenceId ?? PROJECT_SPATIAL_REFERENCE_ID,
    ...(normalizeOptionalText(input.description, 'Parcel description', 20_000)
      ? { description: normalizeOptionalText(input.description, 'Parcel description', 20_000) }
      : {}),
    tags: normalizeTags(input.tags),
    status: input.status,
    soilObservations: normalizeObservationTexts(input.soilObservations, 'Soil observation'),
    ecosystemObservations: normalizeObservationTexts(
      input.ecosystemObservations,
      'Ecosystem observation',
    ),
    createdAt,
    updatedAt,
  });
}

export function validatePolygonRing(
  ring: readonly ProjectCoordinate[],
): readonly ProjectCoordinate[] {
  if (!Array.isArray(ring) || ring.length < 4) {
    throw new Error('Parcel polygon requires at least three distinct vertices plus closure.');
  }
  if (ring.length - 1 > MAX_PARCEL_VERTICES) {
    throw new Error(
      `Parcel polygons may contain at most ${MAX_PARCEL_VERTICES.toLocaleString()} vertices.`,
    );
  }

  const copy = ring.map((coordinate, index) => {
    if (
      !Array.isArray(coordinate) ||
      coordinate.length !== 2 ||
      !Number.isFinite(coordinate[0]) ||
      !Number.isFinite(coordinate[1])
    ) {
      throw new Error(`Parcel coordinate ${index + 1} must contain two finite values.`);
    }
    return Object.freeze([coordinate[0], coordinate[1]]) as ProjectCoordinate;
  });

  if (!sameCoordinate(copy[0], copy[copy.length - 1])) {
    throw new Error('Parcel polygon ring must be closed by repeating the first vertex.');
  }

  for (let index = 1; index < copy.length; index += 1) {
    if (sameCoordinate(copy[index - 1], copy[index])) {
      throw new Error('Parcel polygon cannot contain consecutive duplicate vertices.');
    }
  }

  const distinct = new Set(copy.slice(0, -1).map(([x, y]) => `${x}\u0000${y}`));
  if (distinct.size < 3) {
    throw new Error('Parcel polygon requires at least three distinct vertices plus closure.');
  }

  assertSimplePolygon(copy);

  if (shoelaceArea(copy) === 0) {
    throw new Error('Parcel polygon must enclose a non-zero planar area.');
  }

  return Object.freeze(copy);
}

export function calculateParcelArea(
  parcel: Pick<Parcel, 'polygon'>,
  reference: ProjectSpatialReference,
): ParcelAreaResult {
  if (reference.crs.status !== 'known') {
    return Object.freeze({
      status: 'unavailable',
      reason: 'Area is unavailable because the project CRS is unknown.',
    });
  }
  if (reference.horizontalUnits.status !== 'known') {
    return Object.freeze({
      status: 'unavailable',
      reason: 'Area is unavailable because horizontal units are unknown.',
    });
  }

  const unit = reference.horizontalUnits.value.code;
  if (unit === 'degree' || isGeographicCrs(reference.crs.value.identifier)) {
    return Object.freeze({
      status: 'unavailable',
      reason: 'Area is unavailable for geographic coordinates; no geodesic area is claimed.',
    });
  }
  if (unit !== 'metre' && unit !== 'foot') {
    return Object.freeze({
      status: 'unavailable',
      reason: 'Area is unavailable because the horizontal unit is not supported.',
    });
  }

  const squareUnits = shoelaceArea(parcel.polygon);
  return Object.freeze({
    status: 'available',
    squareUnits,
    squareUnitLabel: unit === 'metre' ? 'square metres' : 'square feet',
    acres: squareUnits / (unit === 'metre' ? SQUARE_METRES_PER_ACRE : SQUARE_FEET_PER_ACRE),
    method: 'planar-shoelace',
    warning: 'Planar shoelace area assumes project coordinates use the declared linear CRS units.',
  });
}

function assertSimplePolygon(ring: readonly ProjectCoordinate[]): void {
  const edgeCount = ring.length - 1;
  for (let first = 0; first < edgeCount; first += 1) {
    const firstStart = ring[first];
    const firstEnd = ring[first + 1];
    for (let second = first + 1; second < edgeCount; second += 1) {
      const adjacent = second === first + 1 || (first === 0 && second === edgeCount - 1);
      if (adjacent) continue;
      if (segmentsIntersect(firstStart, firstEnd, ring[second], ring[second + 1])) {
        throw new Error(
          'Parcel polygon must be simple; non-adjacent edges cannot cross, overlap, or touch.',
        );
      }
    }
  }
}

function segmentsIntersect(
  a: ProjectCoordinate,
  b: ProjectCoordinate,
  c: ProjectCoordinate,
  d: ProjectCoordinate,
): boolean {
  const abC = orientation(a, b, c);
  const abD = orientation(a, b, d);
  const cdA = orientation(c, d, a);
  const cdB = orientation(c, d, b);
  if (abC * abD < 0 && cdA * cdB < 0) return true;
  return (
    (abC === 0 && pointOnSegment(a, b, c)) ||
    (abD === 0 && pointOnSegment(a, b, d)) ||
    (cdA === 0 && pointOnSegment(c, d, a)) ||
    (cdB === 0 && pointOnSegment(c, d, b))
  );
}

function orientation(a: ProjectCoordinate, b: ProjectCoordinate, c: ProjectCoordinate): -1 | 0 | 1 {
  const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const scale =
    Math.max(
      1,
      Math.abs(a[0]),
      Math.abs(a[1]),
      Math.abs(b[0]),
      Math.abs(b[1]),
      Math.abs(c[0]),
      Math.abs(c[1]),
    ) ** 2;
  const tolerance = Number.EPSILON * scale * 32;
  if (Math.abs(cross) <= tolerance) return 0;
  return cross > 0 ? 1 : -1;
}

function pointOnSegment(
  start: ProjectCoordinate,
  end: ProjectCoordinate,
  point: ProjectCoordinate,
): boolean {
  return (
    point[0] >= Math.min(start[0], end[0]) &&
    point[0] <= Math.max(start[0], end[0]) &&
    point[1] >= Math.min(start[1], end[1]) &&
    point[1] <= Math.max(start[1], end[1])
  );
}

function shoelaceArea(ring: readonly ProjectCoordinate[]): number {
  let twiceArea = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const current = ring[index];
    const next = ring[index + 1];
    twiceArea += current[0] * next[1] - next[0] * current[1];
  }
  return Math.abs(twiceArea) / 2;
}

function isGeographicCrs(identifier: string): boolean {
  const normalized = identifier.toUpperCase();
  return normalized.includes('4326') || normalized.includes('CRS84') || normalized.includes('GEOG');
}

function sameCoordinate(a: ProjectCoordinate, b: ProjectCoordinate): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function normalizeObservationTexts(
  values: readonly string[] | undefined,
  label: string,
): readonly string[] {
  return Object.freeze((values ?? []).map((value) => assertNonEmptyText(value, label, 2_000)));
}

function defaultId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `parcel-${Date.now().toString(36)}-${Math.floor(Math.random() * 0x1_0000_0000).toString(36)}`;
}

export function isLinearUnit(unit: UnitCode): unit is 'metre' | 'foot' {
  return unit === 'metre' || unit === 'foot';
}
