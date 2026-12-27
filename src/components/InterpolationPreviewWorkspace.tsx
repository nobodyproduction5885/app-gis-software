import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import { gapInterpolationTargetId } from '../domain/analysis';
import {
  INTERPOLATION_METHODS,
  interpolationAvailability,
  normalizeInterpolationMethodRequest,
  type InterpolationMethodId,
  type InterpolationParameterInput,
} from '../domain/interpolationMethods';
import {
  commitInterpolationPreview,
  type InterpolationPreview,
} from '../domain/interpolationPreview';
import type { LandProject } from '../domain/project';
import type { GapInterpolationResult } from '../domain/analysis';
import type { TerrainDataset } from '../domain/terrain';
import {
  isInterpolationCancellation,
  previewMissingElevationsInWorker,
  type InterpolationWorkerLifecycleEvent,
} from '../services/interpolationWorkerClient';
import type { TerrainProcessingState } from '../state/terrainProcessing';

const Backdrop = styled.div`
  position: absolute;
  inset: 0;
  z-index: 175;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(7, 12, 16, 0.76);
`;

const Dialog = styled.section`
  width: min(850px, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  overflow: auto;
  border: 1px solid #647681;
  border-radius: 10px;
  background: #182126;
  color: #edf4f7;
  padding: 22px;

  h2,
  h3 {
    margin: 0 0 8px;
  }

  p {
    margin: 6px 0;
    color: #c3cfd6;
    line-height: 1.45;
  }
`;

const FormGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin: 16px 0;

  @media (max-width: 700px) {
    grid-template-columns: 1fr;
  }
`;

const Control = styled.label`
  display: grid;
  gap: 5px;
  color: #dde7ec;

  input,
  select {
    min-height: 42px;
    width: 100%;
    border: 1px solid #697983;
    border-radius: 6px;
    background: #10171b;
    color: white;
    padding: 6px 9px;
  }
`;

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
`;

const Button = styled.button`
  min-height: 42px;
  padding: 7px 13px;
  border: 1px solid #697983;
  border-radius: 6px;
  background: #344148;
  color: white;

  &:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }

  &:disabled {
    color: #909ba2;
    cursor: not-allowed;
  }
`;

const PrimaryButton = styled(Button)`
  background: #2779bd;
  border-color: #61b8f5;
`;

const Summary = styled.div`
  margin-top: 15px;
  padding: 13px;
  border: 1px solid #52626b;
  border-radius: 7px;
  background: #11181c;
`;

const Metrics = styled.dl`
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 5px 12px;
  margin: 10px 0;

  dt {
    color: #aebbc3;
  }

  dd {
    margin: 0;
  }
`;

export interface InterpolationPreviewWorkspaceProps {
  readonly project: LandProject;
  readonly projectContentRevision: number;
  readonly projectSessionGeneration: number;
  readonly initialSourceLayerId: string;
  readonly recomputeLayerId?: string | null;
  readonly onCommit: (result: GapInterpolationResult) => boolean;
  readonly onProcessingChange: (state: TerrainProcessingState) => void;
  readonly onClose: () => void;
  readonly previewWorker?: typeof previewMissingElevationsInWorker;
}

export interface InterpolationPreviewWorkspaceHandle {
  readonly cancel: () => void;
}

type Status = { readonly tone: 'working' | 'success' | 'error'; readonly message: string } | null;

export type InterpolationPreviewStage =
  | 'idle'
  | 'preparing'
  | 'worker-started'
  | 'working'
  | 'cancelling'
  | 'cancelled'
  | 'preview-ready'
  | 'failed';

let nextOperationId = 0;

const InterpolationPreviewWorkspace = forwardRef<
  InterpolationPreviewWorkspaceHandle,
  InterpolationPreviewWorkspaceProps
>(function InterpolationPreviewWorkspace(
  {
    project,
    projectContentRevision,
    projectSessionGeneration,
    initialSourceLayerId,
    recomputeLayerId = null,
    onCommit,
    onProcessingChange,
    onClose,
    previewWorker = previewMissingElevationsInWorker,
  },
  ref,
) {
  const recomputed = recomputeLayerId
    ? (project.terrainLayers.find((layer) => layer.id === recomputeLayerId) ?? null)
    : null;
  const recordedProvenance =
    recomputed?.provenance.classification === 'Derived' ? recomputed.provenance : null;
  const recordedMethod =
    recordedProvenance &&
    INTERPOLATION_METHODS.some((method) => method.id === recordedProvenance.method.name)
      ? (recordedProvenance.method.name as InterpolationMethodId)
      : INTERPOLATION_METHODS[0].id;
  const [sourceLayerId, setSourceLayerId] = useState(initialSourceLayerId);
  const [methodId, setMethodId] = useState<InterpolationMethodId>(recordedMethod);
  const [maxIterations, setMaxIterations] = useState(
    parameterText(recomputed, 'maxIterations', '25'),
  );
  const [minimumNeighbors, setMinimumNeighbors] = useState(
    parameterText(recomputed, 'minimumNeighbors', '2'),
  );
  const [maximumDistanceCells, setMaximumDistanceCells] = useState(
    parameterText(recomputed, 'maximumDistanceCells', ''),
  );
  const [preview, setPreview] = useState<InterpolationPreview | null>(null);
  const [activePreviewIdentity, setActivePreviewIdentity] = useState<{
    readonly previewId: string;
    readonly operationId: number;
  } | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [stage, setStage] = useState<InterpolationPreviewStage>('idle');
  const [workerLifecycle, setWorkerLifecycle] = useState<InterpolationWorkerLifecycleEvent | null>(
    null,
  );
  const workerStartedRef = useRef(false);
  const [workingOperationId, setWorkingOperationId] = useState<number | null>(null);
  const lastOperationIdRef = useRef<number | null>(null);
  const [progress, setProgress] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const ownedProjectSessionRef = useRef({
    projectId: project.id,
    projectSessionGeneration,
  });
  const onProcessingChangeRef = useRef(onProcessingChange);
  const latestRef = useRef({ project, projectContentRevision, projectSessionGeneration });

  const source = project.terrainLayers.find((layer) => layer.id === sourceLayerId) ?? null;
  const rawParameters = useMemo(
    () => methodParameters(methodId, maxIterations, minimumNeighbors, maximumDistanceCells),
    [maximumDistanceCells, maxIterations, methodId, minimumNeighbors],
  );
  const normalizedRequest = useMemo(() => {
    try {
      return { value: normalizeInterpolationMethodRequest(methodId, rawParameters), error: null };
    } catch (error) {
      return {
        value: null,
        error: error instanceof Error ? error.message : 'Interpolation parameters are invalid.',
      };
    }
  }, [methodId, rawParameters]);
  const availability = useMemo(
    () =>
      source && normalizedRequest.value
        ? interpolationAvailability(source, methodId, normalizedRequest.value.parameters)
        : null,
    [methodId, normalizedRequest.value, source],
  );
  const activeMethod = INTERPOLATION_METHODS.find((method) => method.id === methodId)!;
  const working = workingOperationId !== null;
  const previewIsCurrent =
    preview?.ownership.projectId === project.id &&
    preview.ownership.projectSessionGeneration === projectSessionGeneration &&
    preview.ownership.contentRevision === projectContentRevision;
  const currentPreview =
    previewIsCurrent && activePreviewIdentity?.previewId === preview?.id ? preview : null;
  const displayedStatus =
    preview && !previewIsCurrent
      ? {
          tone: 'error' as const,
          message: 'The preview was discarded because the project or workspace revision changed.',
        }
      : status;

  useImperativeHandle(
    ref,
    () => ({
      cancel: () => {
        if (controllerRef.current) {
          setStage('cancelling');
          controllerRef.current.abort();
        }
      },
    }),
    [],
  );

  useEffect(() => {
    onProcessingChangeRef.current = onProcessingChange;
  }, [onProcessingChange]);

  useEffect(() => {
    latestRef.current = { project, projectContentRevision, projectSessionGeneration };
  }, [project, projectContentRevision, projectSessionGeneration]);

  useEffect(() => {
    const owned = ownedProjectSessionRef.current;
    if (
      owned.projectId !== project.id ||
      owned.projectSessionGeneration !== projectSessionGeneration
    ) {
      controllerRef.current?.abort();
      ownedProjectSessionRef.current = { projectId: project.id, projectSessionGeneration };
    }
  }, [project.id, projectSessionGeneration]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (controllerRef.current) controllerRef.current.abort();
      else onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      onProcessingChangeRef.current(null);
    };
  }, []);

  const clearCandidate = () => {
    setPreview(null);
    setActivePreviewIdentity(null);
    setStatus(null);
    setStage('idle');
    setWorkerLifecycle(null);
    workerStartedRef.current = false;
    lastOperationIdRef.current = null;
    setProgress(0);
  };

  const cancelPreview = () => {
    if (!controllerRef.current) return;
    setStage('cancelling');
    controllerRef.current.abort();
  };

  const runPreview = async () => {
    if (!source || !normalizedRequest.value || availability?.status !== 'available' || working) {
      return;
    }
    const operationId = ++nextOperationId;
    const captured = {
      projectId: project.id,
      projectSessionGeneration,
      contentRevision: projectContentRevision,
      operationId,
    };
    const controller = new AbortController();
    controllerRef.current = controller;
    lastOperationIdRef.current = operationId;
    setWorkingOperationId(operationId);
    setStage('preparing');
    setWorkerLifecycle(null);
    workerStartedRef.current = false;
    setPreview(null);
    setActivePreviewIdentity(null);
    setProgress(0);
    const targetDerivedLayerId = gapInterpolationTargetId(source, {
      methodId,
      methodParameters: normalizedRequest.value.parameters,
    });
    onProcessingChange({
      projectId: project.id,
      operationId,
      kind: recomputeLayerId ? 'recompute' : 'initial-fill',
      sourceLayerId: source.id,
      targetDerivedLayerId,
    });
    setStatus({
      tone: 'working',
      message: `Starting ${activeMethod.label} in the dedicated worker. Source values remain immutable.`,
    });

    try {
      await nextPaint();
      const result = await previewWorker(source, {
        methodId,
        methodParameters: normalizedRequest.value.parameters,
        ownership: captured,
        signal: controller.signal,
        generatedAt: new Date().toISOString(),
        onLifecycle: (event) => {
          setWorkerLifecycle(event);
          if (event.stage === 'started') {
            workerStartedRef.current = true;
            setStage('worker-started');
          }
        },
        onProgress: (event) => {
          if (workingOperationId !== null && workingOperationId !== operationId) return;
          setProgress(event.changedCellCount);
          if (event.stage === 'started') workerStartedRef.current = true;
          setStage(event.stage === 'started' ? 'worker-started' : 'working');
          setStatus({
            tone: 'working',
            message:
              event.stage === 'started'
                ? `${activeMethod.label} worker started. Cancel remains available.`
                : `${activeMethod.label}: pass/distance ${event.iteration.toLocaleString()}, ${event.changedCellCount.toLocaleString()} cells changed in this step.`,
          });
        },
      });
      const latest = latestRef.current;
      if (
        controller.signal.aborted ||
        latest.project.id !== captured.projectId ||
        latest.projectSessionGeneration !== captured.projectSessionGeneration ||
        latest.projectContentRevision !== captured.contentRevision ||
        latest.project.terrainLayers.find((layer) => layer.id === source.id) !== source
      ) {
        setPreview(null);
        setActivePreviewIdentity(null);
        setStage('idle');
        setWorkerLifecycle(null);
        workerStartedRef.current = false;
        lastOperationIdRef.current = null;
        setProgress(0);
        setStatus({
          tone: 'error',
          message: 'The completed preview was discarded because its project session is stale.',
        });
        return;
      }
      setPreview(result);
      setStage('preview-ready');
      setActivePreviewIdentity({ previewId: result.id, operationId });
      setStatus({
        tone: 'success',
        message: `Preview ready: ${result.changedCellCount.toLocaleString()} changed and ${result.unresolvedCellCount.toLocaleString()} unresolved cells. Review before committing.`,
      });
    } catch (error) {
      if (isInterpolationCancellation(error)) {
        setStage('cancelled');
        setStatus({ tone: 'success', message: 'Preview cancelled. No Derived layer was created.' });
      } else {
        setStage('failed');
        setStatus({
          tone: 'error',
          message: error instanceof Error ? error.message : 'Interpolation preview failed.',
        });
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setWorkingOperationId(null);
        onProcessingChange(null);
      }
    }
  };

  const commit = () => {
    if (!currentPreview || !activePreviewIdentity || !normalizedRequest.value) return;
    const latest = latestRef.current;
    const currentSource = latest.project.terrainLayers.find(
      (layer) => layer.id === currentPreview.sourceDatasetId,
    );
    if (!currentSource) {
      setStatus({ tone: 'error', message: 'The preview source layer no longer exists.' });
      return;
    }
    try {
      const committed = commitInterpolationPreview(currentPreview, {
        projectId: latest.project.id,
        projectSessionGeneration: latest.projectSessionGeneration,
        contentRevision: latest.projectContentRevision,
        operationId: activePreviewIdentity.operationId,
        sourceDataset: currentSource,
        expectedPreviewId: activePreviewIdentity.previewId,
        expectedMethodId: normalizedRequest.value.methodId,
        expectedMethodVersion: normalizedRequest.value.methodVersion,
        expectedParameters: normalizedRequest.value.parameters,
      });
      if (!onCommit(committed)) {
        setStatus({
          tone: 'error',
          message:
            'The project rejected the Derived preview. The exact preview remains available for review or retry.',
        });
        return;
      }
      setPreview(null);
      setActivePreviewIdentity(null);
      setStatus({
        tone: 'success',
        message: `Committed the exact previewed ${activeMethod.label} result as a Derived layer.`,
      });
      onClose();
    } catch (error) {
      setStatus({
        tone: 'error',
        message: error instanceof Error ? error.message : 'The interpolation preview is stale.',
      });
    }
  };

  return (
    <Backdrop role="presentation">
      <Dialog
        role="dialog"
        aria-modal="true"
        aria-labelledby="interpolation-heading"
        data-interpolation-stage={stage}
        data-interpolation-operation-id={workingOperationId ?? lastOperationIdRef.current ?? ''}
        data-interpolation-project-content-revision={projectContentRevision}
        data-interpolation-derived-layer-count={
          project.terrainLayers.filter((layer) => layer.provenance.classification === 'Derived')
            .length
        }
        data-interpolation-source-layer-id={source?.id ?? ''}
        data-interpolation-source-fingerprint={source?.source.fingerprint ?? ''}
        data-interpolation-worker-request-id={workerLifecycle?.requestId ?? ''}
        data-interpolation-worker-active={
          working &&
          (workerLifecycle?.stage === 'allocated' || workerLifecycle?.stage === 'started')
            ? 'true'
            : 'false'
        }
        data-interpolation-worker-outcome={
          workerLifecycle?.stage === 'terminated' ? workerLifecycle.outcome : ''
        }
        data-interpolation-worker-started={String(
          workerLifecycle?.stage === 'terminated'
            ? workerLifecycle.started
            : workerStartedRef.current,
        )}
        data-interpolation-estimated-cell-passes={
          availability?.estimatedCellPassesText.replace(/,/g, '') ?? ''
        }
        data-interpolation-maximum-cell-passes={activeMethod.maximumValidationCellPasses}
      >
        <h2 id="interpolation-heading">Elevation-gap interpolation preview</h2>
        <p>
          Choose a deterministic method and preview it in a bounded worker. The immutable source is
          never changed. Only <strong>Commit Derived Layer</strong> updates the project.
        </p>
        <FormGrid>
          <Control>
            <span>Source terrain</span>
            <select
              aria-label="Interpolation source terrain"
              disabled={working}
              value={sourceLayerId}
              onChange={(event) => {
                setSourceLayerId(event.target.value);
                clearCandidate();
              }}
            >
              {project.terrainLayers
                .filter((layer) => layer.provenance.classification === 'Imported')
                .map((layer) => (
                  <option key={layer.id} value={layer.id}>
                    {layer.provenance.classification}: {layer.name}
                  </option>
                ))}
            </select>
          </Control>
          <Control>
            <span>Deterministic method</span>
            <select
              aria-label="Interpolation method"
              disabled={working}
              value={methodId}
              onChange={(event) => {
                setMethodId(event.target.value as InterpolationMethodId);
                clearCandidate();
              }}
            >
              {INTERPOLATION_METHODS.map((method) => (
                <option key={method.id} value={method.id}>
                  {method.label} v{method.version}
                </option>
              ))}
            </select>
          </Control>
          {methodId === 'iterative-four-neighbor-mean' ? (
            <>
              <Control>
                <span>Maximum passes</span>
                <input
                  aria-label="Maximum interpolation passes"
                  type="number"
                  min="1"
                  max="1000"
                  aria-describedby={
                    availability?.status === 'unavailable'
                      ? 'interpolation-work-availability'
                      : undefined
                  }
                  disabled={working}
                  value={maxIterations}
                  onChange={(event) => {
                    setMaxIterations(event.target.value);
                    clearCandidate();
                  }}
                />
              </Control>
              <Control>
                <span>Minimum orthogonal neighbors</span>
                <input
                  aria-label="Minimum interpolation neighbors"
                  type="number"
                  min="1"
                  max="4"
                  disabled={working}
                  value={minimumNeighbors}
                  onChange={(event) => {
                    setMinimumNeighbors(event.target.value);
                    clearCandidate();
                  }}
                />
              </Control>
            </>
          ) : (
            <Control>
              <span>Maximum grid distance (blank = full bounded grid)</span>
              <input
                aria-label="Maximum nearest-cell distance"
                type="number"
                min="1"
                max="4000000"
                disabled={working}
                value={maximumDistanceCells}
                onChange={(event) => {
                  setMaximumDistanceCells(event.target.value);
                  clearCandidate();
                }}
              />
            </Control>
          )}
        </FormGrid>
        <Summary>
          <h3>{activeMethod.label}</h3>
          <p>{activeMethod.description}</p>
          <Metrics>
            <dt>Worker budget</dt>
            <dd>{activeMethod.maximumWorkerCells.toLocaleString()} cells</dd>
            <dt>Cell count</dt>
            <dd>{(availability?.cellCount ?? 0).toLocaleString()}</dd>
            <dt>Maximum passes</dt>
            <dd>{(availability?.maximumPasses ?? 0).toLocaleString()}</dd>
            <dt>Estimated cell-pass work</dt>
            <dd>{availability?.estimatedCellPassesText ?? 'Unavailable'}</dd>
            <dt>Supported work ceiling</dt>
            <dd>{activeMethod.maximumValidationCellPasses.toLocaleString()} cell passes</dd>
            <dt>Estimated working memory</dt>
            <dd>{formatBytes(availability?.estimatedWorkingBytes ?? 0)}</dd>
            <dt>Source gaps</dt>
            <dd>{(availability?.missingCellCount ?? 0).toLocaleString()}</dd>
            <dt>Cancellation</dt>
            <dd>
              {activeMethod.cancellation.mechanism}; {activeMethod.cancellation.partialResultPolicy}{' '}
              partial results
            </dd>
            <dt>Spacing requirement</dt>
            <dd>{activeMethod.spacingRequirement}</dd>
            <dt>Horizontal units</dt>
            <dd>{activeMethod.unitRequirements.horizontal}</dd>
            <dt>Elevation units</dt>
            <dd>{activeMethod.unitRequirements.elevation}</dd>
          </Metrics>
          {activeMethod.warnings.map((warning) => (
            <p key={warning}>Warning: {warning}</p>
          ))}
          {activeMethod.limitations.map((limitation) => (
            <p key={limitation}>Limitation: {limitation}</p>
          ))}
          {normalizedRequest.error ? <p role="alert">{normalizedRequest.error}</p> : null}
          {availability?.status === 'unavailable' ? (
            <p id="interpolation-work-availability" role="alert">
              {availability.reason}
            </p>
          ) : null}
        </Summary>
        {currentPreview ? (
          <Summary aria-label="Interpolation preview summary">
            <h3>Before and after</h3>
            <Metrics>
              <dt>Preview ID</dt>
              <dd>{currentPreview.id}</dd>
              <dt>Derived target</dt>
              <dd>{currentPreview.targetDerivedLayerId}</dd>
              <dt>Source dimensions</dt>
              <dd>
                {currentPreview.sourceDimensions.width.toLocaleString()} ×{' '}
                {currentPreview.sourceDimensions.height.toLocaleString()} (
                {currentPreview.sourceDimensions.cellCount.toLocaleString()} cells)
              </dd>
              <dt>Created</dt>
              <dd>{currentPreview.createdAt}</dd>
              <dt>Valid cells</dt>
              <dd>
                {currentPreview.before.validCellCount.toLocaleString()} →{' '}
                {currentPreview.after.validCellCount.toLocaleString()}
              </dd>
              <dt>No-data cells</dt>
              <dd>
                {currentPreview.beforeNoDataCellCount.toLocaleString()} →{' '}
                {currentPreview.afterNoDataCellCount.toLocaleString()}
              </dd>
              <dt>Changed / unresolved</dt>
              <dd>
                {currentPreview.changedCellCount.toLocaleString()} /{' '}
                {currentPreview.unresolvedCellCount.toLocaleString()}
              </dd>
              <dt>Derived identity fingerprint</dt>
              <dd>{currentPreview.resultIdentityFingerprint}</dd>
              <dt>Result content fingerprint</dt>
              <dd>{currentPreview.resultContentFingerprint}</dd>
            </Metrics>
            {currentPreview.warnings.map((warning) => (
              <p key={warning}>Warning: {warning}</p>
            ))}
            {currentPreview.limitations.map((limitation) => (
              <p key={limitation}>Limitation: {limitation}</p>
            ))}
          </Summary>
        ) : null}
        <Actions>
          <PrimaryButton
            type="button"
            disabled={working || availability?.status !== 'available' || !normalizedRequest.value}
            onClick={() => void runPreview()}
          >
            {working ? 'Preview working…' : recomputeLayerId ? 'Preview recomputation' : 'Preview'}
          </PrimaryButton>
          {working ? (
            <Button type="button" onClick={cancelPreview}>
              Cancel preview
            </Button>
          ) : null}
          <PrimaryButton type="button" disabled={!currentPreview || working} onClick={commit}>
            Commit Derived Layer
          </PrimaryButton>
          <Button
            type="button"
            disabled={!currentPreview || working}
            onClick={() => {
              clearCandidate();
              setStatus({
                tone: 'success',
                message: 'Preview discarded; project state is unchanged.',
              });
            }}
          >
            Discard Preview
          </Button>
          <Button type="button" disabled={working} onClick={onClose}>
            Close
          </Button>
        </Actions>
        {working ? (
          <p role="status">Worker progress: {progress.toLocaleString()} changed cells</p>
        ) : null}
        {displayedStatus ? (
          <Summary role={displayedStatus.tone === 'error' ? 'alert' : 'status'} aria-live="polite">
            {displayedStatus.message}
          </Summary>
        ) : null}
      </Dialog>
    </Backdrop>
  );
});

export default InterpolationPreviewWorkspace;

function parameterText(terrain: TerrainDataset | null, name: string, fallback: string): string {
  const value =
    terrain?.provenance.classification === 'Derived'
      ? terrain.provenance.method.parameters[name]
      : undefined;
  return typeof value === 'number' ? String(value) : value === null ? '' : fallback;
}

function methodParameters(
  methodId: InterpolationMethodId,
  maxIterations: string,
  minimumNeighbors: string,
  maximumDistanceCells: string,
): InterpolationParameterInput {
  return methodId === 'iterative-four-neighbor-mean'
    ? { maxIterations: Number(maxIterations), minimumNeighbors: Number(minimumNeighbors) }
    : { maximumDistanceCells: maximumDistanceCells.trim() ? Number(maximumDistanceCells) : null };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function nextPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
