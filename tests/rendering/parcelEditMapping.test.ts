import { describe, expect, it } from 'vitest';
import { fingerprintText } from '../../src/domain/provenance';
import { spatialReferenceFromTerrain } from '../../src/domain/spatialReference';
import {
  createTerrainDataset,
  knownMetadata,
  unknownMetadata,
  type AffineTransform,
  type TerrainDataset,
} from '../../src/domain/terrain';
import {
  createParcelGraphicalEditMapping,
  mapParcelGridCoordinateToProject,
  mapParcelProjectCoordinateToGrid,
  parcelEditMappingsCompatible,
} from '../../src/rendering/parcelEditMapping';

describe('graphical parcel affine mapping', () => {
  it.each([
    ['standard', { values: [2, 0, 100, 0, 2, 200] }],
    ['negative-y', { values: [2, 0, 100, 0, -2, 200] }],
    ['rotated', { values: [0, -2, 100, 2, 0, 200] }],
    ['skewed', { values: [2, 0.4, 100, -0.25, -2, 200] }],
  ] as const)('round-trips %s full affine transforms', (_name, transform) => {
    const terrain = terrainFixture({ transform });
    const mapping = createParcelGraphicalEditMapping(terrain, spatialReferenceFromTerrain(terrain));
    expect(mapping.status).toBe('available');
    if (mapping.status !== 'available') return;

    const project = mapParcelGridCoordinateToProject(mapping, { column: 3.25, row: 4.5 });
    const result = mapParcelProjectCoordinateToGrid(mapping, project);
    expect(result.coordinate.column).toBeCloseTo(3.25, 10);
    expect(result.coordinate.row).toBeCloseTo(4.5, 10);
    expect(result.insideTerrain).toBe(true);
  });

  it('reports out-of-extent coordinates without clamping them', () => {
    const terrain = terrainFixture();
    const mapping = createParcelGraphicalEditMapping(terrain, spatialReferenceFromTerrain(terrain));
    if (mapping.status !== 'available') throw new Error(mapping.reason);
    const coordinate = mapParcelGridCoordinateToProject(mapping, { column: -2, row: 5 });
    const result = mapParcelProjectCoordinateToGrid(mapping, coordinate);
    expect(result.insideTerrain).toBe(false);
    expect(result.coordinate.column).toBeCloseTo(-2, 10);
  });

  it('keeps compatible Imported and Derived terrain switching in one mapping session', () => {
    const source = terrainFixture({
      id: 'source',
      fingerprint: 'source',
      classification: 'Imported',
    });
    const derived = terrainFixture({
      id: 'derived',
      fingerprint: 'derived',
      classification: 'Derived',
    });
    const reference = spatialReferenceFromTerrain(source);
    const sourceMapping = createParcelGraphicalEditMapping(source, reference);
    const derivedMapping = createParcelGraphicalEditMapping(derived, reference);
    expect(sourceMapping.status).toBe('available');
    expect(derivedMapping.status).toBe('available');
    expect(parcelEditMappingsCompatible(sourceMapping, derivedMapping)).toBe(true);
    if (sourceMapping.status === 'available' && derivedMapping.status === 'available') {
      expect(sourceMapping.activeTerrainLayerId).not.toBe(derivedMapping.activeTerrainLayerId);
      expect(sourceMapping.compatibilityFingerprint).toBe(derivedMapping.compatibilityFingerprint);
    }
  });

  it('reads only immutable spatial metadata and preserves large terrain-array identity', () => {
    const terrain = terrainFixture();
    const elevations = terrain.elevations;
    const mask = terrain.noData.mask;
    const mapping = createParcelGraphicalEditMapping(terrain, spatialReferenceFromTerrain(terrain));
    expect(mapping.status).toBe('available');
    expect(terrain.elevations).toBe(elevations);
    expect(terrain.noData.mask).toBe(mask);
    expect(mapping).not.toHaveProperty('elevations');
    expect(mapping).not.toHaveProperty('noData');
  });

  it('rejects singular, absent, unknown, geographic, incompatible, and non-source mappings', () => {
    const source = terrainFixture();
    const reference = spatialReferenceFromTerrain(source);

    const singular = terrainFixture({ transform: { values: [1, 2, 0, 2, 4, 0] } });
    expect(createParcelGraphicalEditMapping(singular, reference)).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        reason: expect.stringContaining('singular'),
      }),
    );

    const missing = terrainFixture({ transformStatus: 'unknown' });
    expect(createParcelGraphicalEditMapping(missing, reference)).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        reason: expect.stringContaining('unknown'),
      }),
    );

    const unknownCrs = terrainFixture({ crs: null });
    expect(
      createParcelGraphicalEditMapping(unknownCrs, spatialReferenceFromTerrain(unknownCrs)),
    ).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        reason: expect.stringContaining('project spatial reference is unknown'),
      }),
    );

    const geographic = terrainFixture({ crs: 'EPSG:4326', unit: 'degree' });
    expect(
      createParcelGraphicalEditMapping(geographic, spatialReferenceFromTerrain(geographic)),
    ).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        reason: expect.stringContaining('geographic degree grids'),
      }),
    );

    const incompatible = terrainFixture({ crs: 'EPSG:26915' });
    expect(createParcelGraphicalEditMapping(incompatible, reference)).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        reason: expect.stringContaining('incompatible'),
      }),
    );

    const observed = terrainFixture({ classification: 'Observed' });
    expect(
      createParcelGraphicalEditMapping(observed, spatialReferenceFromTerrain(observed)),
    ).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        reason: expect.stringContaining('Imported or compatible Derived'),
      }),
    );
  });
});

interface TerrainFixtureOptions {
  readonly id?: string;
  readonly fingerprint?: string;
  readonly transform?: AffineTransform;
  readonly transformStatus?: 'known' | 'unknown';
  readonly crs?: string | null;
  readonly unit?: 'metre' | 'foot' | 'degree';
  readonly classification?: 'Imported' | 'Derived' | 'Observed';
}

function terrainFixture(options: TerrainFixtureOptions = {}): TerrainDataset {
  const transform = options.transform ?? { values: [2, 0, 100, 0, -2, 200] };
  const classification = options.classification ?? 'Imported';
  const fingerprint = fingerprintText(options.fingerprint ?? 'mapping-fixture');
  const crs = options.crs === undefined ? 'EPSG:32615' : options.crs;
  const unit = options.unit ?? 'metre';
  return createTerrainDataset({
    id: options.id ?? 'terrain-mapping',
    name: 'Mapping terrain',
    source: {
      filename: classification === 'Derived' ? 'derived' : 'mapping.tif',
      format: classification === 'Derived' ? 'derived' : 'geotiff',
      importedAt: '2026-08-12T00:00:00.000Z',
      fingerprint,
      selectedBand: classification === 'Derived' ? null : 1,
      sampleType: knownMetadata('Float64'),
    },
    width: 10,
    height: 10,
    elevations: Array.from({ length: 100 }, (_, index) => index),
    noData: { mask: Array.from({ length: 100 }, () => false), sourceValue: null },
    bounds: knownMetadata({ west: 100, south: 182, east: 118, north: 200 }),
    georeferencing: {
      transform:
        options.transformStatus === 'unknown'
          ? unknownMetadata('Fixture transform omitted.')
          : knownMetadata(transform),
      cellSize: knownMetadata({ x: 2, y: 2 }),
    },
    horizontalUnits: knownMetadata({
      code: unit,
      label: unit === 'foot' ? 'feet' : unit === 'degree' ? 'degrees' : 'metres',
    }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs:
      crs === null ? unknownMetadata('Fixture CRS omitted.') : knownMetadata({ identifier: crs }),
    warnings: [],
    provenance:
      classification === 'Derived'
        ? {
            classification: 'Derived',
            sourceLayerIds: ['source'],
            method: { name: 'fixture', version: '1', parameters: {} },
            units: 'metre',
            generatedAt: '2026-08-12T00:00:00.000Z',
            warnings: [],
            limitations: [],
          }
        : { classification, warnings: [], limitations: [] },
  });
}
