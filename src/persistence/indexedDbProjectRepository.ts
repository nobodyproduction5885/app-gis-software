import { copyProjectWithNewIdentity, createLandProject, type LandProject } from '../domain/project';
import {
  createProjectDocument,
  type AttachmentContent,
  type ProjectDocument,
} from '../domain/projectDocument';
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
import { decodeStoredProjectRecord } from './storedProjectRecord';

export const PROJECT_DATABASE_NAME = 'land-terrain-workspace';
export const PROJECT_DATABASE_VERSION = 2;
export const PROJECT_OBJECT_STORE = 'projects';
export const PROJECT_DOCUMENT_OBJECT_STORE = 'project-documents';
export const ATTACHMENT_CONTENT_OBJECT_STORE = 'attachment-contents';
export const ATTACHMENT_CONTENT_PROJECT_INDEX = 'projectId';

export interface IndexedDbProjectRepositoryOptions {
  readonly parseBundle?: (
    bundle: Uint8Array | ArrayBuffer,
    options?: ParseProjectBundleOptions,
  ) => LandProject;
  readonly parseDocumentBundle?: (
    bundle: Uint8Array | ArrayBuffer,
    options?: ParseProjectBundleOptions,
  ) => ProjectDocument;
  readonly migrationClock?: () => string;
}

export class IndexedDbProjectRepository implements ProjectRepository, ProjectDocumentRepository {
  private databasePromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly indexedDb: IDBFactory = window.indexedDB,
    private readonly databaseName = PROJECT_DATABASE_NAME,
    private readonly options: IndexedDbProjectRepositoryOptions = {},
  ) {}

  async list(): Promise<readonly ProjectSummary[]> {
    const records = await this.readAll();
    return records
      .map((record) => {
        try {
          return summarizeProject(this.decodeRecord(record).project);
        } catch (error) {
          if (error instanceof ProjectRepositoryError && error.code === 'unsupported-version') {
            return unsupportedProjectSummary(record, error.message);
          }
          const id =
            isRecord(record) && typeof record.id === 'string'
              ? record.id
              : 'unidentified-corrupt-entry';
          const name =
            isRecord(record) && typeof record.name === 'string' && record.name.trim()
              ? record.name.trim()
              : `Corrupt project ${id}`;
          return Object.freeze({
            id,
            name,
            description: '',
            createdAt: '',
            updatedAt: '',
            terrainLayerCount: 0,
            parcelCount: 0,
            recordCount: 0,
            entryState: Object.freeze({
              status: 'corrupt' as const,
              reason: error instanceof Error ? error.message : 'Stored project is corrupt.',
            }),
          });
        }
      })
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
    const source = await this.loadDocument(project.id);
    return (
      await this.saveDocumentAs(createProjectDocument({ ...source, project }), name, factories)
    ).project;
  }

  async delete(id: string): Promise<void> {
    await this.deleteDocument(id);
  }

  async export(id: string, exportedAt: string): Promise<Uint8Array> {
    return this.exportDocument(id, exportedAt);
  }

  async import(bundle: Uint8Array, options: ProjectImportOptions): Promise<LandProject> {
    return (await this.importDocument(bundle, options)).project;
  }

  async createDocument(document: ProjectDocument): Promise<ProjectDocument> {
    const validated = createProjectDocument(document);
    await this.writeDocument(validated, 'add');
    return createProjectDocument(validated);
  }

  async loadDocument(projectId: string): Promise<ProjectDocument> {
    let project = await this.loadAndMigrate(projectId);
    let stored = await this.readDocumentData(projectId);
    if (stored.metadata && stored.metadata.projectUpdatedAt !== project.updatedAt) {
      project = await this.loadAndMigrate(projectId);
      stored = await this.readDocumentData(projectId);
      if (stored.metadata && stored.metadata.projectUpdatedAt !== project.updatedAt) {
        throw new ProjectRepositoryError(
          'storage',
          'Local project document changed while it was being loaded.',
        );
      }
    }
    return createProjectDocument({
      documentId: stored.metadata?.documentId ?? project.id,
      project,
      documentRevision: stored.metadata?.documentRevision ?? 0,
      parentContentFingerprint: stored.metadata?.parentContentFingerprint ?? null,
      bundleFormatVersion: stored.metadata?.bundleFormatVersion,
      attachmentContents: stored.contents.map((content) => ({
        contentId: content.contentId,
        sha256: content.sha256,
        bytes: content.bytes,
      })),
    });
  }

  async saveDocument(document: ProjectDocument): Promise<ProjectDocument> {
    const validated = createProjectDocument(document);
    await this.writeDocument(validated, 'replace');
    return createProjectDocument(validated);
  }

  async saveDocumentAs(
    document: ProjectDocument,
    name: string,
    factories: Parameters<typeof copyProjectWithNewIdentity>[2],
  ): Promise<ProjectDocument> {
    const source = createProjectDocument(document);
    const project = copyProjectWithNewIdentity(source.project, name, factories);
    const copy = createProjectDocument({
      ...source,
      documentId: factories.id(),
      project,
      documentRevision: 0,
      parentContentFingerprint: null,
    });
    await this.writeDocument(copy, 'add');
    return createProjectDocument(copy);
  }

  async exportDocument(projectId: string, exportedAt: string): Promise<Uint8Array> {
    return exportProjectDocumentBundle(await this.loadDocument(projectId), exportedAt);
  }

  async importDocument(
    bundle: Uint8Array,
    options: ProjectImportOptions,
  ): Promise<ProjectDocument> {
    const parser =
      this.options.parseDocumentBundle ??
      (this.options.parseBundle
        ? (value: Uint8Array | ArrayBuffer, parseOptions?: ParseProjectBundleOptions) => {
            const project = this.options.parseBundle!(value, parseOptions);
            return createProjectDocument({ documentId: project.id, project });
          }
        : parseProjectDocumentBundle);
    let imported = parser(bundle, { migratedAt: options.importedAt });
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
    const commitError = projectImportCommitError(options);
    if (commitError) throw commitError;
    await this.writeDocument(
      imported,
      options.collisionStrategy === 'replace' ? 'replace' : 'add',
      options.commitGuard,
    );
    return createProjectDocument(imported);
  }

  private async deleteDocument(projectId: string): Promise<void> {
    const database = await this.open();
    await documentTransactionPromise(
      database,
      (stores, fail) => {
        const request = stores.projects.getKey(projectId);
        request.onsuccess = () => {
          if (request.result === undefined) {
            fail(new ProjectRepositoryError('not-found', `Project ${projectId} was not found.`));
            return;
          }
          stores.projects.delete(projectId);
          stores.documents.delete(projectId);
          deleteAttachmentContents(stores.contents, projectId);
        };
      },
      'Could not delete the local project document.',
    );
  }

  private async writeDocument(
    document: ProjectDocument,
    mode: 'add' | 'replace',
    commitGuard?: () => boolean,
  ): Promise<void> {
    const database = await this.open();
    await documentTransactionPromise(
      database,
      (stores, fail) => {
        const commitError = projectImportCommitError({ commitGuard });
        if (commitError) {
          fail(commitError);
          return;
        }
        const request = stores.projects.getKey(document.project.id);
        request.onsuccess = () => {
          const exists = request.result !== undefined;
          if (mode === 'add' && exists) {
            fail(
              new ProjectRepositoryError(
                'duplicate-id',
                `Project ${document.project.id} already exists.`,
                undefined,
                {
                  projectId: document.project.id,
                  projectName: document.project.name,
                  schemaVersion: document.project.schemaVersion,
                },
              ),
            );
            return;
          }
          if (mode === 'replace' && !exists) {
            fail(
              new ProjectRepositoryError(
                'not-found',
                `Project ${document.project.id} was not found.`,
              ),
            );
            return;
          }
          trackRequestError(stores.projects.put(document.project), fail, 'project metadata write');
          trackRequestError(
            stores.documents.put(documentMetadataRecord(document)),
            fail,
            'document metadata write',
          );
          deleteAttachmentContents(
            stores.contents,
            document.project.id,
            () => {
              for (const content of document.attachmentContents) {
                trackRequestError(
                  stores.contents.put(attachmentContentRecord(document.project.id, content)),
                  fail,
                  `attachment content ${content.contentId} write`,
                );
              }
            },
            fail,
          );
        };
      },
      'Could not save the local project document.',
    );
  }

  private async readDocumentData(projectId: string): Promise<{
    readonly metadata: StoredProjectDocumentMetadata | undefined;
    readonly contents: readonly StoredAttachmentContent[];
  }> {
    const database = await this.open();
    if (
      !database.objectStoreNames.contains(PROJECT_DOCUMENT_OBJECT_STORE) ||
      !database.objectStoreNames.contains(ATTACHMENT_CONTENT_OBJECT_STORE)
    ) {
      return { metadata: undefined, contents: [] };
    }
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(
        [PROJECT_DOCUMENT_OBJECT_STORE, ATTACHMENT_CONTENT_OBJECT_STORE],
        'readonly',
      );
      const metadataRequest = transaction.objectStore(PROJECT_DOCUMENT_OBJECT_STORE).get(projectId);
      const contentsRequest = transaction
        .objectStore(ATTACHMENT_CONTENT_OBJECT_STORE)
        .index(ATTACHMENT_CONTENT_PROJECT_INDEX)
        .getAll(projectId);
      transaction.oncomplete = () =>
        resolve({
          metadata: metadataRequest.result as StoredProjectDocumentMetadata | undefined,
          contents: (contentsRequest.result as StoredAttachmentContent[]).sort((a, b) =>
            a.contentId.localeCompare(b.contentId),
          ),
        });
      transaction.onerror = () => undefined;
      transaction.onabort = () =>
        reject(
          new ProjectRepositoryError(
            'storage',
            'Could not read local project attachment content.',
            transaction.error,
          ),
        );
    });
  }

  private decodeRecord(record: unknown) {
    return decodeStoredProjectRecord(
      record,
      this.options.migrationClock ?? (() => new Date().toISOString()),
    );
  }

  private async loadAndMigrate(id: string): Promise<LandProject> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(PROJECT_OBJECT_STORE, 'readwrite');
      const store = transaction.objectStore(PROJECT_OBJECT_STORE);
      const request = store.get(id);
      let decodedProject: LandProject | null = null;
      let explicitError: ProjectRepositoryError | null = null;
      let settled = false;

      const rejectOnce = (error: ProjectRepositoryError) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const fail = (error: ProjectRepositoryError) => {
        if (explicitError) return;
        explicitError = error;
        transaction.abort();
      };

      request.onsuccess = () => {
        if (request.result === undefined) {
          fail(new ProjectRepositoryError('not-found', `Project ${id} was not found.`));
          return;
        }
        try {
          const decoded = this.decodeRecord(request.result);
          decodedProject = decoded.project;
          if (decoded.requiresWriteBack) {
            store.put(decoded.project);
          }
        } catch (error) {
          fail(
            error instanceof ProjectRepositoryError
              ? error
              : new ProjectRepositoryError(
                  'validation',
                  'Stored project could not be decoded.',
                  error,
                ),
          );
        }
      };
      request.onerror = () =>
        fail(
          new ProjectRepositoryError('storage', 'Could not read the local project.', request.error),
        );
      transaction.oncomplete = () => {
        if (settled) return;
        if (!decodedProject) {
          rejectOnce(new ProjectRepositoryError('storage', 'Could not read the local project.'));
          return;
        }
        settled = true;
        resolve(decodedProject);
      };
      transaction.onerror = () => undefined;
      transaction.onabort = () =>
        rejectOnce(
          explicitError ??
            new ProjectRepositoryError(
              'storage',
              'Could not migrate the local project.',
              transaction.error,
            ),
        );
    });
  }

  private async readAll(): Promise<unknown[]> {
    const database = await this.open();
    return requestPromise(
      database
        .transaction(PROJECT_OBJECT_STORE, 'readonly')
        .objectStore(PROJECT_OBJECT_STORE)
        .getAll(),
      'Could not list local projects.',
    );
  }

  private open(): Promise<IDBDatabase> {
    if (this.databasePromise) return this.databasePromise;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = this.indexedDb.open(this.databaseName, PROJECT_DATABASE_VERSION);
      } catch (error) {
        reject(new ProjectRepositoryError('storage', 'IndexedDB is unavailable.', error));
        return;
      }
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(PROJECT_OBJECT_STORE)) {
          database.createObjectStore(PROJECT_OBJECT_STORE, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(PROJECT_DOCUMENT_OBJECT_STORE)) {
          database.createObjectStore(PROJECT_DOCUMENT_OBJECT_STORE, { keyPath: 'projectId' });
        }
        if (!database.objectStoreNames.contains(ATTACHMENT_CONTENT_OBJECT_STORE)) {
          const contents = database.createObjectStore(ATTACHMENT_CONTENT_OBJECT_STORE, {
            keyPath: ['projectId', 'contentId'],
          });
          contents.createIndex(ATTACHMENT_CONTENT_PROJECT_INDEX, 'projectId', { unique: false });
        }
      };
      request.onerror = () =>
        reject(
          new ProjectRepositoryError(
            'storage',
            'Could not open local project storage.',
            request.error,
          ),
        );
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          if (this.databasePromise === cached) this.databasePromise = null;
        };
        resolve(database);
      };
    });
    const cached = opening.catch((error) => {
      if (this.databasePromise === cached) this.databasePromise = null;
      throw error;
    });
    this.databasePromise = cached;
    return cached;
  }
}

interface StoredProjectDocumentMetadata {
  readonly projectId: string;
  readonly documentId: string;
  readonly documentRevision: number;
  readonly parentContentFingerprint: string | null;
  readonly bundleFormatVersion: number;
  readonly projectUpdatedAt: string;
}

interface StoredAttachmentContent {
  readonly projectId: string;
  readonly contentId: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly bytes: ArrayBuffer;
}

interface ProjectDocumentStores {
  readonly projects: IDBObjectStore;
  readonly documents: IDBObjectStore;
  readonly contents: IDBObjectStore;
}

function documentMetadataRecord(document: ProjectDocument): StoredProjectDocumentMetadata {
  return Object.freeze({
    projectId: document.project.id,
    documentId: document.documentId,
    documentRevision: document.documentRevision,
    parentContentFingerprint: document.parentContentFingerprint,
    bundleFormatVersion: document.bundleFormatVersion,
    projectUpdatedAt: document.project.updatedAt,
  });
}

function attachmentContentRecord(
  projectId: string,
  content: AttachmentContent,
): StoredAttachmentContent {
  const bytes = content.copyBytes();
  return Object.freeze({
    projectId,
    contentId: content.contentId,
    sha256: content.sha256,
    byteLength: content.byteLength,
    bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  });
}

function deleteAttachmentContents(
  store: IDBObjectStore,
  projectId: string,
  onComplete?: () => void,
  fail?: (error: ProjectRepositoryError) => void,
): void {
  const request = store.index(ATTACHMENT_CONTENT_PROJECT_INDEX).openKeyCursor(projectId);
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) {
      onComplete?.();
      return;
    }
    store.delete(cursor.primaryKey);
    cursor.continue();
  };
  request.onerror = () =>
    fail?.(
      new ProjectRepositoryError(
        'storage',
        `Could not enumerate prior attachment content: ${request.error?.name ?? 'unknown error'}.`,
        request.error,
      ),
    );
}

function trackRequestError(
  request: IDBRequest,
  fail: (error: ProjectRepositoryError) => void,
  operation: string,
): void {
  request.onerror = () =>
    fail(
      new ProjectRepositoryError(
        'storage',
        `IndexedDB ${operation} failed with ${request.error?.name ?? 'an unknown error'}.`,
        request.error,
      ),
    );
}

function documentTransactionPromise(
  database: IDBDatabase,
  action: (stores: ProjectDocumentStores, fail: (error: ProjectRepositoryError) => void) => void,
  message: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      [PROJECT_OBJECT_STORE, PROJECT_DOCUMENT_OBJECT_STORE, ATTACHMENT_CONTENT_OBJECT_STORE],
      'readwrite',
    );
    let explicitError: ProjectRepositoryError | null = null;
    let settled = false;
    const fail = (error: ProjectRepositoryError) => {
      if (explicitError) return;
      explicitError = error;
      transaction.abort();
    };
    transaction.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    transaction.onerror = () => {
      explicitError ??= new ProjectRepositoryError(
        'storage',
        `${message} IndexedDB reported ${transaction.error?.name ?? 'an unknown transaction error'}.`,
        transaction.error,
      );
    };
    transaction.onabort = () => {
      if (settled) return;
      settled = true;
      reject(explicitError ?? new ProjectRepositoryError('storage', message, transaction.error));
    };
    try {
      action(
        {
          projects: transaction.objectStore(PROJECT_OBJECT_STORE),
          documents: transaction.objectStore(PROJECT_DOCUMENT_OBJECT_STORE),
          contents: transaction.objectStore(ATTACHMENT_CONTENT_OBJECT_STORE),
        },
        fail,
      );
    } catch (error) {
      explicitError = new ProjectRepositoryError('storage', message, error);
      transaction.abort();
    }
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function unsupportedProjectSummary(record: unknown, reason: string): ProjectSummary {
  const raw = isRecord(record) ? record : {};
  const id = typeof raw.id === 'string' ? raw.id : 'unidentified-unsupported-entry';
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Project ${id}`;
  const schemaVersion = Number.isInteger(raw.schemaVersion)
    ? (raw.schemaVersion as number)
    : undefined;
  return Object.freeze({
    id,
    name,
    description: typeof raw.description === 'string' ? raw.description : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    terrainLayerCount: 0,
    parcelCount: 0,
    recordCount: 0,
    entryState: Object.freeze({
      status: 'unsupported' as const,
      reason,
      ...(schemaVersion === undefined ? {} : { schemaVersion }),
    }),
  });
}

function requestPromise<T>(request: IDBRequest<T>, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new ProjectRepositoryError('storage', message, request.error));
  });
}
