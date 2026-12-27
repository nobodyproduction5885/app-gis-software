import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const runtime = vi.hoisted(() => ({
  rendererDisposals: vi.fn(),
  contextLosses: vi.fn(),
}));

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
  dispose() {
    runtime.rendererDisposals();
  }
  forceContextLoss() {
    runtime.contextLosses();
  }
}

import ParcelGraphicalEditor from '../../src/components/ParcelGraphicalEditor';
import TerrainViewer from '../../src/components/TerrainViewer';
import { buildImportSummary, parseTerrainJson } from '../../src/domain/import';
import { createProjectSettings } from '../../src/domain/project';
import { spatialReferenceFromTerrain } from '../../src/domain/spatialReference';

const terrain = parseTerrainJson(
  JSON.stringify({
    schemaVersion: 1,
    type: 'terrain-grid',
    name: 'Integrated terrain surface',
    width: 3,
    height: 3,
    elevations: [1, 2, 3, 4, 8, 6, 7, 8, 9],
    transform: [10, 0, 0, 0, -10, 20],
    crs: { identifier: 'EPSG:32615' },
    horizontalUnits: 'metres',
    elevationUnits: 'metres',
  }),
  { filename: 'integrated.json', importedAt: '2026-08-12T00:00:00.000Z' },
).dataset;

let animationFrames: Map<number, FrameRequestCallback>;
let nextAnimationFrame: number;

beforeEach(() => {
  runtime.rendererDisposals.mockClear();
  runtime.contextLosses.mockClear();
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

describe('parcel editing on the active TerrainViewer surface', () => {
  it('uses the real orthographic camera without persisting settings or rebuilding the mesh', async () => {
    const user = userEvent.setup();
    const onSettingsChange = vi.fn();
    const onSessionViewReady = vi.fn();
    const onTerrainMeshPrepared = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(true);
      if (!open) return <div>Parcel edit workspace closed</div>;
      return (
        <ParcelGraphicalEditor
          editSessionId="integrated-edit-session"
          projectId="integrated-project"
          projectSessionGeneration={7}
          projectContentRevision={11}
          activeTerrain={terrain}
          projectSpatialReference={spatialReferenceFromTerrain(terrain)}
          parcel={null}
          newParcelDraftId="integrated-parcel-draft"
          parcels={[]}
          displayGrid={{ sourceColumnIndices: [0, 1, 2], sourceRowIndices: [0, 1, 2] }}
          viewMode="orthographic-2d"
          northUp
          onRequestOrthographicNorthUp={() => undefined}
          onSave={() => true}
          onCancel={() => setOpen(false)}
          terrainSurface={
            <TerrainViewer
              projectId="integrated-project"
              projectContentRevision={11}
              projectSessionGeneration={7}
              terrainData={terrain}
              summary={buildImportSummary(terrain)}
              interpolationResult={null}
              layers={[terrain]}
              parcels={[]}
              selectedParcelId={null}
              settings={createProjectSettings({ viewMode: 'perspective-3d' })}
              processingState={null}
              sessionView={{
                sessionId: 'integrated-edit-session',
                kind: 'parcel-edit',
                viewMode: 'orthographic-2d',
                northUp: true,
              }}
              surfaceOnly
              onSessionViewReady={onSessionViewReady}
              onTerrainMeshPrepared={onTerrainMeshPrepared}
              rendererFactory={() => new TestWebGlRenderer() as unknown as THREE.WebGLRenderer}
              onSelectLayer={() => undefined}
              onSelectParcel={() => undefined}
              onRemoveDerived={() => undefined}
              onRecomputeDerived={() => undefined}
              onSettingsChange={onSettingsChange}
            />
          }
        />
      );
    }

    const view = render(<Harness />);
    await flushAnimationFrameBatches(3);

    const terrainSurface = screen.getByLabelText('Active terrain parcel editing surface');
    expect(terrainSurface).toHaveAttribute('data-terrain-view-mode', 'orthographic-2d');
    expect(terrainSurface).toHaveAttribute('data-terrain-session-view', 'parcel-edit');
    expect(screen.getByLabelText('Rendered terrain beneath parcel edit overlay')).toContainElement(
      view.container.querySelector('canvas'),
    );
    expect(screen.getByText(/transient parcel overlay is aligned/i)).toBeInTheDocument();
    expect(onSessionViewReady).toHaveBeenCalledWith('integrated-edit-session');
    expect(onSettingsChange).not.toHaveBeenCalled();
    expect(onTerrainMeshPrepared).toHaveBeenCalledTimes(1);

    const surface = screen.getByRole('application', { name: 'North-up parcel drawing surface' });
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(rectangle(800, 560));
    fireEvent.click(surface, { clientX: 400, clientY: 280 });
    expect(screen.getByText('Vertices (1)')).toBeVisible();
    expect(onTerrainMeshPrepared).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('canvas')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Parcel edit workspace closed')).toBeVisible();
    expect(view.container.querySelector('canvas')).not.toBeInTheDocument();
    expect(runtime.rendererDisposals).toHaveBeenCalledTimes(1);
    expect(runtime.contextLosses).toHaveBeenCalledTimes(1);
  });
});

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

function rectangle(width: number, height: number): DOMRect {
  return {
    x: 0,
    y: 0,
    width,
    height,
    top: 0,
    right: width,
    bottom: height,
    left: 0,
    toJSON: () => ({}),
  };
}
