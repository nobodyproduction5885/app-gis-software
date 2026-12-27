import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import {
  createTerrainAcquisition,
  createTerrainVerification,
} from '../../src/domain/usgsAcquisition';
import { createUsgsExtractIntent } from '../../src/integrations/usgs/acquisitionPlan';
import { USGS_EPQS_ENDPOINT, USGS_IMAGE_SERVICE } from '../../src/integrations/usgs/constants';
import { normalizeEpqsResponse } from '../../src/integrations/usgs/epqs';
import {
  acquirePreparedUsgsExtract,
  normalizeImageServiceMetadata,
  prepareUsgsExtract,
} from '../../src/integrations/usgs/imageService';
import { searchUsgsProducts } from '../../src/integrations/usgs/tnmAccess';
import type { UsgsTransport } from '../../src/integrations/usgs/types';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';

const fixtures = join(process.cwd(), 'tests', 'fixtures', 'usgs');
const readJson = (name: string) =>
  JSON.parse(readFileSync(join(fixtures, name), 'utf8')) as unknown;

describe('deterministic offline USGS acquisition smoke', () => {
  it('searches, streams, imports, persists, exports, deletes, restores offline, and retains EPQS metadata', async () => {
    const started = performance.now();
    const beforeRss = process.memoryUsage().rss;
    const tiff = readFileSync(join(fixtures, 'bounded-extract-sample.tif'));
    const firstProduct = (readJson('products-page-1.json') as { items: unknown[] }).items[0];
    let requests = 0;
    const transport: UsgsTransport = {
      request: vi.fn(async (url) => {
        requests += 1;
        if (url.hostname === 'tnmaccess.nationalmap.gov') {
          return jsonResponse({ items: [firstProduct], total: 1 });
        }
        if (url.pathname.endsWith('/exportImage')) {
          return jsonResponse(readJson('export-success.json'));
        }
        if (url.hostname === 'elevation.nationalmap.gov') {
          return new Response(tiff, {
            headers: { 'content-type': 'image/tiff', 'content-length': String(tiff.length) },
          });
        }
        throw new Error(`Unexpected offline fixture URL ${url.origin}${url.pathname}.`);
      }),
    };

    const aoi = { west: -110.7504, south: 43.74975, east: -110.7496, north: 43.75025 } as const;
    const products = await searchUsgsProducts(aoi, { transport });
    expect(products).toHaveLength(1);
    const service = normalizeImageServiceMetadata(readJson('image-service-metadata.json'));
    const plan = createUsgsExtractIntent({
      aoi,
      outputCrs: 'EPSG:32615',
      requestedCellSizeMetres: 30,
      service,
    });
    const prepared = await prepareUsgsExtract(plan, {
      transport,
      preparedAt: '2099-08-09T00:00:00.000Z',
    });
    const acquired = await acquirePreparedUsgsExtract(prepared, {
      transport,
      importedAt: '2026-08-09T00:00:00.000Z',
    });
    const terrain = acquired.result.dataset;
    const acquisition = createTerrainAcquisition({
      id: 'acquisition-smoke',
      terrainLayerId: terrain.id,
      mode: 'bounded-3dep-extract',
      endpoint: USGS_IMAGE_SERVICE,
      serviceIdentity: service.name,
      productId: null,
      productTitle: null,
      productFamily: products[0].family,
      sourceFootprint: products[0].boundingBox,
      queryAoi: aoi,
      requestedCellSize: 30,
      dimensions: [terrain.width, terrain.height],
      requestedOutputCrs: 'EPSG:32615',
      actualOutputCrs: terrain.crs.status === 'known' ? terrain.crs.value.identifier : null,
      resamplingMethod: 'bilinear',
      acquiredAt: '2026-08-09T00:00:00.000Z',
      publicationDate: products[0].publicationDate,
      sourceAcquisitionDate: products[0].acquisitionDate,
      responseBytes: acquired.responseBytes,
      finalOrigin: acquired.finalOrigin,
      sourceFingerprint: terrain.source.fingerprint,
      attribution: service.attribution,
      warnings: prepared.warnings,
      limitations: ['Offline deterministic fixture.'],
      request: {
        kind: 'bounded-3dep-extract',
        planId: plan.id,
        bbox: [plan.aoi.west, plan.aoi.south, plan.aoi.east, plan.aoi.north],
        outputCrs: plan.outputCrs,
        reportedServiceCrs: 'EPSG:3857',
        width: plan.width,
        height: plan.height,
        cellSizeMetres: plan.requestedCellSizeMetres,
        resampling: 'bilinear',
      },
    });
    const epqs = normalizeEpqsResponse(readJson('epqs-success.json'), 'metres');
    const verification = createTerrainVerification({
      id: 'verification-smoke',
      terrainLayerId: terrain.id,
      endpoint: USGS_EPQS_ENDPOINT,
      queriedAt: '2026-08-09T00:01:00.000Z',
      longitude: -110.75,
      latitude: 43.75,
      returnedLongitude: epqs.longitude,
      returnedLatitude: epqs.latitude,
      elevation: epqs.value,
      units: epqs.units,
      rasterId: epqs.rasterId,
      resolution: epqs.resolution,
      sourceDate: epqs.sourceDate,
      sourceCell: [0, 0],
      terrainElevation: terrain.elevations[0],
    });
    const project = createLandProject({
      id: 'usgs-smoke-project',
      name: 'USGS offline smoke',
      createdAt: '2026-08-09T00:00:00.000Z',
      updatedAt: '2026-08-09T00:01:00.000Z',
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
      terrainAcquisitions: [acquisition],
      terrainVerifications: [verification],
    });
    const repository = new MemoryProjectRepository();
    await repository.create(project);
    const reopened = await repository.load(project.id);
    const bundle = await repository.export(project.id, '2026-08-09T00:02:00.000Z');
    await repository.delete(project.id);
    const restored = await repository.import(bundle, {
      collisionStrategy: 'reject',
      importedAt: '2026-08-09T00:03:00.000Z',
    });
    const requestsBeforeOfflineReopen = requests;
    const offline = await repository.load(restored.id);
    expect(requests).toBe(requestsBeforeOfflineReopen);
    expect(offline.terrainLayers[0].source.fingerprint).toBe(terrain.source.fingerprint);
    expect(offline.terrainAcquisitions).toEqual(reopened.terrainAcquisitions);
    expect(offline.terrainVerifications).toEqual([verification]);
    console.info(
      JSON.stringify({
        cells: terrain.elevations.length,
        networkRequests: requests,
        offlineReopenRequests: requests - requestsBeforeOfflineReopen,
        elapsedMs: Math.round(performance.now() - started),
        beforeRss,
        afterRss: process.memoryUsage().rss,
        fingerprint: terrain.source.fingerprint,
      }),
    );
  });
});

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}
