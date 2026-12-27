import { copyProjectWithNewIdentity, createLandProject, type LandProject } from '../domain/project';
import { createProjectDocument, type ProjectDocument } from '../domain/projectDocument';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
  type ParseProjectBundleOptions,
} from './projectBundle';
import {
  projectImportCommitError,
  ProjectRepositoryError,
  summarizeProject,
  type ProjectImportOptions,
  type ProjectDocumentRepository,
  type ProjectRepository,
  type ProjectSummary,
} from './projectRepository';

export interface MemoryProjectRepositoryOptions {
  readonly beforeWrite?: (operation: 'create' | 'save' | 'delete' | 'import') => void;
  readonly parseBundle?: (
    bundle: Uint8Array | ArrayBuffer,
    options?: ParseProjectBundleOptions,
  ) => LandProject;
  readonly parseDocumentBundle?: (
    bundle: Uint8Array | ArrayBuffer,
    options?: ParseProjectBundleOptions,
  ) => ProjectDocument;
}

export class MemoryProjectRepository implements ProjectRepository, ProjectDocumentRepository {
  private readonly projects = new Map<string, ProjectDocument>();

  constructor(private readonly options: MemoryProjectRepositoryOptions = {}) {}

  async list(): Promise<readonly ProjectSummary[]> {
    return [...this.projects.values()]
      .map((document) => summarizeProject(document.project))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
  }

  async create(project: LandProject): Promise<LandProject> {
    return (
      await this.createDocument(
        createProjectDocument({ documentId: project.id, project: createLandProject(project) }),
      )
    ).project;
  }

  async load(id: string): Promise<LandProject> {
    return (await this.loadDocument(id)).project;
  }

  async save(project: LandProject): Promise<LandProject> {
    if (project.attachments.some((attachment) => attachment.storageKind === 'embedded')) {
      throw new ProjectRepositoryError(
        'validation',
        'Embedded attachment metadata must be saved with its project-document payloads.',
      );
    }
    const existing = await this.loadDocument(project.id);
    return (
      await this.saveDocument(
        createProjectDocument({ ...existing, project: createLandProject(project) }),
      )
    ).project;
  }

  async saveAs(
    project: LandProject,
    name: string,
    factories: Parameters<typeof copyProjectWithNewIdentity>[2],
  ): Promise<LandProject> {
    const copy = copyProjectWithNewIdentity(project, name, factories);
    return this.create(copy);
  }

  async delete(id: string): Promise<void> {
    this.options.beforeWrite?.('delete');
    if (!this.projects.has(id)) {
      throw new ProjectRepositoryError('not-found', `Project ${id} was not found.`);
    }
    this.projects.delete(id);
  }

  async export(id: string, exportedAt: string): Promise<Uint8Array> {
    return this.exportDocument(id, exportedAt);
  }

  async import(bundle: Uint8Array, options: ProjectImportOptions): Promise<LandProject> {
    return (await this.importDocument(bundle, options)).project;
  }

  async createDocument(document: ProjectDocument): Promise<ProjectDocument> {
    const validated = createProjectDocument(document);
    this.options.beforeWrite?.('create');
    return this.add(validated);
  }

  async loadDocument(projectId: string): Promise<ProjectDocument> {
    const document = this.projects.get(projectId);
    if (!document) {
      throw new ProjectRepositoryError('not-found', `Project ${projectId} was not found.`);
    }
    return createProjectDocument(document);
  }

  async saveDocument(document: ProjectDocument): Promise<ProjectDocument> {
    const validated = createProjectDocument(document);
    this.options.beforeWrite?.('save');
    if (!this.projects.has(validated.project.id)) {
      throw new ProjectRepositoryError(
        'not-found',
        `Project ${validated.project.id} was not found.`,
      );
    }
    return this.put(validated);
  }

  async saveDocumentAs(
    document: ProjectDocument,
    name: string,
    factories: Parameters<typeof copyProjectWithNewIdentity>[2],
  ): Promise<ProjectDocument> {
    const source = createProjectDocument(document);
    const project = copyProjectWithNewIdentity(source.project, name, factories);
    return this.createDocument(
      createProjectDocument({
        ...source,
        documentId: factories.id(),
        project,
        documentRevision: 0,
        parentContentFingerprint: null,
      }),
    );
  }

  async exportDocument(projectId: string, exportedAt: string): Promise<Uint8Array> {
    return exportProjectDocumentBundle(await this.loadDocument(projectId), exportedAt);
  }

  async importDocument(
    bundle: Uint8Array,
    options: ProjectImportOptions,
  ): Promise<ProjectDocument> {
    const parseDocument =
      this.options.parseDocumentBundle ??
      (this.options.parseBundle
        ? (value: Uint8Array | ArrayBuffer, parseOptions?: ParseProjectBundleOptions) => {
            const project = this.options.parseBundle!(value, parseOptions);
            return createProjectDocument({ project, documentId: project.id });
          }
        : parseProjectDocumentBundle);
    let imported = parseDocument(bundle, { migratedAt: options.importedAt });
    if (options.collisionStrategy === 'copy') {
      if (!options.factories) {
        throw new ProjectRepositoryError(
          'validation',
          'Import-as-copy requires injected ID and clock factories.',
        );
      }
      const project = copyProjectWithNewIdentity(
        imported.project,
        options.copyName ?? `${imported.project.name} (imported copy)`,
        options.factories,
      );
      imported = createProjectDocument({
        ...imported,
        documentId: options.factories.id(),
        project,
        documentRevision: 0,
        parentContentFingerprint: null,
      });
    }
    this.options.beforeWrite?.('import');
    const commitError = projectImportCommitError(options);
    if (commitError) throw commitError;
    return options.collisionStrategy === 'replace' ? this.put(imported) : this.add(imported);
  }

  private add(document: ProjectDocument): ProjectDocument {
    if (this.projects.has(document.project.id)) {
      throw new ProjectRepositoryError(
        'duplicate-id',
        `Project ${document.project.id} already exists.`,
        undefined,
        {
          projectId: document.project.id,
          projectName: document.project.name,
          schemaVersion: document.project.schemaVersion,
        },
      );
    }
    return this.put(document);
  }

  private put(document: ProjectDocument): ProjectDocument {
    const validated = createProjectDocument(document);
    this.projects.set(validated.project.id, validated);
    return createProjectDocument(validated);
  }
}
