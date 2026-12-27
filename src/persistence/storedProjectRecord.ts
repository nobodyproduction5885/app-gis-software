import {
  LAND_PROJECT_SCHEMA_VERSION,
  createLandProject,
  type LandProject,
} from '../domain/project';
import { migrateProjectRecord, UnsupportedProjectVersionError } from './migrations';
import { ProjectRepositoryError } from './projectRepository';

export interface DecodedStoredProject {
  readonly project: LandProject;
  readonly requiresWriteBack: boolean;
}

/**
 * Decodes the untrusted structured-clone value stored in IndexedDB.
 *
 * Current records go directly through the domain trust boundary. Older records
 * are defensively copied by the sequential migration registry before the
 * migrated value is validated and frozen by the domain constructor.
 */
export function decodeStoredProjectRecord(
  record: unknown,
  migrationClock: () => string,
): DecodedStoredProject {
  try {
    const storedVersion = readStoredSchemaVersion(record);
    if (storedVersion > LAND_PROJECT_SCHEMA_VERSION) {
      throw new UnsupportedProjectVersionError(storedVersion);
    }

    const candidate =
      storedVersion === LAND_PROJECT_SCHEMA_VERSION
        ? record
        : migrateProjectRecord(record, migrationClock());
    return Object.freeze({
      project: createLandProject(candidate as Parameters<typeof createLandProject>[0]),
      requiresWriteBack: storedVersion !== LAND_PROJECT_SCHEMA_VERSION,
    });
  } catch (error) {
    if (error instanceof ProjectRepositoryError) throw error;
    if (error instanceof UnsupportedProjectVersionError) {
      throw new ProjectRepositoryError('unsupported-version', error.message, error);
    }
    throw new ProjectRepositoryError(
      'validation',
      error instanceof Error
        ? `Stored project is corrupt: ${error.message}`
        : 'Stored project is corrupt.',
      error,
    );
  }
}

function readStoredSchemaVersion(record: unknown): number {
  if (!isPlainRecord(record) || !Number.isInteger(record.schemaVersion)) {
    throw new Error('Project schemaVersion must be an integer.');
  }
  return record.schemaVersion as number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.prototype.toString.call(value) === '[object Object]';
}
