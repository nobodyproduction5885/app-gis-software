import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import ParcelManager from '../../src/components/ParcelManager';
import { calculateParcelArea } from '../../src/domain/parcel';
import {
  spatialReferenceFromTerrain,
  spatialReferencesCompatible,
} from '../../src/domain/spatialReference';
import { createTerrainDataset, knownMetadata, unknownMetadata } from '../../src/domain/terrain';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';
import { createProjectFixture } from '../helpers/projectFixture';

function Harness() {
  const state = useProjectState();
  const actions = useProjectActions();
  const fixture = createProjectFixture();
  const source = fixture.terrainLayers[0];
  const compatible = createTerrainDataset({
    ...source,
    id: 'compatible-source',
    name: 'Compatible source',
    source: { ...source.source, fingerprint: 'fnv1a64:compatible' },
  });
  const feet = createTerrainDataset({
    ...source,
    id: 'feet-source',
    name: 'Feet source',
    source: { ...source.source, fingerprint: 'fnv1a64:feet' },
    horizontalUnits: knownMetadata({ code: 'foot', label: 'feet' }),
  });
  const otherEpsg = createTerrainDataset({
    ...source,
    id: 'other-epsg',
    name: 'Other EPSG',
    source: { ...source.source, fingerprint: 'fnv1a64:other-epsg' },
    crs: knownMetadata({ identifier: 'EPSG:26915' }),
  });
  return (
    <>
      <output data-testid="active-layer">{state.project?.activeTerrainLayerId ?? ''}</output>
      <output data-testid="terrain-ids">
        {state.project?.terrainLayers.map((terrain) => terrain.id).join('|') ?? ''}
      </output>
      <output role={state.status?.tone === 'error' ? 'alert' : undefined}>
        {state.status?.message ?? ''}
      </output>
      <button type="button" onClick={() => void actions.openProject('project-fixture')}>
        Open
      </button>
      <button type="button" onClick={() => actions.setActiveTerrainLayer('terrain-source')}>
        Source active
      </button>
      <button type="button" onClick={() => actions.setActiveTerrainLayer('terrain-derived')}>
        Derived active
      </button>
      <button type="button" onClick={() => actions.setTerrainSource(compatible)}>
        Compatible replacement
      </button>
      <button type="button" onClick={() => actions.setTerrainSource(feet)}>
        Feet replacement
      </button>
      <button type="button" onClick={() => actions.setTerrainSource(otherEpsg)}>
        EPSG replacement
      </button>
      <ParcelManager />
    </>
  );
}

describe('durable project spatial reference', () => {
  it('keeps parcel area stable across source/derived selection and compatible replacement', async () => {
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository}>
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const initialArea = screen.getByText(/Area: 2\.471 acres/).textContent;
    await user.click(screen.getByRole('button', { name: 'Source active' }));
    expect(screen.getByText(/Area: 2\.471 acres/).textContent).toBe(initialArea);
    await user.click(screen.getByRole('button', { name: 'Derived active' }));
    expect(screen.getByText(/Area: 2\.471 acres/).textContent).toBe(initialArea);
    await user.click(screen.getByRole('button', { name: 'Compatible replacement' }));
    expect(screen.getByTestId('terrain-ids')).toHaveTextContent('compatible-source');
    expect(screen.getByText(/Area: 2\.471 acres/).textContent).toBe(initialArea);
  });

  it('blocks metre-to-feet and projected-EPSG replacement while spatial records exist', async () => {
    const repository = new MemoryProjectRepository();
    await repository.create(createProjectFixture());
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={repository}>
        <Harness />
      </ProjectProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Feet replacement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('spatially incompatible');
    expect(screen.getByTestId('terrain-ids')).toHaveTextContent('terrain-source|terrain-derived');
    await user.click(screen.getByRole('button', { name: 'EPSG replacement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('spatially incompatible');
    expect(screen.getByTestId('terrain-ids')).toHaveTextContent('terrain-source|terrain-derived');
  });

  it('treats geographic and unknown references truthfully and preserves source-derived compatibility', () => {
    const fixture = createProjectFixture();
    const sourceReference = fixture.spatialReference;
    expect(
      spatialReferencesCompatible(
        sourceReference,
        spatialReferenceFromTerrain(fixture.terrainLayers[1]),
      ),
    ).toBe(true);

    const source = fixture.terrainLayers[0];
    const geographic = createTerrainDataset({
      ...source,
      id: 'geographic',
      crs: knownMetadata({ identifier: 'EPSG:4326' }),
      horizontalUnits: knownMetadata({ code: 'degree', label: 'degrees' }),
    });
    const unknown = createTerrainDataset({
      ...source,
      id: 'unknown',
      crs: unknownMetadata('missing'),
      horizontalUnits: unknownMetadata('missing'),
    });
    expect(
      calculateParcelArea(fixture.parcels[0], spatialReferenceFromTerrain(geographic)),
    ).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('geographic') });
    expect(
      calculateParcelArea(fixture.parcels[0], spatialReferenceFromTerrain(unknown)),
    ).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('unknown') });
  });
});
