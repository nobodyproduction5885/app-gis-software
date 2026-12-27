import { copyAndFreezeJson } from './immutable';
import {
  calculateParcelArea,
  isLinearUnit,
  MAX_PARCEL_VERTICES,
  validatePolygonRing,
  type ProjectCoordinate,
} from './parcel';
import { fingerprintText } from './provenance';
import type { ProjectSpatialReference } from './spatialReference';
import type { AffineTransform } from './terrain';

export const PARCEL_GEOMETRY_FINGERPRINT_VERSION = 1;
export const MAX_PARCEL_EDIT_VERTICES = MAX_PARCEL_VERTICES;
/**
 * Numeric-noise warning threshold in the durable projected coordinate unit.
 * Graphical editing is limited to known metre/foot project references, so one
 * millionth of either unit is far below a meaningful land-boundary edit while
 * still detecting floating-point copies that are not byte-exact duplicates.
 */
export const PARCEL_NEAR_DUPLICATE_TOLERANCE_PROJECT_UNITS = 1e-6;

export interface ParcelEditGeometry {
  /** Vertices never repeat the first coordinate; closure is represented explicitly. */
  readonly vertices: readonly ProjectCoordinate[];
  readonly closed: boolean;
}

export type ParcelGeometryIssueCode =
  | 'invalid-closure'
  | 'too-few-distinct-vertices'
  | 'consecutive-duplicate'
  | 'duplicate-vertex'
  | 'near-duplicate-vertex'
  | 'self-intersection'
  | 'non-adjacent-touch'
  | 'collinear-overlap'
  | 'zero-area'
  | 'outside-terrain';

export interface ParcelGeometryIssue {
  readonly code: ParcelGeometryIssueCode;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly vertexIndices: readonly number[];
  readonly segmentIndices: readonly number[];
}

export type ParcelLengthMeasurement =
  | {
      readonly status: 'available';
      readonly value: number;
      readonly unit: 'metre' | 'foot';
      readonly unitLabel: string;
      readonly method: 'projected-planar';
    }
  | { readonly status: 'unavailable'; readonly reason: string };

export interface ParcelSegmentMeasurement {
  readonly segmentIndex: number;
  readonly startVertexIndex: number;
  readonly endVertexIndex: number;
  readonly length: ParcelLengthMeasurement;
}

export interface ParcelAuditTerrainExtent {
  readonly transform: AffineTransform;
  readonly width: number;
  readonly height: number;
}

export interface ParcelGeometryAuditOptions {
  readonly spatialReference?: ProjectSpatialReference;
  readonly terrainExtent?: ParcelAuditTerrainExtent;
}

export interface ParcelGeometryAudit {
  readonly geometryFingerprint: string;
  readonly issues: readonly ParcelGeometryIssue[];
  readonly isDomainValid: boolean;
  readonly domainValidationMessage: string | null;
  readonly distinctVertexCount: number;
  readonly segmentMeasurements: readonly ParcelSegmentMeasurement[];
  readonly perimeter: ParcelLengthMeasurement;
  readonly area:
    | {
        readonly status: 'available';
        readonly squareUnits: number;
        readonly squareUnitLabel: 'square metres' | 'square feet';
        readonly acres: number;
        readonly method: 'planar-shoelace';
        readonly warning: string;
      }
    | { readonly status: 'unavailable'; readonly reason: string };
  readonly outsideVertexIndices: readonly number[];
  readonly outsideSegmentIndices: readonly number[];
  readonly measurementUnavailableReasons: readonly string[];
  readonly mappingWarnings: readonly string[];
}

export function createParcelEditGeometry(
  vertices: readonly ProjectCoordinate[],
  closed: boolean,
): ParcelEditGeometry {
  if (!Array.isArray(vertices)) throw new Error('Parcel edit vertices must be an array.');
  if (vertices.length > MAX_PARCEL_EDIT_VERTICES) {
    throw new Error(
      `Parcel editing supports at most ${MAX_PARCEL_EDIT_VERTICES.toLocaleString()} vertices.`,
    );
  }
  const copy = vertices.map((coordinate, index) => copyCoordinate(coordinate, index));
  if (copy.length > 1 && sameCoordinate(copy[0], copy[copy.length - 1])) {
    throw new Error(
      'Parcel edit geometry stores closure separately; do not repeat the first coordinate.',
    );
  }
  return Object.freeze({ vertices: Object.freeze(copy), closed });
}

export function parcelEditGeometryFromRing(ring: readonly ProjectCoordinate[]): ParcelEditGeometry {
  if (!Array.isArray(ring) || ring.length === 0) return createParcelEditGeometry([], false);
  const closed = ring.length > 1 && sameCoordinate(ring[0], ring[ring.length - 1]);
  return createParcelEditGeometry(closed ? ring.slice(0, -1) : ring, closed);
}

export function parcelEditGeometryToRing(
  geometry: ParcelEditGeometry,
): readonly ProjectCoordinate[] {
  const normalized = createParcelEditGeometry(geometry.vertices, geometry.closed);
  if (!normalized.closed || normalized.vertices.length === 0) {
    return normalized.vertices;
  }
  return Object.freeze([
    ...normalized.vertices,
    Object.freeze([...normalized.vertices[0]]) as ProjectCoordinate,
  ]);
}

export function fingerprintParcelGeometry(geometry: ParcelEditGeometry): string {
  const normalized = createParcelEditGeometry(geometry.vertices, geometry.closed);
  const coordinates = normalized.vertices
    .map(([x, y]) => `${canonicalNumber(x)},${canonicalNumber(y)}`)
    .join(';');
  return fingerprintText(
    `parcel-geometry:v${PARCEL_GEOMETRY_FINGERPRINT_VERSION}:${normalized.closed ? 'closed' : 'open'}:${coordinates}`,
  );
}

export function fingerprintParcelRing(ring: readonly ProjectCoordinate[]): string {
  return fingerprintParcelGeometry(parcelEditGeometryFromRing(ring));
}

export function auditParcelGeometry(
  geometry: ParcelEditGeometry,
  options: ParcelGeometryAuditOptions = {},
): ParcelGeometryAudit {
  const normalized = createParcelEditGeometry(geometry.vertices, geometry.closed);
  const vertices = normalized.vertices;
  const issues: ParcelGeometryIssue[] = [];
  const distinct = new Map<string, number[]>();

  for (let index = 0; index < vertices.length; index += 1) {
    const key = coordinateKey(vertices[index]);
    const indices = distinct.get(key) ?? [];
    indices.push(index);
    distinct.set(key, indices);
    if (index > 0 && sameCoordinate(vertices[index - 1], vertices[index])) {
      issues.push(
        issue(
          'consecutive-duplicate',
          'error',
          `Vertices ${index} and ${index + 1} are consecutive duplicates.`,
          [index - 1, index],
        ),
      );
    }
  }

  for (const indices of distinct.values()) {
    if (indices.length > 1) {
      issues.push(
        issue(
          'duplicate-vertex',
          'error',
          `The same coordinate is used by vertices ${indices.map((index) => index + 1).join(', ')}.`,
          indices,
        ),
      );
    }
  }

  const nearDuplicateToleranceSquared = PARCEL_NEAR_DUPLICATE_TOLERANCE_PROJECT_UNITS ** 2;
  for (let first = 0; first < vertices.length; first += 1) {
    for (let second = first + 1; second < vertices.length; second += 1) {
      if (sameCoordinate(vertices[first], vertices[second])) continue;
      const deltaX = vertices[first][0] - vertices[second][0];
      const deltaY = vertices[first][1] - vertices[second][1];
      if (deltaX * deltaX + deltaY * deltaY > nearDuplicateToleranceSquared) continue;
      issues.push(
        issue(
          'near-duplicate-vertex',
          'warning',
          `Vertices ${first + 1} and ${second + 1} are within ${PARCEL_NEAR_DUPLICATE_TOLERANCE_PROJECT_UNITS} project coordinate units. Review this numerical near-duplicate before relying on the boundary shape.`,
          [first, second],
        ),
      );
    }
  }

  if (!normalized.closed) {
    issues.push(
      issue(
        'invalid-closure',
        'error',
        'The parcel is open. Deliberately close the polygon before saving.',
      ),
    );
  }
  if (distinct.size < 3) {
    issues.push(
      issue(
        'too-few-distinct-vertices',
        'error',
        'A parcel requires at least three distinct vertices plus closure.',
      ),
    );
  }

  const edgeCount = normalized.closed ? vertices.length : Math.max(0, vertices.length - 1);
  for (let first = 0; first < edgeCount; first += 1) {
    const firstEnd = nextVertexIndex(first, vertices.length, normalized.closed);
    if (firstEnd === null) continue;
    for (let second = first + 1; second < edgeCount; second += 1) {
      const secondEnd = nextVertexIndex(second, vertices.length, normalized.closed);
      if (secondEnd === null || segmentsAreAdjacent(first, second, edgeCount, normalized.closed)) {
        continue;
      }
      const intersection = classifySegmentIntersection(
        vertices[first],
        vertices[firstEnd],
        vertices[second],
        vertices[secondEnd],
      );
      if (intersection === 'none') continue;
      const code: ParcelGeometryIssueCode =
        intersection === 'cross'
          ? 'self-intersection'
          : intersection === 'overlap'
            ? 'collinear-overlap'
            : 'non-adjacent-touch';
      const description =
        intersection === 'cross'
          ? 'cross'
          : intersection === 'overlap'
            ? 'overlap along a collinear span'
            : 'touch at a non-adjacent endpoint';
      issues.push(
        issue(
          code,
          'error',
          `Segments ${first + 1} and ${second + 1} ${description}.`,
          [],
          [first, second],
        ),
      );
    }
  }

  if (normalized.closed && vertices.length >= 3 && shoelaceArea(vertices) === 0) {
    issues.push(issue('zero-area', 'error', 'The parcel encloses zero planar area.'));
  }

  const outsideVertexIndices: number[] = [];
  const outsideSegmentIndices = new Set<number>();
  const mappingWarnings: string[] = [];
  if (options.terrainExtent) {
    const inverse = invertAffine(options.terrainExtent.transform);
    if (!inverse) {
      mappingWarnings.push(
        'Terrain-extent audit is unavailable because the affine transform is singular.',
      );
    } else if (
      !Number.isInteger(options.terrainExtent.width) ||
      !Number.isInteger(options.terrainExtent.height) ||
      options.terrainExtent.width < 2 ||
      options.terrainExtent.height < 2
    ) {
      mappingWarnings.push('Terrain-extent audit is unavailable because dimensions are invalid.');
    } else {
      for (let index = 0; index < vertices.length; index += 1) {
        const [column, row] = inverse(vertices[index]);
        if (
          column < 0 ||
          row < 0 ||
          column > options.terrainExtent.width - 1 ||
          row > options.terrainExtent.height - 1
        ) {
          outsideVertexIndices.push(index);
          if (index > 0) outsideSegmentIndices.add(index - 1);
          else if (normalized.closed && vertices.length > 0) {
            outsideSegmentIndices.add(vertices.length - 1);
          }
          if (normalized.closed || index < vertices.length - 1) {
            outsideSegmentIndices.add(index);
          }
        }
      }
      if (outsideVertexIndices.length > 0) {
        issues.push(
          issue(
            'outside-terrain',
            'warning',
            `${outsideVertexIndices.length} parcel ${outsideVertexIndices.length === 1 ? 'vertex is' : 'vertices are'} outside the active terrain extent. Outside portions are preserved, not clamped.`,
            outsideVertexIndices,
            [...outsideSegmentIndices].sort((a, b) => a - b),
          ),
        );
      }
    }
  }

  const measurement = measurementAvailability(options.spatialReference);
  const measurementUnavailableReasons =
    measurement.status === 'unavailable' ? [measurement.reason] : [];
  const segmentMeasurements: ParcelSegmentMeasurement[] = [];
  let perimeterValue = 0;
  for (let index = 0; index < edgeCount; index += 1) {
    const endIndex = nextVertexIndex(index, vertices.length, normalized.closed);
    if (endIndex === null) continue;
    const length =
      measurement.status === 'available'
        ? availableLength(distance(vertices[index], vertices[endIndex]), measurement.unit)
        : unavailableLength(measurement.reason);
    if (length.status === 'available') perimeterValue += length.value;
    segmentMeasurements.push(
      Object.freeze({
        segmentIndex: index,
        startVertexIndex: index,
        endVertexIndex: endIndex,
        length,
      }),
    );
  }

  const perimeter: ParcelLengthMeasurement =
    measurement.status === 'unavailable'
      ? unavailableLength(measurement.reason)
      : !normalized.closed || vertices.length < 3
        ? unavailableLength('Perimeter is unavailable until the parcel is a closed polygon.')
        : availableLength(perimeterValue, measurement.unit);

  let domainValidationMessage: string | null = null;
  let validatedRing: readonly ProjectCoordinate[] | null = null;
  try {
    validatedRing = validatePolygonRing(parcelEditGeometryToRing(normalized));
  } catch (error) {
    domainValidationMessage = error instanceof Error ? error.message : String(error);
  }

  const area = !validatedRing
    ? ({
        status: 'unavailable',
        reason: `Area is unavailable because the parcel is invalid: ${domainValidationMessage ?? 'validation failed'}`,
      } as const)
    : options.spatialReference
      ? calculateParcelArea({ polygon: validatedRing }, options.spatialReference)
      : ({
          status: 'unavailable',
          reason: 'Area is unavailable because no project spatial reference was supplied.',
        } as const);

  return copyAndFreezeJson({
    geometryFingerprint: fingerprintParcelGeometry(normalized),
    issues,
    isDomainValid: validatedRing !== null,
    domainValidationMessage,
    distinctVertexCount: distinct.size,
    segmentMeasurements,
    perimeter,
    area,
    outsideVertexIndices,
    outsideSegmentIndices: [...outsideSegmentIndices].sort((a, b) => a - b),
    measurementUnavailableReasons,
    mappingWarnings,
  });
}

function copyCoordinate(coordinate: ProjectCoordinate, index: number): ProjectCoordinate {
  if (
    !Array.isArray(coordinate) ||
    coordinate.length !== 2 ||
    !Number.isFinite(coordinate[0]) ||
    !Number.isFinite(coordinate[1])
  ) {
    throw new Error(`Parcel edit coordinate ${index + 1} must contain two finite values.`);
  }
  return Object.freeze([
    normalizeNegativeZero(coordinate[0]),
    normalizeNegativeZero(coordinate[1]),
  ]);
}

function canonicalNumber(value: number): string {
  return normalizeNegativeZero(value).toString();
}

function normalizeNegativeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function coordinateKey([x, y]: ProjectCoordinate): string {
  return `${canonicalNumber(x)}\u0000${canonicalNumber(y)}`;
}

function sameCoordinate(a: ProjectCoordinate, b: ProjectCoordinate): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function issue(
  code: ParcelGeometryIssueCode,
  severity: 'error' | 'warning',
  message: string,
  vertexIndices: readonly number[] = [],
  segmentIndices: readonly number[] = [],
): ParcelGeometryIssue {
  return Object.freeze({
    code,
    severity,
    message,
    vertexIndices: Object.freeze([...vertexIndices]),
    segmentIndices: Object.freeze([...segmentIndices]),
  });
}

function nextVertexIndex(index: number, vertexCount: number, closed: boolean): number | null {
  if (index + 1 < vertexCount) return index + 1;
  return closed && vertexCount > 0 ? 0 : null;
}

function segmentsAreAdjacent(
  first: number,
  second: number,
  edgeCount: number,
  closed: boolean,
): boolean {
  return second === first + 1 || (closed && first === 0 && second === edgeCount - 1);
}

type SegmentIntersection = 'none' | 'cross' | 'touch' | 'overlap';

function classifySegmentIntersection(
  a: ProjectCoordinate,
  b: ProjectCoordinate,
  c: ProjectCoordinate,
  d: ProjectCoordinate,
): SegmentIntersection {
  const abC = orientation(a, b, c);
  const abD = orientation(a, b, d);
  const cdA = orientation(c, d, a);
  const cdB = orientation(c, d, b);
  if (abC * abD < 0 && cdA * cdB < 0) return 'cross';

  if (abC === 0 && abD === 0 && cdA === 0 && cdB === 0) {
    const useX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
    const [a0, a1] = useX ? [a[0], b[0]] : [a[1], b[1]];
    const [c0, c1] = useX ? [c[0], d[0]] : [c[1], d[1]];
    const overlapStart = Math.max(Math.min(a0, a1), Math.min(c0, c1));
    const overlapEnd = Math.min(Math.max(a0, a1), Math.max(c0, c1));
    const tolerance = numericTolerance([a0, a1, c0, c1]);
    if (overlapEnd - overlapStart > tolerance) return 'overlap';
    if (overlapEnd >= overlapStart - tolerance) return 'touch';
    return 'none';
  }

  if (
    (abC === 0 && pointOnSegment(a, b, c)) ||
    (abD === 0 && pointOnSegment(a, b, d)) ||
    (cdA === 0 && pointOnSegment(c, d, a)) ||
    (cdB === 0 && pointOnSegment(c, d, b))
  ) {
    return 'touch';
  }
  return 'none';
}

function orientation(a: ProjectCoordinate, b: ProjectCoordinate, c: ProjectCoordinate): -1 | 0 | 1 {
  const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const scale = Math.max(1, ...[a[0], a[1], b[0], b[1], c[0], c[1]].map(Math.abs));
  const tolerance = Number.EPSILON * scale * scale * 64;
  if (Math.abs(cross) <= tolerance) return 0;
  return cross > 0 ? 1 : -1;
}

function pointOnSegment(
  start: ProjectCoordinate,
  end: ProjectCoordinate,
  point: ProjectCoordinate,
): boolean {
  const tolerance = numericTolerance([start[0], start[1], end[0], end[1], point[0], point[1]]);
  return (
    point[0] >= Math.min(start[0], end[0]) - tolerance &&
    point[0] <= Math.max(start[0], end[0]) + tolerance &&
    point[1] >= Math.min(start[1], end[1]) - tolerance &&
    point[1] <= Math.max(start[1], end[1]) + tolerance
  );
}

function numericTolerance(values: readonly number[]): number {
  return Number.EPSILON * Math.max(1, ...values.map(Math.abs)) * 64;
}

function shoelaceArea(vertices: readonly ProjectCoordinate[]): number {
  let twiceArea = 0;
  for (let index = 0; index < vertices.length; index += 1) {
    const next = vertices[(index + 1) % vertices.length];
    twiceArea += vertices[index][0] * next[1] - next[0] * vertices[index][1];
  }
  return Math.abs(twiceArea) / 2;
}

function distance(a: ProjectCoordinate, b: ProjectCoordinate): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function availableLength(
  value: number,
  unit: 'metre' | 'foot',
): Extract<ParcelLengthMeasurement, { status: 'available' }> {
  return Object.freeze({
    status: 'available',
    value,
    unit,
    unitLabel: unit === 'metre' ? 'metres' : 'feet',
    method: 'projected-planar',
  });
}

function unavailableLength(
  reason: string,
): Extract<ParcelLengthMeasurement, { status: 'unavailable' }> {
  return Object.freeze({ status: 'unavailable', reason });
}

function measurementAvailability(
  reference: ProjectSpatialReference | undefined,
):
  | { readonly status: 'available'; readonly unit: 'metre' | 'foot' }
  | { readonly status: 'unavailable'; readonly reason: string } {
  if (!reference) {
    return {
      status: 'unavailable',
      reason: 'Measurements are unavailable because no project spatial reference was supplied.',
    };
  }
  if (reference.crs.status !== 'known') {
    return {
      status: 'unavailable',
      reason: `Measurements are unavailable because the project CRS is ${reference.crs.status}.`,
    };
  }
  if (reference.horizontalUnits.status !== 'known') {
    return {
      status: 'unavailable',
      reason: `Measurements are unavailable because horizontal units are ${reference.horizontalUnits.status}.`,
    };
  }
  const unit = reference.horizontalUnits.value.code;
  if (!isLinearUnit(unit) || isGeographicCrs(reference.crs.value.identifier)) {
    return {
      status: 'unavailable',
      reason:
        'Measurements are unavailable for geographic or non-linear coordinates; no geodesic accuracy is claimed.',
    };
  }
  return { status: 'available', unit };
}

function isGeographicCrs(identifier: string): boolean {
  const normalized = identifier.toUpperCase();
  return normalized.includes('4326') || normalized.includes('CRS84') || normalized.includes('GEOG');
}

function invertAffine(
  transform: AffineTransform,
): ((coordinate: ProjectCoordinate) => readonly [number, number]) | null {
  const [a, b, c, d, e, f] = transform.values;
  const determinant = a * e - b * d;
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(d), Math.abs(e), 1);
  if (Math.abs(determinant) <= Number.EPSILON * scale * scale * 32) return null;
  return ([x, y]) =>
    Object.freeze([
      (e * (x - c) - b * (y - f)) / determinant,
      (-d * (x - c) + a * (y - f)) / determinant,
    ]);
}
