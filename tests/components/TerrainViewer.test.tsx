import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef, type RefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { buildImportSummary, parseTerrainJson } from '../../src/domain/import';
import {
  createTerrainDataset,
  knownMetadata,
  unknownMetadata,
  type TerrainDataset,
} from '../../src/domain/terrain';
import { createProjectSettings } from '../../src/domain/project';
import {
  createOperationalFeatureFixture,
  createOperationalLayerFixture,
} from '../helpers/operationalFixture';

import TerrainViewer, { type TerrainViewerHandle } from '../../src/components/TerrainViewer';

let animationFrames: Map<number, FrameRequestCallback>;
let nextAnimationFrame: number;

beforeEach(() => {
  animationFrames = new Map();
  nextAnimationFrame = 1;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextAnimationFrame++;
    animationFrames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => animationFrames.delete(id));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => vi.restoreAllMocks());

const dataset = createTerrainDataset({
  name: 'Renderer fixture',
  source: {
    filename: 'renderer.json',
    format: 'custom-json',
    importedAt: '2026-07-26T00:00:00.000Z',
    fingerprint: 'fnv1a64:renderer',
    selectedBand: null,
    sampleType: knownMetadata('number'),
  },
  width: 2,
  height: 2,
  elevations: [1, 2, 3, 4],
  noData: { mask: [false, false, false, false], sourceValue: null },
  bounds: unknownMetadata('fixture'),
  georeferencing: {
    transform: unknownMetadata('fixture'),
    cellSize: unknownMetadata('fixture'),
  },
  horizontalUnits: unknownMetadata('fixture'),
  elevationUnits: unknownMetadata('fixture'),
  crs: unknownMetadata('fixture'),
  warnings: [],
  provenance: { classification: 'Imported', warnings: [], limitations: [] },
});
const settings = createProjectSettings();
const viewerActions = {
  onSelectLayer: vi.fn(),
  onSelectParcel: vi.fn(),
  onRemoveDerived: vi.fn(),
  onRecomputeDerived: vi.fn(),
  onSettingsChange: vi.fn(),
};
const unavailableRenderer = () => {
  throw new Error('WebGL intentionally unavailable in test');
};

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=';

class TestWebGlRenderer {
  readonly domElement = document.createElement('canvas');
  readonly shadowMap = { enabled: false, type: 0 };
  readonly renderLists = { dispose: vi.fn() };

  setPixelRatio() {}
  setSize(width: number, height: number) {
    this.domElement.width = width;
    this.domElement.height = height;
  }
  render() {}
  dispose() {}
  forceContextLoss() {}
}

describe('TerrainViewer render failures', () => {
  it('shows WebGL initialization failures to the user', async () => {
    render(
      <TerrainViewer
        terrainData={dataset}
        summary={buildImportSummary(dataset)}
        interpolationResult={null}
        layers={[dataset]}
        parcels={[]}
        selectedParcelId={null}
        settings={settings}
        processingState={null}
        rendererFactory={unavailableRenderer}
        {...viewerActions}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'WebGL intentionally unavailable in test',
    );
  });

  it('visibly identifies bounded display resolution for a large preserved source grid', async () => {
    const largeDataset = {
      ...dataset,
      width: 2_000,
      height: 2_000,
      elevations: Object.freeze(new Array<number>(4_000_000).fill(1)),
      noData: {
        ...dataset.noData,
        mask: Object.freeze(new Array<boolean>(4_000_000).fill(false)),
      },
    } as TerrainDataset;
    const summary = {
      ...buildImportSummary(dataset),
      dimensions: '2,000 × 2,000',
      totalCellCount: 4_000_000,
      validCellCount: 4_000_000,
    };

    render(
      <TerrainViewer
        terrainData={largeDataset}
        summary={summary}
        interpolationResult={null}
        layers={[largeDataset]}
        parcels={[]}
        selectedParcelId={null}
        settings={settings}
        processingState={null}
        rendererFactory={unavailableRenderer}
        {...viewerActions}
      />,
    );

    expect(screen.getByText(/2,000 × 2,000 source → 400 × 400 display/)).toBeVisible();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'WebGL intentionally unavailable in test',
    );
  });
});

describe('TerrainViewer truthful report capture', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({ drawImage: vi.fn() }) as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PNG_DATA_URL);
  });

  it('blocks capture until the ordinary mesh is ready and then reports the actual perspective camera', async () => {
    const ref = createRef<TerrainViewerHandle>();
    const readiness = vi.fn();
    renderViewer(ref, affineTerrain('Perspective fixture', [10, 0, 0, 0, -10, 20]), {
      settings: createProjectSettings({ viewMode: 'perspective-3d' }),
      onReportCaptureReadinessChange: readiness,
    });

    expect(() => ref.current?.captureTerrainForReport(null)).toThrow(/finish rendering/i);
    await flushAnimationFrameBatches(3);

    const capture = ref.current!.captureTerrainForReport(null);
    expect(readiness).toHaveBeenLastCalledWith(true);
    expect(capture.viewMode).toBe('perspective-3d');
    expect(capture.cameraFraming).toMatchObject({
      viewMode: 'perspective-3d',
      orientation: 'perspective',
      northUp: false,
    });
    expect(capture.alternativeText).toMatch(/^Perspective terrain view/);
  });

  it('builds operational overlays when the initial terrain mesh becomes ready', async () => {
    const ref = createRef<TerrainViewerHandle>();
    const terrain = affineTerrain('Operational mount fixture', [10, 0, 500_000, 0, -10, 4_100_000]);
    const operationalFeature = createOperationalFeatureFixture({
      type: 'Point',
      coordinates: [500_010, 4_099_990],
    });
    const operationalLayer = createOperationalLayerFixture([operationalFeature.id]);
    const view = renderViewer(ref, terrain, { operationalFeature, operationalLayer });

    await flushAnimationFrameBatches(3);

    const workspace = view.container.querySelector('[data-operational-rendered-vertices]');
    expect(
      Number((workspace as HTMLElement | null)?.dataset.operationalRenderedVertices),
    ).toBeGreaterThan(0);
  });

  it.each([
    ['rotated', [8, 3, 100, 4, -7, 200] as const],
    ['skewed', [10, 4, 100, 1, -8, 200] as const],
  ])(
    'distinguishes grid-up from affine north-up for %s terrain and resets truthfully',
    async (_label, transform) => {
      const ref = createRef<TerrainViewerHandle>();
      const terrain = affineTerrain(`${_label} fixture`, transform);
      const view = renderViewer(ref, terrain, {
        settings: createProjectSettings({ viewMode: 'orthographic-2d' }),
      });
      await flushAnimationFrameBatches(3);

      expect(ref.current!.captureTerrainForReport(null).cameraFraming).toMatchObject({
        orientation: 'orthographic-grid-up',
        northUp: false,
      });
      expect(ref.current!.captureTerrainForReport(null).alternativeText).toMatch(
        /^Grid-up orthographic terrain view/,
      );

      fireEvent.click(screen.getByRole('button', { name: 'North Up' }));
      expect(ref.current!.captureTerrainForReport(null).cameraFraming).toMatchObject({
        orientation: 'orthographic-north-up',
        northUp: true,
      });
      expect(ref.current!.captureTerrainForReport(null).alternativeText).toMatch(
        /^North-up orthographic terrain view/,
      );

      const canvas = view.container.querySelector('canvas')!;
      const stage = canvas.parentElement!;
      Object.defineProperties(stage, {
        clientWidth: { configurable: true, value: 800 },
        clientHeight: { configurable: true, value: 500 },
      });
      window.dispatchEvent(new Event('resize'));
      expect(ref.current!.captureTerrainForReport(null).cameraFraming.orientation).toBe(
        'orthographic-north-up',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Fit Terrain' }));
      expect(ref.current!.captureTerrainForReport(null).cameraFraming.orientation).toBe(
        'orthographic-grid-up',
      );

      fireEvent.click(screen.getByRole('button', { name: 'North Up' }));
      const replacement = affineTerrain(`${_label} replacement`, transform);
      view.rerender(
        viewerElement(ref, replacement, createProjectSettings({ viewMode: 'orthographic-2d' })),
      );
      await flushAnimationFrameBatches(3);
      expect(ref.current!.captureTerrainForReport(null).cameraFraming.orientation).toBe(
        'orthographic-grid-up',
      );
    },
  );

  it('keeps ordinary orthographic grid-up when affine north cannot be established', async () => {
    const ref = createRef<TerrainViewerHandle>();
    renderViewer(ref, dataset, {
      settings: createProjectSettings({ viewMode: 'orthographic-2d' }),
    });
    await flushAnimationFrameBatches(3);

    fireEvent.click(screen.getByRole('button', { name: 'North Up' }));

    expect(ref.current!.captureTerrainForReport(null).cameraFraming).toMatchObject({
      orientation: 'orthographic-grid-up',
      northUp: false,
    });
  });

  it('captures a session-effective camera rather than the persisted viewer setting', async () => {
    const ref = createRef<TerrainViewerHandle>();
    const terrain = affineTerrain('Session fixture', [10, 2, 100, 1, -9, 200]);
    const onSessionViewReady = vi.fn();
    renderViewer(ref, terrain, {
      settings: createProjectSettings({ viewMode: 'perspective-3d' }),
      sessionView: {
        sessionId: 'effective-session',
        kind: 'parcel-edit',
        viewMode: 'orthographic-2d',
        northUp: true,
      },
      onSessionViewReady,
    });
    await flushAnimationFrameBatches(4);

    const capture = ref.current!.captureTerrainForReport(null);
    expect(onSessionViewReady).toHaveBeenCalledWith('effective-session');
    expect(capture.viewMode).toBe('orthographic-2d');
    expect(capture.cameraFraming.orientation).toBe('orthographic-north-up');
  });

  it('rejects capture synchronously when project-session identity changes before a new mesh is ready', async () => {
    const ref = createRef<TerrainViewerHandle>();
    const first = affineTerrain('First session terrain', [10, 0, 100, 0, -10, 200]);
    const replacement = affineTerrain('Replacement session terrain', [10, 0, 300, 0, -10, 400]);
    const view = renderViewer(ref, first);
    await flushAnimationFrameBatches(3);
    expect(ref.current!.captureTerrainForReport(null).activeTerrainLayerId).toBe(first.id);

    view.rerender(
      viewerElement(ref, replacement, settings, {
        projectContentRevision: 1,
        projectSessionGeneration: 3,
      }),
    );
    expect(() => ref.current!.captureTerrainForReport(null)).toThrow(/finish rendering/i);

    await flushAnimationFrameBatches(3);
    expect(ref.current!.captureTerrainForReport(null)).toMatchObject({
      activeTerrainLayerId: replacement.id,
      terrainFingerprint: replacement.source.fingerprint,
      projectSessionGeneration: 3,
    });
  });
});

function renderViewer(
  ref: RefObject<TerrainViewerHandle | null>,
  terrain: TerrainDataset,
  overrides: {
    readonly settings?: ReturnType<typeof createProjectSettings>;
    readonly sessionView?: {
      readonly sessionId: string;
      readonly kind: 'parcel-edit';
      readonly viewMode: 'orthographic-2d';
      readonly northUp: true;
    };
    readonly onSessionViewReady?: (sessionId: string) => void;
    readonly onReportCaptureReadinessChange?: (ready: boolean) => void;
    readonly projectContentRevision?: number;
    readonly projectSessionGeneration?: number;
    readonly operationalFeature?: ReturnType<typeof createOperationalFeatureFixture>;
    readonly operationalLayer?: ReturnType<typeof createOperationalLayerFixture>;
  } = {},
) {
  return render(
    viewerElement(ref, terrain, overrides.settings ?? settings, {
      sessionView: overrides.sessionView,
      onSessionViewReady: overrides.onSessionViewReady,
      onReportCaptureReadinessChange: overrides.onReportCaptureReadinessChange,
      projectContentRevision: overrides.projectContentRevision,
      projectSessionGeneration: overrides.projectSessionGeneration,
      operationalFeature: overrides.operationalFeature,
      operationalLayer: overrides.operationalLayer,
    }),
  );
}

function viewerElement(
  ref: RefObject<TerrainViewerHandle | null>,
  terrain: TerrainDataset,
  viewerSettings: ReturnType<typeof createProjectSettings>,
  overrides: {
    readonly sessionView?: {
      readonly sessionId: string;
      readonly kind: 'parcel-edit';
      readonly viewMode: 'orthographic-2d';
      readonly northUp: true;
    };
    readonly onSessionViewReady?: (sessionId: string) => void;
    readonly onReportCaptureReadinessChange?: (ready: boolean) => void;
    readonly projectContentRevision?: number;
    readonly projectSessionGeneration?: number;
    readonly operationalFeature?: ReturnType<typeof createOperationalFeatureFixture>;
    readonly operationalLayer?: ReturnType<typeof createOperationalLayerFixture>;
  } = {},
) {
  return (
    <TerrainViewer
      ref={ref}
      projectId="report-capture-project"
      projectContentRevision={overrides.projectContentRevision ?? 5}
      projectSessionGeneration={overrides.projectSessionGeneration ?? 2}
      terrainData={terrain}
      summary={buildImportSummary(terrain)}
      interpolationResult={null}
      layers={[terrain]}
      parcels={[]}
      selectedParcelId={null}
      operationalLayers={overrides.operationalLayer ? [overrides.operationalLayer] : []}
      operationalFeatures={overrides.operationalFeature ? [overrides.operationalFeature] : []}
      selectedOperationalFeatureId={overrides.operationalFeature?.id ?? null}
      settings={viewerSettings}
      processingState={null}
      sessionView={overrides.sessionView}
      onSessionViewReady={overrides.onSessionViewReady}
      onReportCaptureReadinessChange={overrides.onReportCaptureReadinessChange}
      rendererFactory={() => new TestWebGlRenderer() as unknown as THREE.WebGLRenderer}
      {...viewerActions}
    />
  );
}

function affineTerrain(name: string, transform: readonly number[]): TerrainDataset {
  return parseTerrainJson(
    JSON.stringify({
      schemaVersion: 1,
      type: 'terrain-grid',
      name,
      width: 3,
      height: 3,
      elevations: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      transform,
      crs: { identifier: 'EPSG:32615' },
      horizontalUnits: 'metres',
      elevationUnits: 'metres',
    }),
    { filename: `${name}.json`, importedAt: '2026-08-12T00:00:00.000Z' },
  ).dataset;
}

async function flushAnimationFrameBatches(count: number): Promise<void> {
  for (let batch = 0; batch < count; batch += 1) {
    await act(async () => {
      const pending = [...animationFrames.values()];
      animationFrames.clear();
      for (const callback of pending) callback(batch * 16);
      await Promise.resolve();
    });
  }
}
