/* eslint-disable react-refresh/only-export-components -- provider and paired hooks share one focused state boundary */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import {
  createEmptyLandProject,
  projectWithChanges,
  projectWithTrustedTerrainLayers,
  type LandProject,
  type ProjectSettings,
} from '../domain/project';
import {
  attachmentContentById,
  createAttachmentContent,
  createProjectDocument,
  projectDocumentWithProject,
  type ProjectDocument,
} from '../domain/projectDocument';
import { createParcel, type Parcel, type ParcelInput } from '../domain/parcel';
import {
  DEFAULT_OPERATIONAL_LIMITATION,
  createOperationalFeature,
  createOperationalFeatureLayer,
  duplicateOperationalFeature,
  type OperationalFeatureInput,
  type OperationalFeatureLayer,
} from '../domain/operationalFeature';
import { projectOperationalCrs } from '../domain/projectionAdapter';
import type {
  OperationalGeoJsonImportReview,
  OperationalImportCollisionStrategy,
} from '../domain/operationalGeoJson';
import {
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
} from '../domain/records';
import {
  spatialReferenceFromTerrain,
  spatialReferencesCompatible,
} from '../domain/spatialReference';
import type { TerrainDataset } from '../domain/terrain';
import {
  createTerrainAcquisition,
  createTerrainVerification,
  type TerrainAcquisitionInput,
  type TerrainVerificationInput,
} from '../domain/usgsAcquisition';
import { IndexedDbProjectRepository } from '../persistence/indexedDbProjectRepository';
import { MemoryProjectRepository } from '../persistence/memoryProjectRepository';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
} from '../persistence/projectBundle';
import {
  ProjectRepositoryError,
  summarizeProject,
  supportsProjectDocuments,
} from '../persistence/projectRepository';
import type {
  DuplicateProjectMetadata,
  ImportCollisionStrategy,
  ProjectRepository,
  ProjectSummary,
} from '../persistence/projectRepository';
import {
  nativeDocumentBridge,
  readNativeTransfer,
  writeNativeTransfer,
} from '../native/nativeDocumentBridge';
import { assertSha256 } from '../domain/sha256';
import packageMetadata from '../../package.json';

export interface ProjectStatus {
  readonly tone: 'success' | 'error' | 'working';
  readonly message: string;
}

export interface RecentDocumentSummary {
  readonly recentId: string;
  readonly displayFilename: string;
  readonly documentId: string;
  readonly lastOpenedAt: string;
  readonly availability:
    'available' | 'changed' | 'missing' | 'inaccessible' | 'unsupported' | 'corrupt';
}

export interface RecoverySummary {
  readonly recoveryId: string;
  readonly status: 'available' | 'stale' | 'incompatible' | 'corrupt' | 'missing' | 'inaccessible';
  readonly documentId?: string;
  readonly projectId?: string;
  readonly documentRevision?: number;
  readonly createdAt?: string;
}

export interface ProjectWorkspaceState {
  readonly project: LandProject | null;
  readonly document: ProjectDocument | null;
  readonly storageMode: 'indexed-db' | 'native-document';
  readonly canonicalDisplayFilename: string | null;
  readonly savedContentFingerprint: string | null;
  readonly externalChange: 'none' | 'changed' | 'deleted' | 'inaccessible';
  readonly autosaveState: 'unavailable' | 'idle' | 'scheduled' | 'saving' | 'paused' | 'failed';
  readonly recoveryAvailable: boolean;
  readonly recoveries: readonly RecoverySummary[];
  readonly nativeAvailable: boolean;
  readonly nativeSessionId: string | null;
  readonly nativeSessionGeneration: number | null;
  readonly recentDocuments: readonly RecentDocumentSummary[];
  readonly summaries: readonly ProjectSummary[];
  readonly dirty: boolean;
  readonly persisted: boolean;
  readonly lastSavedAt: string | null;
  readonly status: ProjectStatus | null;
  readonly contentRevision: number;
  /** Changes only when the active workspace/project session is replaced, including same-ID reopen. */
  readonly projectSessionGeneration: number;
  readonly lastPersistedRevision: number | null;
  readonly operationGeneration: number;
  readonly operationType: ProjectOperationType | null;
  readonly busy: boolean;
}

export type ProjectOperationType =
  | 'open'
  | 'native-open'
  | 'save'
  | 'save-as'
  | 'native-save'
  | 'native-save-as'
  | 'attachment'
  | 'recovery'
  | 'import'
  | 'delete'
  | 'refresh';

export interface UsgsTerrainReplacementIntent {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly candidateId: string;
  readonly acknowledged: boolean;
}

export type ProjectImportActionResult =
  | { readonly status: 'imported' }
  | { readonly status: 'duplicate'; readonly project: DuplicateProjectMetadata }
  | { readonly status: 'failed' };

interface ProjectWorkspaceActions {
  readonly refreshProjects: () => Promise<void>;
  readonly newProject: (name: string, description?: string) => Promise<boolean>;
  readonly openProject: (id: string) => Promise<boolean>;
  readonly saveProject: () => Promise<boolean>;
  readonly saveProjectAs: (name: string) => Promise<boolean>;
  readonly deleteCurrentProject: () => Promise<boolean>;
  readonly deleteLocalProject: (id: string) => Promise<boolean>;
  readonly exportCurrentProject: () => Uint8Array | null;
  readonly importProject: (
    bundle: Uint8Array,
    collisionStrategy: ImportCollisionStrategy,
  ) => Promise<ProjectImportActionResult>;
  readonly openNativeDocument: () => Promise<boolean>;
  readonly saveAsNativeDocument: () => Promise<boolean>;
  readonly openRecentDocument: (recentId: string) => Promise<boolean>;
  readonly removeRecentDocument: (recentId: string) => Promise<boolean>;
  readonly reloadExternalDocument: () => Promise<boolean>;
  readonly keepEditingAfterConflict: () => void;
  readonly restoreRecovery: () => Promise<boolean>;
  readonly discardRecovery: () => Promise<boolean>;
  readonly addEmbeddedAttachment: (
    linkedRecord: AttachmentMetadataInput['linkedRecord'],
    description?: string,
  ) => Promise<boolean>;
  readonly addEmbeddedAttachmentBytes: (
    bytes: Uint8Array,
    filename: string,
    mediaType: string,
    linkedRecord: AttachmentMetadataInput['linkedRecord'],
    description?: string,
  ) => Promise<boolean>;
  readonly exportEmbeddedAttachment: (attachmentId: string) => Promise<boolean>;
  readonly setTerrainSource: (dataset: TerrainDataset) => boolean;
  readonly setUsgsTerrainSource: (
    dataset: TerrainDataset,
    acquisition: TerrainAcquisitionInput,
    replacementIntent: UsgsTerrainReplacementIntent,
  ) => boolean;
  readonly addTerrainVerification: (verification: TerrainVerificationInput) => boolean;
  readonly addDerivedTerrain: (dataset: TerrainDataset) => void;
  readonly commitDerivedTerrainPreview: (dataset: TerrainDataset) => boolean;
  readonly removeDerivedTerrain: (id: string) => boolean;
  readonly setActiveTerrainLayer: (id: string) => void;
  readonly selectParcel: (id: string | null) => void;
  readonly updateViewerSettings: (
    changes: Partial<
      Omit<
        ProjectSettings,
        'selectedParcelId' | 'selectedOperationalLayerId' | 'selectedOperationalFeatureId'
      >
    >,
  ) => boolean;
  readonly addParcel: (input: ParcelInput) => boolean;
  readonly updateParcel: (id: string, input: ParcelInput) => boolean;
  readonly deleteParcel: (id: string) => void;
  readonly addOperationalLayer: (name: string, description?: string) => string | null;
  readonly updateOperationalLayer: (
    id: string,
    changes: Partial<Pick<OperationalFeatureLayer, 'name' | 'description' | 'visible' | 'style'>>,
  ) => boolean;
  readonly reorderOperationalLayers: (orderedLayerIds: readonly string[]) => boolean;
  readonly duplicateOperationalLayer: (id: string) => string | null;
  readonly deleteOperationalLayer: (id: string) => boolean;
  readonly selectOperationalFeature: (layerId: string | null, featureId: string | null) => boolean;
  readonly addOperationalFeature: (input: OperationalFeatureInput) => boolean;
  readonly updateOperationalFeature: (id: string, input: OperationalFeatureInput) => boolean;
  readonly duplicateOperationalFeatures: (
    featureIds: readonly string[],
    targetLayerId?: string,
  ) => readonly string[];
  readonly deleteOperationalFeature: (id: string) => boolean;
  readonly commitOperationalGeoJsonImport: (
    review: OperationalGeoJsonImportReview,
    collisionStrategy: OperationalImportCollisionStrategy,
    layerName?: string,
  ) => Promise<boolean>;
  readonly addNote: (input: NoteInput) => void;
  readonly updateNote: (id: string, input: NoteInput) => void;
  readonly deleteNote: (id: string) => void;
  readonly addObservation: (input: ObservationInput) => void;
  readonly updateObservation: (id: string, input: ObservationInput) => void;
  readonly deleteObservation: (id: string) => void;
  readonly addWorkItem: (input: WorkItemInput) => void;
  readonly updateWorkItem: (id: string, input: WorkItemInput) => void;
  readonly deleteWorkItem: (id: string) => void;
  readonly addAttachment: (input: AttachmentMetadataInput) => void;
  readonly updateAttachment: (id: string, input: AttachmentMetadataInput) => void;
  readonly deleteAttachment: (id: string) => void;
  readonly clearStatus: () => void;
  readonly reportError: (error: unknown, fallback: string) => void;
}

export interface ProjectProviderProps {
  readonly children: ReactNode;
  readonly repository?: ProjectRepository;
  readonly factories?: Required<DomainFactories>;
  readonly confirmUnsavedChanges?: (message: string) => boolean;
}

type Action =
  | { type: 'summaries'; summaries: readonly ProjectSummary[]; generation: number }
  | { type: 'summary-upsert'; summary: ProjectSummary }
  | { type: 'summary-remove'; id: string }
  | { type: 'new'; project: LandProject; generation: number }
  | { type: 'opened'; project: LandProject; document?: ProjectDocument; generation: number }
  | {
      type: 'native-opened';
      document: ProjectDocument;
      displayFilename: string;
      fingerprint: string;
      nativeSessionId: string;
      nativeSessionGeneration: number;
      generation: number;
    }
  | { type: 'edited'; project: LandProject; generation: number }
  | { type: 'document-edited'; document: ProjectDocument; generation: number }
  | {
      type: 'operation-started';
      operationType: ProjectOperationType;
      generation: number;
      message: string;
    }
  | {
      type: 'save-completed';
      capturedProjectId: string;
      capturedRevision: number;
      savedProject: LandProject;
      savedDocument?: ProjectDocument;
      savedAt: string;
      saveAs: boolean;
      generation: number;
    }
  | {
      type: 'delete-completed';
      capturedProjectId: string;
      capturedRevision: number;
      generation: number;
      deletedPersistedProject: boolean;
    }
  | { type: 'operation-finished'; generation: number; status: ProjectStatus | null }
  | { type: 'scoped-status'; generation: number; status: ProjectStatus | null }
  | {
      type: 'native-save-completed';
      capturedProjectId: string;
      capturedRevision: number;
      document: ProjectDocument;
      fingerprint: string;
      displayFilename: string;
      nativeSessionId: string;
      nativeSessionGeneration: number;
      generation: number;
    }
  | { type: 'external-change'; status: ProjectWorkspaceState['externalChange'] }
  | { type: 'autosave-state'; status: ProjectWorkspaceState['autosaveState'] }
  | { type: 'recovery-available'; available: boolean }
  | { type: 'recoveries'; recoveries: readonly RecoverySummary[] }
  | { type: 'recovery-remove'; documentId: string }
  | { type: 'recent-documents'; documents: readonly RecentDocumentSummary[] }
  | { type: 'status'; status: ProjectStatus | null }
  | { type: 'native-available'; available: boolean };

const initialState: ProjectWorkspaceState = Object.freeze({
  project: null,
  document: null,
  storageMode: 'indexed-db',
  canonicalDisplayFilename: null,
  savedContentFingerprint: null,
  externalChange: 'none',
  autosaveState: 'unavailable',
  recoveryAvailable: false,
  recoveries: Object.freeze([]),
  nativeAvailable: typeof window !== 'undefined' && Boolean(window.landTerrain?.documents),
  nativeSessionId: null,
  nativeSessionGeneration: null,
  recentDocuments: Object.freeze([]),
  summaries: Object.freeze([]),
  dirty: false,
  persisted: false,
  lastSavedAt: null,
  status: null,
  contentRevision: 0,
  projectSessionGeneration: 0,
  lastPersistedRevision: null,
  operationGeneration: 0,
  operationType: null,
  busy: false,
});

const ProjectStateContext = createContext<ProjectWorkspaceState | null>(null);
const ProjectActionsContext = createContext<ProjectWorkspaceActions | null>(null);

export function ProjectProvider({
  children,
  repository,
  factories,
  confirmUnsavedChanges,
}: ProjectProviderProps) {
  const [state, reactDispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  const operationGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const nativeWriteTailRef = useRef<Promise<void>>(Promise.resolve());
  const dispatch = useCallback((action: Action) => {
    stateRef.current = reducer(stateRef.current, action);
    reactDispatch(action);
  }, []);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationGenerationRef.current += 1;
    };
  }, []);
  const resolvedRepository = useMemo(() => repository ?? createDefaultRepository(), [repository]);
  const resolvedFactories = useMemo(() => factories ?? createDefaultFactories(), [factories]);

  const setError = useCallback(
    (error: unknown, fallback: string) => {
      if (isImportLocked(stateRef.current)) return;
      dispatch({
        type: 'status',
        status: {
          tone: 'error',
          message: error instanceof Error ? error.message : fallback,
        },
      });
    },
    [dispatch],
  );

  const nextOperationGeneration = useCallback(() => {
    operationGenerationRef.current += 1;
    return operationGenerationRef.current;
  }, []);

  const beginOperation = useCallback(
    (operationType: ProjectOperationType, message: string) => {
      const generation = nextOperationGeneration();
      dispatch({ type: 'operation-started', operationType, generation, message });
      return generation;
    },
    [dispatch, nextOperationGeneration],
  );

  const finishOperation = useCallback(
    (generation: number, status: ProjectStatus | null) => {
      dispatch({ type: 'operation-finished', generation, status });
    },
    [dispatch],
  );

  const withNativeWriteLock = useCallback(async <T,>(operation: () => Promise<T>): Promise<T> => {
    const prior = nativeWriteTailRef.current;
    let release!: () => void;
    const reservation = new Promise<void>((resolve) => {
      release = resolve;
    });
    nativeWriteTailRef.current = prior.then(() => reservation);
    await prior;
    try {
      return await operation();
    } finally {
      release();
    }
  }, []);

  const endNativeSession = useCallback(async (capturedState: ProjectWorkspaceState) => {
    const bridge = nativeDocumentBridge();
    if (!bridge || !capturedState.nativeSessionId || capturedState.nativeSessionGeneration === null)
      return;
    await bridge.endSession({
      sessionId: capturedState.nativeSessionId,
      generation: capturedState.nativeSessionGeneration,
    });
  }, []);

  const createNativeSession = useCallback(
    async (capturedState: ProjectWorkspaceState) => {
      const bridge = nativeDocumentBridge();
      if (!bridge) throw new Error('Native document support is unavailable.');
      const session = {
        sessionId: `native-${resolvedFactories.id()}`,
        generation: Math.max(
          capturedState.projectSessionGeneration + 1,
          (capturedState.nativeSessionGeneration ?? 0) + 1,
        ),
      };
      await bridge.bindSession(session);
      return session;
    },
    [resolvedFactories],
  );

  const rotateNativeSession = useCallback(
    async (session: { readonly sessionId: string; readonly generation: number }) => {
      const bridge = nativeDocumentBridge();
      if (!bridge) throw new Error('Native document support is unavailable.');
      const next = {
        sessionId: `native-${resolvedFactories.id()}`,
        generation: session.generation + 1,
      };
      await bridge.rotateSession({
        ...session,
        nextSessionId: next.sessionId,
        nextGeneration: next.generation,
      });
      return next;
    },
    [resolvedFactories],
  );

  const adoptNativeDocumentCandidate = useCallback(
    async (
      session: { readonly sessionId: string; readonly generation: number },
      candidateToken: string,
      sha256: string,
      document: ProjectDocument,
    ) => {
      const bridge = nativeDocumentBridge();
      if (!bridge) throw new Error('Native document support is unavailable.');
      const next = {
        sessionId: `native-${resolvedFactories.id()}`,
        generation: session.generation + 1,
      };
      const result = requireNativeResponse(
        await bridge.adoptDocumentCandidate({
          ...session,
          nextSessionId: next.sessionId,
          nextGeneration: next.generation,
          candidateToken,
          sha256,
          documentId: document.documentId,
          projectId: document.project.id,
        }),
        'native document adoption',
      );
      if (result.status !== 'adopted')
        throw new Error('Native document adoption did not complete.');
      return Object.freeze({ session: next, result });
    },
    [resolvedFactories],
  );

  const bindNativeDocumentIdentity = useCallback(
    async (
      session: { readonly sessionId: string; readonly generation: number },
      document: ProjectDocument,
    ) => {
      const bridge = nativeDocumentBridge();
      if (!bridge) throw new Error('Native document support is unavailable.');
      await bridge.bindDocumentIdentity({
        ...session,
        documentId: document.documentId,
        projectId: document.project.id,
      });
    },
    [],
  );

  useEffect(
    () => () => {
      void endNativeSession(stateRef.current).catch(() => undefined);
    },
    [endNativeSession],
  );

  useEffect(() => {
    let stopped = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const refreshNativeCatalogs = () => {
      if (stopped) return;
      const bridge = nativeDocumentBridge();
      if (!bridge) return;
      dispatch({ type: 'native-available', available: true });
      void bridge
        .queryRecentDocuments({})
        .then((recent) => {
          if (!stopped) {
            if (!Array.isArray(recent)) throw new Error('Recent document catalog is invalid.');
            dispatch({ type: 'recent-documents', documents: parseRecentDocuments(recent) });
          }
        })
        .catch(() => undefined);
      void bridge
        .queryRecoveryCatalog({})
        .then((recoveries) => {
          if (!stopped) {
            if (!Array.isArray(recoveries)) throw new Error('Recovery catalog is invalid.');
            dispatch({ type: 'recoveries', recoveries: parseRecoveries(recoveries) });
          }
        })
        .catch(() => undefined);
    };
    refreshNativeCatalogs();
    for (const delay of [250, 1_000, 3_000, 10_000]) {
      timers.push(setTimeout(refreshNativeCatalogs, delay));
    }
    return () => {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [dispatch]);

  const refreshAfterWrite = useCallback(
    async (successMessage: string, generation: number) => {
      try {
        dispatch({
          type: 'summaries',
          summaries: await resolvedRepository.list(),
          generation,
        });
      } catch (error) {
        dispatch({
          type: 'scoped-status',
          generation,
          status: {
            tone: 'success',
            message: `${successMessage} The local project list could not refresh: ${
              error instanceof Error ? error.message : 'unknown storage error'
            }`,
          },
        });
      }
    },
    [dispatch, resolvedRepository],
  );

  const refreshProjects = useCallback(async () => {
    const generation = operationGenerationRef.current;
    try {
      const summaries = await resolvedRepository.list();
      dispatch({ type: 'summaries', summaries, generation });
    } catch (error) {
      dispatch({
        type: 'scoped-status',
        generation,
        status: {
          tone: 'error',
          message: error instanceof Error ? error.message : 'Could not list local projects.',
        },
      });
    }
  }, [dispatch, resolvedRepository]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  useEffect(() => {
    if (!state.dirty) return;
    const protectClose = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protectClose);
    return () => window.removeEventListener('beforeunload', protectClose);
  }, [state.dirty]);

  const canDiscard = useCallback(
    (message: string) => {
      if (!stateRef.current.dirty) return true;
      return (confirmUnsavedChanges ?? window.confirm)(message);
    },
    [confirmUnsavedChanges],
  );

  const newProject = useCallback(
    async (name: string, description = '') => {
      if (isImportLocked(stateRef.current)) return false;
      if (!canDiscard('Discard unsaved changes and create a new project?')) return false;
      try {
        const project = createEmptyLandProject(name, description, resolvedFactories);
        if (stateRef.current.nativeSessionId) await endNativeSession(stateRef.current);
        const generation = nextOperationGeneration();
        dispatch({ type: 'new', project, generation });
        return true;
      } catch (error) {
        setError(error, 'Could not create the project.');
        return false;
      }
    },
    [canDiscard, dispatch, endNativeSession, nextOperationGeneration, resolvedFactories, setError],
  );

  const openProject = useCallback(
    async (id: string) => {
      if (isImportLocked(stateRef.current)) return false;
      if (!canDiscard('Discard unsaved changes and open another project?')) return false;
      const generation = beginOperation('open', 'Opening local project…');
      try {
        const project = await resolvedRepository.load(id);
        const document = supportsProjectDocuments(resolvedRepository)
          ? await resolvedRepository.loadDocument(id)
          : null;
        if (operationGenerationRef.current !== generation) return false;
        if (stateRef.current.nativeSessionId) await endNativeSession(stateRef.current);
        dispatch({ type: 'opened', project, ...(document ? { document } : {}), generation });
        return true;
      } catch (error) {
        if (operationGenerationRef.current !== generation) return false;
        finishOperation(generation, errorStatus(error, 'Could not open the local project.'));
        return false;
      }
    },
    [beginOperation, canDiscard, dispatch, endNativeSession, finishOperation, resolvedRepository],
  );

  const saveNativeDocumentSnapshot = useCallback(
    async (
      capturedState: ProjectWorkspaceState,
      purpose: 'document-save' | 'document-save-as',
      destinationId: string | null,
      selectedDisplayFilename?: string,
      sessionOverride?: { readonly sessionId: string; readonly generation: number },
    ) => {
      const bridge = nativeDocumentBridge();
      if (!bridge || !capturedState.project || !capturedState.document) return false;
      const capturedDocument = capturedState.document;
      if (purpose === 'document-save' && capturedState.externalChange !== 'none') {
        dispatch({ type: 'autosave-state', status: 'paused' });
        dispatch({
          type: 'status',
          status: {
            tone: 'error',
            message: 'Autosave is paused because the canonical document changed externally.',
          },
        });
        return false;
      }
      return withNativeWriteLock(async () => {
        const capturedRevision = capturedState.contentRevision;
        const generation = beginOperation(
          purpose === 'document-save' ? 'native-save' : 'native-save-as',
          purpose === 'document-save' ? 'Saving native document…' : 'Saving native document as…',
        );
        dispatch({ type: 'autosave-state', status: 'saving' });
        try {
          const intended = createProjectDocument({
            ...capturedDocument,
            documentRevision: capturedRevision,
            parentContentFingerprint: capturedState.savedContentFingerprint,
          });
          const bytes = exportProjectDocumentBundle(intended, resolvedFactories.clock());
          const session = sessionOverride ?? requireNativeSession(capturedState);
          await bindNativeDocumentIdentity(session, intended);
          const result = await writeNativeTransfer(bridge, session, {
            bytes,
            purpose,
            destinationId,
          });
          if (
            result.durabilityMechanism === 'windows-directory-handle-filehandle-sync' &&
            result.durabilityAttempted === true &&
            result.durabilityCompleted === true
          ) {
            performance.mark('native-document-directory-durability-completed', {
              detail: {
                mechanism: result.durabilityMechanism,
                rollbackAttempted: result.rollbackDurabilityAttempted === true,
              },
            });
          }
          const fingerprint = assertSha256Result(result.sha256, 'Native save fingerprint');
          const displayFilename =
            typeof result.displayFilename === 'string'
              ? result.displayFilename
              : (selectedDisplayFilename ??
                capturedState.canonicalDisplayFilename ??
                'project.ltwproj');
          dispatch({
            type: 'native-save-completed',
            capturedProjectId: intended.project.id,
            capturedRevision,
            document: intended,
            fingerprint,
            displayFilename,
            nativeSessionId: session.sessionId,
            nativeSessionGeneration: session.generation,
            generation,
          });
          const metadataWarnings: string[] = [];
          if (result.recoveryDiscarded === true) {
            dispatch({ type: 'recovery-remove', documentId: intended.documentId });
          } else {
            metadataWarnings.push(
              'the recovery snapshot could not be removed and remains available for explicit review or discard',
            );
          }
          if (result.recentCatalogUpdated !== true) {
            metadataWarnings.push('the recent-document catalog could not be updated');
          }
          if (metadataWarnings.length > 0) {
            dispatch({
              type: 'status',
              status: {
                tone: 'error',
                message: `Native document saved, but ${metadataWarnings.join(' and ')}.`,
              },
            });
          }
          return true;
        } catch (error) {
          if (isNativeConflictError(error)) {
            dispatch({ type: 'external-change', status: 'changed' });
          }
          dispatch({ type: 'autosave-state', status: 'failed' });
          finishOperation(generation, errorStatus(error, 'Could not save the native document.'));
          return false;
        }
      });
    },
    [
      beginOperation,
      bindNativeDocumentIdentity,
      dispatch,
      finishOperation,
      resolvedFactories,
      withNativeWriteLock,
    ],
  );

  const openNativeDocument = useCallback(async () => {
    const bridge = nativeDocumentBridge();
    if (!bridge || isImportLocked(stateRef.current)) return false;
    if (!canDiscard('Discard unsaved changes and open a native project document?')) return false;
    const generation = beginOperation('native-open', 'Choosing a native project document…');
    const capturedState = stateRef.current;
    const hadSession = Boolean(capturedState.nativeSessionId);
    const nativeSession = hadSession
      ? requireNativeSession(capturedState)
      : await createNativeSession(capturedState);
    let candidateToken: string | null = null;
    let adopted = false;
    try {
      const selected = requireNativeResponse(
        await bridge.chooseOpen(nativeSession),
        'native document selection',
      );
      if (selected.status === 'cancelled') {
        if (!hadSession) await bridge.endSession(nativeSession);
        finishOperation(generation, null);
        return false;
      }
      const sourceId = requireNativeText(selected.sourceId, 'Native source ID');
      candidateToken = requireNativeText(
        selected.candidateToken,
        'Native document candidate token',
      );
      if (candidateToken !== sourceId)
        throw new Error('Native candidate token binding is invalid.');
      const displayFilename = requireNativeText(
        selected.displayFilename,
        'Native display filename',
      );
      const transferred = await readNativeTransfer(
        bridge,
        nativeSession,
        sourceId,
        'document-candidate',
      );
      if (
        selected.sha256 !== undefined &&
        assertSha256Result(selected.sha256, 'Selected document fingerprint') !== transferred.sha256
      ) {
        throw new Error('The selected native document changed while it was being opened.');
      }
      const document = parseProjectDocumentBundle(transferred.bytes);
      if (operationGenerationRef.current !== generation) {
        throw new Error('Native document open was superseded before adoption.');
      }
      const adoption = await adoptNativeDocumentCandidate(
        nativeSession,
        candidateToken,
        transferred.sha256,
        document,
      );
      adopted = true;
      candidateToken = null;
      dispatch({
        type: 'native-opened',
        document,
        displayFilename,
        fingerprint: transferred.sha256,
        nativeSessionId: adoption.session.sessionId,
        nativeSessionGeneration: adoption.session.generation,
        generation,
      });
      if (
        adoption.result.recentCatalogUpdated !== true ||
        adoption.result.recentCatalogIdentityMatched !== true
      ) {
        dispatch({
          type: 'status',
          status: {
            tone: 'error',
            message:
              adoption.result.recentCatalogIdentityMatched !== true
                ? 'Native document opened; stale recent metadata was replaced with the parsed document identity.'
                : 'Native document opened, but the recent-document catalog could not be updated.',
          },
        });
      }
      return true;
    } catch (error) {
      if (candidateToken) {
        await bridge
          .discardDocumentCandidate({ ...nativeSession, candidateToken })
          .catch(() => undefined);
      }
      if (!hadSession && !adopted) await bridge.endSession(nativeSession).catch(() => undefined);
      if (operationGenerationRef.current === generation) {
        finishOperation(generation, errorStatus(error, 'Could not open the native document.'));
      }
      return false;
    }
  }, [
    adoptNativeDocumentCandidate,
    beginOperation,
    canDiscard,
    createNativeSession,
    dispatch,
    finishOperation,
  ]);

  const saveAsNativeDocument = useCallback(async () => {
    const bridge = nativeDocumentBridge();
    const capturedState = stateRef.current;
    if (
      !bridge ||
      !capturedState.project ||
      !capturedState.document ||
      isImportLocked(capturedState)
    ) {
      return false;
    }
    const hadSession = Boolean(capturedState.nativeSessionId);
    let nativeSession: { readonly sessionId: string; readonly generation: number } | null = null;
    try {
      nativeSession = hadSession
        ? requireNativeSession(capturedState)
        : await createNativeSession(capturedState);
      const suggestedFilename = `${safeNativeFilename(capturedState.project.name)}.ltwproj`;
      const selected = requireNativeResponse(
        await bridge.chooseSaveAs({ ...nativeSession, suggestedFilename }),
        'native Save As selection',
      );
      if (selected.status === 'cancelled') {
        if (!hadSession) await bridge.endSession(nativeSession);
        return false;
      }
      const destinationId = requireNativeText(selected.destinationId, 'Native destination ID');
      const displayFilename = requireNativeText(
        selected.displayFilename,
        'Native display filename',
      );
      const snapshot = capturedState.nativeSessionId
        ? capturedState
        : Object.freeze({
            ...capturedState,
            nativeSessionId: nativeSession.sessionId,
            nativeSessionGeneration: nativeSession.generation,
          });
      return saveNativeDocumentSnapshot(
        snapshot,
        'document-save-as',
        destinationId,
        displayFilename,
        nativeSession,
      );
    } catch (error) {
      if (!hadSession && nativeSession)
        await bridge.endSession(nativeSession).catch(() => undefined);
      setError(error, 'Could not choose a native document destination.');
      return false;
    }
  }, [createNativeSession, saveNativeDocumentSnapshot, setError]);

  const openRecentDocument = useCallback(
    async (recentId: string) => {
      const bridge = nativeDocumentBridge();
      const capturedState = stateRef.current;
      if (!bridge) return false;
      if (!canDiscard('Discard unsaved changes and open this recent document?')) return false;
      const generation = beginOperation('native-open', 'Opening recent native document…');
      const hadSession = Boolean(capturedState.nativeSessionId);
      const session = capturedState.nativeSessionId
        ? requireNativeSession(capturedState)
        : await createNativeSession(capturedState);
      let candidateToken: string | null = null;
      let adopted = false;
      try {
        const selected = requireNativeResponse(
          await bridge.openRecent({ ...session, recentId }),
          'recent document selection',
        );
        candidateToken = requireNativeText(
          selected.candidateToken,
          'Recent document candidate token',
        );
        const sourceId = requireNativeText(selected.sourceId, 'Recent document source ID');
        if (candidateToken !== sourceId)
          throw new Error('Recent candidate token binding is invalid.');
        const transferred = await readNativeTransfer(
          bridge,
          session,
          sourceId,
          'document-candidate',
        );
        const document = parseProjectDocumentBundle(transferred.bytes);
        if (operationGenerationRef.current !== generation) {
          throw new Error('Recent document open was superseded before adoption.');
        }
        const adoption = await adoptNativeDocumentCandidate(
          session,
          candidateToken,
          transferred.sha256,
          document,
        );
        adopted = true;
        candidateToken = null;
        dispatch({
          type: 'native-opened',
          document,
          displayFilename: requireNativeText(selected.displayFilename, 'Recent document filename'),
          fingerprint: transferred.sha256,
          nativeSessionId: adoption.session.sessionId,
          nativeSessionGeneration: adoption.session.generation,
          generation,
        });
        if (
          adoption.result.recentCatalogUpdated !== true ||
          adoption.result.recentCatalogIdentityMatched !== true
        ) {
          dispatch({
            type: 'status',
            status: {
              tone: 'error',
              message:
                adoption.result.recentCatalogIdentityMatched !== true
                  ? 'Recent document opened; catalog identity was corrected from the parsed document.'
                  : 'Recent document opened, but its catalog metadata could not be updated.',
            },
          });
        }
        return true;
      } catch (error) {
        if (candidateToken) {
          await bridge
            .discardDocumentCandidate({ ...session, candidateToken })
            .catch(() => undefined);
        }
        if (!hadSession && !adopted) await bridge.endSession(session).catch(() => undefined);
        finishOperation(generation, errorStatus(error, 'Could not open the recent document.'));
        return false;
      }
    },
    [
      adoptNativeDocumentCandidate,
      beginOperation,
      canDiscard,
      createNativeSession,
      dispatch,
      finishOperation,
    ],
  );

  const removeRecentDocument = useCallback(
    async (recentId: string) => {
      const bridge = nativeDocumentBridge();
      const capturedState = stateRef.current;
      if (!bridge) return false;
      try {
        await bridge.updateRecentDocuments({
          removeRecentId: recentId,
        });
        dispatch({
          type: 'recent-documents',
          documents: capturedState.recentDocuments.filter(
            (document) => document.recentId !== recentId,
          ),
        });
        return true;
      } catch (error) {
        setError(error, 'Could not remove the recent document entry.');
        return false;
      }
    },
    [dispatch, setError],
  );

  const reloadExternalDocument = useCallback(async () => {
    const bridge = nativeDocumentBridge();
    const capturedState = stateRef.current;
    if (!bridge || !capturedState.nativeSessionId) return false;
    if (!canDiscard('Discard local edits and reload the externally changed document?'))
      return false;
    const generation = beginOperation('native-open', 'Reloading the external document…');
    const session = requireNativeSession(capturedState);
    let candidateToken: string | null = null;
    let adopted = false;
    try {
      const observed = requireNativeResponse(
        await bridge.queryBoundDocument({ ...session, prepareCandidate: true }),
        'external document observation',
      );
      if (observed.status !== 'changed' && observed.status !== 'unchanged') {
        throw new Error(
          `The canonical document is ${String(observed.status)} and cannot be reloaded.`,
        );
      }
      const sourceId = requireNativeText(observed.sourceId, 'External document source ID');
      candidateToken = requireNativeText(
        observed.candidateToken,
        'External document candidate token',
      );
      if (candidateToken !== sourceId)
        throw new Error('External document candidate token binding is invalid.');
      const transferred = await readNativeTransfer(bridge, session, sourceId, 'document-candidate');
      const document = parseProjectDocumentBundle(transferred.bytes);
      if (operationGenerationRef.current !== generation)
        throw new Error('External document reload was superseded before adoption.');
      const adoption = await adoptNativeDocumentCandidate(
        session,
        candidateToken,
        transferred.sha256,
        document,
      );
      adopted = true;
      candidateToken = null;
      dispatch({
        type: 'native-opened',
        document,
        displayFilename:
          typeof observed.displayFilename === 'string'
            ? observed.displayFilename
            : (capturedState.canonicalDisplayFilename ?? 'project.ltwproj'),
        fingerprint: transferred.sha256,
        nativeSessionId: adoption.session.sessionId,
        nativeSessionGeneration: adoption.session.generation,
        generation,
      });
      return true;
    } catch (error) {
      if (!adopted && candidateToken) {
        await bridge
          .discardDocumentCandidate({ ...session, candidateToken })
          .catch(() => undefined);
      }
      finishOperation(generation, errorStatus(error, 'Could not reload the external document.'));
      return false;
    }
  }, [beginOperation, adoptNativeDocumentCandidate, canDiscard, dispatch, finishOperation]);

  const keepEditingAfterConflict = useCallback(() => {
    dispatch({ type: 'autosave-state', status: 'paused' });
    dispatch({
      type: 'status',
      status: {
        tone: 'success',
        message:
          'Local editing remains available. Save and autosave stay paused until you reload or use Save As.',
      },
    });
  }, [dispatch]);

  const restoreRecovery = useCallback(async () => {
    const bridge = nativeDocumentBridge();
    const capturedState = stateRef.current;
    const recoverySummary = capturedState.recoveries.find(
      (recovery) => recovery.status === 'available',
    );
    if (!bridge || !recoverySummary) return false;
    if (!canDiscard('Discard current edits and restore the recovery snapshot?')) return false;
    const generation = beginOperation('recovery', 'Restoring the recovery snapshot…');
    try {
      const session = capturedState.nativeSessionId
        ? requireNativeSession(capturedState)
        : await createNativeSession(capturedState);
      const recovery = requireNativeResponse(
        await bridge.queryRecovery({ ...session, recoveryId: recoverySummary.recoveryId }),
        'recovery query',
      );
      if (recovery.status !== 'available')
        throw new Error('No valid recovery snapshot is available.');
      const transferred = await readNativeTransfer(
        bridge,
        session,
        requireNativeText(recovery.sourceId, 'Recovery source ID'),
        'recovery',
      );
      const document = parseProjectDocumentBundle(transferred.bytes);
      const openedContentFingerprint =
        typeof recovery.openedContentFingerprint === 'string'
          ? assertSha256Result(recovery.openedContentFingerprint, 'Recovery source fingerprint')
          : transferred.sha256;
      const rotatedSession = await rotateNativeSession(session);
      await bindNativeDocumentIdentity(rotatedSession, document);
      dispatch({
        type: 'native-opened',
        document,
        displayFilename:
          typeof recovery.displayFilename === 'string'
            ? recovery.displayFilename
            : 'Recovered project.ltwproj',
        fingerprint: openedContentFingerprint,
        nativeSessionId: rotatedSession.sessionId,
        nativeSessionGeneration: rotatedSession.generation,
        generation,
      });
      dispatch({
        type: 'document-edited',
        document: createProjectDocument({
          ...document,
          documentRevision: document.documentRevision + 1,
          parentContentFingerprint: openedContentFingerprint,
        }),
        generation: nextOperationGeneration(),
      });
      dispatch({ type: 'recovery-available', available: true });
      dispatch({
        type: 'status',
        status: { tone: 'success', message: 'Recovery restored as unsaved workspace content.' },
      });
      return true;
    } catch (error) {
      finishOperation(generation, errorStatus(error, 'Could not restore recovery.'));
      return false;
    }
  }, [
    beginOperation,
    bindNativeDocumentIdentity,
    canDiscard,
    createNativeSession,
    dispatch,
    finishOperation,
    nextOperationGeneration,
    rotateNativeSession,
  ]);

  const discardRecovery = useCallback(async () => {
    const bridge = nativeDocumentBridge();
    const capturedState = stateRef.current;
    const recoverySummary = capturedState.recoveries.find(
      (recovery) => recovery.status === 'available',
    );
    if (!bridge || !recoverySummary) return false;
    try {
      await bridge.discardRecovery({ recoveryId: recoverySummary.recoveryId });
      dispatch({
        type: 'recoveries',
        recoveries: capturedState.recoveries.filter(
          (recovery) => recovery.recoveryId !== recoverySummary.recoveryId,
        ),
      });
      dispatch({
        type: 'status',
        status: { tone: 'success', message: 'Recovery snapshot discarded.' },
      });
      return true;
    } catch (error) {
      setError(error, 'Could not discard recovery.');
      return false;
    }
  }, [dispatch, setError]);

  const addEmbeddedAttachmentBytes = useCallback(
    async (
      bytes: Uint8Array,
      filename: string,
      mediaType: string,
      linkedRecord: AttachmentMetadataInput['linkedRecord'],
      description?: string,
    ) => {
      const capturedState = stateRef.current;
      if (!capturedState.document) return false;
      try {
        const content = createAttachmentContent({ bytes });
        const metadata = createAttachmentMetadata(
          {
            storageKind: 'embedded',
            contentId: content.contentId,
            sha256: content.sha256,
            filename,
            mediaType,
            byteSize: content.byteLength,
            ...(description ? { description } : {}),
            linkedRecord,
          },
          resolvedFactories,
        );
        const project = projectWithChanges(
          capturedState.document.project,
          { attachments: [...capturedState.document.project.attachments, metadata] },
          resolvedFactories.clock,
        );
        const contents = attachmentContentById(capturedState.document, content.contentId)
          ? capturedState.document.attachmentContents
          : [...capturedState.document.attachmentContents, content];
        const document = createProjectDocument({
          ...capturedState.document,
          project,
          attachmentContents: contents,
          documentRevision: capturedState.document.documentRevision + 1,
        });
        dispatch({ type: 'document-edited', document, generation: nextOperationGeneration() });
        return true;
      } catch (error) {
        setError(error, 'Could not add the embedded attachment.');
        return false;
      }
    },
    [dispatch, nextOperationGeneration, resolvedFactories, setError],
  );

  const addEmbeddedAttachment = useCallback(
    async (linkedRecord: AttachmentMetadataInput['linkedRecord'], description?: string) => {
      const bridge = nativeDocumentBridge();
      const capturedState = stateRef.current;
      if (!bridge || !capturedState.document || !capturedState.nativeSessionId) return false;
      try {
        const session = requireNativeSession(capturedState);
        const selected = requireNativeResponse(
          await bridge.chooseAttachment(session),
          'attachment selection',
        );
        if (selected.status === 'cancelled') return false;
        const transferred = await readNativeTransfer(
          bridge,
          session,
          requireNativeText(selected.sourceId, 'Attachment source ID'),
          'attachment-import',
        );
        const declaredSha = assertSha256Result(selected.sha256, 'Attachment fingerprint');
        if (declaredSha !== transferred.sha256) {
          throw new Error('The selected attachment changed while it was being read.');
        }
        return addEmbeddedAttachmentBytes(
          transferred.bytes,
          requireNativeText(selected.displayFilename, 'Attachment filename'),
          requireNativeText(selected.mediaType, 'Attachment media type'),
          linkedRecord,
          description,
        );
      } catch (error) {
        setError(error, 'Could not add the embedded attachment.');
        return false;
      }
    },
    [addEmbeddedAttachmentBytes, setError],
  );

  const exportEmbeddedAttachment = useCallback(
    async (attachmentId: string) => {
      const bridge = nativeDocumentBridge();
      const capturedState = stateRef.current;
      if (!bridge || !capturedState.document || !capturedState.nativeSessionId) return false;
      try {
        const attachment = requireById(
          capturedState.document.project.attachments,
          attachmentId,
          'attachment',
        );
        if (attachment.storageKind !== 'embedded') {
          throw new Error('Legacy reference-only attachment metadata has no embedded bytes.');
        }
        const content = attachmentContentById(capturedState.document, attachment.contentId);
        if (!content) throw new Error('Embedded attachment content is missing.');
        const session = requireNativeSession(capturedState);
        const selected = requireNativeResponse(
          await bridge.chooseAttachmentExport({
            ...session,
            suggestedFilename: attachment.filename,
          }),
          'attachment export selection',
        );
        if (selected.status === 'cancelled') return false;
        await writeNativeTransfer(bridge, session, {
          bytes: content.copyBytes(),
          purpose: 'attachment-export',
          destinationId: requireNativeText(selected.destinationId, 'Attachment destination ID'),
        });
        dispatch({
          type: 'status',
          status: { tone: 'success', message: `Exported ${attachment.filename}.` },
        });
        return true;
      } catch (error) {
        setError(error, 'Could not export the embedded attachment.');
        return false;
      }
    },
    [dispatch, setError],
  );

  useEffect(() => {
    const bridge = nativeDocumentBridge();
    if (
      !bridge ||
      state.storageMode !== 'native-document' ||
      !state.nativeSessionId ||
      state.nativeSessionGeneration === null
    )
      return;
    const session = {
      sessionId: state.nativeSessionId,
      generation: state.nativeSessionGeneration,
    };
    let stopped = false;
    let observing = false;
    const observe = async () => {
      if (observing || stopped) return;
      observing = true;
      try {
        const result = requireNativeResponse(
          await bridge.queryBoundDocument(session),
          'external document observation',
        );
        if (stopped) return;
        const external =
          result.status === 'changed' ||
          result.status === 'deleted' ||
          result.status === 'inaccessible'
            ? result.status
            : 'none';
        if (stateRef.current.externalChange !== external) {
          dispatch({ type: 'external-change', status: external });
        }
      } catch {
        if (!stopped) dispatch({ type: 'external-change', status: 'inaccessible' });
      } finally {
        observing = false;
      }
    };
    void observe();
    const interval = window.setInterval(() => void observe(), 2_000);
    return () => {
      stopped = true;
      window.clearInterval(interval);
    };
  }, [dispatch, state.nativeSessionId, state.nativeSessionGeneration, state.storageMode]);

  useEffect(() => {
    const bridge = nativeDocumentBridge();
    if (
      !bridge ||
      !state.nativeSessionId ||
      state.nativeSessionGeneration === null ||
      state.storageMode !== 'native-document'
    )
      return;
    void bridge
      .queryRecentDocuments({})
      .then((value) => {
        if (!Array.isArray(value)) throw new Error('Recent document catalog response is invalid.');
        dispatch({ type: 'recent-documents', documents: parseRecentDocuments(value) });
      })
      .catch(() => undefined);
  }, [dispatch, state.nativeSessionGeneration, state.nativeSessionId, state.storageMode]);

  useEffect(() => {
    const bridge = nativeDocumentBridge();
    if (
      !bridge ||
      state.storageMode !== 'native-document' ||
      !state.nativeSessionId ||
      state.nativeSessionGeneration === null
    )
      return;
    let stopped = false;
    void bridge
      .queryRecoveryCatalog({})
      .then((value) => {
        if (!stopped) {
          if (!Array.isArray(value)) throw new Error('Recovery catalog response is invalid.');
          const recoveries = parseRecoveries(value);
          dispatch({ type: 'recoveries', recoveries });
          dispatch({
            type: 'recovery-available',
            available: recoveries.some((recovery) => recovery.status === 'available'),
          });
        }
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [dispatch, state.nativeSessionId, state.nativeSessionGeneration, state.storageMode]);

  useEffect(() => {
    const bridge = nativeDocumentBridge();
    if (
      !bridge ||
      state.storageMode !== 'native-document' ||
      !state.nativeSessionId ||
      state.nativeSessionGeneration === null ||
      !state.document ||
      !state.dirty
    ) {
      return;
    }
    const session = {
      sessionId: state.nativeSessionId,
      generation: state.nativeSessionGeneration,
    };
    const capturedDocument = state.document;
    const timeout = window.setTimeout(() => {
      void withNativeWriteLock(async () => {
        const bytes = exportProjectDocumentBundle(capturedDocument, resolvedFactories.clock());
        await bindNativeDocumentIdentity(session, capturedDocument);
        await writeNativeTransfer(bridge, session, {
          bytes,
          purpose: 'recovery',
          recoveryMetadata: {
            documentId: capturedDocument.documentId,
            projectId: capturedDocument.project.id,
            openedContentFingerprint: state.savedContentFingerprint,
            documentRevision: capturedDocument.documentRevision,
            projectSchemaVersion: capturedDocument.project.schemaVersion,
            bundleFormatVersion: capturedDocument.bundleFormatVersion,
            applicationVersion: packageMetadata.version,
            createdAt: resolvedFactories.clock(),
          },
        });
        dispatch({ type: 'recovery-available', available: true });
      }).catch((error) => {
        dispatch({
          type: 'status',
          status: errorStatus(error, 'Could not update the rolling recovery snapshot.'),
        });
      });
    }, 2_000);
    return () => window.clearTimeout(timeout);
  }, [
    dispatch,
    bindNativeDocumentIdentity,
    resolvedFactories,
    state.contentRevision,
    state.dirty,
    state.document,
    state.nativeSessionGeneration,
    state.nativeSessionId,
    state.savedContentFingerprint,
    state.storageMode,
    withNativeWriteLock,
  ]);

  const saveProject = useCallback(async () => {
    const capturedState = stateRef.current;
    if (!capturedState.project || isImportLocked(capturedState)) return false;
    if (capturedState.storageMode === 'native-document') {
      return saveNativeDocumentSnapshot(capturedState, 'document-save', null);
    }
    const capturedProject = capturedState.project;
    const capturedRevision = capturedState.contentRevision;
    const generation = beginOperation('save', 'Saving project locally…');
    try {
      const savedDocument =
        capturedState.document && supportsProjectDocuments(resolvedRepository)
          ? capturedState.persisted
            ? await resolvedRepository.saveDocument(capturedState.document)
            : await resolvedRepository.createDocument(capturedState.document)
          : null;
      const saved =
        savedDocument?.project ??
        (capturedState.persisted
          ? await resolvedRepository.save(capturedProject)
          : await resolvedRepository.create(capturedProject));
      const savedAt = resolvedFactories.clock();
      dispatch({
        type: 'save-completed',
        capturedProjectId: capturedProject.id,
        capturedRevision,
        savedProject: saved,
        savedAt,
        saveAs: false,
        generation,
      });
      dispatch({ type: 'summary-upsert', summary: summarizeProject(saved) });
      await refreshAfterWrite('The captured project snapshot was saved.', generation);
      return true;
    } catch (error) {
      if (
        operationGenerationRef.current === generation &&
        stateRef.current.project?.id === capturedProject.id
      ) {
        finishOperation(generation, errorStatus(error, 'Could not save the project.'));
      }
      return false;
    }
  }, [
    beginOperation,
    dispatch,
    finishOperation,
    refreshAfterWrite,
    resolvedFactories,
    resolvedRepository,
    saveNativeDocumentSnapshot,
  ]);

  useEffect(() => {
    if (
      state.storageMode !== 'native-document' ||
      !state.dirty ||
      state.autosaveState !== 'scheduled' ||
      state.externalChange !== 'none' ||
      state.busy
    ) {
      return;
    }
    const timeout = window.setTimeout(() => {
      void saveProject();
    }, 1_200);
    return () => window.clearTimeout(timeout);
  }, [
    saveProject,
    state.autosaveState,
    state.busy,
    state.contentRevision,
    state.dirty,
    state.externalChange,
    state.storageMode,
  ]);

  const saveProjectAs = useCallback(
    async (name: string) => {
      const capturedState = stateRef.current;
      if (!capturedState.project || isImportLocked(capturedState)) return false;
      const capturedProject = capturedState.project;
      const capturedRevision = capturedState.contentRevision;
      const generation = beginOperation('save-as', 'Saving a new project copy…');
      try {
        const savedDocument =
          capturedState.document && supportsProjectDocuments(resolvedRepository)
            ? await resolvedRepository.saveDocumentAs(
                capturedState.document,
                name,
                resolvedFactories,
              )
            : null;
        const copy =
          savedDocument?.project ??
          (await resolvedRepository.saveAs(capturedProject, name, resolvedFactories));
        if (capturedState.storageMode === 'native-document') {
          await endNativeSession(capturedState);
        }
        dispatch({
          type: 'save-completed',
          capturedProjectId: capturedProject.id,
          capturedRevision,
          savedProject: copy,
          ...(savedDocument ? { savedDocument } : {}),
          savedAt: resolvedFactories.clock(),
          saveAs: true,
          generation,
        });
        dispatch({ type: 'summary-upsert', summary: summarizeProject(copy) });
        await refreshAfterWrite(`Created local copy “${copy.name}”.`, generation);
        return true;
      } catch (error) {
        if (
          operationGenerationRef.current === generation &&
          stateRef.current.project?.id === capturedProject.id
        ) {
          finishOperation(generation, errorStatus(error, 'Could not save the project copy.'));
        }
        return false;
      }
    },
    [
      beginOperation,
      dispatch,
      endNativeSession,
      finishOperation,
      refreshAfterWrite,
      resolvedFactories,
      resolvedRepository,
    ],
  );

  const deleteCurrentProject = useCallback(async () => {
    const capturedState = stateRef.current;
    if (!capturedState.project || isImportLocked(capturedState) || isDeleteLocked(capturedState)) {
      return false;
    }
    const capturedProject = capturedState.project;
    const capturedRevision = capturedState.contentRevision;
    const generation = beginOperation('delete', 'Deleting the local project…');
    try {
      const deletesLocalProject =
        capturedState.storageMode === 'indexed-db' && capturedState.persisted;
      if (deletesLocalProject) await resolvedRepository.delete(capturedProject.id);
      if (deletesLocalProject) {
        dispatch({ type: 'summary-remove', id: capturedProject.id });
      }
      if (capturedState.nativeSessionId) await endNativeSession(capturedState);
      dispatch({
        type: 'delete-completed',
        capturedProjectId: capturedProject.id,
        capturedRevision,
        generation,
        deletedPersistedProject: deletesLocalProject,
      });
      await refreshAfterWrite('Project deleted from local storage.', generation);
      return true;
    } catch (error) {
      if (operationGenerationRef.current === generation) {
        finishOperation(generation, errorStatus(error, 'Could not delete the local project.'));
      }
      return false;
    }
  }, [
    beginOperation,
    dispatch,
    endNativeSession,
    finishOperation,
    refreshAfterWrite,
    resolvedRepository,
  ]);

  const deleteLocalProject = useCallback(
    async (id: string) => {
      if (isImportLocked(stateRef.current) || isDeleteLocked(stateRef.current)) return false;
      const summary = stateRef.current.summaries.find((candidate) => candidate.id === id);
      if (summary?.entryState.status !== 'corrupt') {
        setError(
          new Error('Only an explicitly identified corrupt local entry can be deleted here.'),
          'The local entry cannot be deleted through corrupt-entry recovery.',
        );
        return false;
      }
      const generation = beginOperation('delete', 'Deleting the local project entry…');
      try {
        await resolvedRepository.delete(id);
        dispatch({ type: 'summary-remove', id });
        finishOperation(generation, {
          tone: 'success',
          message: 'Local project entry deleted.',
        });
        await refreshAfterWrite('Local project entry deleted.', generation);
        return true;
      } catch (error) {
        if (operationGenerationRef.current === generation) {
          finishOperation(
            generation,
            errorStatus(error, 'Could not delete the local project entry.'),
          );
        }
        return false;
      }
    },
    [beginOperation, dispatch, finishOperation, refreshAfterWrite, resolvedRepository, setError],
  );

  const exportCurrentProject = useCallback(() => {
    const current = stateRef.current;
    if (!current.project || !current.document || isImportLocked(current)) return null;
    try {
      const bundle = exportProjectDocumentBundle(current.document, resolvedFactories.clock());
      dispatch({
        type: 'status',
        status: {
          tone: 'success',
          message: 'Project bundle prepared. Keep exported bundles as portable backups.',
        },
      });
      return bundle;
    } catch (error) {
      setError(error, 'Could not export the project.');
      return null;
    }
  }, [dispatch, resolvedFactories, setError]);

  const importProject = useCallback(
    async (bundle: Uint8Array, collisionStrategy: ImportCollisionStrategy) => {
      if (isImportLocked(stateRef.current)) {
        return { status: 'failed' } as const;
      }
      if (!canDiscard('Discard unsaved changes and import this project bundle?')) {
        return { status: 'failed' } as const;
      }
      const generation = beginOperation('import', 'Validating and importing project bundle…');
      const commitGuard = () =>
        mountedRef.current &&
        operationGenerationRef.current === generation &&
        isCurrentOperation(stateRef.current, 'import', generation);
      try {
        const importOptions = {
          collisionStrategy,
          importedAt: resolvedFactories.clock(),
          factories: resolvedFactories,
          commitGuard,
        };
        const imported = await resolvedRepository.import(bundle, importOptions);
        const importedDocument = supportsProjectDocuments(resolvedRepository)
          ? await resolvedRepository.loadDocument(imported.id)
          : null;
        if (!commitGuard()) {
          return { status: 'failed' } as const;
        }
        if (stateRef.current.nativeSessionId) await endNativeSession(stateRef.current);
        dispatch({
          type: 'opened',
          project: imported,
          ...(importedDocument ? { document: importedDocument } : {}),
          generation,
        });
        dispatch({ type: 'summary-upsert', summary: summarizeProject(imported) });
        await refreshAfterWrite(`Imported local project “${imported.name}”.`, generation);
        return { status: 'imported' } as const;
      } catch (error) {
        if (
          error instanceof ProjectRepositoryError &&
          error.code === 'duplicate-id' &&
          error.duplicateProject
        ) {
          if (!isCurrentOperation(stateRef.current, 'import', generation)) {
            return { status: 'failed' } as const;
          }
          finishOperation(generation, {
            tone: 'success',
            message: 'The bundle is valid but its project ID already exists locally.',
          });
          return { status: 'duplicate', project: error.duplicateProject } as const;
        }
        if (!isCurrentOperation(stateRef.current, 'import', generation)) {
          return { status: 'failed' } as const;
        }
        finishOperation(generation, errorStatus(error, 'Could not import the project bundle.'));
        return { status: 'failed' } as const;
      }
    },
    [
      beginOperation,
      canDiscard,
      dispatch,
      endNativeSession,
      finishOperation,
      refreshAfterWrite,
      resolvedFactories,
      resolvedRepository,
    ],
  );

  const editProject = useCallback(
    (changes: Parameters<typeof projectWithChanges>[1]) => {
      const current = stateRef.current;
      if (isImportLocked(current)) return false;
      if (!current.project) {
        dispatch({
          type: 'status',
          status: { tone: 'error', message: 'Create or open a project first.' },
        });
        return false;
      }
      try {
        const generation = nextOperationGeneration();
        dispatch({
          type: 'edited',
          project: projectWithChanges(current.project, changes, resolvedFactories.clock),
          generation,
        });
        return true;
      } catch (error) {
        setError(error, 'Project edit was rejected.');
        return false;
      }
    },
    [dispatch, nextOperationGeneration, resolvedFactories, setError],
  );

  const setTerrainSource = useCallback(
    (dataset: TerrainDataset) => {
      if (isImportLocked(stateRef.current)) return false;
      const project = stateRef.current.project;
      if (!project) {
        setError(new Error('Create or open a project first.'), 'Terrain import was rejected.');
        return false;
      }
      const candidateReference = spatialReferenceFromTerrain(dataset);
      const hasSpatialRecords =
        project.parcels.length > 0 ||
        project.observations.some((observation) => Boolean(observation.coordinates)) ||
        project.operationalFeatures.length > 0;
      if (
        hasSpatialRecords &&
        !spatialReferencesCompatible(project.spatialReference, candidateReference)
      ) {
        setError(
          new Error(
            'The imported terrain is spatially incompatible with existing parcel, observation, or operational-feature coordinates. Relocate or remove those records before changing the project reference.',
          ),
          'Terrain replacement was rejected.',
        );
        return false;
      }
      return editProject({
        terrainLayers: [dataset],
        activeTerrainLayerId: dataset.id,
        spatialReference: hasSpatialRecords ? project.spatialReference : candidateReference,
        terrainAcquisitions: project.terrainAcquisitions.filter(
          (record) => record.terrainLayerId === dataset.id,
        ),
        terrainVerifications: project.terrainVerifications.filter(
          (record) => record.terrainLayerId === dataset.id,
        ),
      });
    },
    [editProject, setError],
  );
  const setUsgsTerrainSource = useCallback(
    (
      dataset: TerrainDataset,
      acquisitionInput: TerrainAcquisitionInput,
      replacementIntent: UsgsTerrainReplacementIntent,
    ) => {
      if (isImportLocked(stateRef.current)) return false;
      const currentState = stateRef.current;
      const project = currentState.project;
      if (!project) return false;
      const candidateId =
        acquisitionInput.request.kind === 'bounded-3dep-extract'
          ? acquisitionInput.request.planId
          : acquisitionInput.request.productId;
      if (
        replacementIntent.projectId !== project.id ||
        replacementIntent.projectRevision !== currentState.contentRevision ||
        replacementIntent.candidateId !== candidateId
      ) {
        setError(
          new Error(
            'The terrain replacement acknowledgement is stale or belongs to another project or acquisition.',
          ),
          'USGS terrain acquisition was rejected.',
        );
        return false;
      }
      if (project.terrainLayers.length > 0 && !replacementIntent.acknowledged) {
        setError(
          new Error(
            'Existing terrain and linked USGS history may be replaced only after explicit acknowledgement.',
          ),
          'USGS terrain acquisition was rejected.',
        );
        return false;
      }
      const candidateReference = spatialReferenceFromTerrain(dataset);
      const hasSpatialRecords =
        project.parcels.length > 0 ||
        project.observations.some((observation) => Boolean(observation.coordinates)) ||
        project.operationalFeatures.length > 0;
      if (
        hasSpatialRecords &&
        !spatialReferencesCompatible(project.spatialReference, candidateReference)
      ) {
        setError(
          new Error(
            'USGS terrain is incompatible with existing project coordinates. Existing parcels and observations are never reprojected implicitly.',
          ),
          'USGS terrain acquisition was rejected.',
        );
        return false;
      }
      try {
        const acquisition = createTerrainAcquisition(
          { ...acquisitionInput, terrainLayerId: dataset.id },
          resolvedFactories,
        );
        return editProject({
          terrainLayers: [dataset],
          activeTerrainLayerId: dataset.id,
          spatialReference: hasSpatialRecords ? project.spatialReference : candidateReference,
          terrainAcquisitions: [acquisition],
          terrainVerifications: [],
        });
      } catch (error) {
        setError(error, 'USGS terrain acquisition was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );
  const addTerrainVerification = useCallback(
    (verificationInput: TerrainVerificationInput) => {
      if (isImportLocked(stateRef.current)) return false;
      const project = stateRef.current.project;
      if (!project) return false;
      try {
        const verification = createTerrainVerification(verificationInput, resolvedFactories);
        return editProject({
          terrainVerifications: [...project.terrainVerifications, verification],
        });
      } catch (error) {
        setError(error, 'USGS verification was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );
  const addDerivedTerrain = useCallback(
    (dataset: TerrainDataset) => {
      if (isImportLocked(stateRef.current)) return;
      const project = stateRef.current.project;
      if (!project) return;
      if (
        !spatialReferencesCompatible(project.spatialReference, spatialReferenceFromTerrain(dataset))
      ) {
        setError(
          new Error('Derived terrain must retain its source project spatial reference.'),
          'Derived terrain was rejected.',
        );
        return;
      }
      const terrainLayers = [
        ...project.terrainLayers.filter((layer) => layer.id !== dataset.id),
        dataset,
      ];
      editProject({ terrainLayers, activeTerrainLayerId: dataset.id });
    },
    [editProject, setError],
  );
  const commitDerivedTerrainPreview = useCallback(
    (dataset: TerrainDataset) => {
      if (isImportLocked(stateRef.current)) return false;
      const current = stateRef.current;
      const project = current.project;
      if (!project) return false;
      if (dataset.provenance.classification !== 'Derived') {
        setError(
          new Error('Interpolation preview commit requires a Derived terrain result.'),
          'Preview commit was rejected.',
        );
        return false;
      }
      const provenance = dataset.provenance;
      if (provenance.sourceLayerIds.length !== 1) {
        setError(
          new Error('Supported interpolation previews require exactly one source terrain.'),
          'Preview commit was rejected.',
        );
        return false;
      }
      const source = project.terrainLayers.find(
        (layer) => layer.id === provenance.sourceLayerIds[0],
      );
      if (
        !source ||
        source.provenance.classification !== 'Imported' ||
        provenance.sourceFingerprint !== source.source.fingerprint ||
        provenance.resultContentFingerprint === undefined
      ) {
        setError(
          new Error(
            'Interpolation preview provenance no longer matches its immutable project source.',
          ),
          'Preview commit was rejected.',
        );
        return false;
      }
      if (
        !spatialReferencesCompatible(project.spatialReference, spatialReferenceFromTerrain(dataset))
      ) {
        setError(
          new Error('Derived preview terrain must retain the project spatial reference.'),
          'Preview commit was rejected.',
        );
        return false;
      }
      try {
        const terrainLayers = [
          ...project.terrainLayers.filter((layer) => layer.id !== dataset.id),
          dataset,
        ];
        const generation = nextOperationGeneration();
        dispatch({
          type: 'edited',
          project: projectWithTrustedTerrainLayers(
            project,
            terrainLayers,
            dataset.id,
            resolvedFactories.clock,
          ),
          generation,
        });
        return true;
      } catch (error) {
        setError(error, 'Preview commit was rejected.');
        return false;
      }
    },
    [dispatch, nextOperationGeneration, resolvedFactories.clock, setError],
  );
  const setActiveTerrainLayer = useCallback(
    (id: string) => editProject({ activeTerrainLayerId: id }),
    [editProject],
  );
  const removeDerivedTerrain = useCallback(
    (id: string) => {
      if (isImportLocked(stateRef.current)) return false;
      const project = stateRef.current.project;
      if (!project) return false;
      const layer = project.terrainLayers.find((candidate) => candidate.id === id);
      if (!layer || layer.provenance.classification !== 'Derived') {
        setError(
          new Error(
            'Only Derived terrain layers can be removed. Imported source terrain is retained.',
          ),
          'Terrain layer removal was rejected.',
        );
        return false;
      }
      const dependents = project.terrainLayers.filter(
        (candidate) =>
          candidate.id !== id &&
          candidate.provenance.classification === 'Derived' &&
          candidate.provenance.sourceLayerIds.includes(id),
      );
      if (dependents.length > 0) {
        setError(
          new Error(
            `Derived terrain ${id} is still required by ${dependents.map((dependent) => dependent.id).join(', ')}. Remove dependent layers first.`,
          ),
          'Terrain layer removal was rejected.',
        );
        return false;
      }
      const terrainLayers = project.terrainLayers.filter((candidate) => candidate.id !== id);
      const preferredSourceId = layer.provenance.sourceLayerIds.find((sourceId) =>
        terrainLayers.some((candidate) => candidate.id === sourceId),
      );
      const safeFallback =
        (preferredSourceId
          ? terrainLayers.find((candidate) => candidate.id === preferredSourceId)
          : undefined) ??
        terrainLayers.find((candidate) => candidate.provenance.classification === 'Imported') ??
        terrainLayers[0] ??
        null;
      return editProject({
        terrainLayers,
        activeTerrainLayerId:
          project.activeTerrainLayerId === id
            ? (safeFallback?.id ?? null)
            : project.activeTerrainLayerId,
      });
    },
    [editProject, setError],
  );
  const selectParcel = useCallback(
    (id: string | null) =>
      editProject({ settings: { ...stateRef.current.project?.settings, selectedParcelId: id } }),
    [editProject],
  );
  const updateViewerSettings = useCallback(
    (changes: Partial<Omit<ProjectSettings, 'selectedParcelId'>>) => {
      const project = stateRef.current.project;
      if (!project) return false;
      return editProject({ settings: { ...project.settings, ...changes } });
    },
    [editProject],
  );

  const addParcel = useCallback(
    (input: ParcelInput) => {
      const current = stateRef.current;
      if (isImportLocked(current) || !current.project) return false;
      return editProject({
        parcels: [...current.project.parcels, createParcel(input, resolvedFactories)],
      });
    },
    [editProject, resolvedFactories],
  );
  const updateParcel = useCallback(
    (id: string, input: ParcelInput) => {
      const current = stateRef.current;
      if (isImportLocked(current) || !current.project) return false;
      const existing = requireById(current.project.parcels, id, 'parcel');
      const updated = createParcel({
        ...input,
        id,
        createdAt: existing.createdAt,
        updatedAt: resolvedFactories.clock(),
      });
      return editProject({
        parcels: current.project.parcels.map((parcel) => (parcel.id === id ? updated : parcel)),
      });
    },
    [editProject, resolvedFactories],
  );
  const deleteParcel = useCallback(
    (id: string) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      const linked = [
        ...state.project.notes,
        ...state.project.observations,
        ...state.project.workItems,
      ].some((record) => record.parcelId === id);
      const linkedAttachment = state.project.attachments.some(
        (attachment) =>
          attachment.linkedRecord.type === 'parcel' && attachment.linkedRecord.id === id,
      );
      if (linked || linkedAttachment) {
        setError(
          new Error(
            'Relink or delete records and attachment metadata linked to this parcel before deleting it.',
          ),
          'Parcel deletion was rejected.',
        );
        return;
      }
      editProject({
        parcels: state.project.parcels.filter((parcel) => parcel.id !== id),
        settings: {
          ...state.project.settings,
          selectedParcelId:
            state.project.settings.selectedParcelId === id
              ? null
              : state.project.settings.selectedParcelId,
        },
      });
    },
    [editProject, setError, state.project],
  );

  const addOperationalLayer = useCallback(
    (name: string, description = '') => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return null;
      try {
        const timestamp = resolvedFactories.clock();
        const id = `operational-layer-${resolvedFactories.id()}`;
        const projectCrs =
          project.spatialReference.status === 'known'
            ? projectOperationalCrs(project.spatialReference)
            : null;
        const layer = createOperationalFeatureLayer({
          id,
          name,
          description,
          order: project.operationalFeatureLayers.length,
          visible: true,
          source: { format: 'user', filename: null, fingerprint: null },
          sourceCrs: null,
          projectCrs,
          transform: null,
          provenance: 'Observed',
          warnings: [],
          limitations: [DEFAULT_OPERATIONAL_LIMITATION],
          featureIds: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        return editProject({
          operationalFeatureLayers: [...project.operationalFeatureLayers, layer],
          settings: {
            ...project.settings,
            selectedOperationalLayerId: id,
            selectedOperationalFeatureId: null,
          },
        })
          ? id
          : null;
      } catch (error) {
        setError(error, 'Operational layer creation was rejected.');
        return null;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const updateOperationalLayer = useCallback(
    (
      id: string,
      changes: Partial<Pick<OperationalFeatureLayer, 'name' | 'description' | 'visible' | 'style'>>,
    ) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return false;
      try {
        const existing = requireById(project.operationalFeatureLayers, id, 'operational layer');
        const updated = createOperationalFeatureLayer({
          ...existing,
          ...changes,
          id,
          featureIds: existing.featureIds,
          createdAt: existing.createdAt,
          updatedAt: resolvedFactories.clock(),
        });
        return editProject({
          operationalFeatureLayers: replaceById(project.operationalFeatureLayers, updated),
        });
      } catch (error) {
        setError(error, 'Operational layer update was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const reorderOperationalLayers = useCallback(
    (orderedLayerIds: readonly string[]) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return false;
      try {
        const expectedIds = new Set(project.operationalFeatureLayers.map((layer) => layer.id));
        if (
          orderedLayerIds.length !== expectedIds.size ||
          new Set(orderedLayerIds).size !== expectedIds.size ||
          orderedLayerIds.some((id) => !expectedIds.has(id))
        ) {
          throw new Error('Operational layer reorder must include every layer exactly once.');
        }
        return editProject({
          operationalFeatureLayers: orderOperationalLayers(
            orderedLayerIds.map((id) =>
              requireById(project.operationalFeatureLayers, id, 'operational layer'),
            ),
            resolvedFactories.clock(),
          ),
        });
      } catch (error) {
        setError(error, 'Operational layer reorder was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const duplicateOperationalLayer = useCallback(
    (id: string) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return null;
      try {
        const sourceLayer = requireById(project.operationalFeatureLayers, id, 'operational layer');
        const timestamp = resolvedFactories.clock();
        const layerId = `operational-layer-${resolvedFactories.id()}`;
        const sourceFeatures = sourceLayer.featureIds.map((featureId) =>
          requireById(project.operationalFeatures, featureId, 'operational feature'),
        );
        const duplicatedFeatures = sourceFeatures.map((feature) =>
          duplicateOperationalFeature({
            feature,
            id: `operational-feature-${resolvedFactories.id()}`,
            layerId,
            copiedAt: timestamp,
          }),
        );
        const layer = createOperationalFeatureLayer({
          ...sourceLayer,
          id: layerId,
          name: `${sourceLayer.name} copy`,
          order: project.operationalFeatureLayers.length,
          provenance: sourceLayer.provenance,
          featureIds: duplicatedFeatures.map((feature) => feature.id),
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        return editProject({
          operationalFeatureLayers: [...project.operationalFeatureLayers, layer],
          operationalFeatures: [...project.operationalFeatures, ...duplicatedFeatures],
          settings: {
            ...project.settings,
            selectedOperationalLayerId: layerId,
            selectedOperationalFeatureId: duplicatedFeatures[0]?.id ?? null,
          },
        })
          ? layerId
          : null;
      } catch (error) {
        setError(error, 'Operational layer duplication was rejected.');
        return null;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const deleteOperationalLayer = useCallback(
    (id: string) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return false;
      try {
        const layer = requireById(project.operationalFeatureLayers, id, 'operational layer');
        assertOperationalFeaturesUnlinked(project, new Set(layer.featureIds));
        const timestamp = resolvedFactories.clock();
        const remainingLayers = orderOperationalLayers(
          project.operationalFeatureLayers.filter((candidate) => candidate.id !== id),
          timestamp,
        );
        return editProject({
          operationalFeatureLayers: remainingLayers,
          operationalFeatures: project.operationalFeatures.filter(
            (feature) => feature.layerId !== id,
          ),
          settings: {
            ...project.settings,
            selectedOperationalLayerId:
              project.settings.selectedOperationalLayerId === id
                ? null
                : project.settings.selectedOperationalLayerId,
            selectedOperationalFeatureId: layer.featureIds.includes(
              project.settings.selectedOperationalFeatureId ?? '',
            )
              ? null
              : project.settings.selectedOperationalFeatureId,
          },
        });
      } catch (error) {
        setError(error, 'Operational layer deletion was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const selectOperationalFeature = useCallback(
    (layerId: string | null, featureId: string | null) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return false;
      return editProject({
        settings: {
          ...project.settings,
          selectedOperationalLayerId: layerId,
          selectedOperationalFeatureId: featureId,
        },
      });
    },
    [editProject],
  );

  const addOperationalFeature = useCallback(
    (input: OperationalFeatureInput) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return false;
      try {
        const layer = requireById(
          project.operationalFeatureLayers,
          input.layerId,
          'operational layer',
        );
        const feature = createOperationalFeature(input, resolvedFactories);
        const updatedLayer = createOperationalFeatureLayer({
          ...layer,
          projectCrs: layer.projectCrs ?? projectOperationalCrs(project.spatialReference),
          featureIds: [...layer.featureIds, feature.id],
          updatedAt: resolvedFactories.clock(),
        });
        return editProject({
          operationalFeatureLayers: replaceById(project.operationalFeatureLayers, updatedLayer),
          operationalFeatures: [...project.operationalFeatures, feature],
          settings: {
            ...project.settings,
            selectedOperationalLayerId: layer.id,
            selectedOperationalFeatureId: feature.id,
          },
        });
      } catch (error) {
        setError(error, 'Operational feature creation was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const updateOperationalFeature = useCallback(
    (id: string, input: OperationalFeatureInput) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return false;
      try {
        const existing = requireById(project.operationalFeatures, id, 'operational feature');
        const targetLayer = requireById(
          project.operationalFeatureLayers,
          input.layerId,
          'operational layer',
        );
        const updated = createOperationalFeature({
          ...input,
          id,
          createdAt: existing.createdAt,
          updatedAt: resolvedFactories.clock(),
        });
        let layers = project.operationalFeatureLayers;
        if (existing.layerId !== targetLayer.id) {
          layers = layers.map((layer) =>
            createOperationalFeatureLayer({
              ...layer,
              projectCrs:
                layer.id === targetLayer.id
                  ? (layer.projectCrs ?? projectOperationalCrs(project.spatialReference))
                  : layer.projectCrs,
              featureIds:
                layer.id === existing.layerId
                  ? layer.featureIds.filter((featureId) => featureId !== id)
                  : layer.id === targetLayer.id
                    ? [...layer.featureIds, id]
                    : layer.featureIds,
              updatedAt:
                layer.id === existing.layerId || layer.id === targetLayer.id
                  ? resolvedFactories.clock()
                  : layer.updatedAt,
            }),
          );
        }
        return editProject({
          operationalFeatureLayers: layers,
          operationalFeatures: replaceById(project.operationalFeatures, updated),
          settings: {
            ...project.settings,
            selectedOperationalLayerId: updated.layerId,
            selectedOperationalFeatureId: updated.id,
          },
        });
      } catch (error) {
        setError(error, 'Operational feature update was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const duplicateOperationalFeatures = useCallback(
    (featureIds: readonly string[], targetLayerId?: string) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return Object.freeze([]);
      try {
        if (featureIds.length === 0 || new Set(featureIds).size !== featureIds.length) {
          throw new Error('Operational feature duplication requires unique selected features.');
        }
        const sources = featureIds.map((featureId) =>
          requireById(project.operationalFeatures, featureId, 'operational feature'),
        );
        const layerId = targetLayerId ?? sources[0].layerId;
        const layer = requireById(project.operationalFeatureLayers, layerId, 'operational layer');
        const timestamp = resolvedFactories.clock();
        const duplicates = sources.map((feature) =>
          duplicateOperationalFeature({
            feature,
            id: `operational-feature-${resolvedFactories.id()}`,
            layerId,
            copiedAt: timestamp,
          }),
        );
        const updatedLayer = createOperationalFeatureLayer({
          ...layer,
          projectCrs: layer.projectCrs ?? projectOperationalCrs(project.spatialReference),
          featureIds: [...layer.featureIds, ...duplicates.map((feature) => feature.id)],
          updatedAt: timestamp,
        });
        if (
          !editProject({
            operationalFeatureLayers: replaceById(project.operationalFeatureLayers, updatedLayer),
            operationalFeatures: [...project.operationalFeatures, ...duplicates],
            settings: {
              ...project.settings,
              selectedOperationalLayerId: layerId,
              selectedOperationalFeatureId: duplicates[0]?.id ?? null,
            },
          })
        ) {
          return Object.freeze([]);
        }
        return Object.freeze(duplicates.map((feature) => feature.id));
      } catch (error) {
        setError(error, 'Operational feature duplication was rejected.');
        return Object.freeze([]);
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const deleteOperationalFeature = useCallback(
    (id: string) => {
      const project = stateRef.current.project;
      if (!project || isImportLocked(stateRef.current)) return false;
      try {
        const feature = requireById(project.operationalFeatures, id, 'operational feature');
        assertOperationalFeaturesUnlinked(project, new Set([id]));
        const layer = requireById(
          project.operationalFeatureLayers,
          feature.layerId,
          'operational layer',
        );
        const updatedLayer = createOperationalFeatureLayer({
          ...layer,
          featureIds: layer.featureIds.filter((featureId) => featureId !== id),
          updatedAt: resolvedFactories.clock(),
        });
        return editProject({
          operationalFeatureLayers: replaceById(project.operationalFeatureLayers, updatedLayer),
          operationalFeatures: project.operationalFeatures.filter(
            (candidate) => candidate.id !== id,
          ),
          settings: {
            ...project.settings,
            selectedOperationalFeatureId:
              project.settings.selectedOperationalFeatureId === id
                ? null
                : project.settings.selectedOperationalFeatureId,
          },
        });
      } catch (error) {
        setError(error, 'Operational feature deletion was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const commitOperationalGeoJsonImport = useCallback(
    async (
      review: OperationalGeoJsonImportReview,
      collisionStrategy: OperationalImportCollisionStrategy,
      layerName?: string,
    ) => {
      try {
        const { prepareOperationalGeoJsonProjectCommit } =
          await import('../domain/operationalGeoJson');
        const current = stateRef.current;
        const project = current.project;
        if (!project || isImportLocked(current)) return false;
        const prepared = prepareOperationalGeoJsonProjectCommit(
          project,
          current.projectSessionGeneration,
          current.contentRevision,
          {
            review,
            collisionStrategy,
            importedAt: resolvedFactories.clock(),
            layerName,
            factories: resolvedFactories,
          },
        );
        assertOperationalFeaturesUnlinked(project, prepared.removedFeatureIds);
        return editProject({
          operationalFeatureLayers: prepared.layers,
          operationalFeatures: prepared.features,
          settings: {
            ...project.settings,
            selectedOperationalLayerId: prepared.selectedLayerId,
            selectedOperationalFeatureId: prepared.selectedFeatureId,
          },
        });
      } catch (error) {
        setError(error, 'Operational GeoJSON import commit was rejected.');
        return false;
      }
    },
    [editProject, resolvedFactories, setError],
  );

  const addNote = useCallback(
    (input: NoteInput) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      editProject({ notes: [...state.project.notes, createNote(input, resolvedFactories)] });
    },
    [editProject, resolvedFactories, state.project],
  );
  const updateNote = useCallback(
    (id: string, input: NoteInput) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      const existing = requireById(state.project.notes, id, 'note');
      const updated = createNote({
        ...input,
        id,
        createdAt: existing.createdAt,
        updatedAt: resolvedFactories.clock(),
      });
      editProject({ notes: replaceById(state.project.notes, updated) });
    },
    [editProject, resolvedFactories, state.project],
  );
  const deleteNote = useCallback(
    (id: string) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      if (hasLinkedAttachment(state.project.attachments, 'note', id)) {
        setError(
          new Error('Relink or delete attachment metadata linked to this note before deleting it.'),
          'Note deletion was rejected.',
        );
        return;
      }
      editProject({ notes: state.project.notes.filter((record) => record.id !== id) });
    },
    [editProject, setError, state.project],
  );

  const addObservation = useCallback(
    (input: ObservationInput) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      editProject({
        observations: [...state.project.observations, createObservation(input, resolvedFactories)],
      });
    },
    [editProject, resolvedFactories, state.project],
  );
  const updateObservation = useCallback(
    (id: string, input: ObservationInput) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      const existing = requireById(state.project.observations, id, 'observation');
      const updated = createObservation({
        ...input,
        id,
        createdAt: existing.createdAt,
        updatedAt: resolvedFactories.clock(),
      });
      editProject({ observations: replaceById(state.project.observations, updated) });
    },
    [editProject, resolvedFactories, state.project],
  );
  const deleteObservation = useCallback(
    (id: string) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      if (hasLinkedAttachment(state.project.attachments, 'observation', id)) {
        setError(
          new Error(
            'Relink or delete attachment metadata linked to this observation before deleting it.',
          ),
          'Observation deletion was rejected.',
        );
        return;
      }
      editProject({
        observations: state.project.observations.filter((record) => record.id !== id),
      });
    },
    [editProject, setError, state.project],
  );

  const addWorkItem = useCallback(
    (input: WorkItemInput) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      editProject({
        workItems: [...state.project.workItems, createWorkItem(input, resolvedFactories)],
      });
    },
    [editProject, resolvedFactories, state.project],
  );
  const updateWorkItem = useCallback(
    (id: string, input: WorkItemInput) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      const existing = requireById(state.project.workItems, id, 'work item');
      const updated = createWorkItem({
        ...input,
        id,
        createdAt: existing.createdAt,
        updatedAt: resolvedFactories.clock(),
      });
      editProject({ workItems: replaceById(state.project.workItems, updated) });
    },
    [editProject, resolvedFactories, state.project],
  );
  const deleteWorkItem = useCallback(
    (id: string) => {
      if (isImportLocked(stateRef.current)) return;
      if (!state.project) return;
      if (hasLinkedAttachment(state.project.attachments, 'work-item', id)) {
        setError(
          new Error(
            'Relink or delete attachment metadata linked to this work item before deleting it.',
          ),
          'Work-item deletion was rejected.',
        );
        return;
      }
      editProject({
        workItems: state.project.workItems.filter((record) => record.id !== id),
      });
    },
    [editProject, setError, state.project],
  );

  const addAttachment = useCallback(
    (input: AttachmentMetadataInput) => {
      if (isImportLocked(stateRef.current)) return;
      const project = stateRef.current.project;
      if (!project) return;
      editProject({
        attachments: [...project.attachments, createAttachmentMetadata(input, resolvedFactories)],
      });
    },
    [editProject, resolvedFactories],
  );
  const updateAttachment = useCallback(
    (id: string, input: AttachmentMetadataInput) => {
      if (isImportLocked(stateRef.current)) return;
      const project = stateRef.current.project;
      if (!project) return;
      const existing = requireById(project.attachments, id, 'attachment');
      const updated = createAttachmentMetadata(
        existing.storageKind === 'embedded'
          ? {
              ...input,
              id,
              storageKind: 'embedded',
              contentId: existing.contentId,
              sha256: existing.sha256,
              byteSize: existing.byteSize,
              referenceLocation: undefined,
              createdAt: existing.createdAt,
              updatedAt: resolvedFactories.clock(),
            }
          : {
              ...input,
              id,
              storageKind: 'reference-only',
              createdAt: existing.createdAt,
              updatedAt: resolvedFactories.clock(),
            },
      );
      editProject({ attachments: replaceById(project.attachments, updated) });
    },
    [editProject, resolvedFactories],
  );
  const deleteAttachment = useCallback(
    (id: string) => {
      if (isImportLocked(stateRef.current)) return;
      const project = stateRef.current.project;
      if (!project) return;
      editProject({
        attachments: project.attachments.filter((attachment) => attachment.id !== id),
      });
    },
    [editProject],
  );

  const actions = useMemo<ProjectWorkspaceActions>(
    () => ({
      refreshProjects,
      newProject,
      openProject,
      saveProject,
      saveProjectAs,
      openNativeDocument,
      saveAsNativeDocument,
      openRecentDocument,
      removeRecentDocument,
      reloadExternalDocument,
      keepEditingAfterConflict,
      restoreRecovery,
      discardRecovery,
      addEmbeddedAttachment,
      addEmbeddedAttachmentBytes,
      exportEmbeddedAttachment,
      deleteCurrentProject,
      deleteLocalProject,
      exportCurrentProject,
      importProject,
      setTerrainSource,
      setUsgsTerrainSource,
      addTerrainVerification,
      addDerivedTerrain,
      commitDerivedTerrainPreview,
      removeDerivedTerrain,
      setActiveTerrainLayer,
      selectParcel,
      updateViewerSettings,
      addParcel,
      updateParcel,
      deleteParcel,
      addOperationalLayer,
      updateOperationalLayer,
      reorderOperationalLayers,
      duplicateOperationalLayer,
      deleteOperationalLayer,
      selectOperationalFeature,
      addOperationalFeature,
      updateOperationalFeature,
      duplicateOperationalFeatures,
      deleteOperationalFeature,
      commitOperationalGeoJsonImport,
      addNote,
      updateNote,
      deleteNote,
      addObservation,
      updateObservation,
      deleteObservation,
      addWorkItem,
      updateWorkItem,
      deleteWorkItem,
      addAttachment,
      updateAttachment,
      deleteAttachment,
      clearStatus: () => {
        if (!stateRef.current.busy) dispatch({ type: 'status', status: null });
      },
      reportError: setError,
    }),
    [
      addDerivedTerrain,
      addEmbeddedAttachment,
      addEmbeddedAttachmentBytes,
      addOperationalFeature,
      addOperationalLayer,
      commitDerivedTerrainPreview,
      commitOperationalGeoJsonImport,
      addAttachment,
      addNote,
      addObservation,
      addParcel,
      addWorkItem,
      deleteCurrentProject,
      deleteAttachment,
      deleteLocalProject,
      deleteNote,
      deleteObservation,
      deleteOperationalFeature,
      deleteOperationalLayer,
      deleteParcel,
      deleteWorkItem,
      discardRecovery,
      dispatch,
      duplicateOperationalFeatures,
      duplicateOperationalLayer,
      exportCurrentProject,
      exportEmbeddedAttachment,
      importProject,
      keepEditingAfterConflict,
      newProject,
      openProject,
      openNativeDocument,
      openRecentDocument,
      refreshProjects,
      reorderOperationalLayers,
      removeDerivedTerrain,
      removeRecentDocument,
      reloadExternalDocument,
      restoreRecovery,
      saveProject,
      saveProjectAs,
      saveAsNativeDocument,
      selectOperationalFeature,
      selectParcel,
      setError,
      setActiveTerrainLayer,
      setTerrainSource,
      setUsgsTerrainSource,
      addTerrainVerification,
      updateNote,
      updateAttachment,
      updateObservation,
      updateOperationalFeature,
      updateOperationalLayer,
      updateParcel,
      updateViewerSettings,
      updateWorkItem,
    ],
  );

  return (
    <ProjectStateContext.Provider value={state}>
      <ProjectActionsContext.Provider value={actions}>{children}</ProjectActionsContext.Provider>
    </ProjectStateContext.Provider>
  );
}

export function useProjectState(): ProjectWorkspaceState {
  const state = useContext(ProjectStateContext);
  if (!state) throw new Error('useProjectState must be used inside ProjectProvider.');
  return state;
}

export function useProjectActions(): ProjectWorkspaceActions {
  const actions = useContext(ProjectActionsContext);
  if (!actions) throw new Error('useProjectActions must be used inside ProjectProvider.');
  return actions;
}

function reducer(state: ProjectWorkspaceState, action: Action): ProjectWorkspaceState {
  switch (action.type) {
    case 'summaries':
      if (action.generation < state.operationGeneration) return state;
      return Object.freeze({ ...state, summaries: Object.freeze([...action.summaries]) });
    case 'summary-upsert':
      return Object.freeze({
        ...state,
        summaries: sortSummaries([
          ...state.summaries.filter((summary) => summary.id !== action.summary.id),
          action.summary,
        ]),
      });
    case 'summary-remove':
      return Object.freeze({
        ...state,
        summaries: Object.freeze(state.summaries.filter((summary) => summary.id !== action.id)),
      });
    case 'new':
      return Object.freeze({
        ...state,
        project: action.project,
        document: createProjectDocument({
          documentId: action.project.id,
          project: action.project,
          documentRevision: 1,
        }),
        storageMode: 'indexed-db',
        canonicalDisplayFilename: null,
        savedContentFingerprint: null,
        externalChange: 'none',
        autosaveState: 'unavailable',
        recoveryAvailable: state.recoveries.some((recovery) => recovery.status === 'available'),
        nativeSessionId: null,
        nativeSessionGeneration: null,
        dirty: true,
        persisted: false,
        lastSavedAt: null,
        contentRevision: 1,
        projectSessionGeneration: state.projectSessionGeneration + 1,
        lastPersistedRevision: null,
        operationGeneration: action.generation,
        operationType: null,
        busy: false,
        status: {
          tone: 'success' as const,
          message: 'New project created. Save it to keep it locally.',
        },
      });
    case 'opened':
      if (action.generation < state.operationGeneration) return state;
      return Object.freeze({
        ...state,
        project: action.project,
        document:
          action.document ??
          createProjectDocument({ documentId: action.project.id, project: action.project }),
        storageMode: 'indexed-db',
        canonicalDisplayFilename: null,
        savedContentFingerprint: null,
        externalChange: 'none',
        autosaveState: 'unavailable',
        recoveryAvailable: state.recoveries.some((recovery) => recovery.status === 'available'),
        nativeSessionId: null,
        nativeSessionGeneration: null,
        dirty: false,
        persisted: true,
        lastSavedAt: action.project.updatedAt,
        contentRevision: 0,
        projectSessionGeneration: state.projectSessionGeneration + 1,
        lastPersistedRevision: 0,
        operationGeneration: action.generation,
        operationType: null,
        busy: false,
        status: { tone: 'success' as const, message: `Opened ${action.project.name}.` },
      });
    case 'native-opened':
      if (action.generation < state.operationGeneration) return state;
      return Object.freeze({
        ...state,
        project: action.document.project,
        document: action.document,
        storageMode: 'native-document',
        canonicalDisplayFilename: action.displayFilename,
        savedContentFingerprint: action.fingerprint,
        externalChange: 'none',
        autosaveState: 'idle',
        recoveryAvailable: state.recoveries.some((recovery) => recovery.status === 'available'),
        nativeSessionId: action.nativeSessionId,
        nativeSessionGeneration: action.nativeSessionGeneration,
        dirty: false,
        persisted: true,
        lastSavedAt: action.document.project.updatedAt,
        contentRevision: action.document.documentRevision,
        projectSessionGeneration: state.projectSessionGeneration + 1,
        lastPersistedRevision: action.document.documentRevision,
        operationGeneration: action.generation,
        operationType: null,
        busy: false,
        status: {
          tone: 'success' as const,
          message: `Opened native document ${action.displayFilename}.`,
        },
      });
    case 'edited':
      return Object.freeze({
        ...state,
        project: action.project,
        document: state.document
          ? projectDocumentWithProject(
              state.document,
              action.project,
              state.document.documentRevision + 1,
            )
          : createProjectDocument({
              documentId: action.project.id,
              project: action.project,
              documentRevision: state.contentRevision + 1,
            }),
        dirty: true,
        contentRevision: state.contentRevision + 1,
        autosaveState:
          state.storageMode === 'native-document' && state.externalChange === 'none'
            ? 'scheduled'
            : state.autosaveState,
        operationGeneration: action.generation,
        operationType: null,
        busy: false,
        status: state.busy ? null : state.status,
      });
    case 'document-edited':
      return Object.freeze({
        ...state,
        project: action.document.project,
        document: action.document,
        dirty: true,
        contentRevision: state.contentRevision + 1,
        operationGeneration: action.generation,
        operationType: null,
        busy: false,
        autosaveState:
          state.storageMode === 'native-document' && state.externalChange === 'none'
            ? 'scheduled'
            : state.autosaveState,
      });
    case 'operation-started':
      return Object.freeze({
        ...state,
        operationGeneration: action.generation,
        operationType: action.operationType,
        busy: true,
        status: { tone: 'working' as const, message: action.message },
      });
    case 'save-completed': {
      if (!state.project || state.project.id !== action.capturedProjectId) return state;
      if (
        state.lastPersistedRevision !== null &&
        action.capturedRevision < state.lastPersistedRevision
      ) {
        return state;
      }
      const revisionUnchanged = state.contentRevision === action.capturedRevision;
      const operationStillCurrent = state.operationGeneration === action.generation;
      const mayReportCompletion =
        operationStillCurrent ||
        (state.dirty &&
          state.contentRevision > action.capturedRevision &&
          !state.busy &&
          state.operationType === null &&
          state.project.id === action.capturedProjectId);
      if (action.saveAs) {
        if (!revisionUnchanged || !operationStillCurrent) {
          return Object.freeze({
            ...state,
            busy: operationStillCurrent ? false : state.busy,
            operationType: operationStillCurrent ? null : state.operationType,
            status: mayReportCompletion
              ? {
                  tone: 'success' as const,
                  message: `Created local copy “${action.savedProject.name}”; newer edits remain unsaved in the current project.`,
                }
              : state.status,
          });
        }
        return Object.freeze({
          ...state,
          project: action.savedProject,
          document:
            action.savedDocument ??
            createProjectDocument({
              documentId: action.savedProject.id,
              project: action.savedProject,
            }),
          storageMode: 'indexed-db',
          canonicalDisplayFilename: null,
          savedContentFingerprint: null,
          externalChange: 'none',
          autosaveState: 'unavailable',
          recoveryAvailable: state.recoveries.some((recovery) => recovery.status === 'available'),
          nativeSessionId: null,
          nativeSessionGeneration: null,
          dirty: false,
          persisted: true,
          lastSavedAt: action.savedAt,
          contentRevision: 0,
          projectSessionGeneration: state.projectSessionGeneration + 1,
          lastPersistedRevision: 0,
          busy: false,
          operationType: null,
          status: { tone: 'success' as const, message: 'Project copy saved locally.' },
        });
      }
      if (
        !operationStillCurrent &&
        (state.contentRevision <= action.capturedRevision || state.busy)
      ) {
        return state;
      }
      return Object.freeze({
        ...state,
        dirty: !revisionUnchanged,
        persisted: true,
        lastSavedAt: action.savedAt,
        lastPersistedRevision: action.capturedRevision,
        busy: operationStillCurrent ? false : state.busy,
        operationType: operationStillCurrent ? null : state.operationType,
        status: mayReportCompletion
          ? {
              tone: 'success' as const,
              message: revisionUnchanged
                ? 'Project saved locally.'
                : 'The captured snapshot was saved, but newer edits remain unsaved.',
            }
          : state.status,
      });
    }
    case 'native-save-completed': {
      if (!state.project || state.project.id !== action.capturedProjectId) return state;
      const revisionUnchanged = state.contentRevision === action.capturedRevision;
      const operationStillCurrent = state.operationGeneration === action.generation;
      if (!operationStillCurrent && state.contentRevision <= action.capturedRevision) return state;
      return Object.freeze({
        ...state,
        project: revisionUnchanged ? action.document.project : state.project,
        document: revisionUnchanged ? action.document : state.document,
        storageMode: 'native-document',
        canonicalDisplayFilename: action.displayFilename,
        savedContentFingerprint: action.fingerprint,
        nativeSessionId: action.nativeSessionId,
        nativeSessionGeneration: action.nativeSessionGeneration,
        externalChange: 'none',
        autosaveState: revisionUnchanged ? 'idle' : 'scheduled',
        dirty: !revisionUnchanged,
        persisted: true,
        lastSavedAt: action.document.project.updatedAt,
        lastPersistedRevision: action.capturedRevision,
        busy: operationStillCurrent ? false : state.busy,
        operationType: operationStillCurrent ? null : state.operationType,
        status: {
          tone: 'success' as const,
          message: revisionUnchanged
            ? 'Native document saved.'
            : 'The captured native snapshot was saved; newer edits remain unsaved.',
        },
      });
    }
    case 'delete-completed': {
      const operationStillCurrent = state.operationGeneration === action.generation;
      if (!state.project || state.project.id !== action.capturedProjectId) {
        return operationStillCurrent
          ? Object.freeze({ ...state, busy: false, operationType: null })
          : state;
      }
      const revisionUnchanged = state.contentRevision === action.capturedRevision;
      if (operationStillCurrent && revisionUnchanged) {
        return Object.freeze({
          ...initialState,
          summaries: state.summaries,
          recentDocuments: state.recentDocuments,
          recoveries: state.recoveries,
          recoveryAvailable: state.recoveries.some((recovery) => recovery.status === 'available'),
          nativeAvailable: state.nativeAvailable,
          projectSessionGeneration: state.projectSessionGeneration + 1,
          operationGeneration: action.generation,
          status: {
            tone: 'success' as const,
            message: action.deletedPersistedProject
              ? 'Project deleted from local storage.'
              : 'Unsaved project closed.',
          },
        });
      }
      if (action.deletedPersistedProject && !state.busy && state.operationType === null) {
        return Object.freeze({
          ...state,
          dirty: true,
          persisted: false,
          lastSavedAt: null,
          lastPersistedRevision: null,
          status: {
            tone: 'success' as const,
            message:
              'The stored project snapshot was deleted; newer workspace edits remain unsaved.',
          },
        });
      }
      return state;
    }
    case 'operation-finished':
      if (action.generation !== state.operationGeneration) return state;
      return Object.freeze({
        ...state,
        busy: false,
        operationType: null,
        status: action.status,
      });
    case 'scoped-status':
      if (action.generation !== state.operationGeneration || state.busy) return state;
      return Object.freeze({ ...state, status: action.status });
    case 'external-change':
      return Object.freeze({
        ...state,
        externalChange: action.status,
        autosaveState: action.status === 'none' ? state.autosaveState : 'paused',
      });
    case 'autosave-state':
      return Object.freeze({ ...state, autosaveState: action.status });
    case 'recovery-available':
      return Object.freeze({ ...state, recoveryAvailable: action.available });
    case 'recoveries':
      return Object.freeze({
        ...state,
        recoveries: Object.freeze([...action.recoveries]),
        recoveryAvailable: action.recoveries.some((recovery) => recovery.status === 'available'),
      });
    case 'recovery-remove': {
      const recoveries = state.recoveries.filter(
        (recovery) => recovery.documentId !== action.documentId,
      );
      return Object.freeze({
        ...state,
        recoveries: Object.freeze(recoveries),
        recoveryAvailable: recoveries.some((recovery) => recovery.status === 'available'),
      });
    }
    case 'recent-documents':
      return Object.freeze({ ...state, recentDocuments: Object.freeze([...action.documents]) });
    case 'status':
      return Object.freeze({ ...state, status: action.status });
    case 'native-available':
      return Object.freeze({ ...state, nativeAvailable: action.available });
  }
}

function createDefaultRepository(): ProjectRepository {
  return typeof indexedDB === 'undefined'
    ? new MemoryProjectRepository()
    : new IndexedDbProjectRepository(indexedDB);
}

function isImportLocked(state: ProjectWorkspaceState): boolean {
  return state.busy && state.operationType === 'import';
}

function isDeleteLocked(state: ProjectWorkspaceState): boolean {
  return state.busy && state.operationType === 'delete';
}

function isCurrentOperation(
  state: ProjectWorkspaceState,
  operationType: ProjectOperationType,
  generation: number,
): boolean {
  return (
    state.busy && state.operationType === operationType && state.operationGeneration === generation
  );
}

function errorStatus(error: unknown, fallback: string): ProjectStatus {
  return {
    tone: 'error',
    message: error instanceof Error ? error.message : fallback,
  };
}

function requireNativeSession(state: ProjectWorkspaceState): {
  readonly sessionId: string;
  readonly generation: number;
} {
  if (state.nativeSessionId === null || state.nativeSessionGeneration === null) {
    throw new Error('The native document session is not bound.');
  }
  return { sessionId: state.nativeSessionId, generation: state.nativeSessionGeneration };
}

function requireNativeResponse(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} response is invalid.`);
  }
  return value as Record<string, unknown>;
}

function requireNativeText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${label} is invalid.`);
  return value;
}

function assertSha256Result(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} is invalid.`);
  return assertSha256(value, label);
}

function safeNativeFilename(value: string): string {
  const safe = [...value.normalize('NFKC')]
    .filter((character) => character.charCodeAt(0) >= 0x20)
    .join('')
    .replace(/[<>:"/\\|?*]/gu, '-')
    .replace(/[. ]+$/u, '')
    .trim();
  return safe.slice(0, 180) || 'land-project';
}

function isNativeConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? (error as { readonly code?: unknown }).code : undefined;
  const message = error instanceof Error ? error.message : '';
  return code === 'conflict' || /changed externally|fingerprint|conflict/iu.test(message);
}

function parseRecentDocuments(values: readonly unknown[]): readonly RecentDocumentSummary[] {
  const availability = new Set<RecentDocumentSummary['availability']>([
    'available',
    'changed',
    'missing',
    'inaccessible',
    'unsupported',
    'corrupt',
  ]);
  return Object.freeze(
    values.map((value) => {
      const item = requireNativeResponse(value, 'recent document');
      const state = requireNativeText(item.availability, 'Recent document availability');
      if (!availability.has(state as RecentDocumentSummary['availability'])) {
        throw new Error('Recent document availability is invalid.');
      }
      return Object.freeze({
        recentId: requireNativeText(item.recentId, 'Recent document ID'),
        displayFilename: requireNativeText(item.displayFilename, 'Recent document filename'),
        documentId: requireNativeText(item.documentId, 'Recent project document ID'),
        lastOpenedAt: requireNativeText(item.lastOpenedAt, 'Recent document timestamp'),
        availability: state as RecentDocumentSummary['availability'],
      });
    }),
  );
}

function parseRecoveries(values: readonly unknown[]): readonly RecoverySummary[] {
  const statuses = new Set<RecoverySummary['status']>([
    'available',
    'stale',
    'incompatible',
    'corrupt',
    'missing',
    'inaccessible',
  ]);
  return Object.freeze(
    values.map((value) => {
      const item = requireNativeResponse(value, 'recovery catalog item');
      const status = requireNativeText(item.status, 'Recovery status');
      if (!statuses.has(status as RecoverySummary['status'])) {
        throw new Error('Recovery status is invalid.');
      }
      return Object.freeze({
        recoveryId: requireNativeText(item.recoveryId, 'Recovery ID'),
        status: status as RecoverySummary['status'],
        ...(typeof item.documentId === 'string' ? { documentId: item.documentId } : {}),
        ...(typeof item.projectId === 'string' ? { projectId: item.projectId } : {}),
        ...(Number.isSafeInteger(item.documentRevision)
          ? { documentRevision: item.documentRevision as number }
          : {}),
        ...(typeof item.createdAt === 'string' ? { createdAt: item.createdAt } : {}),
      });
    }),
  );
}

function sortSummaries(summaries: readonly ProjectSummary[]): readonly ProjectSummary[] {
  return Object.freeze(
    [...summaries].sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name),
    ),
  );
}

function createDefaultFactories(): Required<DomainFactories> {
  let fallbackCounter = 0;
  return {
    id: () => {
      if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
      fallbackCounter += 1;
      return `local-${Date.now().toString(36)}-${fallbackCounter.toString(36)}`;
    },
    clock: () => new Date().toISOString(),
  };
}

function requireById<T extends { readonly id: string }>(
  values: readonly T[],
  id: string,
  label: string,
): T {
  const value = values.find((candidate) => candidate.id === id);
  if (!value) throw new Error(`The ${label} ${id} does not exist.`);
  return value;
}

function replaceById<T extends { readonly id: string }>(
  values: readonly T[],
  replacement: T,
): readonly T[] {
  return values.map((value) => (value.id === replacement.id ? replacement : value));
}

function orderOperationalLayers(
  layers: readonly OperationalFeatureLayer[],
  updatedAt: string,
): readonly OperationalFeatureLayer[] {
  return Object.freeze(
    layers.map((layer, order) =>
      layer.order === order ? layer : createOperationalFeatureLayer({ ...layer, order, updatedAt }),
    ),
  );
}

function assertOperationalFeaturesUnlinked(
  project: LandProject,
  featureIds: ReadonlySet<string>,
): void {
  if (featureIds.size === 0) return;
  const linkedRecord = [...project.notes, ...project.observations, ...project.workItems].find(
    (record) => record.target && featureIds.has(record.target.id),
  );
  if (linkedRecord) {
    throw new Error(
      `Relink or delete record ${linkedRecord.id} before deleting its operational feature.`,
    );
  }
  const linkedAttachment = project.attachments.find(
    (attachment) =>
      attachment.linkedRecord.type === 'operational-feature' &&
      featureIds.has(attachment.linkedRecord.id),
  );
  if (linkedAttachment) {
    throw new Error(
      `Relink or delete attachment metadata ${linkedAttachment.id} before deleting its operational feature.`,
    );
  }
}

export type SelectedProjectParcel = Parcel | null;
export type ProjectRecord = Note | Observation | WorkItem;

function hasLinkedAttachment(
  attachments: readonly AttachmentMetadata[],
  type: AttachmentMetadata['linkedRecord']['type'],
  id: string,
): boolean {
  return attachments.some(
    (attachment) => attachment.linkedRecord.type === type && attachment.linkedRecord.id === id,
  );
}
