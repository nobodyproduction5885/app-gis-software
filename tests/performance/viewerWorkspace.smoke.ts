import { performance } from 'node:perf_hooks';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createParcel } from '../../src/domain/parcel';
import { createLandProject, projectWithChanges } from '../../src/domain/project';
import { createTerrainDataset, knownMetadata, summarizeTerrain } from '../../src/domain/terrain';
import {
  applyOrthographicFit,
  applyPerspectiveFit,
  viewBoundsFromObject,
} from '../../src/rendering/cameraController';
import { createParcelOverlay, disposeParcelOverlay } from '../../src/rendering/parcelOverlay';
import {
  createTerrainMesh,
  disposeTerrainObject,
  MAX_RENDER_MESH_VERTICES,
} from '../../src/rendering/terrainDisplay';
import { probeTerrainAtLocalPoint } from '../../src/rendering/terrainProbe';

describe('interactive viewer aggregate performance smoke', () => {
  it('exercises a 2,000 × 2,000 terrain, 100 parcels, switching, probing, and teardown', () => {
    const beforeRss = process.memoryUsage().rss;
    const started = performance.now();
    const width = 2_000;
    const height = 2_000;
    const elevations = Array.from({ length: width * height }, (_, index) => index % width);
    const terrain = createTerrainDataset({
      id: 'viewer-smoke-source',
      name: 'Viewer smoke source',
      source: {
        filename: 'viewer-smoke.tif',
        format: 'geotiff',
        importedAt: '2026-07-28T00:00:00.000Z',
        fingerprint: 'fnv1a64:viewer-smoke',
        selectedBand: 1,
        sampleType: knownMetadata('Float64'),
      },
      width,
      height,
      elevations,
      noData: { mask: Array(width * height).fill(false), sourceValue: -9999 },
      bounds: knownMetadata({ west: 0, south: 0, east: 2_000, north: 2_000 }),
      georeferencing: {
        transform: knownMetadata({ values: [1, 0, 0, 0, -1, 1_999] }),
        cellSize: knownMetadata({ x: 1, y: 1 }),
      },
      horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
      elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
      crs: knownMetadata({ identifier: 'EPSG:32615' }),
      warnings: [],
      provenance: { classification: 'Imported', warnings: [], limitations: [] },
    });
    const summary = summarizeTerrain(terrain);
    const result = createTerrainMesh(terrain, summary, 1);
    const derived = createTerrainDataset({
      ...terrain,
      id: 'viewer-smoke-derived',
      name: 'Viewer smoke derived',
      source: {
        ...terrain.source,
        format: 'derived',
        fingerprint: 'fnv1a64:viewer-smoke-derived',
      },
      provenance: {
        classification: 'Derived',
        sourceLayerIds: [terrain.id],
        method: {
          name: 'iterative-four-neighbor-mean',
          version: '1.0.0',
          parameters: { maxIterations: 25, minimumNeighbors: 2 },
        },
        units: 'metres',
        generatedAt: '2026-07-28T00:01:00.000Z',
        warnings: [],
        limitations: ['Synthetic performance fixture only.'],
      },
    });
    const parcels = Array.from({ length: 100 }, (_, index) => {
      const x = (index % 10) * 100 + 10;
      const y = 1_990 - Math.floor(index / 10) * 100;
      const polygon =
        index === 50
          ? [
              [5, 1_990],
              [1_995, 1_500],
              [1_700, 50],
              [100, 500],
              [5, 1_990],
            ]
          : [
              [x, y],
              [x + 50, y],
              [x + 50, y - 50],
              [x, y - 50],
              [x, y],
            ];
      return createParcel({
        id: `viewer-smoke-parcel-${index}`,
        name: `Parcel ${index}`,
        polygon,
        status: 'active',
        tags: [],
        createdAt: '2026-07-28T00:00:00.000Z',
        updatedAt: '2026-07-28T00:00:00.000Z',
      });
    });
    const overlay = createParcelOverlay(
      parcels,
      parcels[50].id,
      terrain,
      result.displayGrid,
      result.transform,
      0.8,
    );
    const bounds = viewBoundsFromObject(result.mesh);
    const perspective = new THREE.PerspectiveCamera(55, 16 / 9);
    const orthographic = new THREE.OrthographicCamera();

    for (let index = 0; index < 25; index += 1) {
      applyPerspectiveFit(perspective, bounds, 16 / 9);
      applyOrthographicFit(orthographic, bounds, 16 / 9);
      probeTerrainAtLocalPoint(
        terrain,
        result.transform,
        ((index % 5) / 4 - 0.5) * result.transform.width,
        (0.5 - Math.floor(index / 5) / 4) * result.transform.height,
      );
    }
    for (let index = 0; index < 6; index += 1) {
      const active = index % 2 === 0 ? terrain : derived;
      const switched = createTerrainMesh(active, summarizeTerrain(active), 1);
      disposeTerrainObject(switched.mesh);
    }

    expect(result.displayGrid.width * result.displayGrid.height).toBeLessThanOrEqual(
      MAX_RENDER_MESH_VERTICES,
    );
    expect(overlay.parcels).toHaveLength(100);
    expect(overlay.object.children.length).toBeLessThanOrEqual(2);

    disposeParcelOverlay(overlay.object);
    disposeTerrainObject(result.mesh);
    const elapsedMilliseconds = performance.now() - started;
    const afterRss = process.memoryUsage().rss;
    console.log(
      JSON.stringify({
        sourceGrid: `${width}x${height}`,
        displayGrid: `${result.displayGrid.width}x${result.displayGrid.height}`,
        terrainVertices: result.displayGrid.width * result.displayGrid.height,
        parcelCount: parcels.length,
        parcelVertices: overlay.vertexCount,
        layerSwitches: 6,
        viewSwitches: 50,
        probes: 25,
        elapsedMilliseconds: Number(elapsedMilliseconds.toFixed(1)),
        beforeRssMiB: Number((beforeRss / 1024 / 1024).toFixed(1)),
        afterRssMiB: Number((afterRss / 1024 / 1024).toFixed(1)),
        cleanTeardown: result.mesh.geometry.getAttribute('position') === undefined,
      }),
    );
  });

  it('preserves four-million-cell terrain identities through repeated project presentation updates', () => {
    const width = 2_000;
    const height = 2_000;
    const terrain = createTerrainDataset({
      id: 'state-path-source',
      name: 'State path source',
      source: {
        filename: 'state-path.tif',
        format: 'geotiff',
        importedAt: '2026-07-29T00:00:00.000Z',
        fingerprint: 'fnv1a64:state-path',
        selectedBand: 1,
        sampleType: knownMetadata('Float64'),
      },
      width,
      height,
      elevations: new Array<number>(width * height).fill(10),
      noData: { mask: new Array<boolean>(width * height).fill(false), sourceValue: -9999 },
      bounds: knownMetadata({ west: 0, south: 0, east: 1_999, north: 1_999 }),
      georeferencing: {
        transform: knownMetadata({ values: [1, 0, 0, 0, -1, 1_999] }),
        cellSize: knownMetadata({ x: 1, y: 1 }),
      },
      horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
      elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
      crs: knownMetadata({ identifier: 'EPSG:32615' }),
      warnings: [],
      provenance: { classification: 'Imported', warnings: [], limitations: [] },
    });
    let project = createLandProject({
      id: 'state-path-project',
      name: 'State path project',
      createdAt: '2026-07-29T00:00:00.000Z',
      updatedAt: '2026-07-29T00:00:00.000Z',
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
    });
    const layerIdentity = project.terrainLayers[0];
    const elevationIdentity = layerIdentity.elevations;
    const maskIdentity = layerIdentity.noData.mask;
    const beforeRss = process.memoryUsage().rss;
    const started = performance.now();

    for (let index = 0; index < 600; index += 1) {
      project = projectWithChanges(
        project,
        {
          settings: {
            ...project.settings,
            terrainOpacity: 0.5 + (index % 10) * 0.05,
            gridVisible: index % 2 === 0,
            wireframe: index % 3 === 0,
            colorRamp: index % 2 === 0 ? 'elevation' : 'high-contrast',
            viewMode: index % 2 === 0 ? 'perspective-3d' : 'orthographic-2d',
            inspectorVisible: index % 5 !== 0,
          },
        },
        () => '2026-07-29T00:00:01.000Z',
      );
    }

    const elapsedMilliseconds = performance.now() - started;
    const afterRss = process.memoryUsage().rss;
    expect(project.terrainLayers[0]).toBe(layerIdentity);
    expect(project.terrainLayers[0].elevations).toBe(elevationIdentity);
    expect(project.terrainLayers[0].noData.mask).toBe(maskIdentity);
    console.log(
      JSON.stringify({
        statePathSourceGrid: `${width}x${height}`,
        presentationUpdates: 600,
        terrainIdentityPreserved: project.terrainLayers[0] === layerIdentity,
        elevationIdentityPreserved: project.terrainLayers[0].elevations === elevationIdentity,
        maskIdentityPreserved: project.terrainLayers[0].noData.mask === maskIdentity,
        elapsedMilliseconds: Number(elapsedMilliseconds.toFixed(1)),
        beforeRssMiB: Number((beforeRss / 1024 / 1024).toFixed(1)),
        afterRssMiB: Number((afterRss / 1024 / 1024).toFixed(1)),
        rssDeltaMiB: Number(((afterRss - beforeRss) / 1024 / 1024).toFixed(1)),
      }),
    );
  });
});
