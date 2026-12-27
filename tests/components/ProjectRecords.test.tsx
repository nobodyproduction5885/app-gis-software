import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import NotesPanel from '../../src/components/NotesPanel';
import ParcelManager from '../../src/components/ParcelManager';
import { parseTerrainJson } from '../../src/domain/import';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';

const projectedTerrain = parseTerrainJson(
  JSON.stringify({
    schemaVersion: 1,
    type: 'terrain-grid',
    name: 'Projected grid',
    width: 2,
    height: 2,
    elevations: [0, 1, 2, 3],
    transform: [10, 0, 0, 0, -10, 20],
    crs: { identifier: 'EPSG:32615' },
    horizontalUnits: 'metres',
    elevationUnits: 'metres',
  }),
  {
    filename: 'projected.json',
    importedAt: '2026-07-27T12:00:00.000Z',
  },
).dataset;

function RecordsHarness() {
  const [panel, setPanel] = useState<'parcels' | 'records'>('parcels');
  const state = useProjectState();
  const { project } = state;
  const actions = useProjectActions();

  return (
    <>
      <button type="button" onClick={() => void actions.newProject('Records project')}>
        Initialize project
      </button>
      <button
        type="button"
        disabled={!project}
        onClick={() => actions.setTerrainSource(projectedTerrain)}
      >
        Add projected terrain
      </button>
      <button type="button" onClick={() => setPanel('parcels')}>
        Parcels
      </button>
      <button type="button" onClick={() => setPanel('records')}>
        Land records
      </button>
      <output data-testid="workspace-dirty">{String(state.dirty)}</output>
      <output role={state.status?.tone === 'error' ? 'alert' : undefined}>
        {state.status?.message ?? ''}
      </output>
      {panel === 'parcels' ? <ParcelManager /> : <NotesPanel />}
    </>
  );
}

describe('project parcel and record workflow', () => {
  it('starts empty and supports geometry-backed parcels plus linked record CRUD/filtering', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    render(
      <ProjectProvider
        repository={new MemoryProjectRepository()}
        factories={{
          id: (() => {
            let value = 0;
            return () => `records-${++value}`;
          })(),
          clock: () => '2026-07-27T12:00:00.000Z',
        }}
      >
        <RecordsHarness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Initialize project' }));
    await user.click(screen.getByRole('button', { name: 'Add projected terrain' }));

    await user.click(screen.getByRole('button', { name: 'Parcels' }));
    expect(await screen.findByText(/New projects start empty/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add Parcel' }));
    await user.type(screen.getByLabelText('Name'), 'North field');
    await user.type(screen.getByLabelText('Tags (comma separated)'), 'north, field');
    await user.click(screen.getByRole('button', { name: 'Save Parcel' }));
    expect(await screen.findByText('North field')).toBeVisible();
    expect(screen.getByText(/2\.471 acres/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Land records' }));
    expect(await screen.findByText(/New projects contain no seeded claims/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add Observation' }));
    await user.type(screen.getByLabelText('Title'), 'Soil check');
    await user.type(screen.getByLabelText('Content'), 'Observed dark topsoil.');
    await user.clear(screen.getByLabelText('Observed date/time'));
    await user.type(screen.getByLabelText('Observed date/time'), '2026-07-27T12:00');
    const parcelSelect = screen.getByLabelText('Linked parcel (optional)') as HTMLSelectElement;
    await user.selectOptions(parcelSelect, parcelSelect.options[1]);
    await user.click(screen.getByRole('button', { name: 'Save observation' }));
    const observationCard = (await screen.findByText('Soil check')).closest('article');
    expect(observationCard).not.toBeNull();
    expect(
      within(observationCard!).getByText(
        (_content, element) => element?.textContent === 'observation · Observed',
      ),
    ).toBeVisible();
    expect(within(observationCard!).getByText(/Parcel: North field/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Add Note' }));
    await user.type(screen.getByLabelText('Title'), 'Gate note');
    await user.type(screen.getByLabelText('Content'), 'Use the north gate.');
    await user.clear(screen.getByLabelText('Note date/time'));
    await user.type(screen.getByLabelText('Note date/time'), '2026-07-27T13:00');
    const noteParcelSelect = screen.getByLabelText('Linked parcel (optional)') as HTMLSelectElement;
    await user.selectOptions(noteParcelSelect, noteParcelSelect.options[1]);
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(await screen.findByText('Gate note')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Add Work Item' }));
    await user.type(screen.getByLabelText('Title'), 'Inspect fence');
    await user.type(screen.getByLabelText('Description'), 'Walk the boundary.');
    await user.selectOptions(screen.getByLabelText('Priority'), 'high');
    const workParcelSelect = screen.getByLabelText('Linked parcel (optional)') as HTMLSelectElement;
    await user.selectOptions(workParcelSelect, workParcelSelect.options[1]);
    await user.click(screen.getByRole('button', { name: 'Save work item' }));
    expect(await screen.findByText('Inspect fence')).toBeVisible();
    expect(screen.getByText(/planned · high priority/)).toBeVisible();

    await user.type(screen.getByLabelText('Filter records'), 'nothing matches');
    expect(screen.getByText(/No records match this view/)).toBeVisible();
    await user.clear(screen.getByLabelText('Filter records'));
    const currentObservationCard = screen.getByText('Soil check').closest('article');
    await user.click(within(currentObservationCard!).getByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText('Content'));
    await user.type(screen.getByLabelText('Content'), 'Observed moist dark topsoil.');
    await user.click(screen.getByRole('button', { name: 'Save observation' }));
    expect(await screen.findByText('Observed moist dark topsoil.')).toBeVisible();
    const updatedObservationCard = screen.getByText('Soil check').closest('article');
    await user.click(within(updatedObservationCard!).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByText('Soil check')).not.toBeInTheDocument();
  }, 60_000);

  it('supports attachment metadata CRUD/filtering and blocks deletion of linked records', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    render(
      <ProjectProvider
        repository={new MemoryProjectRepository()}
        factories={{
          id: (() => {
            let value = 0;
            return () => `attachment-${++value}`;
          })(),
          clock: () => '2026-07-27T12:00:00.000Z',
        }}
      >
        <RecordsHarness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Initialize project' }));
    await user.click(screen.getByRole('button', { name: 'Land records' }));
    await user.click(screen.getByRole('button', { name: 'Add Note' }));
    await user.type(screen.getByLabelText('Title'), 'Linked note');
    await user.type(screen.getByLabelText('Content'), 'Attachment target');
    await user.clear(screen.getByLabelText('Note date/time'));
    await user.type(screen.getByLabelText('Note date/time'), '2026-07-27T12:00');
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    await user.click(screen.getByRole('button', { name: 'Add Legacy Reference' }));
    await user.type(screen.getByLabelText('Filename'), 'field-photo.jpg');
    await user.clear(screen.getByLabelText('Media type'));
    await user.type(screen.getByLabelText('Media type'), 'image/jpeg');
    await user.clear(screen.getByLabelText('Declared byte size'));
    await user.type(screen.getByLabelText('Declared byte size'), '2048');
    await user.selectOptions(screen.getByLabelText('Linked record type'), 'note');
    await user.selectOptions(screen.getByLabelText('Linked record'), 'attachment-2');
    await user.type(screen.getByLabelText('Description'), 'North gate image');
    await user.type(screen.getByLabelText('Reference location (optional)'), 'camera:42');
    await user.click(screen.getByRole('button', { name: 'Save Attachment Metadata' }));

    const attachmentCard = (await screen.findByText('field-photo.jpg')).closest('article');
    expect(attachmentCard).not.toBeNull();
    expect(within(attachmentCard!).getByText(/Linked note: Linked note/)).toBeVisible();
    expect(screen.getByTestId('workspace-dirty')).toHaveTextContent('true');

    await user.type(screen.getByLabelText('Filter attachment metadata'), 'camera:42');
    expect(screen.getByText('field-photo.jpg')).toBeVisible();
    await user.clear(screen.getByLabelText('Filter attachment metadata'));
    await user.click(within(attachmentCard!).getByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText('Description'));
    await user.type(screen.getByLabelText('Description'), 'Updated metadata');
    await user.click(screen.getByRole('button', { name: 'Save Attachment Metadata' }));
    expect(await screen.findByText('Updated metadata')).toBeVisible();

    const noteCard = screen.getByText('Linked note').closest('article');
    await user.click(within(noteCard!).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('attachment metadata linked');
    expect(screen.getByText('Linked note')).toBeVisible();

    const updatedAttachmentCard = screen.getByText('field-photo.jpg').closest('article');
    await user.click(within(updatedAttachmentCard!).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByText('field-photo.jpg')).not.toBeInTheDocument();
    await user.click(within(noteCard!).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByText('Linked note')).not.toBeInTheDocument();
  }, 30_000);

  it('admits a browser attachment through the accessible vault input and exposes exact identity', async () => {
    const user = userEvent.setup();
    render(
      <ProjectProvider
        repository={new MemoryProjectRepository()}
        factories={{
          id: (() => {
            let value = 0;
            return () => `embedded-${++value}`;
          })(),
          clock: () => '2026-08-26T12:00:00.000Z',
        }}
      >
        <RecordsHarness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Initialize project' }));
    await user.click(screen.getByRole('button', { name: 'Land records' }));
    const bytes = new Uint8Array([115, 121, 110, 116, 104, 101, 116, 105, 99]);
    await user.upload(
      screen.getByLabelText('Choose embedded attachment'),
      new File([bytes], 'synthetic.txt', { type: 'text/plain' }),
    );

    const card = (await screen.findByText('synthetic.txt')).closest('article');
    expect(card).not.toBeNull();
    expect(within(card!).getByText(/text\/plain · 9 bytes · Embedded/)).toBeVisible();
    expect(within(card!).getByText(/SHA-256: b3cc0475/)).toBeVisible();
    expect(within(card!).getByText(/Content reuse: 1 metadata record/)).toBeVisible();
    expect(within(card!).getByRole('button', { name: 'Export File' })).toBeEnabled();
    await user.click(within(card!).getByRole('button', { name: 'Edit' }));
    expect(
      screen.getByText(/Embedded bytes and their exact SHA-256 identity remain unchanged/),
    ).toBeVisible();
    await user.clear(screen.getByLabelText('Description'));
    await user.type(screen.getByLabelText('Description'), 'Relinked without recopying bytes');
    await user.click(screen.getByRole('button', { name: 'Save Attachment Metadata' }));
    const updatedCard = screen.getByText('synthetic.txt').closest('article');
    expect(within(updatedCard!).getByText('Relinked without recopying bytes')).toBeVisible();
    expect(within(updatedCard!).getByText(/SHA-256: b3cc0475/)).toBeVisible();
  });
});
