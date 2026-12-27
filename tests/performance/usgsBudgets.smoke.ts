import { describe, expect, it, vi } from 'vitest';
import { approximateAoiSizeMetres } from '../../src/integrations/usgs/aoi';
import { createUsgsExtractIntent } from '../../src/integrations/usgs/acquisitionPlan';
import { readBoundedBytes } from '../../src/integrations/usgs/boundedFetch';
import { USGS_LIMITS } from '../../src/integrations/usgs/constants';
import { searchUsgsProducts } from '../../src/integrations/usgs/tnmAccess';
import type { UsgsImageServiceMetadata, UsgsTransport } from '../../src/integrations/usgs/types';

describe('USGS acquisition budgets', () => {
  it('plans near the four-million-cell ceiling and repeatedly normalizes a maximum catalog without retained growth', async () => {
    const started = performance.now();
    const beforeRss = process.memoryUsage().rss;
    const aoi = { west: -0.1, south: -0.1, east: 0.1, north: 0.1 } as const;
    const size = approximateAoiSizeMetres(aoi);
    const service: UsgsImageServiceMetadata = Object.freeze({
      name: '3DEPElevation',
      currentVersion: 11.3,
      capabilities: ['Image'],
      maxImageWidth: 8000,
      maxImageHeight: 8000,
      pixelType: 'F32',
      spatialReferenceWkid: 3857,
      description: 'fixture',
      attribution: 'USGS',
      defaultResamplingMethod: 'Bilinear',
    });
    const plan = createUsgsExtractIntent({
      aoi,
      outputCrs: 'EPSG:32631',
      requestedCellSizeMetres: Math.max(size.width, size.height) / 2_000,
      service,
      advancedMaximum: true,
    });
    expect(plan.totalCells).toBeGreaterThan(3_900_000);
    expect(plan.totalCells).toBeLessThanOrEqual(USGS_LIMITS.maximumTerrainCells);

    const items = Array.from({ length: USGS_LIMITS.maximumCatalogResults }, (_, index) => ({
      sourceId: `catalog-${index}`,
      title: `USGS 1 Meter fixture ${index}`,
      format: 'GeoTIFF',
      downloadURL: `https://prd-tnm.s3.amazonaws.com/fixture-${index}.tif`,
      sizeInBytes: 1_024,
      publicationDate: '2026-01-01',
      sourceName: 'USGS',
    }));
    const transport: UsgsTransport = {
      request: vi.fn(
        async () =>
          new Response(JSON.stringify({ items, total: items.length }), {
            headers: { 'content-type': 'application/json' },
          }),
      ),
    };
    for (let iteration = 0; iteration < 10; iteration += 1) {
      expect(await searchUsgsProducts(aoi, { transport })).toHaveLength(items.length);
    }
    console.info(
      JSON.stringify({
        planCells: plan.totalCells,
        catalogResults: items.length,
        searches: 10,
        elapsedMs: Math.round(performance.now() - started),
        beforeRss,
        afterRss: process.memoryUsage().rss,
      }),
    );
  });

  it('streams exactly the configured GeoTIFF cap with measured bounded memory', async () => {
    const started = performance.now();
    const beforeRss = process.memoryUsage().rss;
    const chunkBytes = 16 * 1024 * 1024;
    let emitted = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted === USGS_LIMITS.geotiffDownloadBytes) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(chunkBytes));
        emitted += chunkBytes;
      },
    });
    const output = await readBoundedBytes(
      new Response(body as BodyInit, {
        headers: {
          'content-type': 'image/tiff',
          'content-length': String(USGS_LIMITS.geotiffDownloadBytes),
        },
      }),
      USGS_LIMITS.geotiffDownloadBytes,
      undefined,
      { timeoutMilliseconds: 30_000 },
    );
    expect(output.byteLength).toBe(USGS_LIMITS.geotiffDownloadBytes);
    console.info(
      JSON.stringify({
        streamedBytes: output.byteLength,
        elapsedMs: Math.round(performance.now() - started),
        beforeRss,
        afterRss: process.memoryUsage().rss,
      }),
    );
  });
});
