import { copyAndFreezeJson, assertIsoTimestamp, assertNonEmptyText } from './immutable';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
  assertInterpolationWorkSupported,
  interpolationMethodDerivedIdentity,
  normalizeInterpolationMethodRequest,
  type InterpolationMethodId,
  type InterpolationMethodRequest,
} from './interpolationMethods';
import { interpolateElevationArrays } from './interpolationCore';
import { createParcel, type Parcel, type ParcelInput } from './parcel';
import {
  validateOperationalFeatureCollections,
  type OperationalFeature,
  type OperationalFeatureInput,
  type OperationalFeatureLayer,
  type OperationalFeatureLayerInput,
} from './operationalFeature';
import { fingerprintText } from './provenance';
import { equivalentOperationalCrs, projectOperationalCrs } from './projectionAdapter';
import { terrainResultContentFingerprint } from './terrainContentFingerprint';
import {
  assertIdentifier,
  createAttachmentMetadata,
  createNote,
  createObservation,
  createWorkItem,
  type AttachmentMetadata,
  type AttachmentMetadataInput,
  type DomainFactories,
  type Note,
  type NoteInput,
  type Observation,
  type ObservationInput,
  type WorkItem,
  type WorkItemInput,
} from './records';
import {
  createProjectSpatialReference,
  createUnknownProjectSpatialReference,
  PROJECT_SPATIAL_REFERENCE_ID,
  spatialReferenceFromTerrain,
  spatialReferencesCompatible,
  type ProjectSpatialReference,
} from './spatialReference';
import {
  cloneTerrainDataset,
  isValidatedTerrainDatasetIdentity,
  type TerrainDataset,
} from './terrain';
import {
  createTerrainAcquisition,
  createTerrainVerification,
  MAX_TERRAIN_ACQUISITION_RECORDS,
  MAX_TERRAIN_VERIFICATIONS_PER_LAYER,
  type TerrainAcquisitionInput,
  type TerrainAcquisitionRecord,
  type TerrainVerificationInput,
  type TerrainVerificationRecord,
} from './usgsAcquisition';

export const LAND_PROJECT_SCHEMA_VERSION = 6;
export const MAX_PROJECT_TERRAIN_LAYERS = 32;
export const MAX_PROJECT_RECORDS_PER_COLLECTION = 10_000;

export type ProjectViewMode = 'perspective-3d' | 'orthographic-2d';
export type TerrainColorRamp = 'elevation' | 'grayscale' | 'high-contrast' | 'lit';

export interface ProjectSettings {
  readonly verticalExaggeration: number;
  readonly selectedParcelId: string | null;
  readonly selectedOperationalLayerId: string | null;
  readonly selectedOperationalFeatureId: string | null;
  readonly viewMode: ProjectViewMode;
  readonly gridVisible: boolean;
  readonly wireframe: boolean;
  readonly parcelOverlayVisible: boolean;
  readonly parcelOverlayOpacity: number;
  readonly terrainOpacity: number;
  readonly colorRamp: TerrainColorRamp;
  readonly inspectorVisible: boolean;
}

export const DEFAULT_PROJECT_SETTINGS: Readonly<
  Omit<
    ProjectSettings,
    'selectedParcelId' | 'selectedOperationalLayerId' | 'selectedOperationalFeatureId'
  >
> = Object.freeze({
  verticalExaggeration: 1,
  viewMode: 'perspective-3d',
  gridVisible: true,
  wireframe: false,
  parcelOverlayVisible: true,
  parcelOverlayOpacity: 0.9,
  terrainOpacity: 1,
  colorRamp: 'elevation',
  inspectorVisible: true,
});

export interface MigrationHistoryEntry {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly migratedAt: string;
}

export interface LandProject {
  readonly id: string;
  readonly schemaVersion: typeof LAND_PROJECT_SCHEMA_VERSION;
  readonly sourceSchemaVersion: number;
  readonly name: string;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly spatialReference: ProjectSpatialReference;
  readonly activeTerrainLayerId: string | null;
  readonly terrainLayers: readonly TerrainDataset[];
  readonly parcels: readonly Parcel[];
  readonly operationalFeatureLayers: readonly OperationalFeatureLayer[];
  readonly operationalFeatures: readonly OperationalFeature[];
  readonly observations: readonly Observation[];
  readonly notes: readonly Note[];
  readonly workItems: readonly WorkItem[];
  readonly attachments: readonly AttachmentMetadata[];
  readonly terrainAcquisitions: readonly TerrainAcquisitionRecord[];
  readonly terrainVerifications: readonly TerrainVerificationRecord[];
  readonly settings: ProjectSettings;
  readonly migrationHistory: readonly MigrationHistoryEntry[];
}

export interface LandProjectInput {
  readonly id?: string;
  readonly schemaVersion?: number;
  readonly sourceSchemaVersion?: number;
  readonly name: string;
  readonly description?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly spatialReference?: ProjectSpatialReference;
  readonly activeTerrainLayerId?: string | null;
  readonly terrainLayers?: readonly TerrainDataset[];
  readonly parcels?: readonly (Parcel | ParcelInput)[];
  readonly operationalFeatureLayers?: readonly (
    OperationalFeatureLayer | OperationalFeatureLayerInput
  )[];
  readonly operationalFeatures?: readonly (OperationalFeature | OperationalFeatureInput)[];
  readonly observations?: readonly (Observation | ObservationInput)[];
  readonly notes?: readonly (Note | NoteInput)[];
  readonly workItems?: readonly (WorkItem | WorkItemInput)[];
  readonly attachments?: readonly (AttachmentMetadata | AttachmentMetadataInput)[];
  readonly terrainAcquisitions?: readonly (TerrainAcquisitionRecord | TerrainAcquisitionInput)[];
  readonly terrainVerifications?: readonly (TerrainVerificationRecord | TerrainVerificationInput)[];
  readonly settings?: Partial<ProjectSettings>;
  readonly migrationHistory?: readonly MigrationHistoryEntry[];
}

export function createLandProject(
  input: LandProjectInput,
  factories: DomainFactories = {},
): LandProject {
  if (input.schemaVersion !== undefined && input.schemaVersion !== LAND_PROJECT_SCHEMA_VERSION) {
    throw new Error(
      `Land project schema version ${input.schemaVersion} is unsupported; migrate it before construction.`,
    );
  }

  const createdAt = assertIsoTimestamp(
    input.createdAt ?? factories.clock?.() ?? new Date().toISOString(),
    'Project created timestamp',
  );
  const updatedAt = assertIsoTimestamp(
    input.updatedAt ?? factories.clock?.() ?? createdAt,
    'Project updated timestamp',
  );
  if (Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error('Project updated timestamp cannot be earlier than its created timestamp.');
  }

  const terrainLayers = (input.terrainLayers ?? []).map(cloneTerrainDataset);
  enforceCollectionLimit(terrainLayers, MAX_PROJECT_TERRAIN_LAYERS, 'terrain layers');
  const referenceTerrain =
    terrainLayers.find((terrain) => terrain.provenance.classification === 'Imported') ??
    terrainLayers[0];
  const spatialReference = input.spatialReference
    ? createProjectSpatialReference(input.spatialReference)
    : referenceTerrain
      ? spatialReferenceFromTerrain(referenceTerrain)
      : createUnknownProjectSpatialReference();
  for (const terrain of terrainLayers) {
    if (!spatialReferencesCompatible(spatialReference, spatialReferenceFromTerrain(terrain))) {
      throw new Error(
        `Terrain layer ${terrain.id} is incompatible with the project spatial reference.`,
      );
    }
  }
  const parcels = (input.parcels ?? []).map((parcel) => createParcel(parcel));
  const operationalCollections = validateOperationalFeatureCollections(
    input.operationalFeatureLayers ?? [],
    input.operationalFeatures ?? [],
  );
  const operationalFeatureLayers = operationalCollections.layers;
  const operationalFeatures = operationalCollections.features;
  validateOperationalLayerProjectCrs(operationalFeatureLayers, spatialReference);
  const observations = (input.observations ?? []).map((record) => createObservation(record));
  const notes = (input.notes ?? []).map((record) => createNote(record));
  const workItems = (input.workItems ?? []).map((record) => createWorkItem(record));
  const attachments = (input.attachments ?? []).map((record) => createAttachmentMetadata(record));
  const terrainAcquisitions = (input.terrainAcquisitions ?? []).map((record) =>
    createTerrainAcquisition(record),
  );
  const terrainVerifications = (input.terrainVerifications ?? []).map((record) =>
    createTerrainVerification(record),
  );
  enforceCollectionLimit(
    terrainAcquisitions,
    MAX_TERRAIN_ACQUISITION_RECORDS,
    'terrain acquisitions',
  );
  enforceTerrainVerificationLimits(terrainVerifications);

  for (const [records, label] of [
    [parcels, 'parcels'],
    [observations, 'observations'],
    [notes, 'notes'],
    [workItems, 'work items'],
    [attachments, 'attachments'],
    [terrainAcquisitions, 'terrain acquisitions'],
    [terrainVerifications, 'terrain verifications'],
  ] as const) {
    enforceCollectionLimit(records, MAX_PROJECT_RECORDS_PER_COLLECTION, label);
  }

  const id = assertIdentifier(input.id ?? factories.id?.() ?? defaultProjectId(), 'Project ID');
  const allIds = new Map<string, string>();
  addUniqueId(allIds, id, 'project');
  for (const [records, label] of [
    [terrainLayers, 'terrain layer'],
    [parcels, 'parcel'],
    [operationalFeatureLayers, 'operational feature layer'],
    [operationalFeatures, 'operational feature'],
    [observations, 'observation'],
    [notes, 'note'],
    [workItems, 'work item'],
    [attachments, 'attachment'],
    [terrainAcquisitions, 'terrain acquisition'],
    [terrainVerifications, 'terrain verification'],
  ] as const) {
    for (const record of records) addUniqueId(allIds, record.id, label);
  }
  validateDerivedTerrainLineage(terrainLayers);

  const parcelIds = new Set(parcels.map((parcel) => parcel.id));
  const operationalFeatureIds = new Set(operationalFeatures.map((feature) => feature.id));
  for (const record of [...observations, ...notes, ...workItems]) {
    if (record.parcelId && !parcelIds.has(record.parcelId)) {
      throw new Error(`Record ${record.id} links to missing parcel ${record.parcelId}.`);
    }
    if (record.target && !operationalFeatureIds.has(record.target.id)) {
      throw new Error(
        `Record ${record.id} links to missing operational feature ${record.target.id}.`,
      );
    }
  }
  for (const parcel of parcels) {
    if (parcel.spatialReferenceId !== spatialReference.id) {
      throw new Error(`Parcel ${parcel.id} does not use the project spatial reference.`);
    }
  }
  for (const observation of observations) {
    if (
      observation.coordinates &&
      observation.spatialReferenceId !== PROJECT_SPATIAL_REFERENCE_ID
    ) {
      throw new Error(`Observation ${observation.id} does not use the project spatial reference.`);
    }
  }

  const activeTerrainLayerId = input.activeTerrainLayerId ?? null;
  if (
    activeTerrainLayerId &&
    !terrainLayers.some((terrain) => terrain.id === activeTerrainLayerId)
  ) {
    throw new Error(`Active terrain layer ${activeTerrainLayerId} does not exist in the project.`);
  }

  const selectedParcelId = input.settings?.selectedParcelId ?? null;
  if (selectedParcelId && !parcelIds.has(selectedParcelId)) {
    throw new Error(`Selected parcel ${selectedParcelId} does not exist in the project.`);
  }
  const operationalLayerIds = new Set(operationalFeatureLayers.map((layer) => layer.id));
  const selectedOperationalLayerId = input.settings?.selectedOperationalLayerId ?? null;
  const selectedOperationalFeatureId = input.settings?.selectedOperationalFeatureId ?? null;
  validateOperationalSelection(
    selectedOperationalLayerId,
    selectedOperationalFeatureId,
    operationalLayerIds,
    operationalFeatures,
  );

  validateAttachmentLinks(attachments, id, allIds);
  validateTerrainMetadataLinks(terrainLayers, terrainAcquisitions, terrainVerifications);
  const migrationHistory = (input.migrationHistory ?? []).map((entry) => {
    if (
      !Number.isInteger(entry.fromVersion) ||
      !Number.isInteger(entry.toVersion) ||
      entry.toVersion !== entry.fromVersion + 1
    ) {
      throw new Error('Migration history entries must describe sequential schema versions.');
    }
    return {
      fromVersion: entry.fromVersion,
      toVersion: entry.toVersion,
      migratedAt: assertIsoTimestamp(entry.migratedAt, 'Migration timestamp'),
    };
  });

  const settings = createProjectSettings(input.settings);

  return Object.freeze({
    id,
    schemaVersion: LAND_PROJECT_SCHEMA_VERSION,
    sourceSchemaVersion: input.sourceSchemaVersion ?? LAND_PROJECT_SCHEMA_VERSION,
    name: assertNonEmptyText(input.name, 'Project name', 200),
    description: input.description?.trim() ?? '',
    createdAt,
    updatedAt,
    spatialReference,
    activeTerrainLayerId,
    terrainLayers: Object.freeze(terrainLayers),
    parcels: Object.freeze(parcels),
    operationalFeatureLayers,
    operationalFeatures,
    observations: Object.freeze(observations),
    notes: Object.freeze(notes),
    workItems: Object.freeze(workItems),
    attachments: Object.freeze(attachments),
    terrainAcquisitions: Object.freeze(terrainAcquisitions),
    terrainVerifications: Object.freeze(terrainVerifications),
    settings: copyAndFreezeJson({
      ...settings,
      selectedParcelId,
      selectedOperationalLayerId,
      selectedOperationalFeatureId,
    }),
    migrationHistory: copyAndFreezeJson(migrationHistory),
  });
}

export function createProjectSettings(input: Partial<ProjectSettings> = {}): ProjectSettings {
  const verticalExaggeration =
    input.verticalExaggeration ?? DEFAULT_PROJECT_SETTINGS.verticalExaggeration;
  if (
    !Number.isFinite(verticalExaggeration) ||
    verticalExaggeration < 0.25 ||
    verticalExaggeration > 10
  ) {
    throw new Error('Project vertical exaggeration must be between 0.25 and 10.');
  }

  const viewMode = input.viewMode ?? DEFAULT_PROJECT_SETTINGS.viewMode;
  if (viewMode !== 'perspective-3d' && viewMode !== 'orthographic-2d') {
    throw new Error('Project view mode must be perspective-3d or orthographic-2d.');
  }

  const colorRamp = input.colorRamp ?? DEFAULT_PROJECT_SETTINGS.colorRamp;
  if (!['elevation', 'grayscale', 'high-contrast', 'lit'].includes(colorRamp)) {
    throw new Error('Project terrain color ramp is unsupported.');
  }

  const parcelOverlayOpacity =
    input.parcelOverlayOpacity ?? DEFAULT_PROJECT_SETTINGS.parcelOverlayOpacity;
  const terrainOpacity = input.terrainOpacity ?? DEFAULT_PROJECT_SETTINGS.terrainOpacity;
  validateOpacity(parcelOverlayOpacity, 'Parcel overlay opacity');
  validateOpacity(terrainOpacity, 'Terrain opacity');

  for (const [value, label] of [
    [input.gridVisible ?? DEFAULT_PROJECT_SETTINGS.gridVisible, 'Grid visibility'],
    [input.wireframe ?? DEFAULT_PROJECT_SETTINGS.wireframe, 'Wireframe state'],
    [
      input.parcelOverlayVisible ?? DEFAULT_PROJECT_SETTINGS.parcelOverlayVisible,
      'Parcel overlay visibility',
    ],
    [input.inspectorVisible ?? DEFAULT_PROJECT_SETTINGS.inspectorVisible, 'Inspector visibility'],
  ] as const) {
    if (typeof value !== 'boolean') {
      throw new Error(`${label} must be a boolean.`);
    }
  }

  return copyAndFreezeJson({
    verticalExaggeration,
    selectedParcelId: input.selectedParcelId ?? null,
    selectedOperationalLayerId: input.selectedOperationalLayerId ?? null,
    selectedOperationalFeatureId: input.selectedOperationalFeatureId ?? null,
    viewMode,
    gridVisible: input.gridVisible ?? DEFAULT_PROJECT_SETTINGS.gridVisible,
    wireframe: input.wireframe ?? DEFAULT_PROJECT_SETTINGS.wireframe,
    parcelOverlayVisible:
      input.parcelOverlayVisible ?? DEFAULT_PROJECT_SETTINGS.parcelOverlayVisible,
    parcelOverlayOpacity,
    terrainOpacity,
    colorRamp,
    inspectorVisible: input.inspectorVisible ?? DEFAULT_PROJECT_SETTINGS.inspectorVisible,
  });
}

export function createEmptyLandProject(
  name: string,
  description = '',
  factories: DomainFactories = {},
): LandProject {
  return createLandProject({ name, description }, factories);
}

export function copyProjectWithNewIdentity(
  project: LandProject,
  name: string,
  factories: Required<DomainFactories>,
): LandProject {
  const timestamp = factories.clock();
  const id = factories.id();
  return createLandProject(
    {
      ...project,
      id,
      name,
      createdAt: timestamp,
      updatedAt: timestamp,
      attachments: project.attachments.map((attachment) =>
        attachment.linkedRecord.type === 'project'
          ? { ...attachment, linkedRecord: { type: 'project', id } }
          : attachment,
      ),
    },
    factories,
  );
}

export function projectWithChanges(
  project: LandProject,
  changes: Partial<Omit<LandProjectInput, 'id' | 'createdAt'>>,
  clock: () => string,
): LandProject {
  return projectWithChangesInternal(project, changes, clock, false);
}

/**
 * Trusted UI/domain result path for an already-created immutable terrain object.
 * Untrusted bundle, IndexedDB, import and external-data boundaries continue through
 * `createLandProject`/`projectWithChanges` and are defensively copied in full.
 */
export function projectWithTrustedTerrainLayers(
  project: LandProject,
  terrainLayers: readonly TerrainDataset[],
  activeTerrainLayerId: string,
  clock: () => string,
): LandProject {
  if (terrainLayers.some((terrain) => !isValidatedTerrainDatasetIdentity(terrain))) {
    throw new Error(
      'Trusted terrain update rejected an object outside the validated terrain domain.',
    );
  }
  return projectWithChangesInternal(project, { terrainLayers, activeTerrainLayerId }, clock, true);
}

function projectWithChangesInternal(
  project: LandProject,
  changes: Partial<Omit<LandProjectInput, 'id' | 'createdAt'>>,
  clock: () => string,
  reuseValidatedTerrain: boolean,
): LandProject {
  if (
    changes.schemaVersion !== undefined &&
    changes.schemaVersion !== LAND_PROJECT_SCHEMA_VERSION
  ) {
    throw new Error(
      `Land project schema version ${changes.schemaVersion} is unsupported; migrate it before construction.`,
    );
  }

  const updatedAt = assertIsoTimestamp(clock(), 'Project updated timestamp');
  if (Date.parse(updatedAt) < Date.parse(project.createdAt)) {
    throw new Error('Project updated timestamp cannot be earlier than its created timestamp.');
  }

  const terrainLayers =
    changes.terrainLayers === undefined
      ? project.terrainLayers
      : Object.freeze(
          changes.terrainLayers.map((terrain) =>
            project.terrainLayers.includes(terrain) ||
            (reuseValidatedTerrain && isValidatedTerrainDatasetIdentity(terrain))
              ? terrain
              : cloneTerrainDataset(terrain),
          ),
        );
  enforceCollectionLimit(terrainLayers, MAX_PROJECT_TERRAIN_LAYERS, 'terrain layers');

  const spatialReference =
    changes.spatialReference === undefined
      ? project.spatialReference
      : changes.spatialReference === project.spatialReference
        ? project.spatialReference
        : createProjectSpatialReference(changes.spatialReference);
  for (const terrain of terrainLayers) {
    if (!spatialReferencesCompatible(spatialReference, spatialReferenceFromTerrain(terrain))) {
      throw new Error(
        `Terrain layer ${terrain.id} is incompatible with the project spatial reference.`,
      );
    }
  }

  const parcels =
    changes.parcels === undefined
      ? project.parcels
      : Object.freeze(
          changes.parcels.map((parcel) =>
            project.parcels.includes(parcel as Parcel) ? (parcel as Parcel) : createParcel(parcel),
          ),
        );
  const operationalCollections =
    changes.operationalFeatureLayers === undefined && changes.operationalFeatures === undefined
      ? Object.freeze({
          layers: project.operationalFeatureLayers,
          features: project.operationalFeatures,
        })
      : validateOperationalFeatureCollections(
          changes.operationalFeatureLayers ?? project.operationalFeatureLayers,
          changes.operationalFeatures ?? project.operationalFeatures,
        );
  const operationalFeatureLayers = operationalCollections.layers;
  const operationalFeatures = operationalCollections.features;
  const observations =
    changes.observations === undefined
      ? project.observations
      : Object.freeze(
          changes.observations.map((record) =>
            project.observations.includes(record as Observation)
              ? (record as Observation)
              : createObservation(record),
          ),
        );
  const notes =
    changes.notes === undefined
      ? project.notes
      : Object.freeze(
          changes.notes.map((record) =>
            project.notes.includes(record as Note) ? (record as Note) : createNote(record),
          ),
        );
  const workItems =
    changes.workItems === undefined
      ? project.workItems
      : Object.freeze(
          changes.workItems.map((record) =>
            project.workItems.includes(record as WorkItem)
              ? (record as WorkItem)
              : createWorkItem(record),
          ),
        );
  const attachments =
    changes.attachments === undefined
      ? project.attachments
      : Object.freeze(
          changes.attachments.map((record) =>
            project.attachments.includes(record as AttachmentMetadata)
              ? (record as AttachmentMetadata)
              : createAttachmentMetadata(record),
          ),
        );
  const terrainAcquisitions =
    changes.terrainAcquisitions === undefined
      ? project.terrainAcquisitions
      : Object.freeze(
          changes.terrainAcquisitions.map((record) =>
            project.terrainAcquisitions.includes(record as TerrainAcquisitionRecord)
              ? (record as TerrainAcquisitionRecord)
              : createTerrainAcquisition(record),
          ),
        );
  const terrainVerifications =
    changes.terrainVerifications === undefined
      ? project.terrainVerifications
      : Object.freeze(
          changes.terrainVerifications.map((record) =>
            project.terrainVerifications.includes(record as TerrainVerificationRecord)
              ? (record as TerrainVerificationRecord)
              : createTerrainVerification(record),
          ),
        );
  enforceCollectionLimit(
    terrainAcquisitions,
    MAX_TERRAIN_ACQUISITION_RECORDS,
    'terrain acquisitions',
  );
  enforceTerrainVerificationLimits(terrainVerifications);
  for (const [records, label] of [
    [parcels, 'parcels'],
    [observations, 'observations'],
    [notes, 'notes'],
    [workItems, 'work items'],
    [attachments, 'attachments'],
    [terrainAcquisitions, 'terrain acquisitions'],
    [terrainVerifications, 'terrain verifications'],
  ] as const) {
    enforceCollectionLimit(records, MAX_PROJECT_RECORDS_PER_COLLECTION, label);
  }

  const activeTerrainLayerId =
    changes.activeTerrainLayerId === undefined
      ? project.activeTerrainLayerId
      : changes.activeTerrainLayerId;
  const settings =
    changes.settings === undefined
      ? project.settings
      : createProjectSettings({ ...project.settings, ...changes.settings });
  const migrationHistory =
    changes.migrationHistory === undefined
      ? project.migrationHistory
      : createMigrationHistory(changes.migrationHistory);

  if (changes.terrainLayers !== undefined) {
    validateDerivedTerrainLineage(terrainLayers);
  }

  validateProjectRelationships({
    projectId: project.id,
    spatialReference,
    terrainLayers,
    activeTerrainLayerId,
    parcels,
    operationalFeatureLayers,
    operationalFeatures,
    observations,
    notes,
    workItems,
    attachments,
    terrainAcquisitions,
    terrainVerifications,
    selectedParcelId: settings.selectedParcelId,
    selectedOperationalLayerId: settings.selectedOperationalLayerId,
    selectedOperationalFeatureId: settings.selectedOperationalFeatureId,
  });

  return Object.freeze({
    id: project.id,
    schemaVersion: LAND_PROJECT_SCHEMA_VERSION,
    sourceSchemaVersion: changes.sourceSchemaVersion ?? project.sourceSchemaVersion,
    name:
      changes.name === undefined
        ? project.name
        : assertNonEmptyText(changes.name, 'Project name', 200),
    description:
      changes.description === undefined ? project.description : changes.description.trim(),
    createdAt: project.createdAt,
    updatedAt,
    spatialReference,
    activeTerrainLayerId,
    terrainLayers,
    parcels,
    operationalFeatureLayers,
    operationalFeatures,
    observations,
    notes,
    workItems,
    attachments,
    terrainAcquisitions,
    terrainVerifications,
    settings,
    migrationHistory,
  });
}

interface ProjectRelationshipInput {
  readonly projectId: string;
  readonly spatialReference: ProjectSpatialReference;
  readonly terrainLayers: readonly TerrainDataset[];
  readonly activeTerrainLayerId: string | null;
  readonly parcels: readonly Parcel[];
  readonly operationalFeatureLayers: readonly OperationalFeatureLayer[];
  readonly operationalFeatures: readonly OperationalFeature[];
  readonly observations: readonly Observation[];
  readonly notes: readonly Note[];
  readonly workItems: readonly WorkItem[];
  readonly attachments: readonly AttachmentMetadata[];
  readonly terrainAcquisitions: readonly TerrainAcquisitionRecord[];
  readonly terrainVerifications: readonly TerrainVerificationRecord[];
  readonly selectedParcelId: string | null;
  readonly selectedOperationalLayerId: string | null;
  readonly selectedOperationalFeatureId: string | null;
}

function validateProjectRelationships(input: ProjectRelationshipInput): void {
  const allIds = new Map<string, string>();
  addUniqueId(allIds, input.projectId, 'project');
  for (const [records, label] of [
    [input.terrainLayers, 'terrain layer'],
    [input.parcels, 'parcel'],
    [input.operationalFeatureLayers, 'operational feature layer'],
    [input.operationalFeatures, 'operational feature'],
    [input.observations, 'observation'],
    [input.notes, 'note'],
    [input.workItems, 'work item'],
    [input.attachments, 'attachment'],
    [input.terrainAcquisitions, 'terrain acquisition'],
    [input.terrainVerifications, 'terrain verification'],
  ] as const) {
    for (const record of records) addUniqueId(allIds, record.id, label);
  }

  const parcelIds = new Set(input.parcels.map((parcel) => parcel.id));
  const operationalFeatureIds = new Set(input.operationalFeatures.map((feature) => feature.id));
  for (const record of [...input.observations, ...input.notes, ...input.workItems]) {
    if (record.parcelId && !parcelIds.has(record.parcelId)) {
      throw new Error(`Record ${record.id} links to missing parcel ${record.parcelId}.`);
    }
    if (record.target && !operationalFeatureIds.has(record.target.id)) {
      throw new Error(
        `Record ${record.id} links to missing operational feature ${record.target.id}.`,
      );
    }
  }
  for (const parcel of input.parcels) {
    if (parcel.spatialReferenceId !== input.spatialReference.id) {
      throw new Error(`Parcel ${parcel.id} does not use the project spatial reference.`);
    }
  }
  for (const observation of input.observations) {
    if (
      observation.coordinates &&
      observation.spatialReferenceId !== PROJECT_SPATIAL_REFERENCE_ID
    ) {
      throw new Error(`Observation ${observation.id} does not use the project spatial reference.`);
    }
  }
  if (
    input.activeTerrainLayerId &&
    !input.terrainLayers.some((terrain) => terrain.id === input.activeTerrainLayerId)
  ) {
    throw new Error(
      `Active terrain layer ${input.activeTerrainLayerId} does not exist in the project.`,
    );
  }
  if (input.selectedParcelId && !parcelIds.has(input.selectedParcelId)) {
    throw new Error(`Selected parcel ${input.selectedParcelId} does not exist in the project.`);
  }
  validateOperationalFeatureCollections(input.operationalFeatureLayers, input.operationalFeatures);
  validateOperationalLayerProjectCrs(input.operationalFeatureLayers, input.spatialReference);
  validateOperationalSelection(
    input.selectedOperationalLayerId,
    input.selectedOperationalFeatureId,
    new Set(input.operationalFeatureLayers.map((layer) => layer.id)),
    input.operationalFeatures,
  );
  validateAttachmentLinks(input.attachments, input.projectId, allIds);
  validateTerrainMetadataLinks(
    input.terrainLayers,
    input.terrainAcquisitions,
    input.terrainVerifications,
  );
}

function validateTerrainMetadataLinks(
  terrainLayers: readonly TerrainDataset[],
  acquisitions: readonly TerrainAcquisitionRecord[],
  verifications: readonly TerrainVerificationRecord[],
): void {
  const terrainById = new Map(terrainLayers.map((terrain) => [terrain.id, terrain]));
  for (const record of [...acquisitions, ...verifications]) {
    if (!terrainById.has(record.terrainLayerId)) {
      throw new Error(
        `Terrain metadata record ${record.id} links to missing terrain ${record.terrainLayerId}.`,
      );
    }
  }
  for (const record of acquisitions) {
    const terrain = terrainById.get(record.terrainLayerId)!;
    if (
      terrain.provenance.classification !== 'Imported' ||
      terrain.source.format !== 'geotiff' ||
      record.dimensions[0] !== terrain.width ||
      record.dimensions[1] !== terrain.height ||
      record.sourceFingerprint !== terrain.source.fingerprint
    ) {
      throw new Error(
        `Terrain acquisition ${record.id} does not match linked terrain ${terrain.id}.`,
      );
    }
    if (terrain.crs.status === 'known') {
      if (record.actualOutputCrs !== terrain.crs.value.identifier)
        throw new Error(
          `Terrain acquisition ${record.id} actual CRS contradicts linked terrain ${terrain.id}.`,
        );
    } else if (terrain.crs.status === 'unknown') {
      if (record.actualOutputCrs !== null)
        throw new Error(
          `Terrain acquisition ${record.id} invents a CRS for unknown terrain ${terrain.id}.`,
        );
    } else {
      throw new Error(
        `Terrain acquisition ${record.id} cannot truthfully link to unsupported terrain CRS metadata.`,
      );
    }
    if (record.mode === 'bounded-3dep-extract') {
      if (
        terrain.crs.status !== 'known' ||
        terrain.horizontalUnits.status !== 'known' ||
        terrain.horizontalUnits.value.code !== 'metre' ||
        record.requestedOutputCrs === null ||
        record.actualOutputCrs !== record.requestedOutputCrs
      )
        throw new Error(
          `Bounded acquisition ${record.id} must match known projected-metre terrain georeferencing.`,
        );
    } else if (record.requestedOutputCrs !== null) {
      throw new Error(
        `Published acquisition ${record.id} cannot claim a requested output CRS because no reprojection was requested.`,
      );
    }
  }
  const verificationCounts = new Map<string, number>();
  for (const record of verifications) {
    const terrain = terrainById.get(record.terrainLayerId)!;
    if (terrain.provenance.classification !== 'Imported') {
      throw new Error(`Terrain verification ${record.id} must link to an Imported terrain source.`);
    }
    if (record.sourceCell === null) {
      if (record.terrainElevation !== null)
        throw new Error(
          `Terrain verification ${record.id} cannot retain a terrain elevation without a source cell.`,
        );
    } else {
      const [row, column] = record.sourceCell;
      if (row >= terrain.height || column >= terrain.width)
        throw new Error(`Terrain verification ${record.id} source cell is outside its terrain.`);
      const index = row * terrain.width + column;
      if (terrain.noData.mask[index])
        throw new Error(`Terrain verification ${record.id} source cell is no-data.`);
      const elevation = terrain.elevations[index];
      if (record.terrainElevation === null)
        throw new Error(
          `Terrain verification ${record.id} must retain the compared terrain elevation.`,
        );
      const tolerance = Math.max(1e-9, Math.abs(elevation) * 1e-9);
      if (Math.abs(record.terrainElevation - elevation) > tolerance)
        throw new Error(
          `Terrain verification ${record.id} elevation does not match its immutable source cell.`,
        );
    }
    const count = (verificationCounts.get(record.terrainLayerId) ?? 0) + 1;
    if (count > 32)
      throw new Error('A terrain layer may retain at most 32 USGS verification records.');
    verificationCounts.set(record.terrainLayerId, count);
  }
}

const LEGACY_DERIVED_METHOD_NAME = 'orthogonal-neighbor-mean';
const LEGACY_DERIVED_METHOD_VERSION = '1.0.0';

/**
 * Validates cross-layer claims only after every terrain has crossed its own runtime boundary.
 * Complete v0.5 interpolation evidence is scanned once on project load or terrain mutation;
 * presentation-only project updates retain the already-validated immutable terrain identities.
 */
function validateDerivedTerrainLineage(terrainLayers: readonly TerrainDataset[]): void {
  const terrainById = new Map(terrainLayers.map((terrain) => [terrain.id, terrain]));

  for (const terrain of terrainLayers) {
    if (terrain.provenance.classification !== 'Derived') continue;
    for (const sourceId of terrain.provenance.sourceLayerIds) {
      const source = terrainById.get(sourceId);
      if (!source) {
        throw new Error(
          `Derived terrain ${terrain.id} links to missing source terrain ${sourceId}.`,
        );
      }
      validateDerivedSpatialCompatibility(terrain, source);
    }
  }

  const states = new Map<string, 'visiting' | 'visited'>();
  const visit = (terrain: TerrainDataset, path: readonly string[]): void => {
    const state = states.get(terrain.id);
    if (state === 'visited') return;
    if (state === 'visiting') {
      throw new Error(
        `Derived terrain lineage contains a cycle: ${[...path, terrain.id].join(' -> ')}.`,
      );
    }
    states.set(terrain.id, 'visiting');
    if (terrain.provenance.classification === 'Derived') {
      for (const sourceId of terrain.provenance.sourceLayerIds) {
        visit(terrainById.get(sourceId)!, [...path, terrain.id]);
      }
    }
    states.set(terrain.id, 'visited');
  };
  for (const terrain of terrainLayers) visit(terrain, []);

  for (const terrain of terrainLayers) {
    if (terrain.provenance.classification !== 'Derived') continue;
    validateDerivedMethodAndEvidence(terrain, terrainById);
  }
}

function validateDerivedMethodAndEvidence(
  terrain: TerrainDataset,
  terrainById: ReadonlyMap<string, TerrainDataset>,
): void {
  if (terrain.provenance.classification !== 'Derived') return;
  const provenance = terrain.provenance;
  const supportedMethod = supportedInterpolationMethod(provenance.method.name);
  const sources = provenance.sourceLayerIds.map((sourceId) => terrainById.get(sourceId)!);
  if (!supportedMethod) {
    if (
      provenance.method.name !== LEGACY_DERIVED_METHOD_NAME ||
      provenance.method.version !== LEGACY_DERIVED_METHOD_VERSION
    ) {
      throw new Error(
        `Derived terrain ${terrain.id} uses unsupported method ${provenance.method.name}@${provenance.method.version}.`,
      );
    }
    validateDerivedEvidence(terrain, sources);
    return;
  }

  if (provenance.sourceLayerIds.length !== 1) {
    throw new Error(
      `Supported interpolation terrain ${terrain.id} must reference exactly one source terrain.`,
    );
  }
  const source = sources[0];
  if (source.provenance.classification !== 'Imported') {
    throw new Error(
      `Supported interpolation terrain ${terrain.id} must use an Imported source terrain.`,
    );
  }
  const normalized = normalizeInterpolationMethodRequest(
    supportedMethod,
    provenance.method.parameters,
  );
  if (provenance.method.version !== normalized.methodVersion) {
    throw new Error(
      `Supported interpolation terrain ${terrain.id} uses unsupported method version ${provenance.method.version}.`,
    );
  }
  if (!parameterRecordsEqual(provenance.method.parameters, normalized.parameters)) {
    throw new Error(
      `Supported interpolation terrain ${terrain.id} parameters are not the exact normalized registry parameters.`,
    );
  }
  const evidenceFieldCount = [
    provenance.sourceFingerprint,
    provenance.resultContentFingerprint,
    provenance.changedCellCount,
    provenance.unresolvedCellCount,
  ].filter((value) => value !== undefined).length;
  const isPreV05FourNeighbor =
    supportedMethod === FOUR_NEIGHBOR_MEAN_METHOD_ID && evidenceFieldCount === 0;
  if (evidenceFieldCount !== 4 && !isPreV05FourNeighbor) {
    throw new Error(
      `Supported interpolation terrain ${terrain.id} requires complete v0.5 provenance evidence.`,
    );
  }

  const identity = interpolationMethodDerivedIdentity(source.id, normalized);
  const expectedIdentityFingerprint = fingerprintText(`${source.source.fingerprint}:${identity}`);
  validateDerivedEvidence(terrain, sources, normalized, expectedIdentityFingerprint);
}

/**
 * Optional evidence was introduced after deterministic Derived layers already existed.
 * Validate every claim that is present, while leaving absent legacy claims unavailable.
 * Registry-supported methods call this after proving that either all four current claims exist
 * or all four are absent from a deterministic pre-v0.5 four-neighbor layer.
 */
function validateDerivedEvidence(
  terrain: TerrainDataset,
  sources: readonly TerrainDataset[],
  supportedRequest?: InterpolationMethodRequest,
  expectedIdentityFingerprint?: string,
): void {
  if (terrain.provenance.classification !== 'Derived') return;
  const provenance = terrain.provenance;
  if (terrain.source.format !== 'derived') {
    throw new Error(`Derived terrain ${terrain.id} must use Derived source format.`);
  }
  if (
    supportedRequest !== undefined &&
    terrain.source.fingerprint !== expectedIdentityFingerprint
  ) {
    throw new Error(`Derived terrain ${terrain.id} identity fingerprint is false.`);
  }

  const hasSourceDependentEvidence =
    provenance.sourceFingerprint !== undefined ||
    provenance.changedCellCount !== undefined ||
    provenance.unresolvedCellCount !== undefined;
  if (sources.length !== 1) {
    if (hasSourceDependentEvidence) {
      throw new Error(
        `Legacy Derived terrain ${terrain.id} cannot attach single-source evidence to ${sources.length} sources.`,
      );
    }
    return;
  }

  const source = sources[0];
  if (
    provenance.sourceFingerprint !== undefined &&
    provenance.sourceFingerprint !== source.source.fingerprint
  ) {
    throw new Error(
      `Derived terrain ${terrain.id} source fingerprint does not match ${source.id}.`,
    );
  }

  let changedCellCount = 0;
  let unresolvedCellCount = 0;
  for (let index = 0; index < terrain.elevations.length; index += 1) {
    if (!source.noData.mask[index]) {
      if (terrain.noData.mask[index]) {
        throw new Error(
          `Derived terrain ${terrain.id} changed valid source cell ${index} to no-data.`,
        );
      }
      if (!Object.is(terrain.elevations[index], source.elevations[index])) {
        throw new Error(`Derived terrain ${terrain.id} modified valid source cell ${index}.`);
      }
      continue;
    }
    if (terrain.noData.mask[index]) {
      if (Number.isFinite(terrain.elevations[index])) {
        throw new Error(
          `Derived terrain ${terrain.id} retains a fabricated value in no-data cell ${index}.`,
        );
      }
      unresolvedCellCount += 1;
    } else {
      if (!Number.isFinite(terrain.elevations[index])) {
        throw new Error(
          `Derived terrain ${terrain.id} filled cell ${index} with a non-finite value.`,
        );
      }
      changedCellCount += 1;
    }
  }
  if (
    (provenance.changedCellCount !== undefined &&
      provenance.changedCellCount !== changedCellCount) ||
    (provenance.unresolvedCellCount !== undefined &&
      provenance.unresolvedCellCount !== unresolvedCellCount)
  ) {
    throw new Error(`Derived terrain ${terrain.id} provenance counts contradict its masks.`);
  }
  if (supportedRequest !== undefined) {
    validateExactSupportedInterpolationResult(terrain, source, supportedRequest);
    return;
  }
  if (
    provenance.resultContentFingerprint !== undefined &&
    provenance.resultContentFingerprint !==
      terrainResultContentFingerprint(
        terrain.width,
        terrain.height,
        terrain.elevations,
        terrain.noData.mask,
      )
  ) {
    throw new Error(`Derived terrain ${terrain.id} result-content fingerprint is false.`);
  }
}

function validateExactSupportedInterpolationResult(
  terrain: TerrainDataset,
  source: TerrainDataset,
  request: InterpolationMethodRequest,
): void {
  const provenance = terrain.provenance;
  if (provenance.classification !== 'Derived') return;
  assertInterpolationWorkSupported(request, source.width * source.height);
  const expected = interpolateElevationArrays(
    source.width,
    source.height,
    source.elevations,
    source.noData.mask,
    {
      methodId: request.methodId,
      maxIterations: numericParameter(request, 'maxIterations'),
      minimumNeighbors: neighborParameter(request),
      maximumDistanceCells: nullableNumericParameter(request, 'maximumDistanceCells'),
    },
  );
  if (terrain.width !== source.width || terrain.height !== source.height) {
    throw new Error(`Derived terrain ${terrain.id} dimensions do not match its supported result.`);
  }
  for (let index = 0; index < expected.elevations.length; index += 1) {
    const expectedMissing = expected.mask[index] !== 0;
    if (terrain.noData.mask[index] !== expectedMissing) {
      throw new Error(`Derived terrain ${terrain.id} result mask differs at cell ${index}.`);
    }
    if (!Object.is(terrain.elevations[index], expected.elevations[index])) {
      throw new Error(`Derived terrain ${terrain.id} result elevation differs at cell ${index}.`);
    }
  }
  if (
    provenance.changedCellCount !== undefined &&
    provenance.changedCellCount !== expected.changedCellCount
  ) {
    throw new Error(`Derived terrain ${terrain.id} changed-cell count is false.`);
  }
  if (
    provenance.unresolvedCellCount !== undefined &&
    provenance.unresolvedCellCount !== expected.unresolvedCellCount
  ) {
    throw new Error(`Derived terrain ${terrain.id} unresolved-cell count is false.`);
  }
  const expectedContentFingerprint = terrainResultContentFingerprint(
    source.width,
    source.height,
    expected.elevations,
    expected.mask,
  );
  if (
    provenance.resultContentFingerprint !== undefined &&
    provenance.resultContentFingerprint !== expectedContentFingerprint
  ) {
    throw new Error(`Derived terrain ${terrain.id} result-content fingerprint is false.`);
  }
}

function numericParameter(request: InterpolationMethodRequest, name: string): number | undefined {
  const value = request.parameters[name];
  return typeof value === 'number' ? value : undefined;
}

function nullableNumericParameter(
  request: InterpolationMethodRequest,
  name: string,
): number | null | undefined {
  const value = request.parameters[name];
  return typeof value === 'number' || value === null ? value : undefined;
}

function neighborParameter(request: InterpolationMethodRequest): 1 | 2 | 3 | 4 | undefined {
  const value = numericParameter(request, 'minimumNeighbors');
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : undefined;
}

function supportedInterpolationMethod(value: string): InterpolationMethodId | null {
  return value === FOUR_NEIGHBOR_MEAN_METHOD_ID || value === NEAREST_VALID_CELL_METHOD_ID
    ? value
    : null;
}

function parameterRecordsEqual(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): boolean {
  const leftKeys = Object.keys(left).sort((a, b) => a.localeCompare(b));
  const rightKeys = Object.keys(right).sort((a, b) => a.localeCompare(b));
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && Object.is(left[key], right[key]))
  );
}

function validateDerivedSpatialCompatibility(
  terrain: TerrainDataset,
  source: TerrainDataset,
): void {
  if (terrain.width !== source.width || terrain.height !== source.height) {
    throw new Error(
      `Derived terrain ${terrain.id} dimensions do not match source terrain ${source.id}.`,
    );
  }
  assertMetadataCompatible(terrain, source, 'CRS', terrain.crs, source.crs, (value) =>
    normalizeCrsIdentifier(value),
  );
  assertMetadataCompatible(
    terrain,
    source,
    'horizontal units',
    terrain.horizontalUnits,
    source.horizontalUnits,
  );
  assertMetadataCompatible(
    terrain,
    source,
    'elevation units',
    terrain.elevationUnits,
    source.elevationUnits,
  );
  assertMetadataCompatible(
    terrain,
    source,
    'affine transform',
    terrain.georeferencing.transform,
    source.georeferencing.transform,
  );
  assertMetadataCompatible(
    terrain,
    source,
    'cell-size metadata',
    terrain.georeferencing.cellSize,
    source.georeferencing.cellSize,
  );
}

function assertMetadataCompatible(
  terrain: TerrainDataset,
  source: TerrainDataset,
  label: string,
  resultMetadata: { readonly status: string; readonly [key: string]: unknown },
  sourceMetadata: { readonly status: string; readonly [key: string]: unknown },
  knownCompatibilityKey: (value: unknown) => string = stableJson,
): void {
  if (resultMetadata.status !== sourceMetadata.status) {
    throw new Error(
      `Derived terrain ${terrain.id} ${label} state does not match source terrain ${source.id}.`,
    );
  }
  if (
    resultMetadata.status === 'known' &&
    knownCompatibilityKey(resultMetadata.value) !== knownCompatibilityKey(sourceMetadata.value)
  ) {
    throw new Error(
      `Derived terrain ${terrain.id} ${label} does not match source terrain ${source.id}.`,
    );
  }
}

function normalizeCrsIdentifier(value: unknown): string {
  return value !== null &&
    typeof value === 'object' &&
    typeof (value as Record<string, unknown>).identifier === 'string'
    ? (value as { readonly identifier: string }).identifier.trim().toUpperCase()
    : stableJson(value);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  return `{${Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
    .join(',')}}`;
}

function createMigrationHistory(
  entries: readonly MigrationHistoryEntry[],
): readonly MigrationHistoryEntry[] {
  return copyAndFreezeJson(
    entries.map((entry) => {
      if (
        !Number.isInteger(entry.fromVersion) ||
        !Number.isInteger(entry.toVersion) ||
        entry.toVersion !== entry.fromVersion + 1
      ) {
        throw new Error('Migration history entries must describe sequential schema versions.');
      }
      return {
        fromVersion: entry.fromVersion,
        toVersion: entry.toVersion,
        migratedAt: assertIsoTimestamp(entry.migratedAt, 'Migration timestamp'),
      };
    }),
  );
}

function addUniqueId(ids: Map<string, string>, id: string, label: string): void {
  const previous = ids.get(id);
  if (previous) {
    throw new Error(`Duplicate ID ${id} is used by both ${previous} and ${label}.`);
  }
  ids.set(id, label);
}

function validateOperationalSelection(
  selectedLayerId: string | null,
  selectedFeatureId: string | null,
  layerIds: ReadonlySet<string>,
  features: readonly OperationalFeature[],
): void {
  if (selectedLayerId && !layerIds.has(selectedLayerId)) {
    throw new Error(`Selected operational layer ${selectedLayerId} does not exist in the project.`);
  }
  if (!selectedFeatureId) return;
  const selectedFeature = features.find((feature) => feature.id === selectedFeatureId);
  if (!selectedFeature) {
    throw new Error(
      `Selected operational feature ${selectedFeatureId} does not exist in the project.`,
    );
  }
  if (selectedLayerId && selectedFeature.layerId !== selectedLayerId) {
    throw new Error(
      `Selected operational feature ${selectedFeatureId} is not in selected layer ${selectedLayerId}.`,
    );
  }
}

export function validateOperationalProjectAdmission(
  project: Pick<
    LandProject,
    'operationalFeatureLayers' | 'operationalFeatures' | 'spatialReference'
  >,
) {
  const collections = validateOperationalFeatureCollections(
    project.operationalFeatureLayers,
    project.operationalFeatures,
  );
  validateOperationalLayerProjectCrs(collections.layers, project.spatialReference);
  return collections;
}

function validateOperationalLayerProjectCrs(
  layers: readonly OperationalFeatureLayer[],
  spatialReference: ProjectSpatialReference,
): void {
  for (const layer of layers) {
    if (!layer.projectCrs) {
      if (layer.featureIds.length > 0) {
        throw new Error('A populated operational layer must be bound to the exact project CRS.');
      }
      continue;
    }
    const projectCrs = projectOperationalCrs(spatialReference);
    if (!equivalentOperationalCrs(layer.projectCrs, projectCrs)) {
      throw new Error(
        `Operational layer ${layer.id} does not use the project's exact CRS semantics.`,
      );
    }
  }
}

function validateAttachmentLinks(
  attachments: readonly AttachmentMetadata[],
  projectId: string,
  ids: ReadonlyMap<string, string>,
): void {
  const linkTypeByDomainType: Readonly<Record<string, string>> = Object.freeze({
    project: 'project',
    parcel: 'parcel',
    note: 'note',
    observation: 'observation',
    'work item': 'work-item',
    'operational feature': 'operational-feature',
  });
  for (const attachment of attachments) {
    const actualDomainType = ids.get(attachment.linkedRecord.id);
    const actualLinkType = actualDomainType ? linkTypeByDomainType[actualDomainType] : undefined;
    if (!actualDomainType) {
      throw new Error(
        `Attachment ${attachment.id} links to missing record ${attachment.linkedRecord.id}.`,
      );
    }
    if (actualLinkType !== attachment.linkedRecord.type) {
      throw new Error(
        `Attachment ${attachment.id} declares a ${attachment.linkedRecord.type} link but ${attachment.linkedRecord.id} is a ${actualDomainType}.`,
      );
    }
    if (attachment.linkedRecord.type === 'project' && attachment.linkedRecord.id !== projectId) {
      throw new Error(`Attachment ${attachment.id} links to a different project.`);
    }
  }
}

function enforceCollectionLimit(values: readonly unknown[], maximum: number, label: string): void {
  if (values.length > maximum) {
    throw new Error(`A project may contain at most ${maximum.toLocaleString()} ${label}.`);
  }
}

function enforceTerrainVerificationLimits(values: readonly TerrainVerificationRecord[]): void {
  const counts = new Map<string, number>();
  for (const value of values) {
    const next = (counts.get(value.terrainLayerId) ?? 0) + 1;
    if (next > MAX_TERRAIN_VERIFICATIONS_PER_LAYER) {
      throw new Error(
        `A terrain layer may retain at most ${MAX_TERRAIN_VERIFICATIONS_PER_LAYER} USGS verification records.`,
      );
    }
    counts.set(value.terrainLayerId, next);
  }
}

function validateOpacity(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${label} must be between 0 and 1.`);
  }
}

function defaultProjectId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `project-${Date.now().toString(36)}-${Math.floor(Math.random() * 0x1_0000_0000).toString(36)}`;
}
