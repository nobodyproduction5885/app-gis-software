import {
  LAND_PROJECT_SCHEMA_VERSION,
  validateOperationalProjectAdmission,
  type LandProject,
} from '../domain/project';

export interface ProjectMigration {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly migrate: (
    input: Readonly<Record<string, unknown>>,
    migratedAt: string,
  ) => Record<string, unknown>;
}

export class UnsupportedProjectVersionError extends Error {
  readonly code = 'unsupported-version';

  constructor(version: number) {
    super(
      `Project schema version ${version} is not supported by this build (current version ${LAND_PROJECT_SCHEMA_VERSION}).`,
    );
    this.name = 'UnsupportedProjectVersionError';
  }
}

export const projectMigrations: readonly ProjectMigration[] = Object.freeze([
  Object.freeze({
    fromVersion: 1,
    toVersion: 2,
    migrate(input: Readonly<Record<string, unknown>>, migratedAt: string) {
      const priorHistory = Array.isArray(input.migrationHistory) ? [...input.migrationHistory] : [];
      return {
        ...clonePlainRecord(input),
        schemaVersion: 2,
        sourceSchemaVersion:
          typeof input.sourceSchemaVersion === 'number' ? input.sourceSchemaVersion : 1,
        attachments: Array.isArray(input.attachments) ? [...input.attachments] : [],
        settings: isPlainRecord(input.settings)
          ? { verticalExaggeration: 1, selectedParcelId: null, ...input.settings }
          : { verticalExaggeration: 1, selectedParcelId: null },
        migrationHistory: [...priorHistory, { fromVersion: 1, toVersion: 2, migratedAt }],
      };
    },
  }),
  Object.freeze({
    fromVersion: 2,
    toVersion: 3,
    migrate(input: Readonly<Record<string, unknown>>, migratedAt: string) {
      const priorHistory = Array.isArray(input.migrationHistory) ? [...input.migrationHistory] : [];
      const existingSettings = isPlainRecord(input.settings) ? { ...input.settings } : {};
      return {
        ...clonePlainRecord(input),
        schemaVersion: 3,
        sourceSchemaVersion:
          typeof input.sourceSchemaVersion === 'number' ? input.sourceSchemaVersion : 2,
        settings: {
          verticalExaggeration: 1,
          selectedParcelId: null,
          viewMode: 'perspective-3d',
          gridVisible: true,
          wireframe: false,
          parcelOverlayVisible: true,
          parcelOverlayOpacity: 0.9,
          terrainOpacity: 1,
          colorRamp: 'elevation',
          inspectorVisible: true,
          ...existingSettings,
        },
        migrationHistory: [...priorHistory, { fromVersion: 2, toVersion: 3, migratedAt }],
      };
    },
  }),
  Object.freeze({
    fromVersion: 3,
    toVersion: 4,
    migrate(input: Readonly<Record<string, unknown>>, migratedAt: string) {
      const priorHistory = Array.isArray(input.migrationHistory) ? [...input.migrationHistory] : [];
      return {
        ...clonePlainRecord(input),
        schemaVersion: 4,
        sourceSchemaVersion:
          typeof input.sourceSchemaVersion === 'number' ? input.sourceSchemaVersion : 3,
        terrainAcquisitions: Array.isArray(input.terrainAcquisitions)
          ? [...input.terrainAcquisitions]
          : [],
        terrainVerifications: Array.isArray(input.terrainVerifications)
          ? [...input.terrainVerifications]
          : [],
        migrationHistory: [...priorHistory, { fromVersion: 3, toVersion: 4, migratedAt }],
      };
    },
  }),
  Object.freeze({
    fromVersion: 4,
    toVersion: 5,
    migrate(input: Readonly<Record<string, unknown>>, migratedAt: string) {
      const priorHistory = Array.isArray(input.migrationHistory) ? [...input.migrationHistory] : [];
      const attachments = Array.isArray(input.attachments)
        ? input.attachments.map((attachment) => {
            if (!isPlainRecord(attachment)) return cloneValue(attachment, 'project.attachments');
            return { ...clonePlainRecord(attachment), storageKind: 'reference-only' };
          })
        : [];
      return {
        ...clonePlainRecord(input),
        schemaVersion: 5,
        sourceSchemaVersion:
          typeof input.sourceSchemaVersion === 'number' ? input.sourceSchemaVersion : 4,
        attachments,
        migrationHistory: [...priorHistory, { fromVersion: 4, toVersion: 5, migratedAt }],
      };
    },
  }),
  Object.freeze({
    fromVersion: 5,
    toVersion: 6,
    migrate(input: Readonly<Record<string, unknown>>, migratedAt: string) {
      const priorHistory = Array.isArray(input.migrationHistory) ? [...input.migrationHistory] : [];
      const existingSettings = isPlainRecord(input.settings) ? { ...input.settings } : {};
      return {
        ...clonePlainRecord(input),
        schemaVersion: 6,
        sourceSchemaVersion:
          typeof input.sourceSchemaVersion === 'number' ? input.sourceSchemaVersion : 5,
        operationalFeatureLayers: [],
        operationalFeatures: [],
        settings: {
          ...existingSettings,
          selectedOperationalLayerId: null,
          selectedOperationalFeatureId: null,
        },
        migrationHistory: [...priorHistory, { fromVersion: 5, toVersion: 6, migratedAt }],
      };
    },
  }),
]);

export function migrateProjectRecord(input: unknown, migratedAt: string): Record<string, unknown> {
  if (!isPlainRecord(input)) {
    throw new Error('Project manifest must contain a plain project object.');
  }

  if (input.schemaVersion === LAND_PROJECT_SCHEMA_VERSION) validateOperationalMigrationInput(input);
  const original = clonePlainRecord(input);
  let current = clonePlainRecord(input);
  let version = readSchemaVersion(current.schemaVersion);
  if (version > LAND_PROJECT_SCHEMA_VERSION) {
    throw new UnsupportedProjectVersionError(version);
  }
  if (version < 1) {
    throw new UnsupportedProjectVersionError(version);
  }

  while (version < LAND_PROJECT_SCHEMA_VERSION) {
    const migration = projectMigrations.find((candidate) => candidate.fromVersion === version);
    if (!migration || migration.toVersion !== version + 1) {
      throw new Error(`No sequential project migration exists from schema version ${version}.`);
    }
    current = migration.migrate(current, migratedAt);
    version = readSchemaVersion(current.schemaVersion);
  }

  if (JSON.stringify(input) !== JSON.stringify(original)) {
    throw new Error('Project migration attempted to mutate its input.');
  }
  validateOperationalMigrationInput(current);
  return current;
}

function validateOperationalMigrationInput(input: Readonly<Record<string, unknown>>): void {
  validateOperationalProjectAdmission({
    operationalFeatureLayers: (input.operationalFeatureLayers ??
      []) as LandProject['operationalFeatureLayers'],
    operationalFeatures: (input.operationalFeatures ?? []) as LandProject['operationalFeatures'],
    spatialReference: input.spatialReference as LandProject['spatialReference'],
  });
}

function readSchemaVersion(value: unknown): number {
  if (!Number.isInteger(value)) {
    throw new Error('Project schemaVersion must be an integer.');
  }
  return value as number;
}

function clonePlainRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return cloneValue(record, 'project') as Record<string, unknown>;
}

function cloneValue(value: unknown, path: string, ancestors = new WeakSet<object>()): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value !== 'object') {
    throw new Error(`${path} contains unsupported persisted data.`);
  }
  if (ancestors.has(value)) throw new Error(`${path} contains cyclic persisted data.`);
  ancestors.add(value);
  if (Array.isArray(value)) {
    const result = value.map((entry, index) => cloneValue(entry, `${path}[${index}]`, ancestors));
    ancestors.delete(value);
    return result;
  }
  if (!isPlainRecord(value)) {
    ancestors.delete(value);
    throw new Error(`${path} contains unsupported non-plain persisted data.`);
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      throw new Error(`${path} contains forbidden persisted object key ${key}.`);
    }
    if (entry === undefined) throw new Error(`${path}.${key} contains undefined persisted data.`);
    result[key] = cloneValue(entry, `${path}.${key}`, ancestors);
  }
  ancestors.delete(value);
  return result;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.prototype.toString.call(value) === '[object Object]';
}
