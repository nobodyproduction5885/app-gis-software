import type { ProjectCoordinate } from '../domain/parcel';
import { fingerprintText } from '../domain/provenance';
import {
  spatialReferenceFromTerrain,
  spatialReferencesCompatible,
  type ProjectSpatialReference,
} from '../domain/spatialReference';
import type { AffineTransform, TerrainDataset } from '../domain/terrain';
import {
  gridToProject,
  isSingularAffine,
  projectToGrid,
  type GridCoordinate,
} from './affineTransform';

export type ParcelGraphicalEditMapping =
  | {
      readonly status: 'available';
      readonly activeTerrainLayerId: string;
      readonly terrainClassification: 'Imported' | 'Derived';
      readonly width: number;
      readonly height: number;
      readonly transform: AffineTransform;
      readonly crsIdentifier: string;
      readonly horizontalUnit: 'metre' | 'foot';
      /** Stable across compatible source/Derived layer switching. */
      readonly compatibilityFingerprint: string;
    }
  | {
      readonly status: 'unavailable';
      readonly activeTerrainLayerId: string;
      readonly reason: string;
    };

export interface ParcelGridMappingResult {
  readonly coordinate: GridCoordinate;
  readonly insideTerrain: boolean;
}

/**
 * Establishes whether the active terrain is a truthful graphical editing surface.
 * Bounds-only guessing is deliberately absent: a known, invertible affine transform,
 * compatible known projected CRS, and known linear units are all required.
 */
export function createParcelGraphicalEditMapping(
  terrain: TerrainDataset,
  projectSpatialReference: ProjectSpatialReference,
): ParcelGraphicalEditMapping {
  if (
    terrain.provenance.classification !== 'Imported' &&
    terrain.provenance.classification !== 'Derived'
  ) {
    return unavailable(
      terrain.id,
      `Graphical parcel editing requires an Imported or compatible Derived terrain; the active terrain is ${terrain.provenance.classification}.`,
    );
  }
  if (projectSpatialReference.status !== 'known') {
    return unavailable(
      terrain.id,
      `Graphical parcel editing is unavailable because the project spatial reference is ${projectSpatialReference.status}. Coordinate-text editing remains available.`,
    );
  }
  if (terrain.crs.status !== 'known') {
    return unavailable(
      terrain.id,
      `Graphical parcel editing is unavailable because the active terrain CRS is ${terrain.crs.status}.`,
    );
  }
  if (terrain.horizontalUnits.status !== 'known') {
    return unavailable(
      terrain.id,
      `Graphical parcel editing is unavailable because the active terrain horizontal units are ${terrain.horizontalUnits.status}.`,
    );
  }
  if (
    terrain.horizontalUnits.value.code !== 'metre' &&
    terrain.horizontalUnits.value.code !== 'foot'
  ) {
    return unavailable(
      terrain.id,
      'Graphical parcel editing is unavailable for geographic degree grids; automatic reprojection is not implemented.',
    );
  }
  if (isGeographicCrs(terrain.crs.value.identifier)) {
    return unavailable(
      terrain.id,
      'Graphical parcel editing is unavailable for geographic CRS coordinates; no planar-metre interpretation is invented.',
    );
  }
  if (!spatialReferencesCompatible(projectSpatialReference, spatialReferenceFromTerrain(terrain))) {
    return unavailable(
      terrain.id,
      'Graphical parcel editing is unavailable because the active terrain is incompatible with the durable project spatial reference.',
    );
  }
  if (terrain.georeferencing.transform.status !== 'known') {
    return unavailable(
      terrain.id,
      `Graphical parcel editing is unavailable because the active terrain affine transform is ${terrain.georeferencing.transform.status}.`,
    );
  }
  if (isSingularAffine(terrain.georeferencing.transform.value)) {
    return unavailable(
      terrain.id,
      'Graphical parcel editing is unavailable because the active terrain affine transform is singular.',
    );
  }

  const transform = terrain.georeferencing.transform.value;
  const crsIdentifier = terrain.crs.value.identifier.trim().toUpperCase();
  const horizontalUnit = terrain.horizontalUnits.value.code;
  const compatibilityFingerprint = fingerprintText(
    [
      'parcel-edit-mapping:v1',
      terrain.width,
      terrain.height,
      ...transform.values.map(canonicalNumber),
      crsIdentifier,
      horizontalUnit,
    ].join('|'),
  );
  return Object.freeze({
    status: 'available',
    activeTerrainLayerId: terrain.id,
    terrainClassification: terrain.provenance.classification,
    width: terrain.width,
    height: terrain.height,
    transform,
    crsIdentifier,
    horizontalUnit,
    compatibilityFingerprint,
  });
}

export function mapParcelProjectCoordinateToGrid(
  mapping: Extract<ParcelGraphicalEditMapping, { status: 'available' }>,
  coordinate: ProjectCoordinate,
): ParcelGridMappingResult {
  const result = projectToGrid(mapping.transform, coordinate[0], coordinate[1]);
  if (result.status === 'unavailable') {
    throw new Error(result.warning);
  }
  return Object.freeze({
    coordinate: result.value,
    insideTerrain:
      result.value.column >= 0 &&
      result.value.row >= 0 &&
      result.value.column <= mapping.width - 1 &&
      result.value.row <= mapping.height - 1,
  });
}

export function mapParcelGridCoordinateToProject(
  mapping: Extract<ParcelGraphicalEditMapping, { status: 'available' }>,
  coordinate: GridCoordinate,
): ProjectCoordinate {
  if (!Number.isFinite(coordinate.column) || !Number.isFinite(coordinate.row)) {
    throw new Error('Parcel grid coordinate must contain finite values.');
  }
  const project = gridToProject(mapping.transform, coordinate.column, coordinate.row);
  return Object.freeze([project.x, project.y]);
}

export function parcelEditMappingsCompatible(
  first: ParcelGraphicalEditMapping,
  second: ParcelGraphicalEditMapping,
): boolean {
  return (
    first.status === 'available' &&
    second.status === 'available' &&
    first.compatibilityFingerprint === second.compatibilityFingerprint
  );
}

function unavailable(
  activeTerrainLayerId: string,
  reason: string,
): Extract<ParcelGraphicalEditMapping, { status: 'unavailable' }> {
  return Object.freeze({ status: 'unavailable', activeTerrainLayerId, reason });
}

function isGeographicCrs(identifier: string): boolean {
  const normalized = identifier.toUpperCase();
  return normalized.includes('4326') || normalized.includes('CRS84') || normalized.includes('GEOG');
}

function canonicalNumber(value: number): string {
  return (Object.is(value, -0) ? 0 : value).toString();
}
