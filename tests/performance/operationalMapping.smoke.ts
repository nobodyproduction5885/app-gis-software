import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDBFactory } from 'fake-indexeddb';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createOperationalFeature,
  createOperationalFeatureLayer,
  validateOperationalFeatureCollections,
  OPERATIONAL_FEATURE_BUDGETS,
  type OperationalFeature,
  type OperationalFeatureLayer,
  type OperationalGeometry,
} from '../../src/domain/operationalFeature';
import {
  buildOperationalGeoJsonImportReview,
  commitOperationalGeoJsonImportReview,
} from '../../src/domain/operationalGeoJson';
import {
  createOperationalEditSession,
  moveOperationalEditCoordinate,
} from '../../src/domain/operationalEditSession';
import {
  buildOperationalSnapIndex,
  findOperationalSnap,
} from '../../src/domain/operationalSnapping';
import { createLandProject, projectWithChanges } from '../../src/domain/project';
import { createProjectDocument } from '../../src/domain/projectDocument';
import { createTerrainDataset, knownMetadata, summarizeTerrain } from '../../src/domain/terrain';
import { IndexedDbProjectRepository } from '../../src/persistence/indexedDbProjectRepository';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
} from '../../src/persistence/projectBundle';
import { buildTerrainReport } from '../../src/reporting/reportBuilder';
import {
  createOperationalOverlay,
  disposeOperationalOverlay,
  operationalFeatureIdFromIntersection,
} from '../../src/rendering/operationalOverlay';
import {
  createRenderTransform,
  createTerrainDisplayGrid,
} from '../../src/rendering/terrainDisplay';

const TIME = '2026-08-28T16:00:00.000Z';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PROJECT_CRS = Object.freeze({
  identifier: 'EPSG:32615',
  kind: 'projected' as const,
  axisOrder: 'easting-northing' as const,
});
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=';

describe('operational mapping near-budget performance evidence', () => {
  it('measures import/reprojection, persistence, filtering, rendering, picking, snapping, history, and reports', async () => {
    const beforeRss = process.memoryUsage().rss;
    let peakRss = beforeRss;
    const samplePeakRss = () => {
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    };
    const importStarted = performance.now();
    const importContext = {
      projectId: 'performance-import-project',
      projectSessionGeneration: 1,
      projectContentRevision: 1,
      projectCrs: PROJECT_CRS,
    };
    const importBytes = new TextEncoder().encode(JSON.stringify(nearBudgetImportGeoJson()));
    const review = buildOperationalGeoJsonImportReview({
      filename: 'performance-wgs84.geojson',
      bytes: importBytes,
      sourceContract: 'rfc7946-wgs84',
      context: importContext,
      deadlineMs: 30_000,
    });
    samplePeakRss();
    const committedImport = commitOperationalGeoJsonImportReview({
      review,
      context: importContext,
      collisionStrategy: 'reject',
      importedAt: TIME,
      layerName: 'Performance import',
      factories: { id: () => 'performance-id', clock: () => TIME },
    });
    samplePeakRss();
    const importMilliseconds = performance.now() - importStarted;
    expect(committedImport.features).toHaveLength(37);
    expect(review.budget.projectCoordinateCount).toBe(74_000);
    expect(review.budget.sourceCoordinateCount).toBe(74_000);
    expect(review.budget.totalStoredCoordinateCount).toBe(148_000);

    const buildStarted = performance.now();
    const terrain = terrainFixture();
    const { layers, features } = nearBudgetOperationalCollections();
    const project = createLandProject({
      id: 'operational-performance-project',
      name: 'Synthetic operational performance project',
      terrainLayers: [terrain],
      activeTerrainLayerId: terrain.id,
      operationalFeatureLayers: layers,
      operationalFeatures: features,
      createdAt: TIME,
      updatedAt: TIME,
    });
    const terrainIdentity = project.terrainLayers[0];
    const featureIdentity = project.operationalFeatures[0];
    const buildMilliseconds = performance.now() - buildStarted;
    samplePeakRss();
    const coordinateCount = features.reduce(
      (sum, feature) =>
        sum +
        (feature.geometry.type === 'Point'
          ? 1
          : feature.geometry.type === 'LineString'
            ? feature.geometry.coordinates.length
            : feature.geometry.coordinates[0].length),
      0,
    );
    expect(features).toHaveLength(7_500);
    expect(coordinateCount).toBeGreaterThanOrEqual(90_000);
    expect(coordinateCount).toBeLessThanOrEqual(
      OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates,
    );

    const filterStarted = performance.now();
    const filtered = features.filter(
      (feature) => feature.status === 'active' && feature.category === 'trail',
    );
    const reorderedLayers = [...layers].reverse();
    let presented = project;
    for (let index = 0; index < 50; index += 1) {
      presented = projectWithChanges(
        presented,
        {
          settings: {
            ...presented.settings,
            gridVisible: index % 2 === 0,
            terrainOpacity: 0.5 + (index % 5) * 0.1,
          },
        },
        () => TIME,
      );
    }
    const filterMilliseconds = performance.now() - filterStarted;
    expect(filtered.length).toBeGreaterThan(0);
    expect(reorderedLayers[0]).toBe(layers[layers.length - 1]);
    expect(presented.terrainLayers[0]).toBe(terrainIdentity);
    expect(presented.operationalFeatures[0]).toBe(featureIdentity);

    const bundleStarted = performance.now();
    const document = createProjectDocument({
      documentId: 'operational-performance-document',
      project,
    });
    const bundle = exportProjectDocumentBundle(document, TIME);
    const parsed = parseProjectDocumentBundle(bundle);
    const bundleMilliseconds = performance.now() - bundleStarted;
    samplePeakRss();
    expect(parsed.project.operationalFeatures).toHaveLength(features.length);
    expect(parsed.project.operationalFeatures[0].geometryFingerprint).toBe(
      features[0].geometryFingerprint,
    );

    const repositoryStarted = performance.now();
    const memory = new MemoryProjectRepository();
    const indexedDb = new IndexedDbProjectRepository(
      new IDBFactory(),
      'operational-performance-indexed-db',
    );
    await memory.create(project);
    await indexedDb.create(project);
    const [memoryCopy, indexedCopy] = await Promise.all([
      memory.load(project.id),
      indexedDb.load(project.id),
    ]);
    const repositoryMilliseconds = performance.now() - repositoryStarted;
    samplePeakRss();
    expect(memoryCopy.operationalFeatures).toHaveLength(features.length);
    expect(indexedCopy.operationalFeatureLayers).toHaveLength(layers.length);

    const overlayStarted = performance.now();
    const displayGrid = createTerrainDisplayGrid(terrain);
    const renderTransform = createRenderTransform(terrain, summarizeTerrain(terrain), 1);
    const overlay = createOperationalOverlay(
      layers,
      features,
      features[0].id,
      terrain,
      displayGrid,
      renderTransform,
    );
    const overlayMilliseconds = performance.now() - overlayStarted;
    samplePeakRss();
    expect(overlay.vertexCount).toBeLessThanOrEqual(
      OPERATIONAL_FEATURE_BUDGETS.maximumRenderedVertices,
    );
    expect(overlay.pickingEntryCount).toBeLessThanOrEqual(
      OPERATIONAL_FEATURE_BUDGETS.maximumPickingIndexEntries,
    );
    expect(overlay.truncated).toBe(true);
    const pickable = overlay.object.children.find(
      (child) => child instanceof THREE.Points || child instanceof THREE.LineSegments,
    );
    expect(pickable).toBeDefined();
    const pickedId = operationalFeatureIdFromIntersection({
      object: pickable!,
      index: 0,
    } as unknown as THREE.Intersection);
    expect(pickedId).toBeTruthy();

    const snappingStarted = performance.now();
    const snapIndex = buildOperationalSnapIndex({
      features,
      parcels: [],
      selectedFeatureId: features[0].id,
      projectToScreen: ([x, y]) => ({ x: x - 500_000, y: 4_100_000 - y }),
    });
    const snap = findOperationalSnap(snapIndex, { x: 0, y: 0 }, 12);
    const snappingMilliseconds = performance.now() - snappingStarted;
    expect(snapIndex.candidateCount).toBe(OPERATIONAL_FEATURE_BUDGETS.maximumSnapTargets);
    expect(snap).not.toBeNull();

    const editStarted = performance.now();
    let edit = createOperationalEditSession({
      sessionId: 'operational-performance-edit',
      projectId: project.id,
      projectSessionGeneration: 1,
      projectContentRevision: 1,
      layerId: features[0].layerId,
      feature: features[0],
      startedAt: TIME,
    });
    for (let index = 0; index < 150; index += 1) {
      edit = moveOperationalEditCoordinate(
        edit,
        0,
        [500_000 + index / 100, 4_100_000 - index / 100],
        `2026-08-28T16:${String(index % 60).padStart(2, '0')}:00.000Z`,
      );
    }
    const editMilliseconds = performance.now() - editStarted;
    expect(edit.history.length).toBe(OPERATIONAL_FEATURE_BUDGETS.maximumEditHistoryEntries);

    const reportStarted = performance.now();
    const report = buildTerrainReport({
      project,
      reportType: 'project',
      projectContentRevision: 1,
      projectSessionGeneration: 1,
      includeOperationalContext: true,
      applicationVersion: '0.7.0-rc.1',
      clock: () => TIME,
      capture: reportCapture(project),
    });
    const reportMilliseconds = performance.now() - reportStarted;
    expect(report.operational?.features.length).toBeLessThanOrEqual(500);

    const disposeStarted = performance.now();
    disposeOperationalOverlay(overlay.object);
    const disposeMilliseconds = performance.now() - disposeStarted;
    expect(overlay.object.children).toHaveLength(0);
    const afterRss = process.memoryUsage().rss;
    samplePeakRss();

    const allocation = validateOperationalFeatureCollections(layers, features);
    const metrics = {
      metadataBytes: allocation.metadataBytes,
      propertyBytes: allocation.propertyBytes,
      estimatedDecodedAllocationBytes: allocation.estimatedDecodedAllocationBytes,
      importMetadataBytes: review.budget.metadataBytes,
      importedFeatures: committedImport.features.length,
      importProjectCoordinates: review.budget.projectCoordinateCount,
      importSourceCoordinates: review.budget.sourceCoordinateCount,
      importTotalStoredCoordinates: review.budget.totalStoredCoordinateCount,
      importTransferredBytes: importBytes.byteLength,
      importEstimatedPeakAllocationBytes: review.budget.estimatedDecodedAllocationBytes,
      projectLayers: layers.length,
      projectFeatures: features.length,
      projectCoordinates: coordinateCount,
      bundleBytes: bundle.byteLength,
      filteredFeatures: filtered.length,
      renderedVertices: overlay.vertexCount,
      renderedSegments: overlay.segmentCount,
      renderedMarkers: overlay.markerCount,
      renderedLabels: overlay.labelCount,
      pickingEntries: overlay.pickingEntryCount,
      snapTargets: snapIndex.candidateCount,
      editHistoryEntries: edit.history.length,
      reportFeatures: report.operational?.features.length ?? 0,
      importMilliseconds: rounded(importMilliseconds),
      projectBuildMilliseconds: rounded(buildMilliseconds),
      filterOrderMilliseconds: rounded(filterMilliseconds),
      bundleRoundTripMilliseconds: rounded(bundleMilliseconds),
      repositoryRoundTripMilliseconds: rounded(repositoryMilliseconds),
      overlayMilliseconds: rounded(overlayMilliseconds),
      snappingMilliseconds: rounded(snappingMilliseconds),
      editHistoryMilliseconds: rounded(editMilliseconds),
      reportMilliseconds: rounded(reportMilliseconds),
      disposeMilliseconds: rounded(disposeMilliseconds),
      rssDeltaMiB: rounded((afterRss - beforeRss) / 1024 / 1024),
      peakRssDeltaMiB: rounded((peakRss - beforeRss) / 1024 / 1024),
    };
    const evidence = {
      schemaVersion: 2,
      sourceSha: gitHead(),
      runId: process.env.LAND_TERRAIN_RELEASE_RUN_ID ?? null,
      runStartedAt: process.env.LAND_TERRAIN_RELEASE_STARTED_AT ?? null,
      generatedAt: new Date().toISOString(),
      policy: {
        maximumAggregateMetadataBytes: OPERATIONAL_FEATURE_BUDGETS.maximumAggregateMetadataBytes,
        metadataDecodedMultiplier: 4,
        maximumProjectFeatures: OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject,
        maximumProjectGeometryCoordinates:
          OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates,
        maximumRetainedSourceGeometryCoordinates:
          OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates,
        maximumTotalStoredCoordinates: OPERATIONAL_FEATURE_BUDGETS.maximumTotalStoredCoordinates,
        maximumDecodedOperationalAllocationBytes:
          OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes,
        maximumRenderedVertices: OPERATIONAL_FEATURE_BUDGETS.maximumRenderedVertices,
        maximumPickingEntries: OPERATIONAL_FEATURE_BUDGETS.maximumPickingIndexEntries,
        maximumSnapTargets: OPERATIONAL_FEATURE_BUDGETS.maximumSnapTargets,
        maximumEditHistoryEntries: OPERATIONAL_FEATURE_BUDGETS.maximumEditHistoryEntries,
        maximumMeasuredMilliseconds: 120_000,
      },
      metrics,
      packagedWorker: null,
    };
    console.log(JSON.stringify(evidence));
    if (evidence.runId && evidence.runStartedAt) {
      const directory = resolve(ROOT, '.release-evidence');
      await mkdir(directory, { recursive: true });
      await writeFile(
        resolve(directory, 'operational-mapping-performance.json'),
        `${JSON.stringify(evidence, null, 2)}\n`,
      );
    }
    expect(
      importMilliseconds +
        buildMilliseconds +
        bundleMilliseconds +
        repositoryMilliseconds +
        overlayMilliseconds +
        snappingMilliseconds +
        reportMilliseconds,
    ).toBeLessThan(120_000);
  });
});

function nearBudgetImportGeoJson() {
  const retainedPropertyValue = 'synthetic-performance-allocation-'.padEnd(7_500, 'x');
  return {
    type: 'FeatureCollection',
    features: Array.from({ length: 37 }, (_, index) => ({
      type: 'Feature',
      id: `import-${index}`,
      properties: {
        name: `Imported line ${index}`,
        category: index % 2 === 0 ? 'trail' : 'utility',
        status: 'active',
        ...Object.fromEntries(
          Array.from({ length: 8 }, (_, propertyIndex) => [
            `boundedPayload${propertyIndex}`,
            retainedPropertyValue,
          ]),
        ),
      },
      geometry: {
        type: 'LineString',
        coordinates: Array.from({ length: 2_000 }, (_, coordinateIndex) => [
          -92.9999 + coordinateIndex * 0.000_000_02,
          40.6508 - index * 0.000_000_2 - coordinateIndex * 0.000_000_01,
        ]),
      },
    })),
  };
}

function terrainFixture() {
  const width = 256;
  const height = 256;
  return createTerrainDataset({
    id: 'operational-performance-terrain',
    name: 'Synthetic performance terrain',
    source: {
      filename: 'synthetic-performance.tif',
      format: 'geotiff',
      importedAt: TIME,
      fingerprint: 'fnv1a64:operational-performance',
      selectedBand: 1,
      sampleType: knownMetadata('Float64'),
    },
    width,
    height,
    elevations: Array.from({ length: width * height }, (_, index) => (index % width) * 0.1),
    noData: { mask: new Array<boolean>(width * height).fill(false), sourceValue: -9999 },
    bounds: knownMetadata({ west: 500_000, south: 4_099_745, east: 500_255, north: 4_100_000 }),
    georeferencing: {
      transform: knownMetadata({ values: [1, 0, 500_000, 0, -1, 4_100_000] }),
      cellSize: knownMetadata({ x: 1, y: 1 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615' }),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: ['Synthetic only.'] },
  });
}

function nearBudgetOperationalCollections(): {
  readonly layers: readonly OperationalFeatureLayer[];
  readonly features: readonly OperationalFeature[];
} {
  const features: OperationalFeature[] = [];
  const layers: OperationalFeatureLayer[] = [];
  for (let layerIndex = 0; layerIndex < 3; layerIndex += 1) {
    const featureIds: string[] = [];
    for (let localIndex = 0; localIndex < 2_500; localIndex += 1) {
      const index = layerIndex * 2_500 + localIndex;
      const id = `operational-performance-feature-${index}`;
      featureIds.push(id);
      features.push(
        createOperationalFeature({
          id,
          layerId: `operational-performance-layer-${layerIndex}`,
          geometry: performanceGeometry(layerIndex, localIndex),
          sourceGeometry: null,
          category: index % 2 === 0 ? 'trail' : 'utility',
          name: `Synthetic feature ${index}`,
          status: index % 3 === 0 ? 'active' : 'planned',
          provenance: {
            classification: 'Observed',
            sourceFeatureIndex: null,
            sourcePartIndex: null,
            warnings: [],
            limitations: ['Synthetic performance geometry only.'],
          },
          transform: null,
          createdAt: TIME,
          updatedAt: TIME,
        }),
      );
    }
    layers.push(
      createOperationalFeatureLayer({
        id: `operational-performance-layer-${layerIndex}`,
        name: `Performance layer ${layerIndex}`,
        order: layerIndex,
        visible: true,
        style: { fillOpacity: 0.2, labelMode: 'none' },
        source: { format: 'user', filename: null, fingerprint: null },
        sourceCrs: null,
        projectCrs: PROJECT_CRS,
        transform: null,
        provenance: 'Observed',
        warnings: [],
        limitations: ['Synthetic performance layer only.'],
        featureIds,
        createdAt: TIME,
        updatedAt: TIME,
      }),
    );
  }
  return { layers: Object.freeze(layers), features: Object.freeze(features) };
}

function performanceGeometry(layerIndex: number, index: number): OperationalGeometry {
  const column = index % 50;
  const row = Math.floor(index / 50);
  const x = 500_000 + column * 5;
  const y = 4_100_000 - row * 5;
  if (layerIndex === 0) return { type: 'Point', coordinates: [x, y] };
  if (layerIndex === 1) {
    return {
      type: 'LineString',
      coordinates: Array.from({ length: 20 }, (_, vertex) => [
        x + vertex * 0.15,
        y - vertex * 0.08,
      ]),
    };
  }
  const ring = Array.from({ length: 16 }, (_, vertex) => {
    const angle = (vertex / 16) * Math.PI * 2;
    return [x + Math.cos(angle), y + Math.sin(angle)] as [number, number];
  });
  return { type: 'Polygon', coordinates: [[...ring, ring[0]]] };
}

function reportCapture(project: ReturnType<typeof createLandProject>) {
  const terrain = project.terrainLayers[0];
  return {
    projectId: project.id,
    projectContentRevision: 1,
    projectSessionGeneration: 1,
    activeTerrainLayerId: terrain.id,
    terrainFingerprint: terrain.source.fingerprint,
    viewMode: 'perspective-3d' as const,
    cameraFraming: {
      viewMode: 'perspective-3d' as const,
      orientation: 'perspective' as const,
      position: [1, 2, 3] as const,
      target: [0, 0, 0] as const,
      zoom: 1,
      northUp: false,
    },
    colorRamp: project.settings.colorRamp,
    wireframe: project.settings.wireframe,
    gridVisible: project.settings.gridVisible,
    terrainOpacity: project.settings.terrainOpacity,
    verticalExaggeration: project.settings.verticalExaggeration,
    selectedParcelId: null,
    parcelOverlayVisible: project.settings.parcelOverlayVisible,
    parcelOverlayOpacity: project.settings.parcelOverlayOpacity,
    legend: {
      representedValue: 'Synthetic elevation',
      units: { status: 'available' as const, value: 'metres' },
      displayOnly: true as const,
      noDataAppearance: 'Dark holes',
    },
    capturedAt: TIME,
    width: 1,
    height: 1,
    pngDataUrl: PNG,
    alternativeText: 'Synthetic performance terrain with bounded operational overlays.',
  };
}

function rounded(value: number): number {
  return Number(value.toFixed(1));
}

function gitHead(): string {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0)
    throw new Error('Could not bind operational performance evidence to HEAD.');
  return result.stdout.trim();
}
