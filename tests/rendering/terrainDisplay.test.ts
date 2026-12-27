import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createTerrainDisplayGrid,
  createTerrainMesh,
  createRenderTransform,
  getTerrainDisplayDimensions,
  MAX_RENDER_MESH_VERTICES,
  replaceTerrainObject,
  sampleTerrainAxis,
  updateTerrainColors,
  updateTerrainMaterial,
  updateTerrainMeshPresentation,
  updateTerrainVerticalExaggeration,
} from '../../src/rendering/terrainDisplay';
import {
  createTerrainDataset,
  knownMetadata,
  summarizeTerrain,
  unknownMetadata,
  type TerrainDataset,
} from '../../src/domain/terrain';

function terrain(
  width: number,
  height: number,
  missingIndices: readonly number[] = [],
): TerrainDataset {
  const cellCount = width * height;
  const missing = new Set(missingIndices);
  const elevations = Array.from({ length: cellCount }, (_, index) => index % 1_000);
  const mask = Array.from({ length: cellCount }, (_, index) => missing.has(index));
  for (const index of missingIndices) elevations[index] = Number.NaN;

  return createTerrainDataset({
    name: `${width} by ${height}`,
    source: {
      filename: 'render-grid.json',
      format: 'custom-json',
      importedAt: '2026-07-26T00:00:00.000Z',
      fingerprint: `fnv1a64:${width}-${height}`,
      selectedBand: null,
      sampleType: knownMetadata('number'),
    },
    width,
    height,
    elevations,
    noData: { mask, sourceValue: null },
    bounds: knownMetadata({ west: 0, south: 0, east: 4_000, north: 2_000 }),
    georeferencing: {
      transform: unknownMetadata('fixture'),
      cellSize: knownMetadata({ x: 2, y: 1 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615' }),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

describe('bounded terrain display sampling', () => {
  it.each([
    [2, 2_000_000, 2, 80_000],
    [2_000_000, 2, 80_000, 2],
    [3, 1_333_333, 2, 80_000],
    [2_000, 2_000, 400, 400],
    [400, 400, 400, 400],
    [12, 9, 12, 9],
  ])(
    'bounds %i × %i deterministically to %i × %i while preserving sampled edges',
    (sourceWidth, sourceHeight, expectedWidth, expectedHeight) => {
      const display = getTerrainDisplayDimensions(sourceWidth, sourceHeight);
      const columns = sampleTerrainAxis(sourceWidth, display.width);
      const rows = sampleTerrainAxis(sourceHeight, display.height);
      const sourceAspect = (sourceWidth - 1) / (sourceHeight - 1);
      const displayAspect = (display.width - 1) / (display.height - 1);
      const logarithmicAspectError = Math.abs(Math.log(displayAspect / sourceAspect));

      expect(display).toEqual({ width: expectedWidth, height: expectedHeight });
      expect(display.width).toBeGreaterThanOrEqual(2);
      expect(display.height).toBeGreaterThanOrEqual(2);
      expect(display.width).toBeLessThanOrEqual(sourceWidth);
      expect(display.height).toBeLessThanOrEqual(sourceHeight);
      expect(display.width * display.height).toBeLessThanOrEqual(MAX_RENDER_MESH_VERTICES);
      expect(columns[0]).toBe(0);
      expect(columns.at(-1)).toBe(sourceWidth - 1);
      expect(rows[0]).toBe(0);
      expect(rows.at(-1)).toBe(sourceHeight - 1);
      expect(logarithmicAspectError).toBeLessThanOrEqual(3.22);
    },
  );

  it('handles repeated extreme-aspect calculations with a fixed candidate search', () => {
    const results = Array.from({ length: 1_000 }, () => getTerrainDisplayDimensions(3, 1_333_333));

    expect(new Set(results.map(({ width, height }) => `${width}x${height}`))).toEqual(
      new Set(['2x80000']),
    );
  });

  it('reduces a 2,000 × 2,000 source while preserving edges, aspect, and source arrays', () => {
    const source = terrain(2_000, 2_000);
    const originalElevations = source.elevations;
    const originalMask = source.noData.mask;
    const display = createTerrainDisplayGrid(source);
    const transform = createRenderTransform(source, summarizeTerrain(source), 1);

    expect(display.width * display.height).toBeLessThanOrEqual(MAX_RENDER_MESH_VERTICES);
    expect(display.sourceColumnIndices[0]).toBe(0);
    expect(display.sourceColumnIndices.at(-1)).toBe(1_999);
    expect(display.sourceRowIndices[0]).toBe(0);
    expect(display.sourceRowIndices.at(-1)).toBe(1_999);
    expect(transform.width / transform.height).toBeCloseTo(2, 8);
    expect(source.bounds).toEqual(knownMetadata({ west: 0, south: 0, east: 4_000, north: 2_000 }));
    expect(source.elevations).toBe(originalElevations);
    expect(source.noData.mask).toBe(originalMask);
    expect(source.elevations).toHaveLength(4_000_000);
    expect(source.noData.mask).toHaveLength(4_000_000);
  });

  it('keeps PlaneGeometry’s original index when the display grid has no gaps', () => {
    const source = terrain(4, 4);
    const setIndex = vi.spyOn(THREE.BufferGeometry.prototype, 'setIndex');
    const result = createTerrainMesh(source, summarizeTerrain(source), 1);

    expect(result.indexMode).toBe('original');
    expect(setIndex).toHaveBeenCalledTimes(1);
    expect(result.mesh.geometry.getIndex()).not.toBeNull();
    expect(result.mesh.geometry.getAttribute('position').count).toBe(
      result.displayGrid.width * result.displayGrid.height,
    );

    setIndex.mockRestore();
    replaceTerrainObject(new THREE.Scene(), null);
    result.mesh.geometry.dispose();
    result.mesh.material.dispose();
  });

  it('uses a bounded typed index and suppresses only triangles touching missing display cells', () => {
    const source = terrain(3, 3, [4]);
    const result = createTerrainMesh(source, summarizeTerrain(source), 1);
    const index = result.mesh.geometry.getIndex();

    expect(result.indexMode).toBe('filtered-typed');
    expect(index?.array).toBeInstanceOf(Uint32Array);
    expect(result.filteredTriangleCount).toBe(6);
    expect(index?.count).toBe(6);

    result.mesh.geometry.dispose();
    result.mesh.material.dispose();
  });

  it('disposes prior geometry, material, and typed references on repeated layer replacement', () => {
    const scene = new THREE.Scene();
    const first = createTerrainMesh(terrain(3, 3, [4]), summarizeTerrain(terrain(3, 3, [4])), 1);
    const secondSource = terrain(4, 4);
    const second = createTerrainMesh(secondSource, summarizeTerrain(secondSource), 1);
    const firstGeometryDispose = vi.spyOn(first.mesh.geometry, 'dispose');
    const firstMaterialDispose = vi.spyOn(first.mesh.material, 'dispose');
    const secondGeometryDispose = vi.spyOn(second.mesh.geometry, 'dispose');

    replaceTerrainObject(scene, first.mesh);
    replaceTerrainObject(scene, second.mesh);

    expect(firstGeometryDispose).toHaveBeenCalledOnce();
    expect(firstMaterialDispose).toHaveBeenCalledOnce();
    expect(first.mesh.geometry.getIndex()).toBeNull();
    expect(Object.keys(first.mesh.geometry.attributes)).toHaveLength(0);
    expect(scene.children).toEqual([second.mesh]);

    replaceTerrainObject(scene, null);
    expect(secondGeometryDispose).toHaveBeenCalledOnce();
    expect(scene.children).toHaveLength(0);
  });

  it('updates exaggeration, ramp, wireframe, and opacity without rebuilding terrain geometry', () => {
    const source = terrain(4, 4);
    const summary = summarizeTerrain(source);
    const result = createTerrainMesh(source, summary, 1);
    const geometry = result.mesh.geometry;
    const positions = geometry.getAttribute('position');
    const beforeZ = positions.getZ(15);
    const sourceElevations = source.elevations;
    const sourceMask = source.noData.mask;

    const transform = updateTerrainMeshPresentation(result, source, summary, 2, {
      colorRamp: 'grayscale',
      wireframe: true,
      opacity: 0.6,
    });

    expect(result.mesh.geometry).toBe(geometry);
    expect(positions.getZ(15)).not.toBe(beforeZ);
    expect(result.mesh.material.wireframe).toBe(true);
    expect(result.mesh.material.opacity).toBe(0.6);
    expect(transform.elevationScale).toBeGreaterThan(result.transform.elevationScale);
    expect(source.elevations).toBe(sourceElevations);
    expect(source.noData.mask).toBe(sourceMask);
    geometry.dispose();
    result.mesh.material.dispose();
  });

  it('keeps material-only and color-only updates isolated from positions and normals', () => {
    const source = terrain(4, 4);
    const summary = summarizeTerrain(source);
    const result = createTerrainMesh(source, summary, 1);
    const geometry = result.mesh.geometry;
    const positions = geometry.getAttribute('position');
    const colors = geometry.getAttribute('color');
    const beforePositions = Array.from(positions.array);
    const beforeColors = Array.from(colors.array);
    const computeNormals = vi.spyOn(geometry, 'computeVertexNormals');

    updateTerrainMaterial(result, true, 0.45);
    expect(result.mesh.material.wireframe).toBe(true);
    expect(result.mesh.material.opacity).toBe(0.45);
    expect(Array.from(positions.array)).toEqual(beforePositions);
    expect(Array.from(colors.array)).toEqual(beforeColors);
    expect(computeNormals).not.toHaveBeenCalled();

    updateTerrainColors(result, summary, 'high-contrast');
    expect(Array.from(positions.array)).toEqual(beforePositions);
    expect(Array.from(colors.array)).not.toEqual(beforeColors);
    expect(computeNormals).not.toHaveBeenCalled();

    updateTerrainVerticalExaggeration(result, source, summary, 3);
    expect(Array.from(positions.array)).not.toEqual(beforePositions);
    expect(computeNormals).toHaveBeenCalledOnce();

    geometry.dispose();
    result.mesh.material.dispose();
  });
});
