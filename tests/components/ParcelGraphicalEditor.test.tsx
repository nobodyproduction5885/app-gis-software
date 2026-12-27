import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LazyParcelGraphicalEditor from '../../src/components/LazyParcelGraphicalEditor';
import ParcelGraphicalEditor, {
  type ParcelGraphicalEditorProps,
} from '../../src/components/ParcelGraphicalEditor';
import { createParcel } from '../../src/domain/parcel';
import { spatialReferenceFromTerrain } from '../../src/domain/spatialReference';
import {
  createTerrainDataset,
  knownMetadata,
  unknownMetadata,
  type TerrainDataset,
} from '../../src/domain/terrain';
import { createParcelGraphicalEditMapping } from '../../src/rendering/parcelEditMapping';
import {
  createParcelEditViewport,
  projectCoordinateToParcelViewport,
} from '../../src/rendering/parcelEditViewport';

describe('ParcelGraphicalEditor', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('exports a dedicated React lazy boundary', () => {
    expect((LazyParcelGraphicalEditor as unknown as { readonly $$typeof: symbol }).$$typeof).toBe(
      Symbol.for('react.lazy'),
    );
  });

  it('requires an explicit orthographic north-up transition and preserves the draft while locked', async () => {
    const onRequest = vi.fn();
    const props = existingProps({
      viewMode: 'perspective-3d',
      northUp: false,
      onRequestOrthographicNorthUp: onRequest,
    });
    const { rerender } = render(<ParcelGraphicalEditor {...props} />);
    const heading = screen.getByRole('heading', { name: /graphical parcel editor —/i });
    expect(heading).toHaveFocus();
    expect(screen.getByLabelText('Active terrain footprint')).toBeInTheDocument();
    expect(screen.getByText(/requires a real orthographic 2D, north-up view/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Draw' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save parcel changes' })).toBeDisabled();
    expect(screen.getByLabelText('Vertex 2 x')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Insert after selected' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete selected' })).toBeDisabled();
    expect(screen.getByLabelText('Polygon delta x')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Apply polygon movement' })).toBeDisabled();
    expect(screen.getByLabelText('Snap tolerance pixels')).toBeDisabled();
    const parcelVertexSnapping = screen.getByLabelText('Existing parcel vertices');
    expect(parcelVertexSnapping).toBeDisabled();

    // Synthetic events exercise the handler guard even if a future refactor weakens DOM disabling.
    fireEvent.change(screen.getByLabelText('Vertex 2 x'), { target: { value: '99' } });
    fireEvent.change(screen.getByLabelText('Polygon delta x'), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText('Snap tolerance pixels'), { target: { value: '47' } });
    fireEvent.change(parcelVertexSnapping, { target: { checked: true } });
    rerender(<ParcelGraphicalEditor {...props} />);
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('4');
    expect(screen.getByLabelText('Polygon delta x')).toHaveValue('0');
    expect(screen.getByLabelText('Snap tolerance pixels')).toHaveValue('12');
    expect(screen.getByLabelText('Existing parcel vertices')).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: /enter orthographic 2D north up/i }));
    expect(onRequest).toHaveBeenCalledOnce();

    rerender(<ParcelGraphicalEditor {...props} viewMode="orthographic-2d" northUp />);
    expect(screen.getByRole('button', { name: 'Draw' })).toBeEnabled();
    expect(screen.getAllByLabelText(/^Vertex \d+ x$/)).toHaveLength(4);
  });

  it('rejects programmatic and keyboard geometry mutations after readiness is withdrawn', () => {
    const props = existingProps();
    const { rerender } = render(<ParcelGraphicalEditor {...props} />);
    const surface = screen.getByRole('application', { name: /north-up parcel drawing surface/i });
    mockSurfaceBounds(surface);

    fireEvent.change(screen.getByLabelText('Vertex 2 x'), { target: { value: '9' } });
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('9');

    rerender(<ParcelGraphicalEditor {...props} viewMode="perspective-3d" northUp={false} />);
    const lockedVertex = screen.getByLabelText('Vertex 2 x');
    expect(lockedVertex).toBeDisabled();
    fireEvent.change(lockedVertex, { target: { value: '12' } });
    act(() => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));

    const vertexStart = projectToClient(props, [9, 0]);
    const vertexTarget = projectToClient(props, [16, 0]);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Parcel vertex 2' }), {
      pointerId: 77,
      clientX: vertexStart.x,
      clientY: vertexStart.y,
    });
    fireEvent.pointerMove(surface, {
      pointerId: 77,
      clientX: vertexTarget.x,
      clientY: vertexTarget.y,
      timeStamp: 1_000,
    });
    fireEvent.pointerUp(surface, { pointerId: 77 });

    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('9');
    expect(screen.getByText(/Pointer editing was blocked/i)).toBeVisible();

    rerender(<ParcelGraphicalEditor {...props} viewMode="orthographic-2d" northUp />);
    act(() => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('4');
  });

  it('draws a new parcel by keyboard and mutates nothing until explicit Save', async () => {
    const onSave = vi.fn(() => true);
    const props = newParcelProps({ onSave });
    const parcelsBefore = JSON.stringify(props.parcels);
    render(<ParcelGraphicalEditor {...props} />);

    for (const [x, y] of [
      [0, 0],
      [40, 0],
      [40, 30],
      [0, 30],
    ]) {
      fireEvent.change(screen.getByLabelText('New vertex x'), { target: { value: String(x) } });
      fireEvent.change(screen.getByLabelText('New vertex y'), { target: { value: String(y) } });
      await userEvent.click(screen.getByRole('button', { name: 'Add numeric vertex' }));
    }
    expect(JSON.stringify(props.parcels)).toBe(parcelsBefore);
    expect(screen.getByText(/Domain status:/).parentElement).toHaveTextContent('invalid');
    await userEvent.click(screen.getByRole('button', { name: 'Close polygon' }));
    expect(screen.getByText(/No geometry defects detected/i)).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Save parcel changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        parcelId: 'parcel-draft-stable',
        isNewParcel: true,
        polygon: [
          [0, 0],
          [40, 0],
          [40, 30],
          [0, 30],
          [0, 0],
        ],
      }),
    );
    expect(JSON.stringify(props.parcels)).toBe(parcelsBefore);
    expect(screen.getByRole('status')).toHaveTextContent('closed');
  });

  it('supports numeric edit, insert, delete, movement, restore, undo, redo, and stable existing ID', async () => {
    const onSave = vi.fn(() => true);
    render(<ParcelGraphicalEditor {...existingProps({ onSave })} />);

    fireEvent.change(screen.getByLabelText('Vertex 2 x'), { target: { value: '6' } });
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('6');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('4');
    await userEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('6');

    await userEvent.click(screen.getByRole('button', { name: 'Insert after selected' }));
    expect(screen.getAllByLabelText(/^Vertex \d+ x$/)).toHaveLength(5);
    await userEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(screen.getAllByLabelText(/^Vertex \d+ x$/)).toHaveLength(4);

    fireEvent.change(screen.getByLabelText('Polygon delta x'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Polygon delta y'), { target: { value: '-5' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply polygon movement' }));
    expect(screen.getByLabelText('Vertex 1 x')).toHaveValue('10');
    expect(screen.getByLabelText('Vertex 1 y')).toHaveValue('-5');
    await userEvent.click(screen.getByRole('button', { name: 'Restore original' }));
    expect(screen.getByLabelText('Vertex 1 x')).toHaveValue('0');
    expect(screen.getByLabelText('Vertex 1 y')).toHaveValue('0');

    await userEvent.click(screen.getByRole('button', { name: 'Save parcel changes' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toEqual(
      expect.objectContaining({ parcelId: 'parcel-existing', isNewParcel: false }),
    );
  });

  it('supports graphical drag, segment insertion, and polygon movement as bounded pointer actions', async () => {
    const { container } = render(<ParcelGraphicalEditor {...existingProps()} />);
    const surface = screen.getByRole('application', { name: /north-up parcel drawing surface/i });
    mockSurfaceBounds(surface);
    const props = existingProps();

    const vertexTarget = projectToClient(props, [7, 0]);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Parcel vertex 2' }), {
      pointerId: 1,
      clientX: projectToClient(props, [4, 0]).x,
      clientY: projectToClient(props, [4, 0]).y,
    });
    fireEvent.pointerMove(surface, {
      pointerId: 1,
      clientX: vertexTarget.x,
      clientY: vertexTarget.y,
    });
    fireEvent.pointerUp(surface, { pointerId: 1 });
    expect(Number(screen.getByLabelText('Vertex 2 x').getAttribute('value'))).toBeCloseTo(7, 10);
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('4');

    await userEvent.click(screen.getByRole('button', { name: 'Insert' }));
    const segment = container.querySelector('[aria-label="Insert vertex on segment 1"]');
    expect(segment).not.toBeNull();
    const midpoint = projectToClient(props, [2, 0]);
    fireEvent.pointerDown(segment!, { pointerId: 2, clientX: midpoint.x, clientY: midpoint.y });
    expect(screen.getAllByLabelText(/^Vertex \d+ x$/)).toHaveLength(5);

    await userEvent.click(screen.getByRole('button', { name: 'Move' }));
    const path = container.querySelector('[aria-label="Transient parcel geometry"]');
    expect(path).not.toBeNull();
    const moveStart = projectToClient(props, [2, 2]);
    const moveEnd = projectToClient(props, [5, 4]);
    fireEvent.pointerDown(path!, { pointerId: 3, clientX: moveStart.x, clientY: moveStart.y });
    fireEvent.pointerMove(surface, {
      pointerId: 3,
      clientX: moveEnd.x,
      clientY: moveEnd.y,
    });
    fireEvent.pointerUp(surface, { pointerId: 3 });
    expect(Number(screen.getByLabelText('Vertex 1 x').getAttribute('value'))).toBeCloseTo(3, 5);
    expect(Number(screen.getByLabelText('Vertex 1 y').getAttribute('value'))).toBeCloseTo(2, 5);
  });

  it('applies opt-in selected-source-cell snapping with a visible candidate', async () => {
    const props = newParcelProps({ selectedSourceCell: { column: 5, row: 5 } });
    render(<ParcelGraphicalEditor {...props} />);
    const surface = screen.getByRole('application');
    mockSurfaceBounds(surface);
    await userEvent.click(screen.getByLabelText('Explicitly selected full-resolution source cell'));
    const candidateProject: [number, number] = [50, 40];
    const client = projectToClient(props, candidateProject);
    fireEvent.pointerMove(surface, { clientX: client.x, clientY: client.y });
    expect(
      screen.getByText(/Snap candidate: Explicitly selected full-resolution source cell/i),
    ).toBeVisible();
    expect(
      screen.getByLabelText(/visible selected-source-cell snap candidate/i),
    ).toBeInTheDocument();
    fireEvent.click(surface, { clientX: client.x + 2, clientY: client.y + 2 });
    expect(screen.getByLabelText('Vertex 1 x')).toHaveValue('50');
    expect(screen.getByLabelText('Vertex 1 y')).toHaveValue('40');
  });

  it('exposes bounded pointer evidence and commits the deterministic parcel-vertex tie winner', async () => {
    const contextParcel = createParcel({
      ...existingParcel(),
      id: 'parcel-context',
      name: 'Context parcel',
    });
    const props = newParcelProps({ parcels: [contextParcel] });
    const { container } = render(<ParcelGraphicalEditor {...props} />);
    const surface = screen.getByRole('application');
    mockSurfaceBounds(surface);
    expect(container.querySelector('[data-snap-kind]')).toBeNull();
    expect(surface).toHaveAttribute('data-pointer-project-x', '');
    expect(surface).toHaveAttribute('data-pointer-project-y', '');
    expect(surface).toHaveAttribute('data-snap-tolerance-pixels', '12');

    await userEvent.click(screen.getByLabelText('Existing parcel vertices'));
    await userEvent.click(screen.getByLabelText('Active display-grid intersections'));
    const target = projectToClient(props, [0, 0]);
    const near = { x: target.x + 5, y: target.y - 5 };
    fireEvent.pointerMove(surface, {
      clientX: near.x,
      clientY: near.y,
      timeStamp: 1_000,
    });

    const marker = container.querySelector('[data-snap-kind="parcel-vertex"]');
    expect(marker).not.toBeNull();
    expect(marker).toHaveAttribute('data-candidate-id', 'parcel:parcel-context:vertex:0');
    expect(marker).toHaveAttribute('data-project-x', '0');
    expect(marker).toHaveAttribute('data-project-y', '0');
    expect(Number(surface.getAttribute('data-pointer-project-x'))).not.toBe(0);
    expect(Number(surface.getAttribute('data-pointer-project-y'))).not.toBe(0);
    expect(screen.getByText(/Snap candidate: Existing parcel vertices/i)).toBeVisible();

    fireEvent.click(surface, { clientX: near.x, clientY: near.y });
    expect(screen.getByLabelText('Vertex 1 x')).toHaveValue('0');
    expect(screen.getByLabelText('Vertex 1 y')).toHaveValue('0');

    const outside = projectToClient(props, [45, 45]);
    fireEvent.pointerMove(surface, {
      clientX: outside.x,
      clientY: outside.y,
      timeStamp: 2_000,
    });
    expect(container.querySelector('[data-snap-kind]')).toBeNull();
    expect(screen.getByText('No snap candidate highlighted.')).toBeVisible();
  });

  it('exposes bounded parcel-vertex and display-grid snapping as separate opt-in modes', async () => {
    const current = existingParcel();
    const nearby = createParcel({
      ...current,
      id: 'parcel-nearby',
      name: 'Nearby parcel',
      polygon: [
        [20, 20],
        [30, 20],
        [30, 30],
        [20, 30],
        [20, 20],
      ],
    });
    const props = existingProps({ parcel: current, parcels: [current, nearby] });
    render(<ParcelGraphicalEditor {...props} />);
    const surface = screen.getByRole('application');
    mockSurfaceBounds(surface);

    await userEvent.click(screen.getByLabelText('Existing parcel vertices'));
    const parcelPoint = projectToClient(props, [20, 20]);
    fireEvent.pointerMove(surface, { clientX: parcelPoint.x, clientY: parcelPoint.y });
    expect(screen.getByText(/Snap candidate: Existing parcel vertices/i)).toBeVisible();

    await userEvent.click(screen.getByLabelText('Existing parcel vertices'));
    await userEvent.click(screen.getByLabelText('Active display-grid intersections'));
    const displayPoint = projectToClient(props, [40, 50]);
    fireEvent.pointerMove(surface, {
      clientX: displayPoint.x,
      clientY: displayPoint.y,
      timeStamp: 1_000,
    });
    expect(screen.getByText(/Snap candidate: Active display-grid intersections/i)).toBeVisible();
  });

  it('shows complete geometry audit and withholds save for invalid geometry', async () => {
    render(<ParcelGraphicalEditor {...existingProps()} />);
    fireEvent.change(screen.getByLabelText('Vertex 2 x'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Vertex 2 y'), { target: { value: '4' } });
    expect(screen.getByRole('list', { name: /parcel geometry issues/i })).toBeVisible();
    expect(screen.getByText(/same coordinate is used/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save parcel changes' })).toBeDisabled();
    expect(screen.getByText(/Perimeter:/)).toHaveTextContent('projected planar');
  });

  it('cancels with Escape and never invokes Save', async () => {
    const onCancel = vi.fn();
    const onSave = vi.fn();
    render(<ParcelGraphicalEditor {...existingProps({ onCancel, onSave })} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(onCancel.mock.calls[0][0]).toEqual(expect.objectContaining({ reason: 'escape' }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('cancels through the visible control without changing caller-owned parcel state', async () => {
    const parcel = existingParcel();
    const before = JSON.stringify(parcel);
    const onCancel = vi.fn();
    const onSave = vi.fn();
    render(
      <ParcelGraphicalEditor {...existingProps({ parcel, parcels: [parcel], onCancel, onSave })} />,
    );
    fireEvent.change(screen.getByLabelText('Vertex 2 x'), { target: { value: '12' } });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ reason: 'user' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(JSON.stringify(parcel)).toBe(before);
  });

  it('reports invalid numeric input and a rejected Save without discarding the draft', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Project command rejected the save.'));
    render(<ParcelGraphicalEditor {...existingProps({ onSave })} />);
    fireEvent.change(screen.getByLabelText('Polygon delta x'), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply polygon movement' }));
    expect(screen.getByRole('status')).toHaveTextContent('requires both x and y values');

    fireEvent.change(screen.getByLabelText('Polygon delta x'), { target: { value: '0' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save parcel changes' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Project command rejected the save.'),
    );
    expect(screen.getByRole('application')).toBeInTheDocument();
  });

  it('rejects content revision drift without cancelling and cancels same-ID project replacement', async () => {
    const onCancel = vi.fn();
    const props = existingProps({ onCancel });
    const { rerender } = render(<ParcelGraphicalEditor {...props} />);
    rerender(<ParcelGraphicalEditor {...props} projectContentRevision={12} />);
    expect(screen.getByText(/project changed while the parcel editor was open/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save parcel changes' })).toBeDisabled();
    expect(onCancel).not.toHaveBeenCalled();

    rerender(
      <ParcelGraphicalEditor {...props} projectContentRevision={12} projectSessionGeneration={8} />,
    );
    await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(onCancel.mock.calls[0][0]).toEqual(expect.objectContaining({ reason: 'stale' }));
  });

  it('preserves a session across compatible source/Derived switching', async () => {
    const onCancel = vi.fn();
    const source = terrainFixture();
    const derived = terrainFixture({ derived: true, id: 'terrain-derived' });
    const props = existingProps({ activeTerrain: source, onCancel });
    const { rerender } = render(<ParcelGraphicalEditor {...props} />);
    fireEvent.change(screen.getByLabelText('Vertex 2 x'), { target: { value: '6' } });
    rerender(<ParcelGraphicalEditor {...props} activeTerrain={derived} />);
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('6');
    expect(screen.getByText(/Active terrain: Derived terrain \(Derived\)/)).toBeVisible();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('explains unavailable affine metadata and preserves coordinate editing as the fallback', async () => {
    const onCancel = vi.fn();
    const terrain = terrainFixture({ unknownTransform: true });
    render(
      <ParcelGraphicalEditor
        {...existingProps({
          activeTerrain: terrain,
          projectSpatialReference: spatialReferenceFromTerrain(terrainFixture()),
          onCancel,
        })}
      />,
    );
    expect(
      screen.getByRole('heading', { name: /graphical parcel editor unavailable/i }),
    ).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('affine transform is unknown');
    expect(screen.getByText(/Coordinate-text editing remains available/i)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /close graphical editor/i }));
    expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ reason: 'unavailable' }));
  });

  it('provides keyboard vertex navigation and Ctrl+Z history', async () => {
    render(<ParcelGraphicalEditor {...existingProps()} />);
    const surface = screen.getByRole('application');
    surface.focus();
    fireEvent.keyDown(surface, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: '2', pressed: true })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Vertex 2 x'), { target: { value: '9' } });
    act(() => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }));
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('4');
    expect(screen.getByRole('status')).toHaveTextContent(/Undid/);
  });

  it('leaves native undo shortcuts to focused editable controls', () => {
    render(<ParcelGraphicalEditor {...existingProps()} />);
    const input = screen.getByLabelText('Vertex 2 x');
    fireEvent.change(input, { target: { value: '9' } });
    input.focus();

    expect(fireEvent.keyDown(input, { key: 'z', ctrlKey: true })).toBe(true);
    expect(input).toHaveValue('9');
    expect(screen.getByRole('status')).not.toHaveTextContent(/Undid/);

    const surface = screen.getByRole('application');
    surface.focus();
    fireEvent.keyDown(surface, { key: 'z', ctrlKey: true });
    expect(screen.getByLabelText('Vertex 2 x')).toHaveValue('4');
  });
});

function existingProps(
  overrides: Partial<ParcelGraphicalEditorProps> = {},
): ParcelGraphicalEditorProps {
  const terrain = overrides.activeTerrain ?? terrainFixture();
  const parcel = overrides.parcel === undefined ? existingParcel() : overrides.parcel;
  return {
    editSessionId: 'parcel-editor-session',
    projectId: 'project-1',
    projectSessionGeneration: 7,
    projectContentRevision: 11,
    activeTerrain: terrain,
    projectSpatialReference:
      overrides.projectSpatialReference ?? spatialReferenceFromTerrain(terrainFixture()),
    parcel,
    parcels: parcel ? [parcel] : [],
    displayGrid: {
      sourceColumnIndices: [0, 2, 4, 6, 9],
      sourceRowIndices: [0, 2, 4, 6, 9],
    },
    selectedSourceCell: null,
    viewMode: 'orthographic-2d',
    northUp: true,
    onRequestOrthographicNorthUp: vi.fn(),
    onSave: vi.fn(() => true),
    onCancel: vi.fn(),
    ...overrides,
  };
}

function newParcelProps(
  overrides: Partial<ParcelGraphicalEditorProps> = {},
): ParcelGraphicalEditorProps {
  return existingProps({
    parcel: null,
    parcels: [],
    newParcelDraftId: 'parcel-draft-stable',
    ...overrides,
  });
}

function existingParcel() {
  return createParcel({
    id: 'parcel-existing',
    name: 'Existing parcel',
    polygon: [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ],
    status: 'active',
    createdAt: '2026-08-12T00:00:00.000Z',
    updatedAt: '2026-08-12T00:00:00.000Z',
  });
}

interface TerrainOptions {
  readonly id?: string;
  readonly derived?: boolean;
  readonly unknownTransform?: boolean;
}

function terrainFixture(options: TerrainOptions = {}): TerrainDataset {
  return createTerrainDataset({
    id: options.id ?? (options.derived ? 'terrain-derived' : 'terrain-source'),
    name: options.derived ? 'Derived terrain' : 'Source terrain',
    source: {
      filename: options.derived ? 'derived' : 'source.tif',
      format: options.derived ? 'derived' : 'geotiff',
      importedAt: '2026-08-12T00:00:00.000Z',
      fingerprint: options.derived ? 'fnv1a64:derived' : 'fnv1a64:source',
      selectedBand: options.derived ? null : 1,
      sampleType: knownMetadata('Float64'),
    },
    width: 10,
    height: 10,
    elevations: Array.from({ length: 100 }, (_, index) => index),
    noData: { mask: Array.from({ length: 100 }, () => false), sourceValue: null },
    bounds: knownMetadata({ west: 0, south: 0, east: 90, north: 90 }),
    georeferencing: {
      transform: options.unknownTransform
        ? unknownMetadata('Fixture transform missing.')
        : knownMetadata({ values: [10, 0, 0, 0, -10, 90] }),
      cellSize: knownMetadata({ x: 10, y: 10 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615' }),
    warnings: [],
    provenance: options.derived
      ? {
          classification: 'Derived',
          sourceLayerIds: ['terrain-source'],
          method: { name: 'fixture', version: '1', parameters: {} },
          units: 'metre',
          generatedAt: '2026-08-12T00:00:00.000Z',
          warnings: [],
          limitations: [],
        }
      : { classification: 'Imported', warnings: [], limitations: [] },
  });
}

function mockSurfaceBounds(surface: HTMLElement): void {
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 800,
    bottom: 560,
    width: 800,
    height: 560,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

function projectToClient(
  props: ParcelGraphicalEditorProps,
  coordinate: readonly [number, number],
): { readonly x: number; readonly y: number } {
  const mapping = createParcelGraphicalEditMapping(
    props.activeTerrain,
    props.projectSpatialReference,
  );
  if (mapping.status !== 'available') throw new Error(mapping.reason);
  return projectCoordinateToParcelViewport(createParcelEditViewport(mapping), coordinate);
}
