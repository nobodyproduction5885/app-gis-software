import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import { createOperationalFeature } from '../../src/domain/operationalFeature';
import {
  CORRECTION_TIME,
  correctionReference,
} from '../helpers/operationalReviewCorrectionFixture';
import OperationalMappingPanel, {
  type OperationalTerrainSurfaceRequest,
} from '../../src/components/OperationalMappingPanel';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';
import { createOperationalProjectFixture } from '../helpers/operationalFixture';
import { buildOperationalGeoJsonImportReview } from '../../src/domain/operationalGeoJson';
import type {
  OperationalImportWorkerLike,
  OperationalImportWorkerResponse,
  OperationalImportWorkerStartRequest,
} from '../../src/services/operationalImportWorkerClient';

function inProcessOperationalWorker(): OperationalImportWorkerLike {
  let terminated = false;
  const worker: OperationalImportWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const request = message as OperationalImportWorkerStartRequest;
      queueMicrotask(() => {
        if (terminated) return;
        const binding = {
          requestId: request.requestId,
          importRunId: request.importRunId,
          projectId: request.projectId,
          projectSessionGeneration: request.projectSessionGeneration,
          projectContentRevision: request.projectContentRevision,
          sourceContract: request.sourceContract,
        };
        try {
          const review = buildOperationalGeoJsonImportReview({
            filename: request.filename,
            bytes: new Uint8Array(request.bytes),
            sourceContract: request.sourceContract,
            context: request.context,
            deadlineMs: request.deadlineMs,
            onSourceFingerprint: (sourceFingerprint) => {
              worker.onmessage?.({
                data: { type: 'started', ...binding, sourceFingerprint },
              } as MessageEvent<OperationalImportWorkerResponse>);
            },
          });
          worker.onmessage?.({
            data: {
              type: 'complete',
              ...binding,
              sourceFingerprint: review.sourceFingerprint,
              review,
              metrics: {
                workerDurationMs: 1,
                transferredBytes: request.transferredBytes,
                estimatedPeakAllocationBytes: review.budget.estimatedDecodedAllocationBytes,
              },
            },
          } as MessageEvent<OperationalImportWorkerResponse>);
        } catch (error) {
          worker.onerror?.({ message: String(error) } as ErrorEvent);
        }
      });
    },
    terminate() {
      terminated = true;
    },
  };
  return worker;
}

function factories() {
  let id = 0;
  let minute = 0;
  return {
    id: () => `panel-${++id}`,
    clock: () => `2026-08-28T14:${String(minute++).padStart(2, '0')}:00.000Z`,
  };
}

function Harness({
  onRequestEdit,
  onReleaseEdit,
}: {
  readonly onRequestEdit: (id: string) => boolean;
  readonly onReleaseEdit: (id: string) => void;
}) {
  const state = useProjectState();
  const actions = useProjectActions();
  const project = state.project;
  const activeTerrain =
    project?.terrainLayers.find((terrain) => terrain.id === project.activeTerrainLayerId) ?? null;
  return (
    <>
      <button type="button" onClick={() => void actions.openProject('project-fixture')}>
        Open fixture
      </button>
      <button type="button" onClick={() => void actions.saveProject()}>
        Save fixture
      </button>
      <button
        type="button"
        onClick={() => {
          if (project)
            actions.updateOperationalLayer(project.operationalFeatureLayers[0].id, {
              description: project.operationalFeatureLayers[0].description + ' changed',
            });
        }}
      >
        Change content
      </button>
      <output data-testid="feature-tags">
        {JSON.stringify(project?.operationalFeatures[0]?.tags)}
      </output>
      <output data-testid="project-updated-at">{project?.updatedAt}</output>
      <output data-testid="feature-count">{project?.operationalFeatures.length ?? 0}</output>
      <output data-testid="geometry-fingerprints">
        {project?.operationalFeatures.map((feature) => feature.geometryFingerprint).join('|') ?? ''}
      </output>
      {project ? (
        <OperationalMappingPanel
          activeTerrain={activeTerrain}
          displayGrid={{ sourceColumnIndices: [0, 1], sourceRowIndices: [0, 1] }}
          selectedTerrainCoordinate={[500_000, 4_100_000]}
          onRequestEdit={onRequestEdit}
          onReleaseEdit={onReleaseEdit}
          operationalImportWorkerFactory={inProcessOperationalWorker}
          renderTerrainSurface={(request) => <TerrainSurface request={request} />}
        />
      ) : null}
    </>
  );
}

function TerrainSurface({ request }: { readonly request: OperationalTerrainSurfaceRequest }) {
  return (
    <div>
      <output data-testid="surface-visible-count">{request.visibleFeatureIds.size}</output>
      {request.editSession ? (
        <button
          type="button"
          onClick={() => request.editSession?.onCoordinate([500_000, 4_100_000])}
        >
          Place from terrain
        </button>
      ) : (
        <span>Ordinary operational surface</span>
      )}
    </div>
  );
}

async function setup(project = createOperationalProjectFixture(), fixedClock = false) {
  const repository = new MemoryProjectRepository();
  await repository.create(project);
  const onRequestEdit = vi.fn(() => true);
  const onReleaseEdit = vi.fn();
  const user = userEvent.setup();
  const rendered = render(
    <ProjectProvider
      repository={repository}
      factories={fixedClock ? { ...factories(), clock: () => CORRECTION_TIME } : factories()}
      confirmUnsavedChanges={() => true}
    >
      <Harness onRequestEdit={onRequestEdit} onReleaseEdit={onReleaseEdit} />
    </ProjectProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Open fixture' }));
  expect(await screen.findByRole('heading', { name: 'Operational mapping' })).toBeVisible();
  return { user, repository, onRequestEdit, onReleaseEdit, ...rendered };
}

describe('OperationalMappingPanel', () => {
  it('preserves literal comma/Unicode tags through Add, Remove, Cancel, geometry-only Save, and reopen', async () => {
    const base = createOperationalProjectFixture();
    const tags = ['north, access', '東京 🌿', 'multiple'];
    const project = createLandProject({
      ...base,
      operationalFeatures: [createOperationalFeature({ ...base.operationalFeatures[0], tags })],
    });
    const { user, repository } = await setup(project);
    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    expect(screen.getByRole('button', { name: 'Remove tag north, access' })).toBeVisible();
    await user.type(screen.getByLabelText('New feature tag'), 'new, literal');
    await user.click(screen.getByRole('button', { name: 'Add tag', exact: true }));
    await user.click(screen.getByRole('button', { name: 'Remove tag multiple' }));
    await user.click(screen.getByRole('button', { name: 'Cancel without saving' }));
    expect(screen.getByTestId('feature-tags').textContent).toBe(JSON.stringify(tags));
    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    await user.click(screen.getByRole('button', { name: 'Place from terrain' }));
    await user.click(screen.getByRole('button', { name: 'Save feature' }));
    expect(screen.getByTestId('feature-tags').textContent).toBe(JSON.stringify(tags));
    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    await user.type(screen.getByLabelText('New feature tag'), '  north, access  ');
    await user.click(screen.getByRole('button', { name: 'Add tag', exact: true }));
    expect(screen.getAllByRole('button', { name: 'Remove tag north, access' })).toHaveLength(1);
    await user.type(screen.getByLabelText('New feature tag'), 'new, literal');
    await user.click(screen.getByRole('button', { name: 'Add tag', exact: true }));
    await user.click(screen.getByRole('button', { name: 'Remove tag multiple' }));
    await user.click(screen.getByRole('button', { name: 'Save feature' }));
    const expected = ['north, access', '東京 🌿', 'new, literal'];
    expect(screen.getByTestId('feature-tags').textContent).toBe(JSON.stringify(expected));
    await user.click(screen.getByRole('button', { name: 'Save fixture' }));
    await waitFor(async () =>
      expect((await repository.load(project.id)).operationalFeatures[0].tags).toEqual(expected),
    );
    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    expect(screen.getByRole('button', { name: 'Remove tag north, access' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Remove tag 東京 🌿' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Remove tag new, literal' })).toBeVisible();
  });

  it('invalidates a prepared export when content changes with an unchanged updatedAt', async () => {
    const { user } = await setup(createOperationalProjectFixture(), true);
    await user.click(screen.getByRole('button', { name: 'Change content' }));
    const updatedAt = screen.getByTestId('project-updated-at').textContent;
    const exportButton = screen.getByRole('button', { name: 'Export to browser' });
    expect(exportButton).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Prepare export snapshot' }));
    expect(exportButton).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Change content' }));
    expect(screen.getByTestId('project-updated-at').textContent).toBe(updatedAt);
    expect(exportButton).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Prepare export snapshot' }));
    expect(exportButton).toBeEnabled();
    await user.selectOptions(screen.getByLabelText('Export scope'), 'selected-feature');
    expect(exportButton).toBeDisabled();
  });

  it('disables projected editing for recognized EPSG:4269 geographic identity', async () => {
    const project = createLandProject({
      id: 'project-fixture',
      name: 'Synthetic NAD83',
      spatialReference: correctionReference('EPSG:4269', 'degree'),
    });
    const { user } = await setup(project);
    await user.click(screen.getByRole('button', { name: 'Create layer' }));
    expect(screen.getByText(/geographic degree editing is disabled/i)).toBeVisible();
  });

  it('keeps filters presentation-only and commits a terrain-click edit only on Save', async () => {
    const { user, onRequestEdit, onReleaseEdit } = await setup();
    const fingerprintBefore = screen.getByTestId('geometry-fingerprints').textContent;
    expect(screen.getAllByText('North access road')[0]).toBeVisible();
    expect(screen.getByTestId('surface-visible-count')).toHaveTextContent('1');

    await user.selectOptions(screen.getByLabelText('Status'), 'archived');
    expect(screen.getByTestId('surface-visible-count')).toHaveTextContent('0');
    expect(screen.getByTestId('geometry-fingerprints')).toHaveTextContent(fingerprintBefore ?? '');
    await user.selectOptions(screen.getByLabelText('Status'), 'all');

    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    expect(onRequestEdit).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: /Transient LineString edit/i })).toBeVisible();
    const beforeTerrainClick = screen.getByTestId('geometry-fingerprints').textContent;
    await user.click(screen.getByRole('button', { name: 'Place from terrain' }));
    expect(screen.getByTestId('geometry-fingerprints')).toHaveTextContent(beforeTerrainClick ?? '');
    expect(screen.getByText(/3 coordinates/)).toBeVisible();
    expect(screen.getByText(/Snapped 0\.0 px to Selected terrain cell/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText(/2 coordinates/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Redo' }));
    expect(screen.getByText(/3 coordinates/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save feature' }));

    await waitFor(() =>
      expect(screen.getByTestId('geometry-fingerprints').textContent).not.toBe(beforeTerrainClick),
    );
    expect(onReleaseEdit).toHaveBeenCalledOnce();
    expect(screen.getByText(/Saved LineString with 3 audited coordinates/)).toBeVisible();
  });

  it('builds a non-mutating GeoJSON review and commits only after explicit confirmation', async () => {
    const { user, container } = await setup();
    const countBefore = screen.getByTestId('feature-count').textContent;
    const file = new File(
      [
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { name: 'Synthetic gate', category: 'gate', status: 'active' },
              geometry: { type: 'Point', coordinates: [-93, 37.046_222_475_908_61] },
            },
          ],
        }),
      ],
      'synthetic-operations.geojson',
      { type: 'application/geo+json' },
    );
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('Missing GeoJSON input');
    fireEvent.change(input, { target: { files: [file] } });

    expect(
      await screen.findByRole('heading', { name: 'Non-mutating import review' }),
    ).toBeVisible();
    expect(screen.getByTestId('feature-count')).toHaveTextContent(countBefore ?? '');
    expect(screen.getByText(/WGS84 lon\/lat/i)).toBeVisible();
    expect(screen.getByText(/1 source features → 1 normalized/i)).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Collision handling'), 'reject');
    await user.click(screen.getByRole('button', { name: 'Confirm atomic import' }));
    await waitFor(() => expect(screen.getByTestId('feature-count')).toHaveTextContent('2'));
    expect(screen.queryByRole('heading', { name: 'Non-mutating import review' })).toBeNull();
    expect(screen.getByText(/committed atomically/i)).toBeVisible();
  });

  it('cancels edit and import review without mutation', async () => {
    const { user, container, onReleaseEdit } = await setup();
    const fingerprint = screen.getByTestId('geometry-fingerprints').textContent;
    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    await user.click(screen.getByRole('button', { name: 'Place from terrain' }));
    await user.click(screen.getByRole('button', { name: 'Cancel without saving' }));
    expect(screen.getByTestId('geometry-fingerprints')).toHaveTextContent(fingerprint ?? '');
    expect(onReleaseEdit).toHaveBeenCalledOnce();

    const file = new File(
      [
        JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { name: 'Cancel me', category: 'custom' },
              geometry: { type: 'Point', coordinates: [-93, 37.046_222_475_908_61] },
            },
          ],
        }),
      ],
      'empty.geojson',
      { type: 'application/geo+json' },
    );
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('Missing GeoJSON input');
    fireEvent.change(input, { target: { files: [file] } });
    expect(
      await screen.findByRole('heading', { name: 'Non-mutating import review' }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel review' }));
    expect(screen.getByTestId('feature-count')).toHaveTextContent('1');
    expect(screen.getByText(/project remains unchanged/i)).toBeVisible();
  });

  it.each([
    ['Line width', '1', '8', '0', '9'],
    ['Point size', '4', '24', '3', '25'],
    ['Fill opacity', '0', '0.6', '-0.05', '0.65'],
  ])(
    'uses exact shared %s minimum/maximum and rejects values outside them',
    async (label, minimum, maximum, below, above) => {
      const { user } = await setup();
      const input = screen.getByLabelText(label) as HTMLInputElement;
      expect(input).toHaveAttribute('min', minimum);
      expect(input).toHaveAttribute('max', maximum);

      await user.clear(input);
      await user.type(input, minimum);
      await user.click(screen.getByRole('button', { name: 'Apply metadata/style' }));
      expect(screen.getByText('Layer metadata and display style updated.')).toBeVisible();

      await user.clear(input);
      await user.type(input, maximum);
      await user.click(screen.getByRole('button', { name: 'Apply metadata/style' }));
      expect(screen.getByText('Layer metadata and display style updated.')).toBeVisible();

      fireEvent.change(input, { target: { value: below } });
      await user.click(screen.getByRole('button', { name: 'Apply metadata/style' }));
      expect(screen.getByRole('alert')).toHaveTextContent(/must be between/i);

      fireEvent.change(input, { target: { value: above } });
      await user.click(screen.getByRole('button', { name: 'Apply metadata/style' }));
      expect(screen.getByRole('alert')).toHaveTextContent(/must be between/i);
    },
  );

  it('provides focus-visible keyboard placement, move, insert, delete, Save, and Escape', async () => {
    const { user, onReleaseEdit } = await setup();
    const fingerprintBefore = screen.getByTestId('geometry-fingerprints').textContent;
    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    const editor = screen.getByRole('application', {
      name: /graphical editor with visible keyboard cursor/i,
    });
    act(() => editor.focus());
    expect(editor).toHaveFocus();
    expect(document.getElementById('operational-keyboard-cursor-status')).toHaveAttribute(
      'aria-live',
      'polite',
    );
    expect(editor).toHaveAccessibleDescription(/Arrow keys move the cursor/i);

    fireEvent.keyDown(editor, { key: 'ArrowRight' });
    expect(screen.getByText(/Keyboard cursor at X/i)).toBeVisible();
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(screen.getByText(/Place\/append applied/i)).toBeVisible();
    expect(editor.closest('section')).toHaveAttribute(
      'data-operational-edit-coordinate-count',
      '3',
    );
    expect(screen.getByTestId('geometry-fingerprints')).toHaveTextContent(fingerprintBefore ?? '');

    await user.click(screen.getByRole('button', { name: 'Move vertex' }));
    expect(screen.getByText(/Move vertex selected/i)).toBeVisible();
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.keyDown(editor, { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(screen.getByText(/Move vertex applied/i)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Insert vertex' }));
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(editor.closest('section')).toHaveAttribute(
      'data-operational-edit-coordinate-count',
      '4',
    );

    await user.click(screen.getByRole('button', { name: 'Delete vertex' }));
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(editor.closest('section')).toHaveAttribute(
      'data-operational-edit-coordinate-count',
      '3',
    );
    expect(screen.getByTestId('geometry-fingerprints')).toHaveTextContent(fingerprintBefore ?? '');

    await user.click(screen.getByRole('button', { name: 'Save feature' }));
    await waitFor(() =>
      expect(screen.getByTestId('geometry-fingerprints').textContent).not.toBe(fingerprintBefore),
    );

    await user.click(screen.getByRole('button', { name: 'Edit selected' }));
    const reopened = screen.getByRole('application', {
      name: /graphical editor with visible keyboard cursor/i,
    });
    fireEvent.keyDown(reopened, { key: 'Escape' });
    expect(screen.queryByRole('application')).toBeNull();
    expect(onReleaseEdit).toHaveBeenCalled();
  });
});
