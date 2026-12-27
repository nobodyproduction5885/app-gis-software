import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import {
  createTerrainAcquisition,
  createTerrainVerification,
} from '../../src/domain/usgsAcquisition';
import { createUsgsExtractIntent } from '../../src/integrations/usgs/acquisitionPlan';
import { USGS_EPQS_ENDPOINT, USGS_IMAGE_SERVICE } from '../../src/integrations/usgs/constants';
import { verifyPointWithEpqs } from '../../src/integrations/usgs/epqs';
import {
  acquirePreparedUsgsExtract,
  fetchImageServiceMetadata,
  prepareUsgsExtract,
} from '../../src/integrations/usgs/imageService';
import { searchUsgsProducts } from '../../src/integrations/usgs/tnmAccess';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';

describe('opt-in live USGS acceptance', () => {
  it('acquires a deliberately tiny public Grand Teton AOI and proves offline persistence', async () => {
    if (process.env.LAND_TERRAIN_ALLOW_LIVE_USGS !== '1') {
      throw new Error(
        'Live USGS acceptance refused: set LAND_TERRAIN_ALLOW_LIVE_USGS=1 to permit official network requests.',
      );
    }
    const startedAt = new Date().toISOString();
    const aoi = { west: -110.7504, south: 43.74975, east: -110.7496, north: 43.75025 } as const;
    const [products, service] = await Promise.all([
      searchUsgsProducts(aoi),
      fetchImageServiceMetadata(),
    ]);
    const plan = createUsgsExtractIntent({
      aoi,
      outputCrs: 'EPSG:32612',
      requestedCellSizeMetres: 30,
      service,
    });
    const acquiredAt = new Date().toISOString();
    const prepared = await prepareUsgsExtract(plan, { preparedAt: acquiredAt });
    const acquired = await acquirePreparedUsgsExtract(prepared, { importedAt: acquiredAt });
    const terrain = acquired.result.dataset;
    const acquisition = createTerrainAcquisition({
      id: 'live-usgs-acquisition',
      terrainLayerId: terrain.id,
      mode: 'bounded-3dep-extract',
      endpoint: USGS_IMAGE_SERVICE,
      serviceIdentity: service.name,
      productId: null,
      productTitle: null,
      productFamily: '3DEP dynamic bare-earth service',
      sourceFootprint: null,
      queryAoi: aoi,
      requestedCellSize: 30,
      dimensions: [terrain.width, terrain.height],
      requestedOutputCrs: plan.outputCrs,
      actualOutputCrs: terrain.crs.status === 'known' ? terrain.crs.value.identifier : null,
      resamplingMethod: plan.resamplingMethod,
      acquiredAt,
      publicationDate: null,
      sourceAcquisitionDate: null,
      responseBytes: acquired.responseBytes,
      finalOrigin: acquired.finalOrigin,
      sourceFingerprint: terrain.source.fingerprint,
      attribution: service.attribution,
      warnings: [...prepared.warnings, ...terrain.warnings],
      limitations: ['Live public test AOI; not survey or engineering evidence.'],
      request: {
        kind: 'bounded-3dep-extract',
        planId: plan.id,
        bbox: [plan.aoi.west, plan.aoi.south, plan.aoi.east, plan.aoi.north],
        outputCrs: plan.outputCrs,
        reportedServiceCrs: `EPSG:${service.spatialReferenceWkid}`,
        width: plan.width,
        height: plan.height,
        cellSizeMetres: plan.requestedCellSizeMetres,
        resampling: 'bilinear',
      },
    });
    const epqs = await verifyPointWithEpqs(-110.75, 43.75);
    const verification = createTerrainVerification({
      id: 'live-usgs-verification',
      terrainLayerId: terrain.id,
      endpoint: USGS_EPQS_ENDPOINT,
      queriedAt: new Date().toISOString(),
      longitude: -110.75,
      latitude: 43.75,
      returnedLongitude: epqs.longitude,
      returnedLatitude: epqs.latitude,
      elevation: epqs.value,
      units: epqs.units,
      rasterId: epqs.rasterId,
      resolution: epqs.resolution,
      sourceDate: epqs.sourceDate,
      sourceCell: null,
      terrainElevation: null,
    });
    const project = createLandProject({
      id: 'live-usgs-public-project',
      name: 'Live USGS public acceptance',
      createdAt: acquiredAt,
      updatedAt: verification.queriedAt,
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
      terrainAcquisitions: [acquisition],
      terrainVerifications: [verification],
    });
    const repository = new MemoryProjectRepository();
    await repository.create(project);
    const bundle = await repository.export(project.id, new Date().toISOString());
    await repository.delete(project.id);
    const restored = await repository.import(bundle, {
      collisionStrategy: 'reject',
      importedAt: new Date().toISOString(),
    });
    const offline = await repository.load(restored.id);
    expect(offline.terrainLayers[0].source.fingerprint).toBe(terrain.source.fingerprint);
    expect(offline.terrainAcquisitions).toHaveLength(1);
    expect(offline.terrainVerifications).toHaveLength(1);

    const evidence = {
      sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      startedAt,
      completedAt: new Date().toISOString(),
      endpoints: [
        USGS_IMAGE_SERVICE,
        USGS_EPQS_ENDPOINT,
        'https://tnmaccess.nationalmap.gov/api/v1/',
      ],
      service: {
        name: service.name,
        version: service.currentVersion,
        description: service.description,
      },
      aoi,
      resultCount: products.length,
      selectedPath: 'bounded-3dep-extract',
      requestedCrs: plan.outputCrs,
      actualCrs: acquisition.actualOutputCrs,
      dimensions: acquisition.dimensions,
      requestedCellSize: plan.requestedCellSizeMetres,
      responseBytes: acquired.responseBytes,
      terrainFingerprint: terrain.source.fingerprint,
      warnings: acquisition.warnings,
      epqs: {
        value: epqs.value,
        units: epqs.units,
        rasterId: epqs.rasterId,
        warning: epqs.warning,
      },
      saveReopenExportImport: 'passed',
      offlineReopen: 'passed',
      cancellation: 'not staged against live provider',
      consoleOrNetworkErrors: [],
      cleanup: 'in-memory synthetic project discarded with test process',
    };
    const directory = join(process.cwd(), '.release-evidence');
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'usgs-live-acceptance.json'),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
    console.info(JSON.stringify(evidence));
  });
});
