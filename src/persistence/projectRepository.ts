import type { LandProject } from '../domain/project';
import type { ProjectDocument } from '../domain/projectDocument';
import type { DomainFactories } from '../domain/records';

export type LocalProjectEntryState =
  | { readonly status: 'available' }
  | {
      readonly status: 'unsupported';
      readonly reason: string;
      readonly schemaVersion?: number;
    }
  | { readonly status: 'corrupt'; readonly reason: string };

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly terrainLayerCount: number;
  readonly parcelCount: number;
  readonly recordCount: number;
  readonly entryState: LocalProjectEntryState;
}

export type ImportCollisionStrategy = 'reject' | 'replace' | 'copy';

export interface ProjectImportOptions {
  readonly collisionStrategy: ImportCollisionStrategy;
  readonly importedAt: string;
  readonly factories?: Required<DomainFactories>;
  readonly copyName?: string;
  /**
   * Final synchronous authorization check performed immediately before the
   * repository issues its create or replace write.
   */
  readonly commitGuard?: () => boolean;
}

export interface ProjectRepository {
  list(): Promise<readonly ProjectSummary[]>;
  create(project: LandProject): Promise<LandProject>;
  load(id: string): Promise<LandProject>;
  save(project: LandProject): Promise<LandProject>;
  saveAs(
    project: LandProject,
    name: string,
    factories: Required<DomainFactories>,
  ): Promise<LandProject>;
  delete(id: string): Promise<void>;
  export(id: string, exportedAt: string): Promise<Uint8Array>;
  import(bundle: Uint8Array, options: ProjectImportOptions): Promise<LandProject>;
}

export interface ProjectDocumentRepository extends ProjectRepository {
  createDocument(document: ProjectDocument): Promise<ProjectDocument>;
  loadDocument(projectId: string): Promise<ProjectDocument>;
  saveDocument(document: ProjectDocument): Promise<ProjectDocument>;
  saveDocumentAs(
    document: ProjectDocument,
    name: string,
    factories: Required<DomainFactories>,
  ): Promise<ProjectDocument>;
  exportDocument(projectId: string, exportedAt: string): Promise<Uint8Array>;
  importDocument(bundle: Uint8Array, options: ProjectImportOptions): Promise<ProjectDocument>;
}

export function supportsProjectDocuments(
  repository: ProjectRepository,
): repository is ProjectDocumentRepository {
  const candidate = repository as Partial<ProjectDocumentRepository>;
  return (
    typeof candidate.createDocument === 'function' &&
    typeof candidate.loadDocument === 'function' &&
    typeof candidate.saveDocument === 'function' &&
    typeof candidate.saveDocumentAs === 'function' &&
    typeof candidate.exportDocument === 'function' &&
    typeof candidate.importDocument === 'function'
  );
}

export type ProjectRepositoryErrorCode =
  | 'not-found'
  | 'duplicate-id'
  | 'unsupported-version'
  | 'validation'
  | 'integrity'
  | 'storage'
  | 'stale-operation';

export interface DuplicateProjectMetadata {
  readonly projectId: string;
  readonly projectName: string;
  readonly schemaVersion: number;
}

export class ProjectRepositoryError extends Error {
  constructor(
    readonly code: ProjectRepositoryErrorCode,
    message: string,
    readonly cause?: unknown,
    readonly duplicateProject?: DuplicateProjectMetadata,
  ) {
    super(message);
    this.name = 'ProjectRepositoryError';
  }
}

export function projectImportCommitError(
  options: Pick<ProjectImportOptions, 'commitGuard'>,
): ProjectRepositoryError | undefined {
  if (options.commitGuard?.() === false) {
    return new ProjectRepositoryError(
      'stale-operation',
      'The project import was cancelled or superseded before it could be committed.',
    );
  }
  return undefined;
}

export function summarizeProject(project: LandProject): ProjectSummary {
  return Object.freeze({
    id: project.id,
    name: project.name,
    description: project.description,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    terrainLayerCount: project.terrainLayers.length,
    parcelCount: project.parcels.length,
    recordCount: project.notes.length + project.observations.length + project.workItems.length,
    entryState: Object.freeze({ status: 'available' as const }),
  });
}
