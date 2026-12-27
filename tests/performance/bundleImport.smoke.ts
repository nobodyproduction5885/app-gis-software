import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import { createTerrainDataset, knownMetadata } from '../../src/domain/terrain';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { exportProjectBundle, parseProjectBundle } from '../../src/persistence/projectBundle';

describe('bounded bundle import memory smoke', () => {
  it('single-hydrates a large valid project and rejects repeated terrain before hydration', async () => {
    const width = 1_800;
    const height = 1_800;
    const cellCount = width * height;
    const beforeRss = process.memoryUsage().rss;
    const terrain = createTerrainDataset({
      id: 'large-source',
      name: 'Large source',
      source: {
        filename: 'synthetic-memory-smoke',
        format: 'custom-json',
        importedAt: '2026-07-28T00:00:00.000Z',
        fingerprint: 'fnv1a64:large-memory-smoke',
        selectedBand: null,
        sampleType: knownMetadata('Float64'),
      },
      width,
      height,
      elevations: new Array<number>(cellCount).fill(125),
      noData: { mask: new Array<boolean>(cellCount).fill(false), sourceValue: null },
      bounds: knownMetadata({ west: 0, south: 0, east: width - 1, north: height - 1 }),
      georeferencing: {
        transform: knownMetadata({ values: [1, 0, 0, 0, -1, height - 1] }),
        cellSize: knownMetadata({ x: 1, y: 1 }),
      },
      horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
      elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
      crs: knownMetadata({ identifier: 'EPSG:32615' }),
      provenance: { classification: 'Imported', warnings: [], limitations: [] },
    });
    const project = createLandProject({
      id: 'large-project',
      name: 'Large valid import',
      createdAt: '2026-07-28T00:00:00.000Z',
      updatedAt: '2026-07-28T00:00:00.000Z',
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
    });
    const bundle = exportProjectBundle(project, '2026-07-28T00:00:00.000Z');
    const afterBundleRss = process.memoryUsage().rss;

    let parseCount = 0;
    let hydrationCount = 0;
    const repository = new MemoryProjectRepository({
      parseBundle(bytes, options) {
        parseCount += 1;
        return parseProjectBundle(bytes, {
          ...options,
          onBeforeTerrainHydration: () => {
            hydrationCount += 1;
          },
        });
      },
    });
    const started = performance.now();
    const imported = await repository.import(bundle, {
      collisionStrategy: 'reject',
      importedAt: '2026-07-28T00:01:00.000Z',
    });
    const elapsedMilliseconds = performance.now() - started;
    const afterImportRss = process.memoryUsage().rss;
    expect(imported.terrainLayers[0].elevations).toHaveLength(cellCount);
    expect(parseCount).toBe(1);
    expect(hydrationCount).toBe(1);

    const hostile = repeatedTerrainManifest(bundle);
    let hostileHydrations = 0;
    expect(() =>
      parseProjectBundle(hostile, {
        onBeforeTerrainHydration: () => {
          hostileHydrations += 1;
        },
      }),
    ).toThrow('aggregate decoded-cell limit');
    expect(hostileHydrations).toBe(0);

    console.log(
      JSON.stringify({
        sourceGrid: `${width}x${height}`,
        cells: cellCount,
        perLayerImportBudgetRatio: Number((cellCount / 4_000_000).toFixed(3)),
        bundleMiB: Number((bundle.byteLength / 1024 / 1024).toFixed(1)),
        elapsedMilliseconds: Number(elapsedMilliseconds.toFixed(1)),
        beforeRssMiB: mib(beforeRss),
        afterBundleRssMiB: mib(afterBundleRss),
        afterImportRssMiB: mib(afterImportRss),
        peakObservedRssMiB: mib(Math.max(beforeRss, afterBundleRss, afterImportRss)),
        uiRepositoryParseCount: parseCount,
        validHydrationCount: hydrationCount,
        hostileHydrationCount: hostileHydrations,
      }),
    );
  });
});

function repeatedTerrainManifest(bundle: Uint8Array): Uint8Array {
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength);
  const manifestLength = view.getUint32(12, true);
  const binaryStart = 20 + manifestLength;
  const manifest = JSON.parse(new TextDecoder().decode(bundle.subarray(20, binaryStart))) as {
    project: { terrainLayers: Array<Record<string, unknown>> };
    blocks: unknown[];
  };
  const template = manifest.project.terrainLayers[0];
  manifest.project.terrainLayers = Array.from({ length: 3 }, (_, index) => ({
    ...template,
    id: `hostile-${index}`,
    width: 2_000,
    height: 2_000,
    elevationBlockId: `hostile-${index}:elevations`,
    maskBlockId: `hostile-${index}:mask`,
  }));
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const output = new Uint8Array(20 + manifestBytes.byteLength + bundle.byteLength - binaryStart);
  output.set(bundle.subarray(0, 20));
  const outputView = new DataView(output.buffer);
  outputView.setUint32(12, manifestBytes.byteLength, true);
  output.set(manifestBytes, 20);
  output.set(bundle.subarray(binaryStart), 20 + manifestBytes.byteLength);
  return output;
}

function mib(bytes: number): number {
  return Number((bytes / 1024 / 1024).toFixed(1));
}
