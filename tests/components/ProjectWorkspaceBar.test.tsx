import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ProjectWorkspaceBar from '../../src/components/ProjectWorkspaceBar';
import { copyProjectWithNewIdentity, type LandProject } from '../../src/domain/project';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { MAX_PROJECT_BUNDLE_BYTES } from '../../src/persistence/projectBundle';
import { exportProjectBundle, parseProjectBundle } from '../../src/persistence/projectBundle';
import {
  ProjectRepositoryError,
  type ProjectImportOptions,
  type ProjectSummary,
} from '../../src/persistence/projectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';
import { createProjectFixture } from '../helpers/projectFixture';

function DirtyProjectProbe() {
  const state = useProjectState();
  const actions = useProjectActions();
  return (
    <>
      <output data-testid="active-project">{state.project?.name ?? 'none'}</output>
      <output data-testid="dirty-state">{String(state.dirty)}</output>
      <output data-testid="content-revision">{state.contentRevision}</output>
      <output data-testid="active-operation">
        {state.operationType ?? 'none'}:{String(state.busy)}
      </output>
      <button
        type="button"
        onClick={() =>
          actions.addNote({
            title: 'Unsaved note',
            content: 'Preserve this edit',
            occurredAt: '2026-07-28T00:00:00.000Z',
          })
        }
      >
        Make dirty edit
      </button>
    </>
  );
}

describe('project workspace controls', () => {
  it('shows an exclusive Import working state and disables transitions while state actions reject edits', async () => {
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
    const incoming = copyProjectWithNewIdentity(source, 'Incoming project', {
      id: () => 'incoming-project',
      clock: () => '2026-07-28T00:00:00.000Z',
    });
    await repository.create(source);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository} confirmUnsavedChanges={() => true}>
        <ProjectWorkspaceBar />
        <DirtyProjectProbe />
      </ProjectProvider>,
    );
    await user.selectOptions(await screen.findByLabelText('Local projects'), 'project-fixture');
    await user.click(screen.getByRole('button', { name: 'Open Local Project' }));
    const revisionBefore = screen.getByTestId('content-revision').textContent;

    await user.upload(
      screen.getByLabelText('Choose project bundle'),
      bundleFile(exportProjectBundle(incoming, '2026-07-28T01:00:00.000Z'), 'incoming.ltwproj'),
    );

    expect(screen.getByTestId('active-operation')).toHaveTextContent('import:true');
    expect(screen.getByText('Validating and importing project bundle…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'New Project' })).toBeDisabled();
    expect(screen.getByLabelText('Local projects')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open Local Project' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save As' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Import Project' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete Project' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Make dirty edit' }));
    expect(screen.getByTestId('content-revision')).toHaveTextContent(revisionBefore ?? '');
    expect(screen.getByTestId('dirty-state')).toHaveTextContent('false');
    await expect(repository.load(incoming.id)).rejects.toMatchObject({ code: 'not-found' });

    await act(() => gate.resolve());
    expect(await screen.findByTestId('active-project')).toHaveTextContent('Incoming project');
    expect(await repository.load(incoming.id)).toEqual(incoming);
  });

  it('clears a deleted project selection so the removed project cannot be reopened', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );

    render(
      <ProjectProvider repository={repository}>
        <ProjectWorkspaceBar />
      </ProjectProvider>,
    );

    const localProjects = screen.getByLabelText('Local projects');
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'North property' })).toBeInTheDocument(),
    );
    await user.selectOptions(localProjects, 'project-fixture');
    await user.click(screen.getByRole('button', { name: 'Open Local Project' }));
    await screen.findByText('Opened North property.');

    await user.click(screen.getByRole('button', { name: 'Delete Project' }));
    await screen.findByText('Project deleted from local storage.');

    expect(screen.queryByRole('option', { name: 'North property' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Local Project' })).toBeDisabled();
    await expect(repository.load('project-fixture')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('renders available, unsupported, and corrupt entries distinctly and deletes only corrupt data', async () => {
    class ClassifiedEntryRepository extends MemoryProjectRepository {
      corruptPresent = true;
      readonly deleteCalls: string[] = [];

      override async list(): Promise<readonly ProjectSummary[]> {
        return [
          ...(await super.list()),
          {
            id: 'future-project',
            name: 'Future project',
            description: 'Created by a newer application.',
            createdAt: '2026-07-29T00:00:00.000Z',
            updatedAt: '2026-07-29T00:00:00.000Z',
            terrainLayerCount: 0,
            parcelCount: 0,
            recordCount: 0,
            entryState: {
              status: 'unsupported',
              reason: 'Project schema version 6 is not supported by this application.',
              schemaVersion: 7,
            },
          },
          ...(this.corruptPresent
            ? [
                {
                  id: 'malformed-project',
                  name: 'Malformed project',
                  description: '',
                  createdAt: '',
                  updatedAt: '',
                  terrainLayerCount: 0,
                  parcelCount: 0,
                  recordCount: 0,
                  entryState: {
                    status: 'corrupt' as const,
                    reason: 'Stored project is corrupt: active terrain does not exist.',
                  },
                },
              ]
            : []),
        ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
      }

      override async load(id: string): Promise<LandProject> {
        if (id === 'future-project') {
          throw new ProjectRepositoryError(
            'unsupported-version',
            'Project schema version 6 is not supported by this application.',
          );
        }
        if (id === 'malformed-project') {
          throw new ProjectRepositoryError('validation', 'Stored project is corrupt.');
        }
        return super.load(id);
      }

      override async delete(id: string): Promise<void> {
        this.deleteCalls.push(id);
        if (id === 'malformed-project') {
          this.corruptPresent = false;
          return;
        }
        await super.delete(id);
      }
    }

    const repository = new ClassifiedEntryRepository();
    await repository.create(createProjectFixture());
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository}>
        <ProjectWorkspaceBar />
      </ProjectProvider>,
    );

    const projectSelect = await screen.findByLabelText<HTMLSelectElement>('Local projects');
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Corrupt: Malformed project' })).toBeVisible(),
    );
    expect([...projectSelect.options].map((option) => option.textContent)).toEqual([
      'Select local project',
      'Requires newer app version: Future project',
      'North property',
      'Corrupt: Malformed project',
    ]);

    await user.selectOptions(projectSelect, 'future-project');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Requires newer app version: Future project',
    );
    expect(screen.getByRole('status')).toHaveTextContent('schema version 6 is not supported');
    expect(screen.queryByRole('button', { name: 'Delete Corrupt Entry' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open Local Project' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Project schema version 6 is not supported',
    );
    expect(repository.deleteCalls).toEqual([]);

    await user.selectOptions(projectSelect, 'malformed-project');
    const deleteCorrupt = screen.getByRole('button', { name: 'Delete Corrupt Entry' });
    expect(deleteCorrupt).toHaveAttribute('title', expect.stringContaining('is corrupt'));
    await user.click(deleteCorrupt);
    await waitFor(() =>
      expect(
        screen.queryByRole('option', { name: 'Corrupt: Malformed project' }),
      ).not.toBeInTheDocument(),
    );
    expect(repository.deleteCalls).toEqual(['malformed-project']);
    expect(
      screen.getByRole('option', { name: 'Requires newer app version: Future project' }),
    ).toBeVisible();
  });

  it('disables the Delete control while deletion is pending', async () => {
    const gate = deferred<void>();
    class DelayedDeleteRepository extends MemoryProjectRepository {
      deleteCalls = 0;

      override async delete(id: string): Promise<void> {
        this.deleteCalls += 1;
        await gate.promise;
        return super.delete(id);
      }
    }
    const repository = new DelayedDeleteRepository();
    await repository.create(createProjectFixture());
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository}>
        <ProjectWorkspaceBar />
      </ProjectProvider>,
    );
    await user.selectOptions(await screen.findByLabelText('Local projects'), 'project-fixture');
    await user.click(screen.getByRole('button', { name: 'Open Local Project' }));
    const deleteButton = screen.getByRole('button', { name: 'Delete Project' });

    await user.click(deleteButton);

    expect(deleteButton).toBeDisabled();
    expect(repository.deleteCalls).toBe(1);
    await act(() => gate.resolve());
    await screen.findByText('Project deleted from local storage.');
  });

  it('rejects an oversized bundle before buffering and preserves active dirty work', async () => {
    const user = userEvent.setup();
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    const importSpy = vi.spyOn(repository, 'import');
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
    const oversized = new File([Uint8Array.of(0)], 'oversized.ltwproj', {
      type: 'application/vnd.land-terrain-workspace.project',
    });
    Object.defineProperties(oversized, {
      size: { value: MAX_PROJECT_BUNDLE_BYTES + 1 },
      arrayBuffer: { value: arrayBuffer },
    });

    render(
      <ProjectProvider repository={repository}>
        <ProjectWorkspaceBar />
        <DirtyProjectProbe />
      </ProjectProvider>,
    );

    const localProjects = screen.getByLabelText('Local projects');
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'North property' })).toBeInTheDocument(),
    );
    await user.selectOptions(localProjects, 'project-fixture');
    await user.click(screen.getByRole('button', { name: 'Open Local Project' }));
    await screen.findByText('Opened North property.');
    await user.click(screen.getByRole('button', { name: 'Make dirty edit' }));
    expect(screen.getByTestId('active-project')).toHaveTextContent('North property');
    expect(screen.getByTestId('dirty-state')).toHaveTextContent('true');

    const input = screen.getByLabelText<HTMLInputElement>('Choose project bundle');
    await user.upload(input, oversized);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Project bundle exceeds the supported 512 MiB import limit.',
    );
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(importSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('active-project')).toHaveTextContent('North property');
    expect(screen.getByTestId('dirty-state')).toHaveTextContent('true');
    expect(input.value).toBe('');
  });

  it('hydrates a no-collision UI import exactly once', async () => {
    const hydrated: string[] = [];
    let parseCount = 0;
    const repository = new MemoryProjectRepository({
      parseBundle(bundle, options) {
        parseCount += 1;
        return parseProjectBundle(bundle, {
          ...options,
          onBeforeTerrainHydration: (terrainId) => hydrated.push(terrainId),
        });
      },
    });
    const bundle = exportProjectBundle(createProjectFixture(), '2026-07-28T00:00:00.000Z');
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository}>
        <ProjectWorkspaceBar />
        <DirtyProjectProbe />
      </ProjectProvider>,
    );

    await user.upload(
      screen.getByLabelText('Choose project bundle'),
      bundleFile(bundle, 'fixture.ltwproj'),
    );
    expect(await screen.findByTestId('active-project')).toHaveTextContent('North property');
    expect(parseCount).toBe(1);
    expect(hydrated).toEqual(['terrain-source', 'terrain-derived']);
  });

  it('discovers a collision through one repository parse and keeps Replace and Copy explicit', async () => {
    const hydrated: string[] = [];
    let parseCount = 0;
    const repository = new MemoryProjectRepository({
      parseBundle(bundle, options) {
        parseCount += 1;
        return parseProjectBundle(bundle, {
          ...options,
          onBeforeTerrainHydration: (terrainId) => hydrated.push(terrainId),
        });
      },
    });
    const fixture = createProjectFixture();
    await repository.create(fixture);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository}>
        <ProjectWorkspaceBar />
      </ProjectProvider>,
    );
    await screen.findByRole('option', { name: 'North property' });
    await user.upload(
      screen.getByLabelText('Choose project bundle'),
      bundleFile(exportProjectBundle(fixture, '2026-07-28T00:00:00.000Z'), 'collision.ltwproj'),
    );

    expect(await screen.findByRole('form', { name: 'Duplicate project decision' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Import as Copy' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Replace Existing' })).toBeVisible();
    expect(parseCount).toBe(1);
    expect(hydrated).toEqual(['terrain-source', 'terrain-derived']);
  });
});

function bundleFile(bytes: Uint8Array, name: string): File {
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
