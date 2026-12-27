import { copyAndFreezeJson } from './immutable';
import {
  DEFAULT_OPERATIONAL_LIMITATION,
  normalizeOperationalGeometry,
  type OperationalFeature,
  type OperationalGeometry,
} from './operationalFeature';
import type { ProjectCoordinate } from './parcel';
import { knownOperationalCrsKind, projectOperationalCrs } from './projectionAdapter';
import {
  spatialReferenceFromTerrain,
  spatialReferencesCompatible,
  type ProjectSpatialReference,
} from './spatialReference';
import type { TerrainDataset, UnitCode } from './terrain';
import { projectToGrid } from '../rendering/affineTransform';

export const MAX_OPERATIONAL_PROFILE_SAMPLES = 2_048;

export type OperationalMeasurementValue =
  | {
      readonly status: 'available';
      readonly value: number;
      readonly unit: string;
      readonly method: string;
      readonly warnings: readonly string[];
      readonly limitations: readonly string[];
    }
  | { readonly status: 'unavailable'; readonly reason: string };

export interface OperationalFeatureMeasurements {
  readonly featureId: string;
  readonly geometryFingerprint: string;
  readonly coordinates:
    | {
        readonly status: 'available';
        readonly x: number;
        readonly y: number;
        readonly unit: string;
        readonly crs: string;
        readonly method: 'project-coordinate';
        readonly limitations: readonly string[];
      }
    | { readonly status: 'unavailable'; readonly reason: string };
  readonly length: OperationalMeasurementValue;
  readonly perimeter: OperationalMeasurementValue;
  readonly area: OperationalMeasurementValue;
}

export interface OperationalTerrainProfileSample {
  readonly distance: number;
  readonly coordinate: ProjectCoordinate;
  readonly elevation: number | null;
  readonly resolved: boolean;
}

export interface OperationalTerrainProfile {
  readonly status: 'available';
  readonly featureId: string;
  readonly geometryFingerprint: string;
  readonly terrainLayerId: string;
  readonly terrainSourceFingerprint: string;
  readonly method: 'affine-triangle-linear-profile';
  readonly methodVersion: '1.0.0';
  readonly horizontalUnit: 'metre' | 'foot';
  readonly elevationUnit: 'metre' | 'foot';
  readonly sampleSpacing: number;
  readonly sampleCount: number;
  readonly samples: readonly OperationalTerrainProfileSample[];
  readonly totalDistance: number;
  readonly resolvedDistance: number;
  readonly unresolvedDistance: number;
  readonly ascent: number | null;
  readonly descent: number | null;
  readonly meanGradePercent: number | null;
  readonly maximumAbsoluteGradePercent: number | null;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export type OperationalTerrainProfileResult =
  OperationalTerrainProfile | { readonly status: 'unavailable'; readonly reason: string };

export function measureOperationalFeature(
  feature: Pick<OperationalFeature, 'id' | 'geometry' | 'geometryFingerprint'>,
  reference: ProjectSpatialReference,
): OperationalFeatureMeasurements {
  const geometry = normalizeOperationalGeometry(feature.geometry);
  const availability = linearMeasurementAvailability(reference);
  const unavailable = (reason: string): OperationalMeasurementValue =>
    Object.freeze({ status: 'unavailable', reason });
  const notApplicable = (label: string): OperationalMeasurementValue =>
    unavailable(`${label} is not applicable to ${geometry.type} geometry.`);
  if (availability.status === 'unavailable') {
    return copyAndFreezeJson({
      featureId: feature.id,
      geometryFingerprint: feature.geometryFingerprint,
      coordinates: { status: 'unavailable' as const, reason: availability.reason },
      length:
        geometry.type === 'LineString' ? unavailable(availability.reason) : notApplicable('Length'),
      perimeter:
        geometry.type === 'Polygon' ? unavailable(availability.reason) : notApplicable('Perimeter'),
      area: geometry.type === 'Polygon' ? unavailable(availability.reason) : notApplicable('Area'),
    });
  }
  const available = (value: number, unit: string, method: string): OperationalMeasurementValue =>
    copyAndFreezeJson({
      status: 'available' as const,
      value,
      unit,
      method,
      warnings: [
        'Planar measurements use the declared projected CRS and do not claim survey accuracy.',
      ],
      limitations: [DEFAULT_OPERATIONAL_LIMITATION],
    });
  const coordinateMeasurement =
    geometry.type === 'Point'
      ? copyAndFreezeJson({
          status: 'available' as const,
          x: geometry.coordinates[0],
          y: geometry.coordinates[1],
          unit: availability.unit,
          crs: reference.crs.status === 'known' ? reference.crs.value.identifier : 'unknown',
          method: 'project-coordinate' as const,
          limitations: [DEFAULT_OPERATIONAL_LIMITATION],
        })
      : ({
          status: 'unavailable' as const,
          reason: 'Point coordinates are available only for Point geometry.',
        } as const);
  const length =
    geometry.type === 'LineString'
      ? available(
          pathLength(geometry.coordinates, false),
          pluralUnit(availability.unit),
          'projected-planar',
        )
      : notApplicable('Length');
  const perimeter =
    geometry.type === 'Polygon'
      ? available(
          pathLength(geometry.coordinates[0], false),
          pluralUnit(availability.unit),
          'projected-planar',
        )
      : notApplicable('Perimeter');
  const area =
    geometry.type === 'Polygon'
      ? available(
          shoelaceArea(geometry.coordinates[0]),
          availability.unit === 'metre' ? 'square metres' : 'square feet',
          'planar-shoelace',
        )
      : notApplicable('Area');
  return copyAndFreezeJson({
    featureId: feature.id,
    geometryFingerprint: feature.geometryFingerprint,
    coordinates: coordinateMeasurement,
    length,
    perimeter,
    area,
  });
}

export function buildOperationalTerrainProfile(
  feature: Pick<OperationalFeature, 'id' | 'geometry' | 'geometryFingerprint'>,
  reference: ProjectSpatialReference,
  terrain: TerrainDataset,
): OperationalTerrainProfileResult {
  const geometry = normalizeOperationalGeometry(feature.geometry);
  if (geometry.type !== 'LineString') {
    return Object.freeze({
      status: 'unavailable',
      reason: 'Terrain profiles require LineString geometry.',
    });
  }
  const availability = linearMeasurementAvailability(reference);
  if (availability.status === 'unavailable')
    return Object.freeze({ status: 'unavailable', reason: availability.reason });
  if (!spatialReferencesCompatible(reference, spatialReferenceFromTerrain(terrain))) {
    return Object.freeze({
      status: 'unavailable',
      reason:
        'Terrain profile is unavailable because the active terrain is incompatible with the project spatial reference.',
    });
  }
  if (terrain.georeferencing.transform.status !== 'known') {
    return Object.freeze({
      status: 'unavailable',
      reason: `Terrain profile is unavailable because the terrain affine transform is ${terrain.georeferencing.transform.status}.`,
    });
  }
  if (terrain.elevationUnits.status !== 'known') {
    return Object.freeze({
      status: 'unavailable',
      reason: `Terrain profile is unavailable because elevation units are ${terrain.elevationUnits.status}.`,
    });
  }
  const elevationUnit = terrain.elevationUnits.value.code;
  if (elevationUnit !== 'metre' && elevationUnit !== 'foot') {
    return Object.freeze({
      status: 'unavailable',
      reason: 'Terrain profile elevation units must be metres or feet.',
    });
  }
  const totalDistance = pathLength(geometry.coordinates, false);
  if (!(totalDistance > 0))
    return Object.freeze({ status: 'unavailable', reason: 'Terrain profile line is degenerate.' });
  const cellSpacing =
    terrain.georeferencing.cellSize.status === 'known'
      ? Math.max(
          Number.EPSILON,
          Math.min(
            terrain.georeferencing.cellSize.value.x,
            terrain.georeferencing.cellSize.value.y,
          ),
        )
      : totalDistance / 100;
  const minimumSamples = Math.max(2, Math.ceil(totalDistance / cellSpacing) + 1);
  const sampleCount = Math.min(MAX_OPERATIONAL_PROFILE_SAMPLES, minimumSamples);
  const sampleSpacing = totalDistance / (sampleCount - 1);
  const samples: OperationalTerrainProfileSample[] = [];
  for (let index = 0; index < sampleCount; index += 1) {
    const distance = index === sampleCount - 1 ? totalDistance : index * sampleSpacing;
    const coordinate = coordinateAtDistance(geometry, distance);
    const elevation = sampleTerrain(terrain, coordinate);
    samples.push(Object.freeze({ distance, coordinate, elevation, resolved: elevation !== null }));
  }
  let resolvedDistance = 0;
  let unresolvedDistance = 0;
  let ascent = 0;
  let descent = 0;
  let gradeDistance = 0;
  let gradeRise = 0;
  let maximumAbsoluteGradePercent = 0;
  let resolvedPairs = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const span = samples[index].distance - samples[index - 1].distance;
    const first = samples[index - 1].elevation;
    const second = samples[index].elevation;
    if (first === null || second === null) {
      unresolvedDistance += span;
      continue;
    }
    resolvedDistance += span;
    const deltaElevation = convertLinearUnit(second - first, elevationUnit, availability.unit);
    if (deltaElevation >= 0) ascent += deltaElevation;
    else descent += -deltaElevation;
    const grade = span > 0 ? (deltaElevation / span) * 100 : 0;
    maximumAbsoluteGradePercent = Math.max(maximumAbsoluteGradePercent, Math.abs(grade));
    gradeDistance += span;
    gradeRise += deltaElevation;
    resolvedPairs += 1;
  }
  const warnings: string[] = [];
  if (unresolvedDistance > 0) {
    warnings.push(
      'Profile spans outside terrain or across no-data remain unresolved and were excluded from ascent/descent/grade summaries.',
    );
  }
  if (sampleCount === MAX_OPERATIONAL_PROFILE_SAMPLES && minimumSamples > sampleCount) {
    warnings.push(
      `Profile sampling reached the ${MAX_OPERATIONAL_PROFILE_SAMPLES.toLocaleString()}-sample budget; spacing was increased deterministically.`,
    );
  }
  return copyAndFreezeJson({
    status: 'available' as const,
    featureId: feature.id,
    geometryFingerprint: feature.geometryFingerprint,
    terrainLayerId: terrain.id,
    terrainSourceFingerprint: terrain.source.fingerprint,
    method: 'affine-triangle-linear-profile' as const,
    methodVersion: '1.0.0' as const,
    horizontalUnit: availability.unit,
    elevationUnit,
    sampleSpacing,
    sampleCount,
    samples,
    totalDistance,
    resolvedDistance,
    unresolvedDistance,
    ascent: resolvedPairs > 0 ? ascent : null,
    descent: resolvedPairs > 0 ? descent : null,
    meanGradePercent: gradeDistance > 0 ? (gradeRise / gradeDistance) * 100 : null,
    maximumAbsoluteGradePercent: resolvedPairs > 0 ? maximumAbsoluteGradePercent : null,
    warnings,
    limitations: [
      DEFAULT_OPERATIONAL_LIMITATION,
      'Terrain profiles sample the immutable source grid through its affine transform; they do not establish route suitability, drainage, accessibility, or engineering grade.',
    ],
  });
}

function linearMeasurementAvailability(
  reference: ProjectSpatialReference,
):
  | { readonly status: 'available'; readonly unit: 'metre' | 'foot' }
  | { readonly status: 'unavailable'; readonly reason: string } {
  if (reference.status !== 'known' || reference.crs.status !== 'known') {
    return {
      status: 'unavailable',
      reason: `Measurements are unavailable because the project spatial reference is ${reference.status}.`,
    };
  }
  if (reference.horizontalUnits.status !== 'known') {
    return {
      status: 'unavailable',
      reason: `Measurements are unavailable because horizontal units are ${reference.horizontalUnits.status}.`,
    };
  }
  const unit = reference.horizontalUnits.value.code;
  let operationalCrs: ReturnType<typeof projectOperationalCrs>;
  try {
    operationalCrs = projectOperationalCrs(reference);
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error instanceof Error ? error.message : 'Project CRS semantics are unavailable.',
    };
  }
  if (
    (unit !== 'metre' && unit !== 'foot') ||
    operationalCrs.kind !== 'projected' ||
    knownOperationalCrsKind(operationalCrs.identifier) !== 'projected'
  ) {
    return {
      status: 'unavailable',
      reason:
        'Measurements are unavailable for geographic, unknown-definition, or non-linear project coordinates; no geodesic or projected result is inferred.',
    };
  }
  return { status: 'available', unit };
}

function sampleTerrain(terrain: TerrainDataset, coordinate: ProjectCoordinate): number | null {
  if (terrain.georeferencing.transform.status !== 'known') return null;
  const mapped = projectToGrid(
    terrain.georeferencing.transform.value,
    coordinate[0],
    coordinate[1],
  );
  if (mapped.status === 'unavailable') return null;
  const { column, row } = mapped.value;
  if (column < 0 || row < 0 || column > terrain.width - 1 || row > terrain.height - 1) return null;
  const left = Math.min(Math.floor(column), terrain.width - 2);
  const top = Math.min(Math.floor(row), terrain.height - 2);
  const tx = column - left;
  const ty = row - top;
  const topLeft = top * terrain.width + left;
  const topRight = topLeft + 1;
  const bottomLeft = (top + 1) * terrain.width + left;
  const bottomRight = bottomLeft + 1;
  const triangle =
    tx + ty <= 1
      ? [
          [topLeft, 1 - tx - ty],
          [bottomLeft, ty],
          [topRight, tx],
        ]
      : [
          [bottomLeft, 1 - tx],
          [bottomRight, tx + ty - 1],
          [topRight, 1 - ty],
        ];
  if (
    triangle.some(
      ([index, weight]) =>
        weight > Number.EPSILON &&
        (terrain.noData.mask[index] || !Number.isFinite(terrain.elevations[index])),
    )
  ) {
    return null;
  }
  return triangle.reduce((sum, [index, weight]) => sum + terrain.elevations[index] * weight, 0);
}

function coordinateAtDistance(
  geometry: Extract<OperationalGeometry, { type: 'LineString' }>,
  target: number,
): ProjectCoordinate {
  let traversed = 0;
  for (let index = 1; index < geometry.coordinates.length; index += 1) {
    const start = geometry.coordinates[index - 1];
    const end = geometry.coordinates[index];
    const span = distance(start, end);
    if (target <= traversed + span || index === geometry.coordinates.length - 1) {
      const fraction = span > 0 ? Math.min(1, Math.max(0, (target - traversed) / span)) : 0;
      return Object.freeze([
        start[0] + (end[0] - start[0]) * fraction,
        start[1] + (end[1] - start[1]) * fraction,
      ]);
    }
    traversed += span;
  }
  return geometry.coordinates[geometry.coordinates.length - 1];
}

function pathLength(coordinates: readonly ProjectCoordinate[], close: boolean): number {
  let total = 0;
  for (let index = 1; index < coordinates.length; index += 1)
    total += distance(coordinates[index - 1], coordinates[index]);
  if (close && coordinates.length > 2)
    total += distance(coordinates[coordinates.length - 1], coordinates[0]);
  return total;
}

function shoelaceArea(ring: readonly ProjectCoordinate[]): number {
  let twiceArea = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    twiceArea += ring[index][0] * ring[index + 1][1] - ring[index + 1][0] * ring[index][1];
  }
  return Math.abs(twiceArea) / 2;
}

function distance(first: ProjectCoordinate, second: ProjectCoordinate): number {
  return Math.hypot(second[0] - first[0], second[1] - first[1]);
}

function pluralUnit(unit: 'metre' | 'foot'): string {
  return unit === 'metre' ? 'metres' : 'feet';
}

function convertLinearUnit(value: number, from: UnitCode, to: 'metre' | 'foot'): number {
  if (from === to) return value;
  if (from === 'metre' && to === 'foot') return value / 0.3048;
  if (from === 'foot' && to === 'metre') return value * 0.3048;
  throw new Error('Unsupported terrain profile unit conversion.');
}
