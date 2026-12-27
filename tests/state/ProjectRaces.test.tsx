import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import {
  copyProjectWithNewIdentity,
  projectWithChanges,
  type LandProject,
} from '../../src/domain/project';
import type { DomainFactories } from '../../src/domain/records';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { exportProjectBundle, parseProjectBundle } from '../../src/persistence/projectBundle';
import type {
  ProjectImportOptions,
  ProjectRepository,
  ProjectSummary,
} from '../../src/persistence/projectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';
import { createProjectFixture } from '../helpers/projectFixture';

type DeferredOperation = 'list' | 'create' | 'load' | 'save' | 'save-as' | 'import' | 'delete';

class DeferredRepository implements ProjectRepository {
  parseCount = 0;
  readonly delegate = new MemoryProjectRepository({
    parseBundle: (bundle, options) => {
      this.parseCount += 1;
      return parseProjectBundle(bundle, options);
    },
  });
  private readonly gates = new Map<DeferredOperation, Array<ReturnType<typeof deferred<void>>>>();
  private readonly listAfterReadGates: Array<ReturnType<typeof deferred<void>>> = [];
  readonly deleteCalls: string[] = [];
  failNextList = false;
  failNextDelete = false;

  pauseNext(operation: DeferredOperation) {
    const gate = deferred<void>();
    const queued = this.gates.get(operation) ?? [];
    queued.push(gate);
    this.gates.set(operation, queued);
    return gate;
  }

  pauseNextListAfterRead() {
    const gate = deferred<void>();
    this.listAfterReadGates.push(gate);
    return gate;
  }

  async list(): Promise<readonly ProjectSummary[]> {
    await this.wait('list');
    if (this.failNextList) {
      this.failNextList = false;
      throw new Error('Synthetic list refresh failure');
    }
    const summaries = await this.delegate.list();
    const gate = this.listAfterReadGates.shift();
    if (gate) await gate.promise;
    return summaries;
  }

  async create(project: LandProject): Promise<LandProject> {
    await this.wait('create');
    return this.delegate.create(project);
  }

  async load(id: string): Promise<LandProject> {
    await this.wait('load');
    return this.delegate.load(id);
  }

  async save(project: LandProject): Promise<LandProject> {
    await this.wait('save');
    return this.delegate.save(project);
  }

  async saveAs(
    project: LandProject,
    name: string,
    factories: Required<DomainFactories>,
  ): Promise<LandProject> {
    await this.wait('save-as');
    return this.delegate.saveAs(project, name, factories);
  }

  async delete(id: string): Promise<void> {
    this.deleteCalls.push(id);
    await this.wait('delete');
    if (this.failNextDelete) {
      this.failNextDelete = false;
      throw new Error('Synthetic delete failure');
    }
    return this.delegate.delete(id);
  }

  export(id: string, exportedAt: string): Promise<Uint8Array> {
    return this.delegate.export(id, exportedAt);
  }

  async import(bundle: Uint8Array, options: ProjectImportOptions): Promise<LandProject> {
    await this.wait('import');
    return this.delegate.import(bundle, options);
  }

  private async wait(operation: DeferredOperation): Promise<void> {
    const queued = this.gates.get(operation);
    const gate = queued?.shift();
    if (gate) await gate.promise;
  }
}

function RaceHarness({
  replacementBundle,
  uniqueBundle,
}: {
  readonly replacementBundle: Uint8Array;
  readonly uniqueBundle: Uint8Array;
}) {
  const state = useProjectState();
  const actions = useProjectActions();
  const [lastImportResult, setLastImportResult] = useState('');
  return (
    <div>
      <p data-testid="name">{state.project?.name ?? 'none'}</p>
      <p data-testid="notes">{state.project?.notes.map((note) => note.title).join('|') ?? ''}</p>
      <p data-testid="dirty">{String(state.dirty)}</p>
      <p data-testid="revision">{state.contentRevision}</p>
      <p data-testid="status">{state.status?.message ?? ''}</p>
      <p data-testid="operation">{`${state.operationType ?? 'none'}:${String(state.busy)}`}</p>
      <p data-testid="summaries">{state.summaries.map((summary) => summary.name).join('|')}</p>
      <p data-testid="import-result">{lastImportResult}</p>
      <button type="button" onClick={() => void actions.newProject('Current project')}>
        New current
      </button>
      <button type="button" onClick={() => void actions.newProject('Switched project')}>
        Switch project
      </button>
      <button type="button" onClick={() => void actions.saveProject()}>
        Save
      </button>
      <button type="button" onClick={() => void actions.saveProjectAs('Deferred copy')}>
        Save as
      </button>
      <button type="button" onClick={() => void actions.saveProjectAs('Second deferred copy')}>
        Save as second
      </button>
      <button type="button" onClick={() => void actions.openProject('project-fixture')}>
        Open fixture
      </button>
      <button type="button" onClick={() => void actions.openProject('race-1')}>
        Open current
      </button>
      <button type="button" onClick={() => void actions.openProject('second-project')}>
        Open second
      </button>
      <button
        type="button"
        onClick={() => {
          void actions
            .importProject(uniqueBundle, 'reject')
            .then((result) => setLastImportResult(result.status));
        }}
      >
        Import unique
      </button>
      <button
        type="button"
        onClick={() => {
          void actions
            .importProject(replacementBundle, 'reject')
            .then((result) => setLastImportResult(result.status));
        }}
      >
        Discover duplicate
      </button>
      <button
        type="button"
        onClick={() => {
          void actions
            .importProject(replacementBundle, 'replace')
            .then((result) => setLastImportResult(result.status));
        }}
      >
        Import replace
      </button>
      <button
        type="button"
        onClick={() => {
          void actions
            .importProject(replacementBundle, 'copy')
            .then((result) => setLastImportResult(result.status));
        }}
      >
        Import copy
      </button>
      <button
        type="button"
        onClick={() =>
          actions.addNote({
            title: 'Newer edit',
            content: 'Must remain visible',
            occurredAt: '2026-07-27T12:00:00.000Z',
          })
        }
      >
        Edit
      </button>
      <button
        type="button"
        onClick={() =>
          actions.addParcel({
            name: 'Blocked parcel',
            status: 'planned',
            polygon: [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          })
        }
      >
        Add parcel
      </button>
      <button
        type="button"
        onClick={() => actions.setTerrainSource(createProjectFixture().terrainLayers[0])}
      >
        Set terrain
      </button>
      <button type="button" onClick={() => void actions.deleteCurrentProject()}>
        Delete
      </button>
    </div>
  );
}

describe('project async operation races', () => {
  it('keeps an edit made after Save begins visible and dirty', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const gate = repository.pauseNext('save');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await act(() => gate.resolve());
    expect(screen.getByTestId('notes')).toHaveTextContent('Newer edit|Newer edit');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(screen.getByTestId('status')).toHaveTextContent('newer edits remain unsaved');
  });

  it('does not replace newer edits when Save As completes', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    const gate = repository.pauseNext('save-as');
    await user.click(screen.getByRole('button', { name: 'Save as' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await act(() => gate.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('notes')).toHaveTextContent('Newer edit');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect((await repository.list()).map((summary) => summary.name)).toContain('Deferred copy');
  });

  it('ignores a delayed Open result after a newer edit', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const openGate = repository.pauseNext('load');
    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await act(() => openGate.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('notes')).toHaveTextContent('Newer edit');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
  });

  it('locks every project mutation while Import is active and commits one project once', async () => {
    const { user, repository, incoming } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const revisionBeforeImport = screen.getByTestId('revision').textContent;
    const parseCountBeforeImport = repository.parseCount;
    const importGate = repository.pauseNext('import');

    await user.click(screen.getByRole('button', { name: 'Import unique' }));
    expect(screen.getByTestId('operation')).toHaveTextContent('import:true');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Add parcel' }));
    await user.click(screen.getByRole('button', { name: 'Set terrain' }));
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Save as' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Import replace' }));

    expect(screen.getByTestId('revision')).toHaveTextContent(revisionBeforeImport ?? '');
    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('operation')).toHaveTextContent('import:true');
    await expect(repository.load(incoming.id)).rejects.toMatchObject({ code: 'not-found' });

    await act(() => importGate.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Imported project');
    expect(screen.getByTestId('operation')).toHaveTextContent('none:false');
    expect(repository.parseCount - parseCountBeforeImport).toBe(1);
    expect(await repository.load(incoming.id)).toEqual(incoming);
    expect((await repository.list()).filter((summary) => summary.id === incoming.id)).toHaveLength(
      1,
    );
  });

  it('commits no hidden project when a no-collision Import is cancelled by teardown', async () => {
    const repository = new DeferredRepository();
    const incoming = copyProjectWithNewIdentity(createProjectFixture(), 'Cancelled incoming', {
      id: () => 'cancelled-incoming',
      clock: () => '2026-07-27T15:00:00.000Z',
    });
    const bundle = exportProjectBundle(incoming, '2026-07-27T16:00:00.000Z');
    const gate = repository.pauseNext('import');
    const user = userEvent.setup();
    const view = render(
      <ProjectProvider
        repository={repository}
        factories={{
          id: () => 'unused-id',
          clock: () => '2026-07-28T12:00:00.000Z',
        }}
        confirmUnsavedChanges={() => true}
      >
        <RaceHarness replacementBundle={bundle} uniqueBundle={bundle} />
      </ProjectProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Import unique' }));
    expect(screen.getByTestId('operation')).toHaveTextContent('import:true');
    view.unmount();
    await act(() => gate.resolve());

    await expect(repository.load(incoming.id)).rejects.toMatchObject({ code: 'not-found' });
    expect(await repository.list()).toEqual([]);
  });

  it('does not let a cancelled Replace Import overwrite the existing project', async () => {
    const repository = new DeferredRepository();
    const source = createProjectFixture();
    const replacement = projectWithChanges(
      source,
      { name: 'Replacement staging' },
      () => '2026-07-27T15:00:00.000Z',
    );
    await repository.create(source);
    const replacementBundle = exportProjectBundle(replacement, '2026-07-27T16:00:00.000Z');
    const gate = repository.pauseNext('import');
    const user = userEvent.setup();
    const view = render(
      <ProjectProvider
        repository={repository}
        factories={{
          id: () => 'unused-id',
          clock: () => '2026-07-28T12:00:00.000Z',
        }}
        confirmUnsavedChanges={() => true}
      >
        <RaceHarness replacementBundle={replacementBundle} uniqueBundle={replacementBundle} />
      </ProjectProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Import replace' }));
    view.unmount();
    await act(() => gate.resolve());

    expect(await repository.load(source.id)).toEqual(source);
    expect(await repository.list()).toEqual([expect.objectContaining({ name: source.name })]);
  });

  it('preserves the active project and repository when Import validation fails', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const before = await repository.delegate.list();
    const gate = repository.pauseNext('import');

    await user.click(screen.getByRole('button', { name: 'Import unique' }));
    await act(() => gate.reject(new Error('Synthetic import validation failure')));

    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('operation')).toHaveTextContent('none:false');
    expect(screen.getByTestId('status')).toHaveTextContent('Synthetic import validation failure');
    expect(await repository.delegate.list()).toEqual(before);
  });

  it('discovers a duplicate without mutating storage and commits Copy only after the second action', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const fixtureBefore = await repository.load('project-fixture');
    const countBefore = (await repository.list()).length;

    await user.click(screen.getByRole('button', { name: 'Discover duplicate' }));
    expect(screen.getByTestId('import-result')).toHaveTextContent('duplicate');
    expect((await repository.list()).length).toBe(countBefore);
    expect(await repository.load('project-fixture')).toEqual(fixtureBefore);
    expect(screen.getByTestId('name')).toHaveTextContent('Current project');

    await user.click(screen.getByRole('button', { name: 'Import copy' }));
    expect(screen.getByTestId('import-result')).toHaveTextContent('imported');
    expect((await repository.list()).length).toBe(countBefore + 1);
    expect(await repository.load('project-fixture')).toEqual(fixtureBefore);

    await user.click(screen.getByRole('button', { name: 'Discover duplicate' }));
    expect(screen.getByTestId('import-result')).toHaveTextContent('duplicate');
    await user.click(screen.getByRole('button', { name: 'Import replace' }));
    expect(screen.getByTestId('import-result')).toHaveTextContent('imported');
    expect((await repository.load('project-fixture')).name).toBe('Replacement project');
    expect((await repository.list()).length).toBe(countBefore + 1);
  });

  it('lets only the newest of two overlapping Opens replace the workspace', async () => {
    const { user, repository } = await setup();
    const first = repository.pauseNext('load');
    const second = repository.pauseNext('load');
    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    await user.click(screen.getByRole('button', { name: 'Open second' }));
    await act(() => second.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Second project');
    await act(() => first.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Second project');
  });

  it('ignores Save completion after a project switch', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const gate = repository.pauseNext('save');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Switch project' }));
    await act(() => gate.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Switched project');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
  });

  it('lists but never activates a stale Save As completed after same-project Open', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const saveAsGate = repository.pauseNext('save-as');

    await user.click(screen.getByRole('button', { name: 'Save as' }));
    await user.click(screen.getByRole('button', { name: 'Open current' }));
    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('notes')).not.toHaveTextContent('Newer edit');
    await act(() => saveAsGate.resolve());

    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(screen.getByTestId('status')).toHaveTextContent('Opened Current project');
    expect(screen.getByTestId('summaries')).toHaveTextContent('Deferred copy');
    expect((await repository.list()).map((summary) => summary.name)).toContain('Deferred copy');
  });

  it('does not let stale Save As override a newer Save', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const saveAsGate = repository.pauseNext('save-as');

    await user.click(screen.getByRole('button', { name: 'Save as' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    await act(() => saveAsGate.resolve());

    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('notes')).toHaveTextContent('Newer edit');
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect((await repository.list()).map((summary) => summary.name)).toContain('Deferred copy');
  });

  it('does not let stale Save As override a newer Import', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const saveAsGate = repository.pauseNext('save-as');

    await user.click(screen.getByRole('button', { name: 'Save as' }));
    await user.click(screen.getByRole('button', { name: 'Import unique' }));
    expect(screen.getByTestId('name')).toHaveTextContent('Imported project');
    await act(() => saveAsGate.resolve());

    expect(screen.getByTestId('name')).toHaveTextContent('Imported project');
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(screen.getByTestId('status')).toHaveTextContent('Opened Imported project');
    expect((await repository.list()).map((summary) => summary.name)).toContain('Deferred copy');
  });

  it('does not let stale Save As override a newer New Project', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    const saveAsGate = repository.pauseNext('save-as');

    await user.click(screen.getByRole('button', { name: 'Save as' }));
    await user.click(screen.getByRole('button', { name: 'Switch project' }));
    await act(() => saveAsGate.resolve());

    expect(screen.getByTestId('name')).toHaveTextContent('Switched project');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(screen.getByTestId('status')).toHaveTextContent('New project created');
    expect((await repository.list()).map((summary) => summary.name)).toContain('Deferred copy');
  });

  it('lets only the newest of two overlapping Save As operations become active', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    const first = repository.pauseNext('save-as');
    const second = repository.pauseNext('save-as');

    await user.click(screen.getByRole('button', { name: 'Save as' }));
    await user.click(screen.getByRole('button', { name: 'Save as second' }));
    await act(() => second.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Second deferred copy');
    await act(() => first.resolve());

    expect(screen.getByTestId('name')).toHaveTextContent('Second deferred copy');
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect((await repository.list()).map((summary) => summary.name)).toEqual(
      expect.arrayContaining(['Deferred copy', 'Second deferred copy']),
    );
  });

  it('does not let an older project-list refresh clear a newer Import working state', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    const listGate = repository.pauseNextListAfterRead();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const importGate = repository.pauseNext('import');
    await user.click(screen.getByRole('button', { name: 'Import unique' }));

    expect(screen.getByTestId('operation')).toHaveTextContent('import:true');
    expect(screen.getByTestId('status')).toHaveTextContent('Validating and importing');
    await act(() => listGate.resolve());
    expect(screen.getByTestId('operation')).toHaveTextContent('import:true');
    expect(screen.getByTestId('status')).toHaveTextContent('Validating and importing');

    await act(() => importGate.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Imported project');
  });

  it('keeps newer edits when a delayed Delete removes only the stored snapshot', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const deleteGate = repository.pauseNext('delete');

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await act(() => deleteGate.resolve());

    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('notes')).toHaveTextContent('Newer edit');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    await expect(repository.load('race-1')).rejects.toMatchObject({ code: 'not-found' });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await repository.load('race-1')).notes.map((note) => note.title)).toContain(
      'Newer edit',
    );
  });

  it('uses Delete generation to invalidate an older pending Open', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const openGate = repository.pauseNext('load');

    await user.click(screen.getByRole('button', { name: 'Open fixture' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await act(() => openGate.resolve());

    expect(screen.getByTestId('name')).toHaveTextContent('none');
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  it('rejects a repeated Delete while the first Delete is pending', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const deleteGate = repository.pauseNext('delete');

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(repository.deleteCalls).toEqual(['race-1']);
    await act(() => deleteGate.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('none');
    expect((await repository.load('second-project')).name).toBe('Second project');
  });

  it('preserves the active dirty project when Delete fails', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    repository.failNextDelete = true;

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(screen.getByTestId('name')).toHaveTextContent('Current project');
    expect(screen.getByTestId('notes')).toHaveTextContent('Newer edit');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(screen.getByTestId('status')).toHaveTextContent('Synthetic delete failure');
    expect((await repository.load('race-1')).name).toBe('Current project');
  });

  it('rejects Delete at the action boundary while exclusive Import is pending', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const importGate = repository.pauseNext('import');

    await user.click(screen.getByRole('button', { name: 'Import unique' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(repository.deleteCalls).toEqual([]);
    expect(screen.getByTestId('operation')).toHaveTextContent('import:true');
    expect(screen.getByTestId('status')).toHaveTextContent('Validating and importing');
    await act(() => importGate.resolve());
    expect(screen.getByTestId('name')).toHaveTextContent('Imported project');
  });

  it('reports list-refresh failure separately after a successful write', async () => {
    const { user, repository } = await setup();
    await user.click(screen.getByRole('button', { name: 'New current' }));
    repository.failNextList = true;
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(screen.getByTestId('status')).toHaveTextContent('snapshot was saved');
    expect(screen.getByTestId('status')).toHaveTextContent('could not refresh');
    expect((await repository.load('race-1')).name).toBe('Current project');
  });
});

async function setup() {
  const repository = new DeferredRepository();
  const fixture = createProjectFixture();
  const second = copyProjectWithNewIdentity(fixture, 'Second project', {
    id: () => 'second-project',
    clock: () => '2026-07-27T13:00:00.000Z',
  });
  await repository.create(fixture);
  await repository.create(second);
  const replacement = projectWithChanges(
    fixture,
    { name: 'Replacement project' },
    () => '2026-07-27T13:30:00.000Z',
  );
  const replacementBundle = exportProjectBundle(replacement, '2026-07-27T14:00:00.000Z');
  const incoming = copyProjectWithNewIdentity(fixture, 'Imported project', {
    id: () => 'imported-project',
    clock: () => '2026-07-27T14:30:00.000Z',
  });
  const uniqueBundle = exportProjectBundle(incoming, '2026-07-27T15:00:00.000Z');
  let id = 0;
  let minute = 0;
  const factories = {
    id: () => `race-${++id}`,
    clock: () => `2026-07-28T12:${String(minute++).padStart(2, '0')}:00.000Z`,
  };
  const user = userEvent.setup();
  render(
    <ProjectProvider
      repository={repository}
      factories={factories}
      confirmUnsavedChanges={() => true}
    >
      <RaceHarness replacementBundle={replacementBundle} uniqueBundle={uniqueBundle} />
    </ProjectProvider>,
  );
  await act(async () => {});
  return { user, repository, incoming };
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
