import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LayerPanel from '../../src/components/LayerPanel';
import { cloneTerrainDataset } from '../../src/domain/terrain';
import {
  resetTerrainStatisticsCache,
  terrainStatisticsComputationCount,
  terrainStatisticsFor,
} from '../../src/domain/terrainStatisticsCache';
import { createProjectFixture } from '../helpers/projectFixture';

describe('truthful terrain layer panel', () => {
  beforeEach(() => resetTerrainStatisticsCache());

  it('shows source/derived metadata and invokes only explicit selection, removal, and recompute actions', async () => {
    const user = userEvent.setup();
    const project = createProjectFixture();
    const onSelectLayer = vi.fn();
    const onRemoveDerived = vi.fn();
    const onRecomputeDerived = vi.fn();
    render(
      <LayerPanel
        layers={project.terrainLayers}
        activeLayerId="terrain-derived"
        settings={project.settings}
        processingState={null}
        onSelectLayer={onSelectLayer}
        onRemoveDerived={onRemoveDerived}
        onRecomputeDerived={onRecomputeDerived}
        onSettingsChange={vi.fn()}
        onFitTerrain={vi.fn()}
        onResetView={vi.fn()}
        onNorthUp={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Projected source terrain layer')).toHaveTextContent('Imported');
    expect(screen.getByLabelText('Projected source — Filled gaps terrain layer')).toHaveTextContent(
      'Derived',
    );
    expect(screen.getAllByText(/EPSG:32615/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Interpolated values are not observations/)).toBeVisible();
    expect(onSelectLayer).not.toHaveBeenCalled();
    expect(onRemoveDerived).not.toHaveBeenCalled();
    expect(onRecomputeDerived).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Use as base surface' }));
    expect(onSelectLayer).toHaveBeenCalledWith('terrain-source');
    await user.click(screen.getByRole('button', { name: 'Remove Derived' }));
    expect(onRemoveDerived).toHaveBeenCalledWith('terrain-derived');
  });

  it('persists every presentation control through one settings callback', async () => {
    const user = userEvent.setup();
    const project = createProjectFixture();
    const onSettingsChange = vi.fn();
    render(
      <LayerPanel
        layers={project.terrainLayers}
        activeLayerId="terrain-source"
        settings={{ ...project.settings, viewMode: 'perspective-3d' }}
        processingState={null}
        onSelectLayer={vi.fn()}
        onRemoveDerived={vi.fn()}
        onRecomputeDerived={vi.fn()}
        onSettingsChange={onSettingsChange}
        onFitTerrain={vi.fn()}
        onResetView={vi.fn()}
        onNorthUp={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Orthographic 2D' }));
    await user.click(screen.getByLabelText('Grid visibility'));
    await user.click(screen.getByLabelText('Wireframe'));
    await user.selectOptions(screen.getByLabelText('Terrain color ramp'), 'grayscale');
    await user.click(screen.getByLabelText('Inspector visibility'));

    expect(onSettingsChange).toHaveBeenCalledWith({ viewMode: 'orthographic-2d' });
    expect(onSettingsChange).toHaveBeenCalledWith({ gridVisible: true });
    expect(onSettingsChange).toHaveBeenCalledWith({ wireframe: false });
    expect(onSettingsChange).toHaveBeenCalledWith({ colorRamp: 'grayscale' });
    expect(onSettingsChange).toHaveBeenCalledWith({ inspectorVisible: false });
  });

  it('labels legends as display-only and does not expose source deletion', () => {
    const project = createProjectFixture();
    render(
      <LayerPanel
        layers={project.terrainLayers}
        activeLayerId="terrain-source"
        settings={project.settings}
        processingState={null}
        onSelectLayer={vi.fn()}
        onRemoveDerived={vi.fn()}
        onRecomputeDerived={vi.fn()}
        onSettingsChange={vi.fn()}
        onFitTerrain={vi.fn()}
        onResetView={vi.fn()}
        onNorthUp={vi.fn()}
      />,
    );

    expect(screen.getByText(/display-only/)).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Remove Derived' })).toHaveLength(1);
  });

  it('shows explicit initial-fill state and permits only cancellation-by-target removal', () => {
    const project = createProjectFixture();
    render(
      <LayerPanel
        layers={project.terrainLayers}
        activeLayerId="terrain-source"
        settings={project.settings}
        processingState={{
          projectId: project.id,
          operationId: 7,
          kind: 'initial-fill',
          sourceLayerId: 'terrain-source',
          targetDerivedLayerId: 'terrain-derived',
        }}
        onSelectLayer={vi.fn()}
        onRemoveDerived={vi.fn()}
        onRecomputeDerived={vi.fn()}
        onSettingsChange={vi.fn()}
        onFitTerrain={vi.fn()}
        onResetView={vi.fn()}
        onNorthUp={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Use as base surface' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Filling…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Derived' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove Derived' })).toHaveAttribute(
      'title',
      expect.stringContaining('cannot reappear'),
    );
  });

  it('reuses cached layer statistics through repeated unrelated settings renders', () => {
    const project = createProjectFixture();
    terrainStatisticsFor(project.terrainLayers[0]);
    const props = {
      layers: project.terrainLayers,
      activeLayerId: 'terrain-source',
      processingState: null,
      onSelectLayer: vi.fn(),
      onRemoveDerived: vi.fn(),
      onRecomputeDerived: vi.fn(),
      onSettingsChange: vi.fn(),
      onFitTerrain: vi.fn(),
      onResetView: vi.fn(),
      onNorthUp: vi.fn(),
    } as const;
    const { rerender } = render(<LayerPanel {...props} settings={project.settings} />);

    expect(terrainStatisticsComputationCount()).toBe(2);
    for (let index = 0; index < 100; index += 1) {
      rerender(
        <LayerPanel
          {...props}
          settings={{
            ...project.settings,
            terrainOpacity: index % 2 === 0 ? 0.6 : 0.8,
            parcelOverlayOpacity: index % 2 === 0 ? 0.5 : 0.7,
            gridVisible: index % 2 === 0,
            wireframe: index % 3 === 0,
            colorRamp: index % 2 === 0 ? 'elevation' : 'high-contrast',
            viewMode: index % 2 === 0 ? 'perspective-3d' : 'orthographic-2d',
            inspectorVisible: index % 5 !== 0,
          }}
        />,
      );
    }
    expect(terrainStatisticsComputationCount()).toBe(2);

    const recomputed = cloneTerrainDataset(project.terrainLayers[1]);
    rerender(
      <LayerPanel
        {...props}
        layers={[project.terrainLayers[0], recomputed]}
        settings={project.settings}
      />,
    );
    expect(terrainStatisticsComputationCount()).toBe(3);
  });
});
