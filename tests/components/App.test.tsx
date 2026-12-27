import { Suspense, forwardRef, useImperativeHandle, useState, type ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const workerMock = vi.hoisted(() => ({
  interpolate: vi.fn(),
  preview: vi.fn(),
}));

vi.mock('../../src/services/interpolationWorkerClient', () => ({
  interpolateMissingElevationsInWorker: workerMock.interpolate,
  previewMissingElevationsInWorker: workerMock.preview,
  isInterpolationCancellation: (error: unknown) =>
    error instanceof Error && error.name === 'AbortError',
}));

vi.mock('../../src/components/TerrainViewer', () => ({
  default: forwardRef(function TerrainViewerMock(
    {
      terrainData,
      summary,
      layers,
      processingState,
      onSelectLayer,
      onRemoveDerived,
      onRecomputeDerived,
      onProbeSelectionChange,
      sessionView,
      surfaceOnly,
      settings,
      onReportCaptureReadinessChange,
    }: {
      terrainData: {
        id: string;
        name: string;
        provenance: { classification: string };
        warnings: string[];
      } | null;
      summary: { validCellCount: number; missingCellCount: number } | null;
      layers: readonly {
        id: string;
        provenance: { classification: string };
      }[];
      processingState: {
        kind: string;
        targetDerivedLayerId: string;
      } | null;
      onSelectLayer: (id: string) => void;
      onRemoveDerived: (id: string) => void;
      onRecomputeDerived: (id: string) => void;
      onProbeSelectionChange: (
        cell: { readonly row: number; readonly column: number } | null,
      ) => void;
      sessionView?: { readonly kind: string; readonly viewMode: string } | null;
      surfaceOnly?: boolean;
      settings: { readonly viewMode: string };
      onReportCaptureReadinessChange?: (ready: boolean) => void;
    },
    ref,
  ) {
    useImperativeHandle(ref, () => ({
      captureTerrainForReport: () => {
        throw new Error('The App coordinator test did not configure a report capture.');
      },
    }));
    return (
      <div>
        <span>Active layer: {terrainData?.name ?? 'none'}</span>
        <span>Provenance: {terrainData?.provenance.classification ?? 'none'}</span>
        <span>
          Summary: {summary?.validCellCount ?? 0} valid / {summary?.missingCellCount ?? 0} missing
        </span>
        {!surfaceOnly ? (
          <>
            <button type="button" onClick={() => onReportCaptureReadinessChange?.(true)}>
              Mark ordinary viewer ready
            </button>
            <button type="button" onClick={() => onReportCaptureReadinessChange?.(false)}>
              Mark ordinary viewer unavailable
            </button>
          </>
        ) : null}
        <button
          type="button"
          disabled={!terrainData}
          onClick={() => onProbeSelectionChange({ row: 1, column: 1 })}
        >
          Lock source cell
        </button>
        <span>
          Processing:{' '}
          {processingState
            ? `${processingState.kind}:${processingState.targetDerivedLayerId}`
            : 'none'}
        </span>
        <span>
          Viewer integration: surface-only {String(Boolean(surfaceOnly))}; session{' '}
          {sessionView?.kind ?? 'none'}; effective {sessionView?.viewMode ?? settings.viewMode};
          persisted {settings.viewMode}
        </span>
        {terrainData?.warnings.map((warning) => (
          <span key={warning}>{warning}</span>
        ))}
        {layers.find((layer) => layer.provenance.classification === 'Derived') ? (
          <>
            <button
              type="button"
              onClick={() => {
                const derived = layers.find(
                  (layer) => layer.provenance.classification === 'Derived',
                );
                if (derived) onRemoveDerived(derived.id);
              }}
            >
              Viewer Remove Derived
            </button>
            <button
              type="button"
              onClick={() => {
                const derived = layers.find(
                  (layer) => layer.provenance.classification === 'Derived',
                );
                if (derived) onRecomputeDerived(derived.id);
              }}
            >
              Viewer Recompute Derived
            </button>
            <button
              type="button"
              onClick={() => {
                const derived = layers.find(
                  (layer) => layer.provenance.classification === 'Derived',
                );
                if (derived) onSelectLayer(derived.id);
              }}
            >
              Viewer Select Derived
            </button>
          </>
        ) : null}
      </div>
    );
  }),
}));
vi.mock('../../src/components/ParcelManager', () => ({
  default: ({
    selectedSourceCell,
    renderTerrainEditSurface,
    onRequestGraphicalEdit,
    onReleaseGraphicalEdit,
  }: {
    selectedSourceCell: { readonly row: number; readonly column: number } | null;
    renderTerrainEditSurface?: (request: {
      readonly editSessionId: string;
      readonly orthographicNorthUpRequested: boolean;
      readonly onSessionViewReady: (sessionId: string) => void;
    }) => ReactNode;
    onRequestGraphicalEdit?: (sessionId: string) => boolean;
    onReleaseGraphicalEdit?: (sessionId: string) => void;
  }) => {
    const [editing, setEditing] = useState(false);
    const [numericEditing, setNumericEditing] = useState(false);
    const editSessionId = 'app-integrated-edit';
    const numericEditSessionId = 'app-integrated-numeric-edit';
    return (
      <div>
        Parcels · Selected snap cell:{' '}
        {selectedSourceCell ? `${selectedSourceCell.row},${selectedSourceCell.column}` : 'none'}
        <button
          type="button"
          onClick={() => {
            if (onRequestGraphicalEdit?.(editSessionId) ?? true) setEditing(true);
          }}
        >
          Begin mocked graphical parcel edit
        </button>
        <button
          type="button"
          onClick={() => {
            if (onRequestGraphicalEdit?.(numericEditSessionId) ?? true) setNumericEditing(true);
          }}
        >
          Begin mocked numeric parcel edit
        </button>
        {editing ? (
          <button
            type="button"
            onClick={() => {
              onReleaseGraphicalEdit?.(editSessionId);
              setEditing(false);
            }}
          >
            Cancel mocked graphical parcel edit
          </button>
        ) : null}
        {numericEditing ? (
          <button
            type="button"
            onClick={() => {
              onReleaseGraphicalEdit?.(numericEditSessionId);
              setNumericEditing(false);
            }}
          >
            Cancel mocked numeric parcel edit
          </button>
        ) : null}
        {renderTerrainEditSurface?.({
          editSessionId,
          orthographicNorthUpRequested: true,
          onSessionViewReady: () => undefined,
        })}
      </div>
    );
  },
}));
vi.mock('../../src/components/NotesPanel', () => ({ default: () => <div>Notes</div> }));
vi.mock('../../src/components/AnalyticsPanel', () => ({ default: () => <div>Summary panel</div> }));

import { interpolateMissingElevations } from '../../src/domain/analysis';
import { createInterpolationPreview } from '../../src/domain/interpolationPreview';
import { copyProjectWithNewIdentity, type LandProject } from '../../src/domain/project';
import { createTerrainDataset } from '../../src/domain/terrain';
import {
  resetTerrainStatisticsCache,
  terrainStatisticsComputationCount,
} from '../../src/domain/terrainStatisticsCache';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { exportProjectBundle } from '../../src/persistence/projectBundle';
import type { ProjectImportOptions } from '../../src/persistence/projectRepository';
import { ProjectProvider } from '../../src/state/ProjectContext';
import App, { ProjectWorkspace } from '../../src/App';
import { createProjectFixture } from '../helpers/projectFixture';

describe('trustworthy terrain workflow', () => {
  beforeEach(() => {
    resetTerrainStatisticsCache();
    workerMock.interpolate.mockReset();
    workerMock.preview.mockReset();
    workerMock.interpolate.mockImplementation(async (source, options) => {
      options?.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return interpolateMissingElevations(source, {
        maxIterations: options?.maxIterations,
        minimumNeighbors: options?.minimumNeighbors,
        generatedAt: '2026-07-26T00:00:01.000Z',
      });
    });
    workerMock.preview.mockImplementation(async (source, options) => {
      const result = await workerMock.interpolate(source, {
        signal: options.signal,
        onProgress: options.onProgress,
        maxIterations: options.methodParameters?.maxIterations,
        minimumNeighbors: options.methodParameters?.minimumNeighbors,
      });
      if (options.signal?.aborted) {
        const error = new Error('cancelled');
        error.name = 'AbortError';
        throw error;
      }
      return createInterpolationPreview(source, result, options.ownership);
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0));
      return 1;
    });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
  });

  it('disables gap filling until a loaded layer has explicit gaps', async () => {
    const user = userEvent.setup();
    render(
      <Suspense fallback="loading">
        <App />
      </Suspense>,
    );
    const fillButton = screen.getByRole('button', { name: 'Fill Elevation Gaps' });

    expect(fillButton).toBeDisabled();
    await createProject(user);
    await user.click(screen.getByRole('button', { name: 'Load sample' }));
    expect(fillButton).toBeDisabled();
  });

  it('disables terrain and editor controls while a project bundle Import is active', async () => {
    const gate = deferred<void>();
    class DelayedImportRepository extends MemoryProjectRepository {
      override async import(
        bundle: Uint8Array,
        options: ProjectImportOptions,
      ): Promise<LandProject> {
        await gate.promise;
        return super.import(bundle, options);
      }
    }
    const repository = new DelayedImportRepository();
    const source = createProjectFixture();
    const incoming = copyProjectWithNewIdentity(source, 'Incoming locked workspace', {
      id: () => 'incoming-locked-workspace',
      clock: () => '2026-07-28T00:00:00.000Z',
    });
    await repository.create(source);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository} confirmUnsavedChanges={() => true}>
        <ProjectWorkspace />
      </ProjectProvider>,
    );
    await user.selectOptions(await screen.findByLabelText('Local projects'), source.id);
    await user.click(screen.getByRole('button', { name: 'Open Local Project' }));

    await user.upload(
      screen.getByLabelText('Choose project bundle'),
      projectBundleFile(
        exportProjectBundle(incoming, '2026-07-28T01:00:00.000Z'),
        'incoming.ltwproj',
      ),
    );

    expect(screen.getByText('Validating and importing project bundle…')).toBeVisible();
    expect(screen.getByLabelText('Choose terrain file')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Load sample' })).toBeDisabled();
    expect(screen.getByLabelText('Active terrain layer')).toBeDisabled();

    gate.resolve();
    await waitFor(() =>
      expect(screen.getAllByText('Incoming locked workspace').length).toBeGreaterThan(0),
    );
  });

  it('shows import summary/warnings, creates a derived layer, and switches back to source', async () => {
    const user = userEvent.setup();
    render(
      <Suspense fallback="loading">
        <App />
      </Suspense>,
    );
    await createProject(user);
    const file = new File(
      [
        JSON.stringify({
          schemaVersion: 1,
          type: 'terrain-grid',
          name: 'Gap fixture',
          width: 3,
          height: 3,
          elevations: [1, 2, 3, 4, null, 6, 7, 8, 9],
        }),
      ],
      'gap.json',
      { type: 'application/json' },
    );

    await user.upload(screen.getByLabelText('Choose terrain file'), file);

    await screen.findByText('Active layer: Gap fixture');
    // One scan belongs to the untrusted import result and one to the
    // defensively copied project terrain. App does not scan the active copy
    // twice for activeSummary and missingCellCount.
    expect(terrainStatisticsComputationCount()).toBe(2);
    expect(screen.getByText('Summary: 8 valid / 1 missing')).toBeInTheDocument();
    expect(screen.getByText(/CRS is unknown/)).toBeInTheDocument();
    const fillButton = screen.getByRole('button', { name: 'Fill Elevation Gaps' });
    expect(fillButton).toBeEnabled();

    await runGapPreviewAndCommit(user, fillButton);
    await screen.findByText('Active layer: Gap fixture — Filled gaps');
    expect(screen.getByText('Provenance: Derived')).toBeInTheDocument();
    expect(screen.getByText(/Committed exact iterative-four-neighbor-mean preview/)).toBeVisible();
    expect(fillButton).toBeDisabled();

    await user.selectOptions(
      screen.getByLabelText('Active terrain layer'),
      screen.getByRole('option', {
        name: 'Imported: Gap fixture',
      }),
    );
    await waitFor(() => expect(screen.getByText('Provenance: Imported')).toBeInTheDocument());
    expect(fillButton).toBeEnabled();
  });

  it('does not expose a source-cell selection after terrain replacement while the viewer is unmounted', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(screen.getByLabelText('Choose terrain file'), gapFile('first.json', 'First'));
    await screen.findByText('Active layer: First');
    await user.click(screen.getByRole('button', { name: 'Lock source cell' }));
    await user.click(screen.getByRole('button', { name: 'Parcels' }));
    expect(await screen.findByText(/Selected snap cell: 1,1/)).toBeVisible();

    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('replacement.json', 'Replacement'),
    );

    expect(await screen.findByText(/Selected snap cell: none/)).toBeVisible();
    expect(screen.getByRole('option', { name: 'Imported: Replacement' })).toHaveProperty(
      'selected',
      true,
    );
  });

  it('binds parcel editing to a session-local TerrainViewer surface without persisting 2D mode', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('integrated-viewer.json', 'Integrated viewer'),
    );
    await screen.findByText('Active layer: Integrated viewer');

    await user.click(screen.getByRole('button', { name: 'Parcels' }));

    expect(
      await screen.findByText(
        /Viewer integration: surface-only true; session parcel-edit; effective orthographic-2d; persisted perspective-3d/,
      ),
    ).toBeVisible();
  });

  it.each(['Land records', 'Analytics', 'Parcels'])(
    'switches from %s to the ordinary terrain viewer and waits for readiness before Reports open',
    async (panelName) => {
      const user = userEvent.setup();
      render(<App />);
      await createProject(user);
      await user.upload(
        screen.getByLabelText('Choose terrain file'),
        gapFile('report-ready.json', 'Report ready'),
      );
      await screen.findByText('Active layer: Report ready');
      await user.click(screen.getByRole('button', { name: panelName }));

      await user.click(screen.getByRole('button', { name: 'Reports' }));

      expect(
        screen.getByText(/Preparing the ordinary terrain viewer for a truthful report capture/i),
      ).toBeVisible();
      expect(
        screen.queryByRole('heading', { name: 'Provenance-bearing report' }),
      ).not.toBeInTheDocument();
      expect(screen.getByText(/surface-only false; session none/)).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Mark ordinary viewer ready' }));
      expect(
        await screen.findByRole(
          'heading',
          { name: 'Provenance-bearing report' },
          { timeout: 15_000 },
        ),
      ).toBeVisible();
    },
  );

  it('cancels report preparation when the ordinary viewer never becomes ready and releases its exact owner', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('never-ready-report.json', 'Never-ready report source'),
    );
    await screen.findByText('Active layer: Never-ready report source');
    await user.click(screen.getByRole('button', { name: 'Land records' }));
    await user.click(screen.getByRole('button', { name: 'Reports' }));
    await user.click(screen.getByRole('button', { name: 'Mark ordinary viewer unavailable' }));

    expect(
      screen.getByText(/Preparing the ordinary terrain viewer for a truthful report capture/i),
    ).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Provenance-bearing report' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel report preparation' }));

    expect(
      screen.queryByText(/Preparing the ordinary terrain viewer for a truthful report capture/i),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Parcels' }));
    expect(await screen.findByText(/Parcels · Selected snap cell:/)).toBeVisible();

    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('post-cancel-report.json', 'Post-cancel terrain replacement'),
    );
    expect(
      await screen.findByRole('option', { name: 'Imported: Post-cancel terrain replacement' }),
    ).toHaveProperty('selected', true);
  });

  it('rejects Reports while a graphical parcel edit owns the transient viewer', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('parcel-report-guard.json', 'Parcel report guard'),
    );
    await screen.findByText('Active layer: Parcel report guard');
    await user.click(screen.getByRole('button', { name: 'Parcels' }));
    await user.click(screen.getByRole('button', { name: 'Begin mocked graphical parcel edit' }));

    await user.click(screen.getByRole('button', { name: 'Reports' }));

    expect(screen.getByText(/active parcel edit before opening Reports/i)).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Provenance-bearing report' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cancel mocked graphical parcel edit' }),
    ).toBeVisible();
  });

  it('rejects Reports while a numeric parcel-coordinate draft owns the workspace', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('numeric-parcel-report-guard.json', 'Numeric parcel report guard'),
    );
    await screen.findByText('Active layer: Numeric parcel report guard');
    await user.click(screen.getByRole('button', { name: 'Parcels' }));
    await user.click(screen.getByRole('button', { name: 'Begin mocked numeric parcel edit' }));

    await user.click(screen.getByRole('button', { name: 'Reports' }));

    expect(screen.getByText(/active parcel edit before opening Reports/i)).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Provenance-bearing report' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel mocked numeric parcel edit' })).toBeVisible();
  });

  it('rejects Reports while an interpolation preview owns terrain state', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('interpolation-report-guard.json', 'Interpolation report guard'),
    );
    await user.click(screen.getByRole('button', { name: 'Fill Elevation Gaps' }));
    expect(
      await screen.findByRole('heading', { name: /interpolation preview/i }, { timeout: 15_000 }),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Reports' }));

    expect(screen.getByText(/active interpolation preview before opening Reports/i)).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Provenance-bearing report' }),
    ).not.toBeInTheDocument();
  });

  it('keeps report ownership while parcel-panel and terrain-replacement starts are attempted', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('report-owner-source.json', 'Report owner source'),
    );
    await screen.findByText('Active layer: Report owner source');
    await user.click(screen.getByRole('button', { name: 'Reports' }));
    await user.click(screen.getByRole('button', { name: 'Mark ordinary viewer ready' }));
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Provenance-bearing report' },
        { timeout: 15_000 },
      ),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Parcels' }));
    expect(screen.getByText(/active report workspace before changing panels/i)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Begin mocked graphical parcel edit' }),
    ).not.toBeInTheDocument();

    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('report-owner-replacement.json', 'Forbidden report replacement'),
    );
    expect(
      await screen.findByText(/active report workspace before replacing terrain/i),
    ).toBeVisible();
    expect(screen.getByText('Active layer: Report owner source')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Provenance-bearing report' })).toBeVisible();
  });

  it('closes an open report workspace when the project session is replaced', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user, 'First report project');
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('session-report.json', 'Session report'),
    );
    await user.click(screen.getByRole('button', { name: 'Reports' }));
    await user.click(screen.getByRole('button', { name: 'Mark ordinary viewer ready' }));
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Provenance-bearing report' },
        { timeout: 15_000 },
      ),
    ).toBeVisible();

    await createProject(user, 'Replacement report project');

    expect(
      screen.queryByRole('heading', { name: 'Provenance-bearing report' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the interpolation preview open when the project command rejects its provenance', async () => {
    const user = userEvent.setup();
    workerMock.preview.mockImplementationOnce(async (source, options) => {
      const result = interpolateMissingElevations(source, {
        methodId: options.methodId,
        methodParameters: options.methodParameters,
        generatedAt: '2026-07-26T00:00:01.000Z',
      });
      if (result.dataset.provenance.classification !== 'Derived') {
        throw new Error('Expected a Derived fixture.');
      }
      const rejectedDataset = createTerrainDataset({
        ...result.dataset,
        crs: {
          status: 'unsupported',
          reason: 'Synthetic incompatible project spatial reference.',
          raw: { fixture: 'project-command-rejection' },
        },
      });
      return createInterpolationPreview(
        source,
        { ...result, dataset: rejectedDataset },
        options.ownership,
      );
    });
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('reject.json', 'Reject'),
    );
    await user.click(screen.getByRole('button', { name: 'Fill Elevation Gaps' }));
    await startCurrentPreview(user);
    expect(await screen.findByLabelText('Interpolation preview summary')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Commit Derived Layer' }));

    expect(screen.getByLabelText('Interpolation preview summary')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Commit Derived Layer' })).toBeEnabled();
    expect(screen.getAllByText(/project rejected the Derived preview/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole('option', { name: /Derived:/ })).not.toBeInTheDocument();
  });

  it('removes an active Derived layer with safe source fallback and recomputes without duplicates', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(screen.getByLabelText('Choose terrain file'), gapFile('layer.json', 'Layer'));
    await runGapPreviewAndCommit(user);
    await screen.findByText('Active layer: Layer — Filled gaps');

    await user.click(screen.getByRole('button', { name: 'Viewer Recompute Derived' }));
    await runCurrentPreviewAndCommit(user);
    expect(
      await screen.findByText(/Committed exact iterative-four-neighbor-mean preview/),
    ).toBeVisible();
    expect(screen.getAllByRole('option', { name: /Derived: Layer — Filled gaps/ })).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Viewer Remove Derived' }));
    await waitFor(() => expect(screen.getByText('Active layer: Layer')).toBeVisible());
    expect(screen.queryByRole('option', { name: /Derived:/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Imported source terrain was retained/)).toBeVisible();
  });

  it('keeps invalid import errors visible and accessible', async () => {
    const user = userEvent.setup();
    render(
      <Suspense fallback="loading">
        <App />
      </Suspense>,
    );
    await createProject(user);
    const file = new File(['{"width": 2, "height": 2, "elevations": [1]}'], 'bad.json', {
      type: 'application/json',
    });

    await user.upload(screen.getByLabelText('Choose terrain file'), file);

    expect(await screen.findByRole('alert')).toHaveTextContent('expected 4');
    expect(screen.getByText('Active layer: none')).toBeInTheDocument();
  });

  it('clears a prior import error when the deterministic sample is loaded', async () => {
    const user = userEvent.setup();
    render(
      <Suspense fallback="loading">
        <App />
      </Suspense>,
    );
    await createProject(user);
    const file = new File(['{"width": 2, "height": 2, "elevations": [1]}'], 'bad.json', {
      type: 'application/json',
    });

    await user.upload(screen.getByLabelText('Choose terrain file'), file);
    expect(await screen.findByRole('alert')).toHaveTextContent('expected 4');

    await user.click(screen.getByRole('button', { name: 'Load sample' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(/Loaded the deterministic sample/)).toBeVisible();
    expect(screen.getByText('Active layer: Deterministic sample terrain')).toBeInTheDocument();
  });

  it('paints working state before completion and cancels after the worker starts', async () => {
    const user = userEvent.setup();
    let sourceElevations: readonly number[] = [];
    let sourceMask: readonly boolean[] = [];
    workerMock.interpolate.mockImplementation((source, options) => {
      sourceElevations = source.elevations;
      sourceMask = source.noData.mask;
      options?.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener(
          'abort',
          () => {
            const error = new Error('cancelled');
            error.name = 'AbortError';
            reject(error);
          },
          { once: true },
        );
      });
    });
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('cancel.json', 'Cancel'),
    );

    await user.click(screen.getByRole('button', { name: 'Fill Elevation Gaps' }));
    await startCurrentPreview(user);
    expect(await screen.findByText(/worker started/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel gap filling' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Cancel gap filling' }));
    expect(await screen.findByText(/cancelled\. No derived layer was created/i)).toBeVisible();
    expect(screen.getByText('Provenance: Imported')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Derived:/ })).not.toBeInTheDocument();
    expect(sourceElevations).toEqual([1, 2, 3, 4, Number.NaN, 6, 7, 8, 9]);
    expect(sourceMask).toEqual([false, false, false, false, true, false, false, false, false]);
  });

  it('ignores a stale worker result after a replacement import', async () => {
    const user = userEvent.setup();
    let resolveFirst:
      ((result: ReturnType<typeof interpolateMissingElevations>) => void) | undefined;
    workerMock.interpolate.mockImplementationOnce(
      (source, options) =>
        new Promise((resolve) => {
          options?.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
          resolveFirst = resolve;
        }),
    );
    render(<App />);
    await createProject(user);
    await user.upload(screen.getByLabelText('Choose terrain file'), gapFile('first.json', 'First'));
    await user.click(screen.getByRole('button', { name: 'Fill Elevation Gaps' }));
    await startCurrentPreview(user);
    await screen.findByText(/worker started/i);

    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('replacement.json', 'Replacement'),
    );
    expect(await screen.findByText('Active layer: Replacement')).toBeVisible();

    const originalSource = (await import('../../src/domain/import')).parseTerrainJson(
      gapJson('First'),
      {
        filename: 'first.json',
        importedAt: '2026-07-26T00:00:00.000Z',
      },
    ).dataset;
    resolveFirst?.(
      interpolateMissingElevations(originalSource, {
        generatedAt: '2026-07-26T00:00:01.000Z',
      }),
    );

    await waitFor(() => expect(screen.getByText('Active layer: Replacement')).toBeVisible());
    expect(screen.queryByRole('option', { name: /First — Filled gaps/ })).not.toBeInTheDocument();
  });

  it('shows worker failures as accessible errors without adding a derived layer', async () => {
    const user = userEvent.setup();
    workerMock.interpolate.mockRejectedValueOnce(new Error('Synthetic worker failure'));
    render(<App />);
    await createProject(user);
    await user.upload(screen.getByLabelText('Choose terrain file'), gapFile('error.json', 'Error'));
    await user.click(screen.getByRole('button', { name: 'Fill Elevation Gaps' }));
    await startCurrentPreview(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('Synthetic worker failure');
    expect(screen.getByText('Provenance: Imported')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Derived:/ })).not.toBeInTheDocument();
  });

  it('serializes an initial preview against Derived removal and replaces the deterministic target on commit', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(screen.getByLabelText('Choose terrain file'), gapFile('race.json', 'Race'));
    await runGapPreviewAndCommit(user);
    await screen.findByText('Active layer: Race — Filled gaps');
    await user.selectOptions(
      screen.getByLabelText('Active terrain layer'),
      screen.getByRole('option', { name: 'Imported: Race' }),
    );

    const resultGate = deferred<ReturnType<typeof interpolateMissingElevations>>();
    let deferredSource: Parameters<typeof interpolateMissingElevations>[0] | null = null;
    workerMock.interpolate.mockImplementationOnce((source, options) => {
      deferredSource = source;
      options?.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return resultGate.promise;
    });
    await user.click(screen.getByRole('button', { name: 'Fill Elevation Gaps' }));
    await startCurrentPreview(user);
    expect(await screen.findByText(/Processing: initial-fill:/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Viewer Remove Derived' }));
    expect(screen.getByText(/Processing: initial-fill:/)).toBeVisible();
    expect(
      screen.getAllByRole('option', { name: /Derived: Race — Filled gaps/ }).length,
    ).toBeGreaterThan(0);
    if (!deferredSource) throw new Error('worker source was not captured');
    resultGate.resolve(
      interpolateMissingElevations(deferredSource, {
        generatedAt: '2026-07-26T00:00:01.000Z',
      }),
    );
    await commitCurrentPreview(user);
    expect(screen.getAllByRole('option', { name: /Derived: Race — Filled gaps/ })).toHaveLength(1);
  });

  it('rejects conflicting recompute and layer selection while an initial fill is active', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('serialized.json', 'Serialized'),
    );
    await runGapPreviewAndCommit(user);
    await screen.findByText('Active layer: Serialized — Filled gaps');
    await user.selectOptions(
      screen.getByLabelText('Active terrain layer'),
      screen.getByRole('option', { name: 'Imported: Serialized' }),
    );

    const resultGate = deferred<ReturnType<typeof interpolateMissingElevations>>();
    let deferredSource: Parameters<typeof interpolateMissingElevations>[0] | null = null;
    workerMock.interpolate.mockImplementationOnce((source, options) => {
      deferredSource = source;
      options?.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return resultGate.promise;
    });
    await user.click(screen.getByRole('button', { name: 'Fill Elevation Gaps' }));
    await startCurrentPreview(user);
    await screen.findByText(/Processing: initial-fill:/);
    const callCount = workerMock.interpolate.mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'Viewer Recompute Derived' }));
    expect(screen.getByRole('alert')).toHaveTextContent('already running');
    expect(workerMock.interpolate).toHaveBeenCalledTimes(callCount);
    await user.click(screen.getByRole('button', { name: 'Viewer Select Derived' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Layer switching is unavailable');
    expect(screen.getByText('Active layer: Serialized')).toBeVisible();

    if (!deferredSource) throw new Error('worker source was not captured');
    resultGate.resolve(
      interpolateMissingElevations(deferredSource, {
        generatedAt: '2026-07-26T00:00:01.000Z',
      }),
    );
    await commitCurrentPreview(user);
    await screen.findByText('Active layer: Serialized — Filled gaps');
    expect(
      screen.getAllByRole('option', { name: /Derived: Serialized — Filled gaps/ }),
    ).toHaveLength(1);
  });

  it('blocks Derived removal during recompute, then permits removal after cancellation settles', async () => {
    const user = userEvent.setup();
    render(<App />);
    await createProject(user);
    await user.upload(
      screen.getByLabelText('Choose terrain file'),
      gapFile('recompute-race.json', 'Recompute race'),
    );
    await runGapPreviewAndCommit(user);
    await screen.findByText('Active layer: Recompute race — Filled gaps');

    const resultGate = deferred<ReturnType<typeof interpolateMissingElevations>>();
    let deferredSource: Parameters<typeof interpolateMissingElevations>[0] | null = null;
    workerMock.interpolate.mockImplementationOnce((source, options) => {
      deferredSource = source;
      options?.onProgress?.({ stage: 'started', iteration: 0, changedCellCount: 0 });
      return resultGate.promise;
    });
    await user.click(screen.getByRole('button', { name: 'Viewer Recompute Derived' }));
    await startCurrentPreview(user);
    expect(await screen.findByText(/Processing: recompute:/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Viewer Remove Derived' }));
    expect(screen.getAllByRole('option', { name: /Derived:/ }).length).toBeGreaterThan(0);
    expect(screen.getByText(/Processing: recompute:/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Cancel gap filling' }));

    if (!deferredSource) throw new Error('worker source was not captured');
    resultGate.resolve(
      interpolateMissingElevations(deferredSource, {
        generatedAt: '2026-07-26T00:00:01.000Z',
      }),
    );
    expect(await screen.findByText(/Preview cancelled/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Viewer Remove Derived' }));
    await waitFor(() => expect(screen.queryByRole('option', { name: /Derived:/ })).toBeNull());
    expect(screen.getByText('Active layer: Recompute race')).toBeVisible();
  });
});

async function startCurrentPreview(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(
    await screen.findByRole(
      'button',
      { name: /^Preview(?: recomputation)?$/ },
      { timeout: 15_000 },
    ),
  );
}

async function commitCurrentPreview(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await screen.findByLabelText('Interpolation preview summary');
  await user.click(screen.getByRole('button', { name: 'Commit Derived Layer' }));
}

async function runCurrentPreviewAndCommit(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await startCurrentPreview(user);
  await commitCurrentPreview(user);
}

async function runGapPreviewAndCommit(
  user: ReturnType<typeof userEvent.setup>,
  trigger = screen.getByRole('button', { name: 'Fill Elevation Gaps' }),
): Promise<void> {
  await user.click(trigger);
  await runCurrentPreviewAndCommit(user);
}

async function createProject(
  user: ReturnType<typeof userEvent.setup>,
  name = 'Terrain test project',
): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'New Project' }));
  await user.type(screen.getByLabelText('Project name'), name);
  await user.click(screen.getByRole('button', { name: 'Create Project' }));
  await screen.findByText(name);
}

function gapFile(filename: string, name: string): File {
  return new File([gapJson(name)], filename, { type: 'application/json' });
}

function gapJson(name: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    type: 'terrain-grid',
    name,
    width: 3,
    height: 3,
    elevations: [1, 2, 3, 4, null, 6, 7, 8, 9],
  });
}

function projectBundleFile(bytes: Uint8Array, name: string): File {
  const file = new File([bytes], name, {
    type: 'application/vnd.land-terrain-workspace.project',
  });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.slice().buffer,
  });
  return file;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
