import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createOperationalFeature,
  createOperationalFeatureLayer,
  type OperationalGeometry,
} from '../../src/domain/operationalFeature';
import {
  createTerrainDataset,
  knownMetadata,
  summarizeTerrain,
  type AffineTransform,
} from '../../src/domain/terrain';
import { gridToProject } from '../../src/rendering/affineTransform';
import {
  createOperationalOverlay,
  disposeOperationalOverlay,
  operationalFeatureIdFromIntersection,
} from '../../src/rendering/operationalOverlay';
import {
  createRenderTransform,
  createTerrainDisplayGrid,
} from '../../src/rendering/terrainDisplay';

const TIME = '2026-08-28T00:00:00.000Z';

describe('operational terrain overlay', () => {
  it('drapes mixed geometry, creates bounded fills, and maps deterministic picking IDs', () => {
    const terrain = terrainFixture();
    const affine = knownAffine(terrain);
    const point = feature('point', {
      type: 'Point',
      coordinates: tuple(gridToProject(affine, 0.5, 0.5)),
    });
    const line = feature('line', {
      type: 'LineString',
      coordinates: [tuple(gridToProject(affine, 0, 2)), tuple(gridToProject(affine, 4, 2))],
    });
    const polygon = feature('polygon', {
      type: 'Polygon',
      coordinates: [
        [
          tuple(gridToProject(affine, 0.5, 0.5)),
          tuple(gridToProject(affine, 2.5, 0.5)),
          tuple(gridToProject(affine, 2.5, 1.5)),
          tuple(gridToProject(affine, 0.5, 1.5)),
          tuple(gridToProject(affine, 0.5, 0.5)),
        ],
      ],
    });
    const layer = layerFor([point.id, line.id, polygon.id]);
    const geometryBefore = JSON.stringify([point.geometry, line.geometry, polygon.geometry]);
    const overlay = createOperationalOverlay(
      [layer],
      [point, line, polygon],
      line.id,
      terrain,
      createTerrainDisplayGrid(terrain),
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
    );

    expect(overlay.renderedFeatureIds).toEqual(
      expect.arrayContaining([point.id, line.id, polygon.id]),
    );
    expect(overlay.markerCount).toBe(1);
    expect(overlay.segmentCount).toBeGreaterThan(4);
    expect(overlay.vertexCount).toBeGreaterThan(overlay.segmentCount * 2);
    expect(overlay.object.getObjectByName('operational-points')).toBeInstanceOf(THREE.Points);
    expect(overlay.object.getObjectByName('selected-operational-lines')).toBeInstanceOf(
      THREE.LineSegments,
    );
    const fills = overlay.object.getObjectByName('operational-fills');
    expect(fills).toBeInstanceOf(THREE.Mesh);

    const lineObject = overlay.object.getObjectByName(
      'selected-operational-lines',
    ) as THREE.LineSegments;
    expect(
      operationalFeatureIdFromIntersection({
        object: lineObject,
        index: 0,
      } as unknown as THREE.Intersection),
    ).toBe(line.id);
    expect(JSON.stringify([point.geometry, line.geometry, polygon.geometry])).toBe(geometryBefore);
    disposeOperationalOverlay(overlay.object);
  });

  it('splits no-data spans, omits outside placement, and prioritizes selected geometry at limits', () => {
    const terrain = terrainFixture([12]);
    const affine = knownAffine(terrain);
    const selected = feature('selected', {
      type: 'LineString',
      coordinates: [tuple(gridToProject(affine, 0, 2)), tuple(gridToProject(affine, 4, 2))],
    });
    const outside = feature('outside', {
      type: 'Point',
      coordinates: tuple(gridToProject(affine, 20, 20)),
    });
    const layer = layerFor([outside.id, selected.id]);
    const overlay = createOperationalOverlay(
      [layer],
      [outside, selected],
      selected.id,
      terrain,
      createTerrainDisplayGrid(terrain),
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
      { vertexBudget: 10, segmentBudget: 5, pickingEntryBudget: 5 },
    );

    expect(overlay.renderedFeatureIds[0]).toBe(selected.id);
    expect(overlay.vertexCount).toBeLessThanOrEqual(10);
    expect(overlay.segmentCount).toBeLessThanOrEqual(5);
    expect(overlay.warnings.join(' ')).toMatch(/no-data|outside/iu);
    disposeOperationalOverlay(overlay.object);

    const boundedTerrain = terrainFixture();
    const boundedAffine = knownAffine(boundedTerrain);
    const ordinary = feature('ordinary', {
      type: 'LineString',
      coordinates: [
        tuple(gridToProject(boundedAffine, 0, 1)),
        tuple(gridToProject(boundedAffine, 4, 1)),
      ],
    });
    const boundedSelected = feature('bounded-selected', {
      type: 'LineString',
      coordinates: [
        tuple(gridToProject(boundedAffine, 0, 3)),
        tuple(gridToProject(boundedAffine, 4, 3)),
      ],
    });
    const boundedLayer = layerFor([ordinary.id, boundedSelected.id]);
    const bounded = createOperationalOverlay(
      [boundedLayer],
      [ordinary, boundedSelected],
      boundedSelected.id,
      boundedTerrain,
      createTerrainDisplayGrid(boundedTerrain),
      createRenderTransform(boundedTerrain, summarizeTerrain(boundedTerrain), 1),
      { vertexBudget: 2, segmentBudget: 1, pickingEntryBudget: 1 },
    );
    expect(bounded.renderedFeatureIds).toEqual([boundedSelected.id]);
    expect(bounded.truncated).toBe(true);
    expect(bounded.warnings.join(' ')).toContain('selected geometry was prioritized');
    disposeOperationalOverlay(bounded.object);
  });

  it('disposes geometry, material, texture indexes, and children', () => {
    const terrain = terrainFixture();
    const affine = knownAffine(terrain);
    const point = feature('dispose', {
      type: 'Point',
      coordinates: tuple(gridToProject(affine, 1, 1)),
    });
    const layer = createOperationalFeatureLayer({
      ...layerFor([point.id]),
      style: { ...layerFor([point.id]).style, labelMode: 'none' },
    });
    const overlay = createOperationalOverlay(
      [layer],
      [point],
      null,
      terrain,
      createTerrainDisplayGrid(terrain),
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
    );
    const points = overlay.object.getObjectByName('operational-points') as THREE.Points;
    const geometryDispose = vi.spyOn(points.geometry, 'dispose');
    const materialDispose = vi.spyOn(points.material as THREE.Material, 'dispose');
    disposeOperationalOverlay(overlay.object);
    expect(geometryDispose).toHaveBeenCalledOnce();
    expect(materialDispose).toHaveBeenCalledOnce();
    expect(Object.keys(points.geometry.attributes)).toHaveLength(0);
    expect(points.userData.pointFeatureIds).toEqual([]);
    expect(overlay.object.children).toHaveLength(0);
  });
});

function terrainFixture(missingIndices: readonly number[] = []) {
  const missing = new Set(missingIndices);
  const elevations = Array.from({ length: 25 }, (_, index) => {
    const column = index % 5;
    return column === 2 ? 20 : column === 1 || column === 3 ? 5 : 0;
  });
  const mask = elevations.map((_value, index) => missing.has(index));
  for (const index of missingIndices) elevations[index] = Number.NaN;
  return createTerrainDataset({
    id: 'operational-overlay-terrain',
    name: 'Operational overlay terrain',
    source: {
      filename: 'synthetic-overlay.tif',
      format: 'geotiff',
      importedAt: TIME,
      fingerprint: 'fnv1a64:operational-overlay',
      selectedBand: 1,
      sampleType: knownMetadata('Float64'),
    },
    width: 5,
    height: 5,
    elevations,
    noData: { mask, sourceValue: -9999 },
    bounds: knownMetadata({ west: 0, south: 0, east: 4, north: 4 }),
    georeferencing: {
      transform: knownMetadata({ values: [1, 0.2, 500_000, 0.1, -1, 4_100_000] }),
      cellSize: knownMetadata({ x: 1, y: 1 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615' }),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

function feature(id: string, geometry: OperationalGeometry) {
  return createOperationalFeature({
    id: `operational-feature-${id}`,
    layerId: 'operational-layer-overlay',
    geometry,
    sourceGeometry: null,
    category: 'custom',
    name: id,
    status: 'active',
    provenance: {
      classification: 'Observed',
      sourceFeatureIndex: null,
      sourcePartIndex: null,
      warnings: [],
      limitations: ['Synthetic test geometry.'],
    },
    transform: null,
    createdAt: TIME,
    updatedAt: TIME,
  });
}

function layerFor(featureIds: readonly string[]) {
  return createOperationalFeatureLayer({
    id: 'operational-layer-overlay',
    name: 'Overlay',
    order: 0,
    visible: true,
    style: { fillOpacity: 0.3, labelMode: 'none' },
    source: { format: 'user', filename: null, fingerprint: null },
    sourceCrs: null,
    projectCrs: {
      identifier: 'EPSG:32615',
      kind: 'projected',
      axisOrder: 'easting-northing',
    },
    transform: null,
    provenance: 'Observed',
    warnings: [],
    limitations: ['Synthetic test overlay.'],
    featureIds,
    createdAt: TIME,
    updatedAt: TIME,
  });
}

function knownAffine(terrain: ReturnType<typeof terrainFixture>): AffineTransform {
  if (terrain.georeferencing.transform.status !== 'known') throw new Error('Missing affine');
  return terrain.georeferencing.transform.value;
}

function tuple(value: { readonly x: number; readonly y: number }): [number, number] {
  return [value.x, value.y];
}
