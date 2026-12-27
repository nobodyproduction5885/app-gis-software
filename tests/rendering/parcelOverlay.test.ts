import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createParcel } from '../../src/domain/parcel';
import {
  createTerrainDataset,
  knownMetadata,
  summarizeTerrain,
  type AffineTransform,
} from '../../src/domain/terrain';
import {
  createParcelOverlay,
  disposeParcelOverlay,
  mapParcelsToTerrain,
  MAX_PARCEL_OVERLAY_VERTICES,
  PARCEL_DRAPE_OFFSET,
  parcelIdFromIntersection,
  updateParcelOverlayOpacity,
} from '../../src/rendering/parcelOverlay';
import {
  createRenderTransform,
  createTerrainDisplayGrid,
} from '../../src/rendering/terrainDisplay';
import { gridToProject } from '../../src/rendering/affineTransform';

function fixture(transform: AffineTransform = { values: [10, 0, 100, 0, -10, 200] }) {
  return createTerrainDataset({
    id: 'overlay-terrain',
    name: 'Overlay terrain',
    source: {
      filename: 'overlay.tif',
      format: 'geotiff',
      importedAt: '2026-07-28T00:00:00.000Z',
      fingerprint: 'fnv1a64:overlay',
      selectedBand: 1,
      sampleType: knownMetadata('Float64'),
    },
    width: 3,
    height: 3,
    elevations: [1, 2, 3, 2, 3, 4, 3, 4, 5],
    noData: { mask: Array(9).fill(false), sourceValue: -9999 },
    bounds: knownMetadata({ west: 100, south: 180, east: 120, north: 200 }),
    georeferencing: {
      transform: knownMetadata(transform),
      cellSize: knownMetadata({ x: 10, y: 10 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615' }),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

function parcelForTransform(transform: AffineTransform, id = 'parcel-a') {
  const points = [
    gridToProject(transform, 0.25, 0.25),
    gridToProject(transform, 1.5, 0.25),
    gridToProject(transform, 1.5, 1.5),
    gridToProject(transform, 0.25, 0.25),
  ];
  return createParcel({
    id,
    name: id,
    polygon: points.map(({ x, y }) => [x, y] as [number, number]),
    tags: [],
    status: 'active',
    soilObservations: [],
    ecosystemObservations: [],
    createdAt: '2026-07-28T00:00:00.000Z',
    updatedAt: '2026-07-28T00:00:00.000Z',
  });
}

describe('parcel overlay mapping and lifecycle', () => {
  it('inverts non-rotated and skewed affine transforms without bounds guessing', () => {
    for (const transform of [
      { values: [10, 0, 100, 0, -10, 200] } as AffineTransform,
      { values: [10, 3, 100, 4, -8, 200] } as AffineTransform,
    ]) {
      const terrain = fixture(transform);
      const renderTransform = createRenderTransform(terrain, summarizeTerrain(terrain), 1);
      const mapping = mapParcelsToTerrain(
        [parcelForTransform(transform)],
        terrain,
        createTerrainDisplayGrid(terrain),
        renderTransform,
      );

      expect(mapping.parcels).toHaveLength(1);
      expect(mapping.parcels[0].outsideTerrain).toBe(false);
      expect(mapping.parcels[0].positions.length).toBeGreaterThan(18);
      expect(mapping.warnings).toEqual([]);
    }
  });

  it('identifies outside parcels and singular transforms without distorting records', () => {
    const terrain = fixture();
    const renderTransform = createRenderTransform(terrain, summarizeTerrain(terrain), 1);
    const outside = createParcel({
      ...parcelForTransform(
        terrain.georeferencing.transform.status === 'known'
          ? terrain.georeferencing.transform.value
          : { values: [10, 0, 100, 0, -10, 200] },
      ),
      id: 'outside',
      name: 'Outside',
      polygon: [
        [140, 200],
        [150, 200],
        [150, 190],
        [140, 200],
      ],
    });
    const outsideMapping = mapParcelsToTerrain(
      [outside],
      terrain,
      createTerrainDisplayGrid(terrain),
      renderTransform,
    );
    expect(outsideMapping.parcels).toHaveLength(0);
    expect(outsideMapping.warnings.join(' ')).toContain('outside');

    const singular = fixture({ values: [1, 2, 0, 2, 4, 0] });
    const singularMapping = mapParcelsToTerrain(
      [parcelForTransform({ values: [1, 0, 0, 0, 1, 0] })],
      singular,
      createTerrainDisplayGrid(singular),
      createRenderTransform(singular, summarizeTerrain(singular), 1),
    );
    expect(singularMapping.parcels).toHaveLength(0);
    expect(singularMapping.warnings.join(' ')).toContain('singular');
  });

  it('uses batched geometry, distinct selected styling, and click lookup', () => {
    const terrain = fixture();
    const transform = terrain.georeferencing.transform;
    if (transform.status !== 'known') throw new Error('fixture transform missing');
    const parcels = [
      parcelForTransform(transform.value, 'parcel-a'),
      parcelForTransform(transform.value, 'parcel-b'),
    ];
    const overlay = createParcelOverlay(
      parcels,
      'parcel-b',
      terrain,
      createTerrainDisplayGrid(terrain),
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
      0.7,
    );

    expect(overlay.object.children).toHaveLength(2);
    expect(overlay.object.getObjectByName('parcel-lines')).toBeInstanceOf(THREE.LineSegments);
    const selected = overlay.object.getObjectByName('selected-parcel-lines');
    expect(selected).toBeInstanceOf(THREE.LineSegments);
    const intersection = {
      object: selected,
      index: 0,
    } as unknown as THREE.Intersection;
    expect(parcelIdFromIntersection(intersection)).toBe('parcel-b');
    disposeParcelOverlay(overlay.object);
  });

  it('bounds aggregate parcel geometry and disposes replaced resources', () => {
    const terrain = fixture();
    const transform = terrain.georeferencing.transform;
    if (transform.status !== 'known') throw new Error('fixture transform missing');
    const parcel = parcelForTransform(transform.value);
    const mapping = mapParcelsToTerrain(
      Array.from({ length: 20_000 }, (_, index) => ({ ...parcel, id: `parcel-${index}` })),
      terrain,
      createTerrainDisplayGrid(terrain),
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
    );
    expect(mapping.vertexCount).toBeLessThanOrEqual(MAX_PARCEL_OVERLAY_VERTICES);
    expect(mapping.truncated).toBe(true);

    const overlay = createParcelOverlay(
      [parcel],
      null,
      terrain,
      createTerrainDisplayGrid(terrain),
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
      1,
    );
    const lines = overlay.object.children[0] as THREE.LineSegments;
    const geometryDispose = vi.spyOn(lines.geometry, 'dispose');
    const materialDispose = vi.spyOn(lines.material as THREE.Material, 'dispose');
    disposeParcelOverlay(overlay.object);
    expect(geometryDispose).toHaveBeenCalledOnce();
    expect(materialDispose).toHaveBeenCalledOnce();
    expect(Object.keys(lines.geometry.attributes)).toHaveLength(0);
  });

  it('densifies long edges over ridges and valleys at displayed-triangle heights', () => {
    const terrain = reliefFixture();
    const displayGrid = createTerrainDisplayGrid(terrain);
    const renderTransform = createRenderTransform(terrain, summarizeTerrain(terrain), 1);
    const transform = terrain.georeferencing.transform;
    if (transform.status !== 'known') throw new Error('fixture transform missing');
    const parcel = gridParcel(transform.value, 'ridge-crossing');
    const originalPolygon = parcel.polygon.map((coordinate) => [...coordinate]);

    const mapping = mapParcelsToTerrain([parcel], terrain, displayGrid, renderTransform);
    const zValues = Array.from(mapping.parcels[0].positions).filter(
      (_value, index) => index % 3 === 2,
    );
    const expectedRidgeHeight =
      (20 - renderTransform.elevationOffset) * renderTransform.elevationScale + PARCEL_DRAPE_OFFSET;

    expect(mapping.parcels[0].positions.length).toBeGreaterThan(18);
    expect(Math.max(...zValues)).toBeCloseTo(expectedRidgeHeight, 4);
    expect(Math.min(...zValues)).toBeLessThan(Math.max(...zValues));
    expect(parcel.polygon).toEqual(originalPolygon);
  });

  it('splits visible spans around no-data holes instead of fabricating a continuous edge', () => {
    const terrain = reliefFixture([12]);
    const displayGrid = createTerrainDisplayGrid(terrain);
    const transform = terrain.georeferencing.transform;
    if (transform.status !== 'known') throw new Error('fixture transform missing');
    const mapping = mapParcelsToTerrain(
      [gridParcel(transform.value, 'hole-crossing')],
      terrain,
      displayGrid,
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
    );

    expect(mapping.parcels).toHaveLength(1);
    expect(mapping.parcels[0].partiallyUnavailable).toBe(true);
    expect(mapping.parcels[0].positions.length).toBeGreaterThan(0);
    expect(mapping.warnings.join(' ')).toContain('visible spans were split around holes');
  });

  it('prioritizes selected densified geometry and changes opacity without rebuilding geometry', () => {
    const terrain = reliefFixture();
    const displayGrid = createTerrainDisplayGrid(terrain);
    const transform = terrain.georeferencing.transform;
    if (transform.status !== 'known') throw new Error('fixture transform missing');
    const parcels = [
      gridParcel(transform.value, 'normal-a'),
      gridParcel(transform.value, 'normal-b'),
      gridParcel(transform.value, 'selected'),
    ];
    const mapping = mapParcelsToTerrain(
      parcels,
      terrain,
      displayGrid,
      createRenderTransform(terrain, summarizeTerrain(terrain), 1),
      'selected',
      20,
    );
    expect(mapping.parcels[0].id).toBe('selected');
    expect(mapping.truncated).toBe(true);

    const overlay = createParcelOverlay(
      parcels,
      'selected',
      terrain,
      displayGrid,
      createRenderTransform(terrain, summarizeTerrain(terrain), 2),
      1,
    );
    const selectedLines = overlay.object.getObjectByName(
      'selected-parcel-lines',
    ) as THREE.LineSegments;
    const geometry = selectedLines.geometry;
    updateParcelOverlayOpacity(overlay.object, 0.4);
    expect(selectedLines.geometry).toBe(geometry);
    expect((selectedLines.material as THREE.LineBasicMaterial).opacity).toBe(0.4);
    const intersection = {
      object: selectedLines,
      index: 4,
    } as unknown as THREE.Intersection;
    expect(parcelIdFromIntersection(intersection)).toBe('selected');
    disposeParcelOverlay(overlay.object);
  });
});

function reliefFixture(missingIndices: readonly number[] = []) {
  const missing = new Set(missingIndices);
  const elevations = Array.from({ length: 25 }, (_, index) => {
    const column = index % 5;
    return column === 2 ? 20 : column === 1 || column === 3 ? 5 : 0;
  });
  const mask = elevations.map((_value, index) => missing.has(index));
  for (const index of missingIndices) elevations[index] = Number.NaN;
  return createTerrainDataset({
    id: 'relief-terrain',
    name: 'Relief terrain',
    source: {
      filename: 'relief.tif',
      format: 'geotiff',
      importedAt: '2026-07-28T00:00:00.000Z',
      fingerprint: 'fnv1a64:relief',
      selectedBand: 1,
      sampleType: knownMetadata('Float64'),
    },
    width: 5,
    height: 5,
    elevations,
    noData: { mask, sourceValue: -9999 },
    bounds: knownMetadata({ west: 0, south: 0, east: 4, north: 4 }),
    georeferencing: {
      transform: knownMetadata({ values: [1, 0.2, 0, 0.1, -1, 4] }),
      cellSize: knownMetadata({ x: 1, y: 1 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615' }),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

function gridParcel(transform: AffineTransform, id: string) {
  const points = [
    gridToProject(transform, 0, 2),
    gridToProject(transform, 4, 2),
    gridToProject(transform, 4, 3),
    gridToProject(transform, 0, 3),
    gridToProject(transform, 0, 2),
  ];
  return createParcel({
    id,
    name: id,
    polygon: points.map(({ x, y }) => [x, y] as [number, number]),
    tags: [],
    status: 'active',
    soilObservations: [],
    ecosystemObservations: [],
    createdAt: '2026-07-28T00:00:00.000Z',
    updatedAt: '2026-07-28T00:00:00.000Z',
  });
}
