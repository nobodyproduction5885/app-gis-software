import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createProjectFixture, FIXED_TIME } from '../helpers/projectFixture';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';
import type { TerrainAcquisitionInput } from '../../src/domain/usgsAcquisition';
import { USGS_IMAGE_SERVICE } from '../../src/integrations/usgs/constants';
import { createTerrainDataset } from '../../src/domain/terrain';

function Harness() {
  const state = useProjectState();
  const actions = useProjectActions();
  return (
    <div>
      <p data-testid="project">{state.project?.name ?? 'none'}</p>
      <p data-testid="dirty">{String(state.dirty)}</p>
      <p data-testid="persisted">{String(state.persisted)}</p>
      <p data-testid="layers">
        {state.project?.terrainLayers.map((layer) => layer.id).join(',') ?? ''}
      </p>
      <p data-testid="active">{state.project?.activeTerrainLayerId ?? ''}</p>
      <p data-testid="records">
        {state.project
          ? `${state.project.parcels.length}/${state.project.notes.length}/${state.project.observations.length}/${state.project.workItems.length}`
          : '0/0/0/0'}
      </p>
      <p data-testid="attachments">{state.project?.attachments.length ?? 0}</p>
      <p data-testid="viewer-settings">
        {state.project
          ? `${state.project.settings.viewMode}/${state.project.settings.colorRamp}/${state.project.settings.gridVisible}`
          : ''}
      </p>
      <p data-testid="selected-parcel">{state.project?.settings.selectedParcelId ?? ''}</p>
      <p data-testid="project-session-generation">{state.projectSessionGeneration}</p>
      <p role={state.status?.tone === 'error' ? 'alert' : undefined}>{state.status?.message}</p>
      <button type="button" onClick={() => void actions.newProject('Fresh project')}>
        New
      </button>
      <button type="button" onClick={() => void actions.saveProject()}>
        Save
      </button>
      <button type="button" onClick={() => void actions.openProject('project-fixture')}>
        Open fixture
      </button>
      <button type="button" onClick={() => void actions.saveProjectAs('Saved copy')}>
        Save as
      </button>
      <button
        type="button"
        disabled={!state.project}
        onClick={() => state.project && void actions.openProject(state.project.id)}
      >
        Reopen current
      </button>
      <button
        type="button"
        onClick={() => {
          actions.addParcel({
            name: 'Added parcel',
            polygon: [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
              [0, 0],
            ],
            status: 'active',
          });
        }}
      >
        Add parcel
      </button>
      <button
        type="button"
        onClick={() => {
          actions.addNote({
            title: 'Added note',
            content: 'Persist me',
            occurredAt: '2026-07-27T12:00:00.000Z',
          });
        }}
      >
        Add note
      </button>
      <button
        type="button"
        onClick={() => {
          if (!state.project) return;
          actions.addAttachment({
            filename: 'metadata.txt',
            mediaType: 'text/plain',
            byteSize: 12,
            linkedRecord: { type: 'project', id: state.project.id },
            referenceLocation: 'local-reference',
          });
        }}
      >
        Add attachment
      </button>
      <button
        type="button"
        onClick={() => {
          const fixture = createProjectFixture();
          actions.setTerrainSource(fixture.terrainLayers[0]);
          actions.addDerivedTerrain(fixture.terrainLayers[1]);
        }}
      >
        Add terrain
      </button>
      <button
        type="button"
        onClick={() =>
          actions.updateViewerSettings({
            viewMode: 'perspective-3d',
            colorRamp: 'grayscale',
            gridVisible: true,
          })
        }
      >
        Change viewer settings
      </button>
      <button type="button" onClick={() => actions.removeDerivedTerrain('terrain-derived')}>
        Remove derived
      </button>
      <button
        type="button"
        onClick={() => {
          const parent = createProjectFixture().terrainLayers[1];
          actions.addDerivedTerrain(
            createTerrainDataset({
              ...parent,
              id: 'terrain-dependent',
              name: 'Legacy dependent terrain',
              source: {
                ...parent.source,
                filename: 'derived:terrain-dependent',
                fingerprint: 'fnv1a64:3333333333333333',
              },
              provenance: {
                classification: 'Derived',
                sourceLayerIds: [parent.id],
                method: {
                  name: 'orthogonal-neighbor-mean',
                  version: '1.0.0',
                  parameters: { minimumNeighbors: 2, maxIterations: 8 },
                },
                units: 'metres',
                generatedAt: '2026-07-27T12:02:00.000Z',
                warnings: [],
                limitations: ['Legacy dependent fixture.'],
              },
            }),
          );
        }}
      >
        Add dependent terrain
      </button>
      <button type="button" onClick={() => actions.setActiveTerrainLayer('terrain-source')}>
        Select source layer
      </button>
    </div>
  );
}

function factories() {
  let id = 0;
  let minute = 0;
  return {
    id: () => `injected-${++id}`,
    clock: () => `2026-07-27T12:${String(minute++).padStart(2, '0')}:00.000Z`,
  };
}

function UsgsReplacementHarness() {
  const state = useProjectState();
  const actions = useProjectActions();
  const source = state.project?.terrainLayers.find(
    (layer) => layer.provenance.classification === 'Imported',
  );
  const acquisition: TerrainAcquisitionInput | null = source
    ? {
        terrainLayerId: source.id,
        mode: 'bounded-3dep-extract',
        endpoint: USGS_IMAGE_SERVICE,
        serviceIdentity: '3DEPElevation',
        productId: null,
        productTitle: null,
        productFamily: 'dynamic',
        sourceFootprint: null,
        queryAoi: { west: -93, south: 44, east: -92.9, north: 44.1 },
        requestedCellSize: 10,
        dimensions: [source.width, source.height],
        requestedOutputCrs: 'EPSG:32615',
        actualOutputCrs: 'EPSG:32615',
        resamplingMethod: 'bilinear',
        acquiredAt: FIXED_TIME,
        publicationDate: null,
        sourceAcquisitionDate: null,
        responseBytes: 1006,
        finalOrigin: 'https://elevation.nationalmap.gov',
        sourceFingerprint: source.source.fingerprint,
        attribution: 'USGS',
        warnings: [],
        limitations: ['Test replacement.'],
        request: {
          kind: 'bounded-3dep-extract',
          planId: 'replacement-plan',
          bbox: [-93, 44, -92.9, 44.1],
          outputCrs: 'EPSG:32615',
          reportedServiceCrs: 'EPSG:3857',
          width: source.width,
          height: source.height,
          cellSizeMetres: 10,
          resampling: 'bilinear',
        },
      }
    : null;
  const replace = (acknowledged: boolean, revision = state.contentRevision) => {
    if (!state.project || !source || !acquisition) return;
    actions.setUsgsTerrainSource(source, acquisition, {
      projectId: state.project.id,
      projectRevision: revision,
      candidateId: 'replacement-plan',
      acknowledged,
    });
  };
  return (
    <div>
      <p data-testid="usgs-layers">
        {state.project?.terrainLayers.map((layer) => layer.id).join(',')}
      </p>
      <p data-testid="usgs-revision">{state.contentRevision}</p>
      <p data-testid="usgs-history">
        {state.project
          ? `${state.project.terrainAcquisitions.length}/${state.project.terrainVerifications.length}`
          : '0/0'}
      </p>
      <p data-testid="usgs-replacement-status">{state.status?.message}</p>
      <button type="button" onClick={() => replace(false)}>
        Replace without acknowledgement
      </button>
      <button type="button" onClick={() => replace(true)}>
        Replace acknowledged
      </button>
      <button type="button" onClick={() => replace(true, -1)}>
        Replace stale
      </button>
    </div>
  );
}

describe('project state boundary', () => {
  it('tracks dirty state, protects close, saves, and restores stable terrain selection', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    render(
      <ProjectProvider repository={repository} factories={factories()}>
        <Harness />
      </ProjectProvider>,
    );

    expect(screen.getByTestId('project')).toHaveTextContent('none');
    await user.click(screen.getByRole('button', { name: 'New' }));
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');

    const beforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Add parcel' }));
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(screen.getByTestId('persisted')).toHaveTextContent('true');

    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    expect(screen.getByTestId('project')).toHaveTextContent('North property');
    expect(screen.getByTestId('layers')).toHaveTextContent('terrain-source,terrain-derived');
    expect(screen.getByTestId('active')).toHaveTextContent('terrain-derived');
    expect(screen.getByTestId('records')).toHaveTextContent('1/1/1/1');
    await user.click(screen.getByRole('button', { name: 'Save as' }));
    expect(screen.getByTestId('project')).toHaveTextContent('Saved copy');
    expect(screen.getByTestId('layers')).toHaveTextContent('terrain-source,terrain-derived');
    expect(screen.getByTestId('active')).toHaveTextContent('terrain-derived');
    expect((await repository.list()).length).toBe(3);
  });

  it('requires confirmation before switching away from dirty work', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn(() => false);
    render(
      <ProjectProvider
        repository={new MemoryProjectRepository()}
        factories={factories()}
        confirmUnsavedChanges={confirm}
      >
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New' }));
    await user.click(screen.getByRole('button', { name: 'New' }));
    expect(confirm).toHaveBeenCalled();
    expect(screen.getByTestId('project')).toHaveTextContent('Fresh project');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
  });

  it('retains dirty state and prior stored data after a failed save', async () => {
    const user = userEvent.setup();
    let fail = false;
    const repository = new MemoryProjectRepository({
      beforeWrite(operation) {
        if (fail && operation === 'save') throw new Error('Synthetic write failure');
      },
    });
    const FailureSwitch = () => {
      return (
        <ProjectProvider repository={repository} factories={factories()}>
          <Harness />
          <button type="button" onClick={() => (fail = true)}>
            Fail writes
          </button>
        </ProjectProvider>
      );
    };
    render(<FailureSwitch />);
    await user.click(screen.getByRole('button', { name: 'New' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    await user.click(screen.getByRole('button', { name: 'Fail writes' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Synthetic write failure');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(screen.getByTestId('records')).toHaveTextContent('0/1/0/0');
  });

  it('removes beforeunload protection after a successful save', async () => {
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()} factories={factories()}>
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {});
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('tracks attachment metadata as dirty and restores it after save/reopen', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    render(
      <ProjectProvider repository={repository} factories={factories()}>
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'New' }));
    await user.click(screen.getByRole('button', { name: 'Add attachment' }));
    expect(screen.getByTestId('attachments')).toHaveTextContent('1');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    await user.click(screen.getByRole('button', { name: 'Reopen current' }));
    expect(screen.getByTestId('attachments')).toHaveTextContent('1');
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  it('persists viewer settings and safely falls back to source when active Derived terrain is removed', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    render(
      <ProjectProvider repository={repository} factories={factories()}>
        <Harness />
      </ProjectProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    expect(screen.getByTestId('active')).toHaveTextContent('terrain-derived');
    expect(screen.getByTestId('selected-parcel')).toHaveTextContent('parcel-north');
    await user.click(screen.getByRole('button', { name: 'Select source layer' }));
    expect(screen.getByTestId('active')).toHaveTextContent('terrain-source');
    expect(screen.getByTestId('selected-parcel')).toHaveTextContent('parcel-north');
    await user.click(screen.getByRole('button', { name: 'Change viewer settings' }));
    await user.click(screen.getByRole('button', { name: 'Remove derived' }));

    expect(screen.getByTestId('layers')).toHaveTextContent('terrain-source');
    expect(screen.getByTestId('active')).toHaveTextContent('terrain-source');
    expect(screen.getByTestId('viewer-settings')).toHaveTextContent(
      'perspective-3d/grayscale/true',
    );
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Reopen current' }));
    expect(screen.getByTestId('layers')).toHaveTextContent('terrain-source');
    expect(screen.getByTestId('active')).toHaveTextContent('terrain-source');
    expect(screen.getByTestId('viewer-settings')).toHaveTextContent(
      'perspective-3d/grayscale/true',
    );
  });

  it('rejects removal of a Derived layer while another layer references it', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    render(
      <ProjectProvider repository={repository} factories={factories()}>
        <Harness />
      </ProjectProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    await user.click(screen.getByRole('button', { name: 'Add dependent terrain' }));
    expect(screen.getByTestId('layers')).toHaveTextContent(
      'terrain-source,terrain-derived,terrain-dependent',
    );
    await user.click(screen.getByRole('button', { name: 'Remove derived' }));

    expect(screen.getByTestId('layers')).toHaveTextContent(
      'terrain-source,terrain-derived,terrain-dependent',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('still required by terrain-dependent');
  });

  it('enforces exact revision-bound terrain replacement intent at the action boundary', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    render(
      <ProjectProvider repository={repository} factories={factories()}>
        <Harness />
        <UsgsReplacementHarness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    expect(screen.getByTestId('usgs-layers')).toHaveTextContent('terrain-source,terrain-derived');
    expect(screen.getByTestId('usgs-revision')).toHaveTextContent('0');
    await user.click(screen.getByRole('button', { name: 'Replace without acknowledgement' }));
    expect(screen.getByTestId('usgs-replacement-status')).toHaveTextContent(
      /explicit acknowledgement/,
    );
    expect(screen.getByTestId('usgs-layers')).toHaveTextContent('terrain-source,terrain-derived');
    expect(screen.getByTestId('usgs-revision')).toHaveTextContent('0');
    await user.click(screen.getByRole('button', { name: 'Replace stale' }));
    expect(screen.getByTestId('usgs-replacement-status')).toHaveTextContent(/stale/);
    expect(screen.getByTestId('usgs-layers')).toHaveTextContent('terrain-source,terrain-derived');
    await user.click(screen.getByRole('button', { name: 'Replace acknowledged' }));
    expect(screen.getByTestId('usgs-layers')).toHaveTextContent('terrain-source');
    expect(screen.getByTestId('usgs-revision')).toHaveTextContent('1');
    expect(screen.getByTestId('records')).toHaveTextContent('1/1/1/1');
    expect(screen.getByTestId('usgs-history')).toHaveTextContent('1/0');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Reopen current' }));
    expect(screen.getByTestId('usgs-layers')).toHaveTextContent('terrain-source');
    expect(screen.getByTestId('usgs-history')).toHaveTextContent('1/0');
    expect((await repository.load('project-fixture')).terrainAcquisitions).toHaveLength(1);
  });

  it('advances project-session generation for same-ID reopen but not ordinary content edits', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    render(
      <ProjectProvider repository={repository} factories={factories()}>
        <Harness />
      </ProjectProvider>,
    );
    expect(screen.getByTestId('project-session-generation')).toHaveTextContent('0');
    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    expect(screen.getByTestId('project-session-generation')).toHaveTextContent('1');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    await user.click(screen.getByRole('button', { name: 'Change viewer settings' }));
    expect(screen.getByTestId('project-session-generation')).toHaveTextContent('1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('project-session-generation')).toHaveTextContent('1');
    await user.click(screen.getByRole('button', { name: 'Reopen current' }));
    expect(screen.getByTestId('project-session-generation')).toHaveTextContent('2');
  });
});
