import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import NotesPanel from '../../src/components/NotesPanel';
import { createLandProject } from '../../src/domain/project';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';
import { createOperationalProjectFixture } from '../helpers/operationalFixture';

function Harness() {
  const state = useProjectState();
  const actions = useProjectActions();
  return (
    <>
      <button type="button" onClick={() => void actions.openProject('project-fixture')}>
        Open records fixture
      </button>
      {state.project ? <NotesPanel /> : null}
    </>
  );
}

describe('operational record discovery filters', () => {
  it('filters explicitly by layer, feature, category, status, parcel, record type, and tag', async () => {
    const base = createOperationalProjectFixture();
    const feature = base.operationalFeatures[0];
    const project = createLandProject({
      ...base,
      notes: [
        ...base.notes,
        {
          id: 'note-operational-filter',
          title: 'Gate access detail',
          content: 'Synthetic operational link.',
          occurredAt: '2026-08-28T12:00:00.000Z',
          target: { kind: 'operational-feature', id: feature.id },
          tags: ['gate-filter'],
          createdAt: '2026-08-28T12:00:00.000Z',
          updatedAt: '2026-08-28T12:00:00.000Z',
        },
      ],
    });
    const repository = new MemoryProjectRepository();
    await repository.create(project);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository}>
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Open records fixture' }));
    expect(await screen.findByText('Gate access detail')).toBeVisible();

    await user.selectOptions(
      screen.getByLabelText('Filter records by operational layer'),
      feature.layerId,
    );
    expect(screen.getByText('Gate access detail')).toBeVisible();
    expect(screen.queryByText('Access note')).toBeNull();

    await user.selectOptions(
      screen.getByLabelText('Filter records by operational feature'),
      feature.id,
    );
    await user.selectOptions(
      screen.getByLabelText('Filter records by operational category'),
      feature.category,
    );
    await user.selectOptions(
      screen.getByLabelText('Filter records by operational status'),
      feature.status,
    );
    await user.selectOptions(screen.getByLabelText('Filter records by record type'), 'note');
    await user.type(screen.getByLabelText('Filter records by tag'), 'gate-filter');
    expect(screen.getByText('Gate access detail')).toBeVisible();

    await user.selectOptions(screen.getByLabelText('Filter records by parcel'), 'parcel-north');
    expect(screen.queryByText('Gate access detail')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Filter records by parcel'), '');
    expect(screen.getByText('Gate access detail')).toBeVisible();
  });
});
