import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const worker = vi.hoisted(() => ({ preview: vi.fn() }));

import InterpolationPreviewWorkspace from '../../src/components/InterpolationPreviewWorkspace';
import { interpolateMissingElevations } from '../../src/domain/analysis';
import { createInterpolationPreview } from '../../src/domain/interpolationPreview';
import { createLandProject, type LandProject } from '../../src/domain/project';
import { createTerrainDataset, unknownMetadata } from '../../src/domain/terrain';

describe('InterpolationPreviewWorkspace', () => {
  beforeEach(() => {
    worker.preview.mockReset();
    worker.preview.mockImplementation(async (source, options) => {
      options.onProgress?.({
        stage: 'started',
        methodId: options.methodId,
        iteration: 0,
        changedCellCount: 0,
      });
      return createInterpolationPreview(
        source,
        interpolateMissingElevations(source, {
          methodId: options.methodId,
          methodParameters: options.methodParameters,
          generatedAt: '2026-08-12T01:00:00.000Z',
        }),
        options.ownership,
      );
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0));
      return 1;
    });
  });

  it('previews without mutation and commits the exact previewed terrain object only after approval', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    const source = project.terrainLayers[0];
    const elevations = source.elevations;
    const mask = source.noData.mask;
    const onCommit = vi.fn(() => true);
    const onProcessingChange = vi.fn();
    renderWorkspace(project, { onCommit, onProcessingChange });

    await user.click(screen.getByRole('button', { name: 'Preview' }));

    expect(await screen.findByText(/Preview ready: 1 changed and 0 unresolved/)).toBeVisible();
    expect(onCommit).not.toHaveBeenCalled();
    expect(source.elevations).toBe(elevations);
    expect(source.noData.mask).toBe(mask);
    expect(screen.getByLabelText('Interpolation preview summary')).toHaveTextContent(
      'Result content fingerprint',
    );
    expect(screen.getByLabelText('Interpolation preview summary')).toHaveTextContent(
      'Source dimensions',
    );
    expect(screen.getByText(/grid-topology-only/i)).toBeVisible();
    expect(screen.getByText(/worker-termination-and-cooperative-checkpoints/i)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Commit Derived Layer' }));
    expect(onCommit).toHaveBeenCalledOnce();
    const result = onCommit.mock.calls[0][0];
    const preview = await worker.preview.mock.results[0].value;
    expect(result.dataset).toBe(preview.derivedDataset);
    expect(result.dataset.elevations).toBe(preview.derivedDataset.elevations);
    expect(result.dataset.provenance).toMatchObject({
      classification: 'Derived',
      sourceFingerprint: source.source.fingerprint,
      resultContentFingerprint: preview.resultContentFingerprint,
      changedCellCount: 1,
      unresolvedCellCount: 0,
    });
  });

  it('offers the deterministic nearest method and discards its preview without committing', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    const onCommit = vi.fn(() => true);
    renderWorkspace(project, { onCommit });

    await user.selectOptions(screen.getByLabelText('Interpolation method'), 'nearest-valid-cell');
    expect(screen.getByText(/lowest row-major source-cell index/i)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/Preview ready/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Discard Preview' }));
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByText(/project state is unchanged/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Commit Derived Layer' })).toBeDisabled();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-stage', 'idle');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-operation-id', '');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-request-id', '');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-active', 'false');
  });

  it('shows the shared work estimate and never starts an over-budget preview', async () => {
    const user = userEvent.setup();
    const project = gapProject(25_005);
    const source = project.terrainLayers[0];
    renderWorkspace(project);

    await user.clear(screen.getByLabelText('Maximum passes'));
    await user.type(screen.getByLabelText('Maximum passes'), '1000');

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-interpolation-estimated-cell-passes', '25005000');
    expect(dialog).toHaveAttribute('data-interpolation-maximum-cell-passes', '25000000');
    expect(screen.getByText('25,005', { selector: 'dd' })).toBeVisible();
    expect(screen.getByText('1,000', { selector: 'dd' })).toBeVisible();
    expect(screen.getByText('25,005,000', { selector: 'dd' })).toBeVisible();
    expect(screen.getByText('25,000,000 cell passes')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /25,005 cells.*1,000 maximum passes.*25,005,000 cell passes.*25,000,000/s,
    );
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    expect(worker.preview).not.toHaveBeenCalled();
    expect(project.terrainLayers).toHaveLength(1);
    expect(source.noData.mask[source.noData.mask.length - 1]).toBe(true);

    await user.selectOptions(screen.getByLabelText('Interpolation method'), 'nearest-valid-cell');
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
    expect(dialog).toHaveAttribute('data-interpolation-estimated-cell-passes', '25005');
  });

  it('terminates a started preview and keeps controls locked until the owner settles', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    let rejectOperation: ((error: Error) => void) | null = null;
    let abortObserved = false;
    worker.preview.mockImplementationOnce((_source, options) => {
      options.onLifecycle?.({ stage: 'allocated', requestId: 'interpolation-component-test' });
      options.onLifecycle?.({ stage: 'started', requestId: 'interpolation-component-test' });
      options.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return new Promise((_resolve, reject) => {
        rejectOperation = reject;
        options.signal.addEventListener('abort', () => {
          abortObserved = true;
          options.onLifecycle?.({
            stage: 'terminated',
            requestId: 'interpolation-component-test',
            outcome: 'cancelled',
            started: true,
          });
        });
      });
    });
    renderWorkspace(project);

    const dialog = screen.getByRole('dialog');
    const invariantAttributes = {
      revision: dialog.getAttribute('data-interpolation-project-content-revision'),
      derivedCount: dialog.getAttribute('data-interpolation-derived-layer-count'),
      sourceId: dialog.getAttribute('data-interpolation-source-layer-id'),
      sourceFingerprint: dialog.getAttribute('data-interpolation-source-fingerprint'),
    };

    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/worker started/i)).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveAttribute(
      'data-interpolation-stage',
      'worker-started',
    );
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-active', 'true');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-started', 'true');
    expect(screen.getByLabelText('Interpolation method')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel preview' }));
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-stage', 'cancelling');
    expect(abortObserved).toBe(true);
    expect(screen.getByLabelText('Interpolation method')).toBeDisabled();
    await act(async () => {
      const error = new Error('cancelled');
      error.name = 'AbortError';
      rejectOperation?.(error);
      await Promise.resolve();
    });
    expect(await screen.findByText(/Preview cancelled/)).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-stage', 'cancelled');
    expect(screen.getByRole('dialog')).toHaveAttribute(
      'data-interpolation-worker-request-id',
      'interpolation-component-test',
    );
    expect(screen.getByRole('dialog')).toHaveAttribute(
      'data-interpolation-worker-outcome',
      'cancelled',
    );
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-active', 'false');
    expect(screen.getByRole('dialog').getAttribute('data-interpolation-operation-id')).toMatch(
      /^\d+$/,
    );
    expect({
      revision: dialog.getAttribute('data-interpolation-project-content-revision'),
      derivedCount: dialog.getAttribute('data-interpolation-derived-layer-count'),
      sourceId: dialog.getAttribute('data-interpolation-source-layer-id'),
      sourceFingerprint: dialog.getAttribute('data-interpolation-source-fingerprint'),
    }).toEqual(invariantAttributes);
    expect(screen.queryByLabelText('Interpolation preview summary')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Interpolation method')).toBeEnabled();
  });

  it('invalidates a prepared preview after a content-revision or project-session change', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    const props = defaultProps(project);
    const view = render(<InterpolationPreviewWorkspace {...props} />);
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByLabelText('Interpolation preview summary')).toBeVisible();

    view.rerender(
      <InterpolationPreviewWorkspace
        {...props}
        projectContentRevision={props.projectContentRevision + 1}
      />,
    );
    expect(await screen.findByText(/preview was discarded/i)).toBeVisible();
    expect(screen.queryByLabelText('Interpolation preview summary')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Commit Derived Layer' })).toBeDisabled();
  });

  it('aborts an active worker when the project session is replaced', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    const props = defaultProps(project);
    let aborted = false;
    let observedSignal: AbortSignal | null = null;
    worker.preview.mockImplementationOnce((_source, options) => {
      observedSignal = options.signal;
      options.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          aborted = true;
          const error = new Error('cancelled');
          error.name = 'AbortError';
          reject(error);
        });
      });
    });
    const view = render(<InterpolationPreviewWorkspace {...props} />);
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/worker started/i)).toBeVisible();
    expect(observedSignal).not.toBeNull();
    expect(observedSignal?.aborted).toBe(false);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-active', 'false');

    view.rerender(
      <InterpolationPreviewWorkspace
        {...props}
        projectSessionGeneration={props.projectSessionGeneration + 1}
      />,
    );

    await waitFor(() => expect(aborted).toBe(true));
    expect(observedSignal?.aborted).toBe(true);
    expect(screen.queryByLabelText('Interpolation preview summary')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-active', 'false');
  });

  it('ignores a stale completion after replacement and clears its lifecycle evidence', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    const props = defaultProps(project);
    let aborted = false;
    let resolveOperation: (() => void) | null = null;
    worker.preview.mockImplementationOnce((source, options) => {
      options.onLifecycle?.({ stage: 'allocated', requestId: 'stale-worker' });
      options.onLifecycle?.({ stage: 'started', requestId: 'stale-worker' });
      options.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      const result = createInterpolationPreview(
        source,
        interpolateMissingElevations(source, {
          methodId: options.methodId,
          methodParameters: options.methodParameters,
          generatedAt: '2026-08-12T01:00:00.000Z',
        }),
        options.ownership,
      );
      return new Promise((resolve) => {
        options.signal.addEventListener('abort', () => {
          aborted = true;
        });
        resolveOperation = () => {
          options.onLifecycle?.({
            stage: 'terminated',
            requestId: 'stale-worker',
            outcome: 'completed',
            started: true,
          });
          resolve(result);
        };
      });
    });
    const view = render(<InterpolationPreviewWorkspace {...props} />);

    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/worker started/i)).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-active', 'true');

    view.rerender(
      <InterpolationPreviewWorkspace
        {...props}
        projectSessionGeneration={props.projectSessionGeneration + 1}
      />,
    );
    await waitFor(() => expect(aborted).toBe(true));
    await act(async () => {
      resolveOperation?.();
      await Promise.resolve();
    });

    expect(await screen.findByText(/completed preview was discarded/i)).toBeVisible();
    expect(screen.queryByLabelText('Interpolation preview summary')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-stage', 'idle');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-operation-id', '');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-request-id', '');
    expect(screen.getByRole('dialog')).toHaveAttribute('data-interpolation-worker-active', 'false');
    expect(props.onCommit).not.toHaveBeenCalled();
  });

  it('aborts an active worker during component teardown', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    let aborted = false;
    let observedSignal: AbortSignal | null = null;
    worker.preview.mockImplementationOnce((_source, options) => {
      observedSignal = options.signal;
      options.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          aborted = true;
          const error = new Error('cancelled');
          error.name = 'AbortError';
          reject(error);
        });
      });
    });
    const onProcessingChange = vi.fn();
    const onCommit = vi.fn(() => true);
    const view = renderWorkspace(project, { onProcessingChange, onCommit });
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/worker started/i)).toBeVisible();
    expect(observedSignal?.aborted).toBe(false);

    view.unmount();

    expect(aborted).toBe(true);
    expect(observedSignal?.aborted).toBe(true);
    expect(onProcessingChange).toHaveBeenLastCalledWith(null);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('keeps the exact preview open when the project rejects the commit', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    const onClose = vi.fn();
    renderWorkspace(project, { onCommit: vi.fn(() => false), onClose });

    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByLabelText('Interpolation preview summary')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Commit Derived Layer' }));

    expect(screen.getByRole('alert')).toHaveTextContent(/project rejected the Derived preview/i);
    expect(screen.getByLabelText('Interpolation preview summary')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Commit Derived Layer' })).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('rejects a worker preview that does not match the currently selected method contract', async () => {
    const user = userEvent.setup();
    const project = gapProject();
    const onCommit = vi.fn(() => true);
    worker.preview.mockImplementationOnce(async (source, options) =>
      createInterpolationPreview(
        source,
        interpolateMissingElevations(source, {
          methodId: 'nearest-valid-cell',
          methodParameters: { maximumDistanceCells: null },
          generatedAt: '2026-08-12T01:00:00.000Z',
        }),
        options.ownership,
      ),
    );
    renderWorkspace(project, { onCommit });

    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByLabelText('Interpolation preview summary')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Commit Derived Layer' }));

    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/method, version, or parameters changed/i);
    expect(screen.getByLabelText('Interpolation preview summary')).toBeVisible();
  });
});

function renderWorkspace(
  project: LandProject,
  overrides: Partial<ReturnType<typeof defaultProps>> = {},
) {
  return render(<InterpolationPreviewWorkspace {...defaultProps(project)} {...overrides} />);
}

function defaultProps(project: LandProject) {
  return {
    project,
    projectContentRevision: 2,
    projectSessionGeneration: 3,
    initialSourceLayerId: project.terrainLayers[0].id,
    onCommit: vi.fn(() => true),
    onProcessingChange: vi.fn(),
    onClose: vi.fn(),
    previewWorker: worker.preview,
  };
}

function gapProject(cellCount = 9): LandProject {
  const large = cellCount !== 9;
  const elevations = large
    ? new Array<number>(cellCount).fill(10)
    : [1, 2, 3, 4, Number.NaN, 6, 7, 8, 9];
  const mask = large
    ? new Array<boolean>(cellCount).fill(false)
    : [false, false, false, false, true, false, false, false, false];
  if (large) {
    elevations[cellCount - 1] = Number.NaN;
    mask[cellCount - 1] = true;
  }
  const terrain = createTerrainDataset({
    id: 'preview-source',
    name: 'Preview source',
    source: {
      filename: 'preview.json',
      format: 'custom-json',
      importedAt: '2026-08-12T00:00:00.000Z',
      fingerprint: 'fnv1a64:5555555555555555',
      selectedBand: null,
      sampleType: unknownMetadata('fixture'),
    },
    width: large ? cellCount / 5 : 3,
    height: large ? 5 : 3,
    elevations,
    noData: { mask },
    bounds: unknownMetadata('fixture'),
    georeferencing: {
      transform: unknownMetadata('fixture'),
      cellSize: unknownMetadata('fixture'),
    },
    horizontalUnits: unknownMetadata('fixture'),
    elevationUnits: unknownMetadata('fixture'),
    crs: unknownMetadata('fixture'),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
  return createLandProject({
    id: 'preview-project',
    name: 'Preview project',
    createdAt: '2026-08-12T00:00:00.000Z',
    updatedAt: '2026-08-12T00:00:00.000Z',
    terrainLayers: [terrain],
    activeTerrainLayerId: terrain.id,
  });
}
