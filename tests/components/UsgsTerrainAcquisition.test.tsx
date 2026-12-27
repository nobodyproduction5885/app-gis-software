import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UsgsTerrainAcquisition from '../../src/components/UsgsTerrainAcquisition';
import { createLandProject } from '../../src/domain/project';
import { createProjectFixture } from '../helpers/projectFixture';

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  metadata: vi.fn(),
  prepare: vi.fn(),
  acquire: vi.fn(),
  preflight: vi.fn(),
  acquireProduct: vi.fn(),
  epqs: vi.fn(),
}));
vi.mock('../../src/integrations/usgs/tnmAccess', () => ({ searchUsgsProducts: mocks.search }));
vi.mock('../../src/integrations/usgs/imageService', () => ({
  fetchImageServiceMetadata: mocks.metadata,
  prepareUsgsExtract: mocks.prepare,
  acquirePreparedUsgsExtract: mocks.acquire,
}));
vi.mock('../../src/integrations/usgs/epqs', () => ({ verifyPointWithEpqs: mocks.epqs }));

const service = {
  name: '3DEPElevation',
  currentVersion: 11.3,
  capabilities: ['Image'],
  maxImageWidth: 8000,
  maxImageHeight: 8000,
  pixelType: 'F32',
  spatialReferenceWkid: 3857,
  description: 'fixture',
  attribution: 'USGS 3DEP',
  defaultResamplingMethod: 'Bilinear',
} as const;
const services = {
  searchProducts: mocks.search,
  fetchMetadata: mocks.metadata,
  prepareExtract: mocks.prepare,
  acquireExtract: mocks.acquire,
  verifyPoint: mocks.epqs,
  preflightProduct: mocks.preflight,
  acquireProduct: mocks.acquireProduct,
};

const emptyProject = () =>
  createLandProject({
    id: 'empty-project',
    name: 'Empty project',
    createdAt: '2026-08-10T00:00:00.000Z',
    updatedAt: '2026-08-10T00:00:00.000Z',
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function prepareBoundedExtract() {
  fireEvent.click(screen.getByRole('button', { name: 'Create extract intent' }));
  fireEvent.click(screen.getByRole('button', { name: 'Approve export preparation' }));
  return screen.findByRole('button', { name: 'Confirm prepared extract and download TIFF' });
}

describe('USGS terrain acquisition workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.search.mockResolvedValue([
      {
        id: 'product-1',
        title: 'USGS 1 Meter fixture',
        family: 'one-metre',
        nominalResolutionMetres: 1,
        format: 'GeoTIFF',
        boundingBox: null,
        publicationDate: '2025-01-01',
        acquisitionDate: null,
        downloadUrl: 'https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/test.tif',
        metadataUrl: null,
        thumbnailUrl: null,
        byteSize: 1000,
        source: 'USGS',
        attribution: 'USGS 3DEP',
        warnings: [],
        providerMetadata: {},
        rank: 1,
        rankExplanation: 'Manageable one-metre DEM products are ranked first.',
        directImport: {
          status: 'eligible-for-preflight',
          reason: 'Remote dimensions require preflight.',
        },
      },
    ]);
    mocks.metadata.mockResolvedValue(service);
    mocks.prepare.mockImplementation(async (intent) => ({
      id: `usgs-prepared-${intent.id}`,
      intent,
      downloadUrl: 'https://elevation.nationalmap.gov/mock.tif',
      exportResponseId: 'fixture-response',
      extent: { west: 500000, south: 4099980, east: 500020, north: 4100000 },
      width: 2,
      height: 2,
      totalCells: 4,
      actualCellSize: [10, 10],
      outputCrs: intent.outputCrs,
      scale: null,
      expectedOrigin: 'https://elevation.nationalmap.gov',
      preparedAt: '2026-08-10T00:00:00.000Z',
      expiresAt: '2099-08-10T00:15:00.000Z',
      warnings: [],
    }));
    mocks.preflight.mockResolvedValue({
      productId: 'product-1',
      url: 'https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/test.tif',
      finalOrigin: 'https://prd-tnm.s3.amazonaws.com',
      declaredBytes: 1000,
      width: 2,
      height: 2,
      totalCells: 4,
    });
  });

  it('makes no request on mount and presents explicit privacy and online notice', () => {
    render(
      <UsgsTerrainAcquisition
        project={createProjectFixture()}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    expect(screen.getByText(/No network request has been made/)).toBeInTheDocument();
    expect(screen.getByText(/Project IDs, parcels, notes/)).toBeInTheDocument();
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.metadata).not.toHaveBeenCalled();
  });

  it('searches explicitly, shows ranking, and requires plan confirmation', async () => {
    render(
      <UsgsTerrainAcquisition
        project={createProjectFixture()}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    expect(await screen.findByText('USGS 1 Meter fixture')).toBeInTheDocument();
    expect(screen.getByText(/No product was selected or downloaded/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create extract intent' }));
    expect(screen.getByText(/Export preparation approval required/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve export preparation' })).toBeInTheDocument();
    expect(mocks.acquire).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Approve export preparation' }));
    expect(
      await screen.findByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Server-normalized extent/)).toBeInTheDocument();
    expect(mocks.acquire).not.toHaveBeenCalled();
  });

  it('clears stale candidates on AOI, target, and advanced-limit edits', async () => {
    render(
      <UsgsTerrainAcquisition
        project={emptyProject()}
        projectRevision={0}
        projectSessionGeneration={1}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.change(screen.getByLabelText(/Requested output cell size/), {
      target: { value: '30' },
    });
    expect(
      screen.queryByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText(/Requested output cell size/), { key: 'Enter' });
    expect(mocks.acquire).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Create extract intent' }));
    fireEvent.click(screen.getByLabelText(/Permit an explicitly confirmed plan/));
    expect(
      screen.queryByRole('button', { name: 'Approve export preparation' }),
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/West \(WGS84 degrees\)/), {
      target: { value: '-110.752' },
    });
    expect(screen.getByText(/AOI changed/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Confirm|Approve export/ }),
    ).not.toBeInTheDocument();
  });

  it('locks AOI inputs during catalog search and advances intent revision only after an accepted edit', async () => {
    const pending = deferred<readonly never[]>();
    let signal: AbortSignal | undefined;
    mocks.search.mockImplementation((_aoi, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    render(
      <UsgsTerrainAcquisition
        project={emptyProject()}
        projectRevision={0}
        projectSessionGeneration={1}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    const dialog = screen.getByRole('dialog');
    const west = screen.getByLabelText(/West \(WGS84 degrees\)/);
    expect(dialog).toHaveAttribute('data-intent-revision', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText(/Active operation: catalog search/);
    expect(west).toBeDisabled();
    fireEvent.change(west, { target: { value: '-120' } });
    fireEvent.keyDown(west, { key: 'ArrowDown' });
    expect(west).toHaveValue('-110.751');
    expect(dialog).toHaveAttribute('data-intent-revision', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel network operation' }));
    expect(signal?.aborted).toBe(true);
    await screen.findByText(/catalog search cancelled/);
    expect(west).toBeEnabled();
    fireEvent.change(west, { target: { value: '-110.752' } });
    expect(west).toHaveValue('-110.752');
    expect(dialog).toHaveAttribute('data-intent-revision', '1');
  });

  it('locks AOI, cell-size, and advanced-limit inputs through export preparation cancellation', async () => {
    const pending = deferred<never>();
    let signal: AbortSignal | undefined;
    mocks.prepare.mockImplementation((_intent, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    render(
      <UsgsTerrainAcquisition
        project={emptyProject()}
        projectRevision={0}
        projectSessionGeneration={1}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    fireEvent.click(screen.getByRole('button', { name: 'Create extract intent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve export preparation' }));
    await screen.findByText(/Active operation: bounded-extract preparation/);
    const west = screen.getByLabelText(/West \(WGS84 degrees\)/);
    const cell = screen.getByLabelText(/Requested output cell size/);
    const advanced = screen.getByLabelText(/Permit an explicitly confirmed plan/);
    expect(west).toBeDisabled();
    expect(cell).toBeDisabled();
    expect(advanced).toBeDisabled();
    fireEvent.change(west, { target: { value: '-120' } });
    fireEvent.change(cell, { target: { value: '30' } });
    fireEvent.click(advanced);
    expect(west).toHaveValue('-110.751');
    expect(cell).toHaveValue(10);
    expect(advanced).not.toBeChecked();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-intent-revision', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel network operation' }));
    expect(signal?.aborted).toBe(true);
    await screen.findByText(/Export preparation cancelled/);
    expect(cell).toBeEnabled();
  });

  it('locks every request-defining input during TIFF download and commits nothing after cancellation', async () => {
    const pending = deferred<never>();
    let signal: AbortSignal | undefined;
    mocks.acquire.mockImplementation((_prepared, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    const commit = vi.fn();
    render(
      <UsgsTerrainAcquisition
        project={emptyProject()}
        projectRevision={0}
        projectSessionGeneration={1}
        onClose={vi.fn()}
        onCommitTerrain={commit}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    await screen.findByText(/Active operation: bounded-extract download/);
    for (const input of [
      screen.getByLabelText(/West \(WGS84 degrees\)/),
      screen.getByLabelText(/Requested output cell size/),
      screen.getByLabelText(/Permit an explicitly confirmed plan/),
      screen.getByLabelText('Longitude'),
      screen.getByLabelText('Latitude'),
    ])
      expect(input).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Requested output cell size/), {
      target: { value: '20' },
    });
    fireEvent.click(screen.getByLabelText(/Permit an explicitly confirmed plan/));
    expect(screen.getByLabelText(/Requested output cell size/)).toHaveValue(10);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-intent-revision', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel network operation' }));
    expect(signal?.aborted).toBe(true);
    await screen.findByText(/acquisition cancelled/);
    expect(commit).not.toHaveBeenCalled();
  });

  it('aborts immediately on a same-ID project-session replacement', async () => {
    const pending = deferred<never>();
    let signal: AbortSignal | undefined;
    mocks.search.mockImplementation((_aoi, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    const onClose = vi.fn();
    const project = emptyProject();
    const view = render(
      <UsgsTerrainAcquisition
        project={project}
        projectRevision={0}
        projectSessionGeneration={4}
        onClose={onClose}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText(/Active operation: catalog search/);
    await act(async () => {
      view.rerender(
        <UsgsTerrainAcquisition
          project={project}
          projectRevision={0}
          projectSessionGeneration={5}
          onClose={onClose}
          onCommitTerrain={vi.fn()}
          onCommitVerification={vi.fn()}
          services={services}
        />,
      );
    });
    expect(signal?.aborted).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('aborts an active TIFF transfer on a same-ID project-session replacement', async () => {
    const pending = deferred<never>();
    let signal: AbortSignal | undefined;
    mocks.acquire.mockImplementation((_prepared, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    const onClose = vi.fn();
    const project = emptyProject();
    const view = render(
      <UsgsTerrainAcquisition
        project={project}
        projectRevision={0}
        projectSessionGeneration={8}
        onClose={onClose}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    await screen.findByText(/Active operation: bounded-extract download/);
    view.rerender(
      <UsgsTerrainAcquisition
        project={project}
        projectRevision={0}
        projectSessionGeneration={9}
        onClose={onClose}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    expect(signal?.aborted).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('commits only after complete acquisition and retains EPQS as Estimated metadata', async () => {
    const project = createProjectFixture();
    mocks.acquire.mockResolvedValue({
      result: { dataset: project.terrainLayers[0], summary: {} },
      responseBytes: 1234,
      finalOrigin: 'https://elevation.nationalmap.gov',
    });
    mocks.epqs.mockResolvedValue({
      longitude: -110.75,
      latitude: 43.75,
      value: 2295.94,
      units: 'metres',
      rasterId: '45014',
      resolution: 1,
      sourceDate: '2014',
      warning:
        'USGS EPQS returns an interpolated reference elevation. It is not a monumented survey elevation and must not be used for legal, engineering, or survey decisions.',
    });
    const commitTerrain = vi.fn(() => true),
      commitVerification = vi.fn(() => true);
    render(
      <UsgsTerrainAcquisition
        project={project}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={commitTerrain}
        onCommitVerification={commitVerification}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    expect(
      screen.getByText(/Existing-terrain replacement acknowledgement required/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /I explicitly approve replacing/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    await waitFor(() => expect(commitTerrain).toHaveBeenCalledOnce());
    expect(commitTerrain.mock.calls[0][1]).toMatchObject({
      mode: 'bounded-3dep-extract',
      terrainLayerId: 'terrain-source',
      resamplingMethod: 'bilinear',
    });
    expect(commitTerrain.mock.calls[0][2]).toEqual({
      projectId: project.id,
      projectRevision: 0,
      candidateId: commitTerrain.mock.calls[0][1].request.planId,
      acknowledged: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify point with USGS' }));
    await waitFor(() => expect(commitVerification).toHaveBeenCalledOnce());
    expect(commitVerification.mock.calls[0][0]).toMatchObject({
      terrainLayerId: 'terrain-source',
      rasterId: '45014',
    });
    expect(screen.getByText(/not a monumented survey elevation/)).toBeInTheDocument();
  });

  it('cancels an in-flight search without committing a partial terrain', async () => {
    mocks.search.mockImplementation(
      (_aoi: unknown, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) =>
          options.signal.addEventListener('abort', () =>
            reject(new DOMException('cancelled', 'AbortError')),
          ),
        ),
    );
    const commit = vi.fn();
    render(
      <UsgsTerrainAcquisition
        project={createProjectFixture()}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={commit}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel network operation' }));
    expect(await screen.findByText(/No download or project mutation occurred/)).toBeInTheDocument();
    expect(commit).not.toHaveBeenCalled();
  });

  it('rejects a completed acquisition when the target project revision changed', async () => {
    const project = createProjectFixture();
    let finish: ((value: unknown) => void) | undefined;
    mocks.acquire.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const commit = vi.fn(() => true);
    const view = render(
      <UsgsTerrainAcquisition
        project={project}
        projectRevision={4}
        onClose={vi.fn()}
        onCommitTerrain={commit}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(screen.getByRole('checkbox', { name: /I explicitly approve replacing/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    await waitFor(() => expect(finish).toBeDefined());
    view.rerender(
      <UsgsTerrainAcquisition
        project={project}
        projectRevision={5}
        onClose={vi.fn()}
        onCommitTerrain={commit}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    finish?.({
      result: { dataset: project.terrainLayers[0], summary: {} },
      responseBytes: 1234,
      finalOrigin: 'https://elevation.nationalmap.gov',
    });
    expect(await screen.findByText(/project changed after confirmation/)).toBeInTheDocument();
    expect(commit).not.toHaveBeenCalled();
  });

  it('enforces one operation, rejects overlapping search, and aborts the actual controller', async () => {
    const pending = deferred<readonly never[]>();
    let signal: AbortSignal | undefined;
    mocks.search.mockImplementation((_aoi, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    render(
      <UsgsTerrainAcquisition
        project={createProjectFixture()}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    const search = screen.getByRole('button', { name: 'Search official products' });
    fireEvent.click(search);
    expect(await screen.findByText(/Active operation: catalog search/)).toBeInTheDocument();
    expect(search).toBeDisabled();
    fireEvent.click(search);
    expect(mocks.search).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel network operation' }));
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByText(/catalog search cancelled/)).toBeInTheDocument();
    expect(screen.queryByText(/Active operation:/)).not.toBeInTheDocument();
  });

  it('keeps product and bounded confirmations mutually exclusive and invalidates stale acknowledgement', async () => {
    render(
      <UsgsTerrainAcquisition
        project={createProjectFixture()}
        projectRevision={3}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    fireEvent.click(screen.getByRole('button', { name: 'Preflight complete product' }));
    expect(await screen.findByText(/Complete-product confirmation required/)).toBeInTheDocument();
    expect(screen.queryByText(/^Confirmation required/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create extract intent' }));
    expect(screen.getByText(/Export preparation approval required/)).toBeInTheDocument();
    expect(screen.queryByText(/Complete-product confirmation required/)).not.toBeInTheDocument();
    const acknowledgement = screen.getByRole('checkbox', { name: /I explicitly approve/ });
    fireEvent.click(acknowledgement);
    expect(acknowledgement).toBeChecked();
    fireEvent.change(screen.getByLabelText(/Requested output cell size/), {
      target: { value: '20' },
    });
    expect(screen.queryByText(/Export preparation approval required/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create extract intent' }));
    expect(screen.getByRole('checkbox', { name: /I explicitly approve/ })).not.toBeChecked();
  });

  it('blocks EPQS and repeated confirmation during download, then cancels without commit', async () => {
    const pending = deferred<never>();
    let signal: AbortSignal | undefined;
    mocks.acquire.mockImplementation((_plan, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    const commitTerrain = vi.fn();
    render(
      <UsgsTerrainAcquisition
        project={emptyProject()}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={commitTerrain}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    expect(
      await screen.findByText(/Active operation: bounded-extract download/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search official products' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Verify point with USGS' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel network operation' }));
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByText(/acquisition cancelled/)).toBeInTheDocument();
    expect(commitTerrain).not.toHaveBeenCalled();
  });

  it('blocks download while EPQS owns the operation and does not let cancellation clear early', async () => {
    const pending = deferred<never>();
    let signal: AbortSignal | undefined;
    mocks.epqs.mockImplementation((_longitude, _latitude, options: { signal: AbortSignal }) => {
      signal = options.signal;
      options.signal.addEventListener('abort', () =>
        pending.reject(new DOMException('aborted', 'AbortError')),
      );
      return pending.promise;
    });
    render(
      <UsgsTerrainAcquisition
        project={createProjectFixture()}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(screen.getByRole('checkbox', { name: /I explicitly approve/ }));
    const confirm = screen.getByRole('button', {
      name: 'Confirm prepared extract and download TIFF',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify point with USGS' }));
    expect(await screen.findByText(/Active operation: EPQS verification/)).toBeInTheDocument();
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(mocks.acquire).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel network operation' }));
    expect(signal?.aborted).toBe(true);
    expect(confirm).toBeDisabled();
    expect(await screen.findByText(/EPQS verification cancelled/)).toBeInTheDocument();
  });

  it('aborts an active download on Close, unmount, and project replacement', async () => {
    const signals: AbortSignal[] = [];
    mocks.acquire.mockImplementation((_plan, options: { signal: AbortSignal }) => {
      signals.push(options.signal);
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        ),
      );
    });
    const onClose = vi.fn();
    const renderWorkflow = () =>
      render(
        <UsgsTerrainAcquisition
          project={emptyProject()}
          projectRevision={0}
          onClose={onClose}
          onCommitTerrain={vi.fn()}
          onCommitVerification={vi.fn()}
          services={services}
        />,
      );
    const first = renderWorkflow();
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(signals[0].aborted).toBe(true);
    expect(onClose).toHaveBeenCalled();
    first.unmount();

    const second = renderWorkflow();
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    second.unmount();
    expect(signals[1].aborted).toBe(true);

    const third = renderWorkflow();
    fireEvent.click(screen.getByRole('button', { name: 'Search official products' }));
    await screen.findByText('USGS 1 Meter fixture');
    await prepareBoundedExtract();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm prepared extract and download TIFF' }),
    );
    third.rerender(
      <UsgsTerrainAcquisition
        project={createLandProject({
          id: 'replacement-project',
          name: 'Replacement',
          createdAt: '2026-08-10T00:00:00.000Z',
          updatedAt: '2026-08-10T00:00:00.000Z',
        })}
        projectRevision={0}
        onClose={onClose}
        onCommitTerrain={vi.fn()}
        onCommitVerification={vi.fn()}
        services={services}
      />,
    );
    expect(signals[2].aborted).toBe(true);
    third.unmount();
  });

  it('links EPQS to the Imported source while Derived is active', async () => {
    mocks.epqs.mockResolvedValue({
      longitude: -110.75,
      latitude: 43.75,
      value: 2295.94,
      units: 'metres',
      rasterId: '45014',
      resolution: 1,
      sourceDate: '2014',
      warning:
        'USGS EPQS returns an interpolated reference elevation. It is not a monumented survey elevation and must not be used for legal, engineering, or survey decisions.',
    });
    const commit = vi.fn(() => true);
    render(
      <UsgsTerrainAcquisition
        project={createProjectFixture()}
        projectRevision={0}
        onClose={vi.fn()}
        onCommitTerrain={vi.fn()}
        onCommitVerification={commit}
        services={services}
      />,
    );
    expect(
      screen.getByText(/Retained verification source: Imported: Projected source/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Verify point with USGS' }));
    await waitFor(() => expect(commit).toHaveBeenCalledOnce());
    expect(commit.mock.calls[0][0]).toMatchObject({
      terrainLayerId: 'terrain-source',
      sourceCell: null,
      terrainElevation: null,
    });
  });
});
