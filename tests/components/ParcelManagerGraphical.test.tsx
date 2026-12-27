import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import ParcelManager from '../../src/components/ParcelManager';
import { parseTerrainJson } from '../../src/domain/import';
import { deterministicLayerId } from '../../src/domain/provenance';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';

function GraphicalEditorMock(props: {
  projectId: string;
  projectContentRevision: number;
  projectSessionGeneration: number;
  viewMode: string;
  northUp: boolean;
  terrainSurface?: ReactNode;
  parcel: { id: string } | null;
  newParcelDraftId?: string;
  onRequestOrthographicNorthUp: () => void;
  onSave: (commit: {
    editSessionId: string;
    parcelId: string;
    isNewParcel: boolean;
    expectedProjectContentRevision: number;
    startingGeometryFingerprint: string | null;
    geometryFingerprint: string;
    polygon: readonly (readonly [number, number])[];
  }) => boolean;
  onCancel: (event: unknown) => void;
}) {
  return (
    <section aria-label="Graphical parcel editor mock">
      {props.terrainSurface}
      <output data-testid="graphical-view">{`${props.viewMode}:${props.northUp}`}</output>
      <output data-testid="graphical-project">{props.projectId}</output>
      <button type="button" onClick={props.onRequestOrthographicNorthUp}>
        Enter north-up edit view
      </button>
      <button
        type="button"
        onClick={() =>
          props.onSave({
            editSessionId: 'graphical-test',
            parcelId: props.parcel?.id ?? props.newParcelDraftId!,
            isNewParcel: props.parcel === null,
            expectedProjectContentRevision: props.projectContentRevision,
            startingGeometryFingerprint: null,
            geometryFingerprint: 'fnv1a64:graphical',
            polygon: [
              [0, 20],
              [10, 20],
              [10, 10],
              [0, 20],
            ],
          })
        }
      >
        Save graphical geometry
      </button>
      <button
        type="button"
        onClick={() =>
          props.onSave({
            editSessionId: 'graphical-test',
            parcelId: 'parcel-draft-domain-id-1',
            isNewParcel: true,
            expectedProjectContentRevision: props.projectContentRevision,
            startingGeometryFingerprint: null,
            geometryFingerprint: 'fnv1a64:duplicate',
            polygon: [
              [0, 20],
              [10, 20],
              [10, 10],
              [0, 20],
            ],
          })
        }
      >
        Save duplicate graphical geometry
      </button>
      <button type="button" onClick={() => props.onCancel({})}>
        Cancel graphical edit
      </button>
    </section>
  );
}

const terrain = parseTerrainJson(
  JSON.stringify({
    schemaVersion: 1,
    type: 'terrain-grid',
    name: 'Graphical projected grid',
    width: 3,
    height: 3,
    elevations: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    transform: [10, 0, 0, 0, -10, 20],
    crs: { identifier: 'EPSG:32615' },
    horizontalUnits: 'metres',
    elevationUnits: 'metres',
  }),
  { filename: 'graphical.json', importedAt: '2026-08-12T00:00:00.000Z' },
).dataset;

function Harness({
  onRequestGraphicalEdit,
  onReleaseGraphicalEdit,
}: {
  readonly onRequestGraphicalEdit?: (sessionId: string) => boolean;
  readonly onReleaseGraphicalEdit?: (sessionId: string) => void;
} = {}) {
  const state = useProjectState();
  const actions = useProjectActions();
  return (
    <>
      <button type="button" onClick={() => void actions.newProject('Graphical project')}>
        New test project
      </button>
      <button type="button" onClick={() => actions.setTerrainSource(terrain)}>
        Add terrain
      </button>
      <button
        type="button"
        onClick={() => {
          for (const [id, name] of [
            ['parcel-draft-domain-id-1', 'Legacy draft collision'],
            [deterministicLayerId('parcel-draft', 'domain-id:1'), 'Current draft collision'],
          ] as const) {
            actions.addParcel({
              id,
              name,
              status: 'active',
              polygon: [
                [0, 20],
                [5, 20],
                [5, 15],
                [0, 20],
              ],
            });
          }
        }}
      >
        Seed draft ID collisions
      </button>
      <output data-testid="dirty">{String(state.dirty)}</output>
      <output data-testid="persisted-view-mode">
        {state.project?.settings.viewMode ?? 'none'}
      </output>
      <output data-testid="parcel-count">{state.project?.parcels.length ?? 0}</output>
      <output data-testid="parcel-ids">
        {state.project?.parcels.map((parcel) => parcel.id).join('|') ?? ''}
      </output>
      <ParcelManager
        activeTerrain={state.project?.terrainLayers[0] ?? null}
        displayGrid={{ sourceColumnIndices: [0, 1, 2], sourceRowIndices: [0, 1, 2] }}
        selectedSourceCell={{ row: 1, column: 1 }}
        graphicalEditorComponent={GraphicalEditorMock}
        onRequestGraphicalEdit={onRequestGraphicalEdit}
        onReleaseGraphicalEdit={onReleaseGraphicalEdit}
        renderTerrainEditSurface={(request) => (
          <section
            aria-label="Actual TerrainViewer edit surface"
            data-requested={String(request.orthographicNorthUpRequested)}
          >
            Active rendered terrain surface
            {request.orthographicNorthUpRequested ? (
              <button
                type="button"
                onClick={() => request.onSessionViewReady(request.editSessionId)}
              >
                Confirm orthographic camera ready
              </button>
            ) : null}
          </section>
        )}
      />
    </>
  );
}

describe('ParcelManager graphical integration', () => {
  it('keeps drawing transient until explicit Save, then persists one stable parcel', async () => {
    const user = userEvent.setup();
    render(
      <ProjectProvider
        repository={new MemoryProjectRepository()}
        factories={{ id: () => 'domain-id', clock: () => '2026-08-12T00:00:00.000Z' }}
      >
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New test project' }));
    await user.click(screen.getByRole('button', { name: 'Add terrain' }));
    expect(screen.getByRole('button', { name: 'Draw Parcel Graphically' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Draw Parcel Graphically' }));
    expect(await screen.findByLabelText('Graphical parcel editor mock')).toBeVisible();
    expect(screen.getByTestId('parcel-count')).toHaveTextContent('0');
    expect(screen.getByTestId('graphical-view')).toHaveTextContent('perspective-3d:false');
    expect(screen.getByLabelText('Actual TerrainViewer edit surface')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Enter north-up edit view' }));
    expect(screen.getByTestId('graphical-view')).toHaveTextContent('perspective-3d:false');
    await user.click(screen.getByRole('button', { name: 'Confirm orthographic camera ready' }));
    expect(screen.getByTestId('graphical-view')).toHaveTextContent('orthographic-2d:true');
    expect(screen.getByTestId('persisted-view-mode')).toHaveTextContent('perspective-3d');
    await user.click(screen.getByRole('button', { name: 'Save graphical geometry' }));

    expect(await screen.findByText('Parcel 1')).toBeVisible();
    expect(screen.getByTestId('parcel-count')).toHaveTextContent('1');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
  });

  it('cancels a new graphical draft without mutating project parcels', async () => {
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New test project' }));
    await user.click(screen.getByRole('button', { name: 'Add terrain' }));
    await user.click(screen.getByRole('button', { name: 'Draw Parcel Graphically' }));
    await user.click(screen.getByRole('button', { name: 'Cancel graphical edit' }));
    expect(await screen.findByRole('button', { name: 'Draw Parcel Graphically' })).toBeVisible();
    expect(screen.queryByLabelText('Actual TerrainViewer edit surface')).not.toBeInTheDocument();
    expect(screen.getByTestId('parcel-count')).toHaveTextContent('0');
  });

  it('allocates a collision-safe stable draft ID after a workspace restart counter reset', async () => {
    const user = userEvent.setup();
    render(
      <ProjectProvider
        repository={new MemoryProjectRepository()}
        factories={{ id: () => 'domain-id', clock: () => '2026-08-12T00:00:00.000Z' }}
      >
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New test project' }));
    await user.click(screen.getByRole('button', { name: 'Add terrain' }));
    await user.click(screen.getByRole('button', { name: 'Seed draft ID collisions' }));
    expect(screen.getByTestId('parcel-count')).toHaveTextContent('2');

    await user.click(screen.getByRole('button', { name: 'Draw Parcel Graphically' }));
    await user.click(screen.getByRole('button', { name: 'Save graphical geometry' }));

    expect(await screen.findByText('Parcel 3')).toBeVisible();
    expect(screen.getByTestId('parcel-count')).toHaveTextContent('3');
    expect(screen.getByTestId('parcel-ids')).toHaveTextContent(
      deterministicLayerId('parcel-draft', 'domain-id:2'),
    );
  });

  it('retains the graphical editor when the project rejects a duplicate parcel ID', async () => {
    const user = userEvent.setup();
    render(
      <ProjectProvider
        repository={new MemoryProjectRepository()}
        factories={{ id: () => 'domain-id', clock: () => '2026-08-12T00:00:00.000Z' }}
      >
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New test project' }));
    await user.click(screen.getByRole('button', { name: 'Add terrain' }));
    await user.click(screen.getByRole('button', { name: 'Seed draft ID collisions' }));
    await user.click(screen.getByRole('button', { name: 'Draw Parcel Graphically' }));
    await user.click(screen.getByRole('button', { name: 'Save duplicate graphical geometry' }));

    expect(screen.getByLabelText('Graphical parcel editor mock')).toBeVisible();
    expect(screen.getByTestId('parcel-count')).toHaveTextContent('2');
    expect(screen.queryByText('Parcel 3')).not.toBeInTheDocument();
  });

  it('acquires coordinator ownership before editing and releases the exact session on cancel', async () => {
    const user = userEvent.setup();
    const request = vi.fn(() => true);
    const release = vi.fn();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <Harness onRequestGraphicalEdit={request} onReleaseGraphicalEdit={release} />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New test project' }));
    await user.click(screen.getByRole('button', { name: 'Add terrain' }));
    await user.click(screen.getByRole('button', { name: 'Draw Parcel Graphically' }));
    expect(request).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('Graphical parcel editor mock')).toBeVisible();

    const sessionId = request.mock.calls[0][0];
    await user.click(screen.getByRole('button', { name: 'Cancel graphical edit' }));
    expect(release).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith(sessionId);
  });

  it('acquires the same coordinator ownership for a numeric coordinate draft', async () => {
    const user = userEvent.setup();
    const request = vi.fn(() => true);
    const release = vi.fn();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <Harness onRequestGraphicalEdit={request} onReleaseGraphicalEdit={release} />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New test project' }));
    await user.click(screen.getByRole('button', { name: 'Add terrain' }));
    await user.click(screen.getByRole('button', { name: 'Seed draft ID collisions' }));
    await user.click(screen.getAllByRole('button', { name: 'Edit Coordinates' })[0]);

    expect(request).toHaveBeenCalledOnce();
    expect(screen.getByRole('form', { name: 'Edit parcel' })).toBeVisible();
    const sessionId = request.mock.calls[0][0];
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(release).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith(sessionId);
    expect(screen.queryByRole('form', { name: 'Edit parcel' })).not.toBeInTheDocument();
  });

  it('keeps the parcel list unchanged when coordinator ownership is denied', async () => {
    const user = userEvent.setup();
    const request = vi.fn(() => false);
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <Harness onRequestGraphicalEdit={request} />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New test project' }));
    await user.click(screen.getByRole('button', { name: 'Add terrain' }));
    await user.click(screen.getByRole('button', { name: 'Draw Parcel Graphically' }));

    expect(request).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('Graphical parcel editor mock')).not.toBeInTheDocument();
    expect(screen.getByTestId('parcel-count')).toHaveTextContent('0');
  });
});
