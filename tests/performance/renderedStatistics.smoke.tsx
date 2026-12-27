// @vitest-environment jsdom

import { performance } from 'node:perf_hooks';
import { runInNewContext } from 'node:vm';
import { setFlagsFromString } from 'node:v8';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectWorkspace } from '../../src/App';
import { createLandProject, projectWithChanges, type LandProject } from '../../src/domain/project';
import { fingerprintText } from '../../src/domain/provenance';
import { knownMetadata, type TerrainDataset } from '../../src/domain/terrain';
import {
  resetTerrainStatisticsCache,
  terrainStatisticsComputationCount,
} from '../../src/domain/terrainStatisticsCache';
import {
  ProjectRepositoryError,
  summarizeProject,
  type ProjectRepository,
} from '../../src/persistence/projectRepository';
import { ProjectProvider, useProjectState } from '../../src/state/ProjectContext';

const rendererOperations = vi.hoisted(() => ({
  meshBuilds: 0,
  meshDisposals: 0,
  positionUpdates: 0,
  normalUpdates: 0,
  colorUpdates: 0,
  materialUpdates: 0,
  gridVisibilityUpdates: 0,
  parcelMaterialUpdates: 0,
  latestProject: null as LandProject | null,
}));

vi.mock('../../src/components/TerrainViewer', async () => {
  const React = await import('react');
  const { default: LayerPanel } = await import('../../src/components/LayerPanel');
  const {
    createTerrainMesh,
    disposeTerrainObject,
    updateTerrainColors,
    updateTerrainMaterial,
    updateTerrainVerticalExaggeration,
  } = await import('../../src/rendering/terrainDisplay');

  return {
    default: function PerformanceTerrainViewer(props: {
      terrainData: TerrainDataset | null;
      summary: Parameters<typeof createTerrainMesh>[1] | null;
      layers: readonly TerrainDataset[];
      settings: LandProject['settings'];
      processingState: null;
      onSelectLayer: (id: string) => void;
      onRemoveDerived: (id: string) => void;
      onRecomputeDerived: (id: string) => void;
      onSettingsChange: (changes: Partial<LandProject['settings']>) => void;
    }) {
      const resultRef = React.useRef<ReturnType<typeof createTerrainMesh> | null>(null);

      React.useEffect(() => {
        const previous = resultRef.current;
        if (previous) {
          disposeTerrainObject(previous.mesh);
          rendererOperations.meshDisposals += 1;
        }
        resultRef.current =
          props.terrainData && props.summary
            ? createTerrainMesh(
                props.terrainData,
                props.summary,
                props.settings.verticalExaggeration,
              )
            : null;
        if (resultRef.current) rendererOperations.meshBuilds += 1;
        return () => {
          const current = resultRef.current;
          if (!current) return;
          disposeTerrainObject(current.mesh);
          resultRef.current = null;
          rendererOperations.meshDisposals += 1;
        };
      }, [props.terrainData, props.summary]);

      React.useEffect(() => {
        if (!resultRef.current || !props.terrainData || !props.summary) return;
        updateTerrainVerticalExaggeration(
          resultRef.current,
          props.terrainData,
          props.summary,
          props.settings.verticalExaggeration,
        );
        rendererOperations.positionUpdates += 1;
        rendererOperations.normalUpdates += 1;
      }, [props.settings.verticalExaggeration, props.summary, props.terrainData]);

      React.useEffect(() => {
        if (!resultRef.current || !props.summary) return;
        updateTerrainColors(resultRef.current, props.summary, props.settings.colorRamp);
        rendererOperations.colorUpdates += 1;
      }, [props.settings.colorRamp, props.summary]);

      React.useEffect(() => {
        if (!resultRef.current) return;
        updateTerrainMaterial(
          resultRef.current,
          props.settings.wireframe,
          props.settings.terrainOpacity,
        );
        rendererOperations.materialUpdates += 1;
      }, [props.settings.terrainOpacity, props.settings.wireframe]);

      React.useEffect(() => {
        rendererOperations.gridVisibilityUpdates += 1;
      }, [props.settings.gridVisible]);

      React.useEffect(() => {
        rendererOperations.parcelMaterialUpdates += 1;
      }, [props.settings.parcelOverlayOpacity]);

      return (
        <LayerPanel
          layers={props.layers}
          activeLayerId={props.terrainData?.id ?? null}
          settings={props.settings}
          processingState={props.processingState}
          onSelectLayer={props.onSelectLayer}
          onRemoveDerived={props.onRemoveDerived}
          onRecomputeDerived={props.onRecomputeDerived}
          onSettingsChange={props.onSettingsChange}
          onFitTerrain={() => undefined}
          onResetView={() => undefined}
          onNorthUp={() => undefined}
        />
      );
    },
  };
});

class RenderPathRepository implements ProjectRepository {
  constructor(private readonly project: LandProject) {}

  async list() {
    return [summarizeProject(this.project)];
  }

  async load(id: string) {
    if (id !== this.project.id) {
      throw new ProjectRepositoryError('not-found', `Project ${id} was not found.`);
    }
    return this.project;
  }

  async create() {
    throw new Error('Not used by the rendered performance smoke.');
  }

  async save(project: LandProject) {
    return project;
  }

  async saveAs() {
    throw new Error('Not used by the rendered performance smoke.');
  }

  async delete() {
    throw new Error('Not used by the rendered performance smoke.');
  }

  async export() {
    throw new Error('Not used by the rendered performance smoke.');
  }

  async import() {
    throw new Error('Not used by the rendered performance smoke.');
  }
}

function ProjectIdentityProbe() {
  const state = useProjectState();
  useEffect(() => {
    rendererOperations.latestProject = state.project;
  }, [state.project]);
  return null;
}

afterEach(() => {
  resetTerrainStatisticsCache();
  rendererOperations.latestProject = null;
});

describe('rendered four-million-cell statistics and presentation smoke', () => {
  it('keeps full-resolution statistics and terrain identities stable through rendered controls', async () => {
    resetTerrainStatisticsCache();
    Object.assign(rendererOperations, {
      meshBuilds: 0,
      meshDisposals: 0,
      positionUpdates: 0,
      normalUpdates: 0,
      colorUpdates: 0,
      materialUpdates: 0,
      gridVisibilityUpdates: 0,
      parcelMaterialUpdates: 0,
      latestProject: null,
    });
    const project = createLargeProject();
    const repository = new RenderPathRepository(project);
    const sourceIdentity = project.terrainLayers[0];
    const derivedIdentity = project.terrainLayers[1];
    const sourceElevations = sourceIdentity.elevations;
    const sourceMask = sourceIdentity.noData.mask;
    collectGarbage();
    const beforeMemory = process.memoryUsage();
    const started = performance.now();
    const view = render(
      <ProjectProvider repository={repository}>
        <ProjectIdentityProbe />
        <ProjectWorkspace />
      </ProjectProvider>,
    );

    const localProjects = await screen.findByLabelText('Local projects');
    fireEvent.change(localProjects, { target: { value: project.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Open Local Project' }));
    await screen.findByText('Terrain workspace', {}, { timeout: 30_000 });
    await waitFor(() => expect(terrainStatisticsComputationCount()).toBe(2), {
      timeout: 30_000,
    });
    expect(rendererOperations.meshBuilds).toBe(1);

    for (let index = 0; index < 100; index += 1) {
      fireEvent.change(screen.getByLabelText('Terrain opacity'), {
        target: { value: index % 2 === 0 ? '0.6' : '0.8' },
      });
    }
    for (let index = 0; index < 21; index += 1) {
      fireEvent.click(screen.getByLabelText('Grid visibility'));
      fireEvent.click(screen.getByLabelText('Wireframe'));
      fireEvent.change(screen.getByLabelText('Terrain color ramp'), {
        target: { value: index % 2 === 0 ? 'grayscale' : 'high-contrast' },
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: index % 2 === 0 ? 'Orthographic 2D' : 'Perspective 3D',
        }),
      );
      fireEvent.click(screen.getByLabelText('Inspector visibility'));
      fireEvent.change(screen.getByLabelText('Parcel overlay opacity'), {
        target: { value: index % 2 === 0 ? '0.5' : '0.7' },
      });
      fireEvent.change(screen.getByLabelText('Vertical exaggeration'), {
        target: { value: index % 2 === 0 ? '1.5' : '2' },
      });
    }

    await waitFor(() => {
      expect(rendererOperations.latestProject?.settings).toMatchObject({
        terrainOpacity: 0.8,
        gridVisible: false,
        wireframe: true,
        colorRamp: 'grayscale',
        viewMode: 'orthographic-2d',
        inspectorVisible: false,
        parcelOverlayOpacity: 0.5,
        verticalExaggeration: 1.5,
      });
    });
    expect(terrainStatisticsComputationCount()).toBe(2);
    expect(rendererOperations.meshBuilds).toBe(1);
    expect(rendererOperations.colorUpdates).toBe(22);
    expect(rendererOperations.materialUpdates).toBe(122);
    expect(rendererOperations.positionUpdates).toBe(22);
    expect(rendererOperations.normalUpdates).toBe(rendererOperations.positionUpdates);
    expect(rendererOperations.gridVisibilityUpdates).toBe(22);
    expect(rendererOperations.parcelMaterialUpdates).toBe(22);

    fireEvent.click(screen.getByRole('button', { name: 'Use as base surface' }));
    await waitFor(() =>
      expect(rendererOperations.latestProject?.activeTerrainLayerId).toBe(derivedIdentity.id),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use as base surface' }));
    await waitFor(() =>
      expect(rendererOperations.latestProject?.activeTerrainLayerId).toBe(sourceIdentity.id),
    );
    expect(terrainStatisticsComputationCount()).toBe(2);

    const renderedProject = rendererOperations.latestProject;
    expect(renderedProject?.terrainLayers[0]).toBe(sourceIdentity);
    expect(renderedProject?.terrainLayers[1]).toBe(derivedIdentity);
    expect(renderedProject?.terrainLayers[0].elevations).toBe(sourceElevations);
    expect(renderedProject?.terrainLayers[0].noData.mask).toBe(sourceMask);

    const elapsedMilliseconds = performance.now() - started;
    collectGarbage();
    const afterMemory = process.memoryUsage();
    const evidence = {
      sourceGrid: '2000x2000',
      terrainLayers: 2,
      persistedSettingUpdates: 247,
      statisticsComputations: terrainStatisticsComputationCount(),
      terrainIdentityPreserved: renderedProject?.terrainLayers[0] === sourceIdentity,
      elevationIdentityPreserved: renderedProject?.terrainLayers[0].elevations === sourceElevations,
      maskIdentityPreserved: renderedProject?.terrainLayers[0].noData.mask === sourceMask,
      rendererOperations: {
        meshBuilds: rendererOperations.meshBuilds,
        positionUpdates: rendererOperations.positionUpdates,
        normalUpdates: rendererOperations.normalUpdates,
        colorUpdates: rendererOperations.colorUpdates,
        materialUpdates: rendererOperations.materialUpdates,
        gridVisibilityUpdates: rendererOperations.gridVisibilityUpdates,
        parcelMaterialUpdates: rendererOperations.parcelMaterialUpdates,
      },
      elapsedMilliseconds: Number(elapsedMilliseconds.toFixed(1)),
      beforeRssMiB: toMiB(beforeMemory.rss),
      afterRssMiB: toMiB(afterMemory.rss),
      rssDeltaMiB: toMiB(afterMemory.rss - beforeMemory.rss),
      beforeHeapUsedMiB: toMiB(beforeMemory.heapUsed),
      afterHeapUsedMiB: toMiB(afterMemory.heapUsed),
      heapUsedDeltaMiB: toMiB(afterMemory.heapUsed - beforeMemory.heapUsed),
      beforeArrayBuffersMiB: toMiB(beforeMemory.arrayBuffers),
      afterArrayBuffersMiB: toMiB(afterMemory.arrayBuffers),
      maxRssMiB: Number((process.resourceUsage().maxRSS / 1024).toFixed(1)),
    };
    console.log(JSON.stringify(evidence));
    view.unmount();
    expect(rendererOperations.meshDisposals).toBe(rendererOperations.meshBuilds);
  });
});

function collectGarbage(): void {
  setFlagsFromString('--expose_gc');
  const collect = runInNewContext('gc') as () => void;
  collect();
  collect();
}

function toMiB(bytes: number): number {
  return Number((bytes / 1024 / 1024).toFixed(1));
}

function createLargeProject(): LandProject {
  const width = 2_000;
  const height = 2_000;
  const cellCount = width * height;
  const sourceFingerprint = fingerprintText('rendered-cache-source');
  const sourceInput = {
    id: 'rendered-cache-source',
    name: 'Rendered cache source',
    source: {
      filename: 'rendered-cache.tif',
      format: 'geotiff' as const,
      importedAt: '2026-07-28T00:00:00.000Z',
      fingerprint: sourceFingerprint,
      selectedBand: 1,
      sampleType: knownMetadata('Float64'),
    },
    width,
    height,
    elevations: new Array<number>(cellCount).fill(10),
    noData: {
      mask: new Array<boolean>(cellCount).fill(false),
      sourceValue: -9999,
    },
    bounds: knownMetadata({ west: 0, south: 0, east: 1_999, north: 1_999 }),
    georeferencing: {
      transform: knownMetadata({ values: [1, 0, 0, 0, -1, 1_999] as const }),
      cellSize: knownMetadata({ x: 1, y: 1 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615' }),
    warnings: [],
    unsupportedMetadata: [],
    provenance: { classification: 'Imported' as const, warnings: [], limitations: [] },
  };
  const sourceProject = createLandProject({
    id: 'rendered-cache-project',
    name: 'Rendered cache project',
    createdAt: '2026-07-28T00:00:00.000Z',
    updatedAt: '2026-07-28T00:00:00.000Z',
    terrainLayers: [sourceInput],
    activeTerrainLayerId: sourceInput.id,
  });
  const source = sourceProject.terrainLayers[0];
  const derivedFingerprint = fingerprintText(`${source.source.fingerprint}:rendered-cache-copy`);
  const derivedInput: TerrainDataset = {
    ...source,
    id: 'rendered-cache-derived',
    name: 'Rendered cache source — Derived',
    source: {
      ...source.source,
      filename: `derived:${source.id}`,
      format: 'derived',
      fingerprint: derivedFingerprint,
    },
    provenance: {
      classification: 'Derived',
      sourceLayerIds: [source.id],
      method: {
        name: 'orthogonal-neighbor-mean',
        version: '1.0.0',
        parameters: { maxIterations: 8, minimumNeighbors: 2 },
      },
      units: 'metres',
      generatedAt: '2026-07-28T00:01:00.000Z',
      warnings: [],
      limitations: ['Synthetic rendered-path performance fixture.'],
    },
  };
  return projectWithChanges(
    sourceProject,
    {
      terrainLayers: [source, derivedInput],
      activeTerrainLayerId: source.id,
    },
    () => '2026-07-28T00:01:00.000Z',
  );
}
