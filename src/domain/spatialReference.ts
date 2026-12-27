import { copyAndFreezeJson } from './immutable';
import type { CrsMetadata, MetadataValue, TerrainDataset, UnitDefinition } from './terrain';

export const PROJECT_SPATIAL_REFERENCE_ID = 'project-spatial-reference';

export type ProjectSpatialReferenceStatus = 'known' | 'unknown' | 'unsupported';

export interface ProjectSpatialReference {
  readonly id: typeof PROJECT_SPATIAL_REFERENCE_ID;
  readonly status: ProjectSpatialReferenceStatus;
  readonly crs: MetadataValue<CrsMetadata>;
  readonly horizontalUnits: MetadataValue<UnitDefinition>;
  readonly establishedByTerrainLayerId: string | null;
  readonly establishedBySourceFingerprint: string | null;
}

export function createUnknownProjectSpatialReference(
  reason = 'No imported source terrain has established a project spatial reference.',
): ProjectSpatialReference {
  return copyAndFreezeJson({
    id: PROJECT_SPATIAL_REFERENCE_ID,
    status: 'unknown' as const,
    crs: { status: 'unknown' as const, reason },
    horizontalUnits: { status: 'unknown' as const, reason },
    establishedByTerrainLayerId: null,
    establishedBySourceFingerprint: null,
  });
}

export function spatialReferenceFromTerrain(terrain: TerrainDataset): ProjectSpatialReference {
  const status: ProjectSpatialReferenceStatus =
    terrain.crs.status === 'unsupported' || terrain.horizontalUnits.status === 'unsupported'
      ? 'unsupported'
      : terrain.crs.status === 'known' && terrain.horizontalUnits.status === 'known'
        ? 'known'
        : 'unknown';
  return copyAndFreezeJson({
    id: PROJECT_SPATIAL_REFERENCE_ID,
    status,
    crs: terrain.crs,
    horizontalUnits: terrain.horizontalUnits,
    establishedByTerrainLayerId: terrain.id,
    establishedBySourceFingerprint: terrain.source.fingerprint,
  });
}

export function createProjectSpatialReference(
  input: ProjectSpatialReference,
): ProjectSpatialReference {
  if (input.id !== PROJECT_SPATIAL_REFERENCE_ID) {
    throw new Error(`Project spatial-reference ID must be ${PROJECT_SPATIAL_REFERENCE_ID}.`);
  }
  const expectedStatus: ProjectSpatialReferenceStatus =
    input.crs.status === 'unsupported' || input.horizontalUnits.status === 'unsupported'
      ? 'unsupported'
      : input.crs.status === 'known' && input.horizontalUnits.status === 'known'
        ? 'known'
        : 'unknown';
  if (input.status !== expectedStatus) {
    throw new Error('Project spatial-reference status does not match its CRS and unit metadata.');
  }
  if (
    (input.establishedByTerrainLayerId === null) !==
    (input.establishedBySourceFingerprint === null)
  ) {
    throw new Error(
      'Project spatial-reference terrain layer and source fingerprint must be supplied together.',
    );
  }
  return copyAndFreezeJson(input);
}

export function spatialReferencesCompatible(
  established: ProjectSpatialReference,
  candidate: ProjectSpatialReference,
): boolean {
  if (established.status !== candidate.status) return false;
  return (
    metadataCompatibilityKey(established.crs) === metadataCompatibilityKey(candidate.crs) &&
    metadataCompatibilityKey(established.horizontalUnits) ===
      metadataCompatibilityKey(candidate.horizontalUnits)
  );
}

export function spatialReferenceLabel(reference: ProjectSpatialReference): string {
  if (reference.status !== 'known') return `Spatial reference ${reference.status}`;
  const crs = reference.crs.status === 'known' ? reference.crs.value.identifier : 'unknown CRS';
  const units =
    reference.horizontalUnits.status === 'known'
      ? reference.horizontalUnits.value.label
      : 'unknown units';
  return `${crs} · ${units}`;
}

function metadataCompatibilityKey<T>(metadata: MetadataValue<T>): string {
  if (metadata.status === 'known') {
    if (isCrsMetadata(metadata.value)) {
      return `known:crs:${metadata.value.identifier.trim().toUpperCase()}`;
    }
    if (isUnitDefinition(metadata.value)) {
      return `known:unit:${metadata.value.code}`;
    }
    return `known:${stableJson(metadata.value)}`;
  }
  return `${metadata.status}:${metadata.reason}:${metadata.status === 'unsupported' ? stableJson(metadata.raw) : ''}`;
}

function isCrsMetadata(value: unknown): value is CrsMetadata {
  return value !== null && typeof value === 'object' && 'identifier' in value;
}

function isUnitDefinition(value: unknown): value is UnitDefinition {
  return value !== null && typeof value === 'object' && 'code' in value;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
    .join(',')}}`;
}
