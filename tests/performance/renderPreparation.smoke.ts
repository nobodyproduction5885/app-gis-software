import { describe, expect, it } from 'vitest';
import { createTerrainMesh, MAX_RENDER_MESH_VERTICES } from '../../src/rendering/terrainDisplay';
import { createTerrainDataset, summarizeTerrain, unknownMetadata } from '../../src/domain/terrain';

describe('large-grid render preparation smoke', () => {
  it('prepares a bounded display mesh from a preserved 2,000 × 2,000 source', () => {
    const width = 2_000;
    const height = 2_000;
    const elevations = Array.from({ length: width * height }, (_, index) => index % 2_000);
    const mask = Array<boolean>(width * height).fill(false);
    const beforeRss = process.memoryUsage().rss;
    const source = createTerrainDataset({
      name: 'Large render smoke',
      source: {
        filename: 'synthetic-2000x2000.json',
        format: 'custom-json',
        importedAt: '2026-07-26T00:00:00.000Z',
        fingerprint: 'fnv1a64:render-smoke',
        selectedBand: null,
        sampleType: unknownMetadata('synthetic smoke'),
      },
      width,
      height,
      elevations,
      noData: { mask, sourceValue: null },
      bounds: unknownMetadata('synthetic smoke'),
      georeferencing: {
        transform: unknownMetadata('synthetic smoke'),
        cellSize: unknownMetadata('synthetic smoke'),
      },
      horizontalUnits: unknownMetadata('synthetic smoke'),
      elevationUnits: unknownMetadata('synthetic smoke'),
      crs: unknownMetadata('synthetic smoke'),
      warnings: [],
      provenance: { classification: 'Estimated', warnings: [], limitations: [] },
    });
    const afterSourceRss = process.memoryUsage().rss;
    const startedAt = performance.now();
    const result = createTerrainMesh(source, summarizeTerrain(source), 1);
    const elapsedMilliseconds = performance.now() - startedAt;
    const afterMeshRss = process.memoryUsage().rss;
    const peakObservedRss = Math.max(beforeRss, afterSourceRss, afterMeshRss);

    expect(result.displayGrid.width * result.displayGrid.height).toBeLessThanOrEqual(
      MAX_RENDER_MESH_VERTICES,
    );
    expect(result.displayGrid.sourceColumnIndices.at(-1)).toBe(width - 1);
    expect(result.displayGrid.sourceRowIndices.at(-1)).toBe(height - 1);
    expect(source.elevations).toHaveLength(width * height);
    expect(source.noData.mask).toHaveLength(width * height);

    console.log(
      JSON.stringify({
        sourceGrid: `${width}x${height}`,
        displayGrid: `${result.displayGrid.width}x${result.displayGrid.height}`,
        renderVertices: result.displayGrid.width * result.displayGrid.height,
        elapsedMilliseconds: Number(elapsedMilliseconds.toFixed(1)),
        beforeRssMiB: bytesToMiB(beforeRss),
        afterSourceRssMiB: bytesToMiB(afterSourceRss),
        afterMeshRssMiB: bytesToMiB(afterMeshRss),
        peakObservedRssMiB: bytesToMiB(peakObservedRss),
      }),
    );

    result.mesh.geometry.dispose();
    result.mesh.material.dispose();
  });
});

function bytesToMiB(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(1));
}
