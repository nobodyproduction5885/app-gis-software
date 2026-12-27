import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import geographicFixture from '../fixtures/geotiff/geographic.json';
import missingMetadataFixture from '../fixtures/geotiff/missing-metadata.json';
import projectedFixture from '../fixtures/geotiff/projected.json';
import {
  MAX_TERRAIN_CELLS,
  parseGeoJsonTerrain,
  parseGeoTiffImage,
  parseGeoTiffTerrain,
  parseTerrainJson,
} from '../../src/domain/import';
import { TERRAIN_SURFACE_DIMENSIONS_ERROR } from '../../src/domain/terrain';

interface GeoTiffFixture {
  readonly width: number;
  readonly height: number;
  readonly values: number[];
  readonly noData: string | null;
  readonly bounds: number[];
  readonly origin: number[];
  readonly resolution: number[];
  readonly geoKeys: Record<string, unknown>;
  readonly fileDirectory: Record<string, unknown>;
}

function fakeGeoTiffImage(fixture: GeoTiffFixture): Parameters<typeof parseGeoTiffImage>[0] {
  return {
    getWidth: () => fixture.width,
    getHeight: () => fixture.height,
    readRasters: async () => Float32Array.from(fixture.values),
    getGDALNoData: () => fixture.noData,
    getBoundingBox: () => fixture.bounds,
    getOrigin: () => fixture.origin,
    getResolution: () => fixture.resolution,
    getGeoKeys: () => fixture.geoKeys,
    getFileDirectory: () => fixture.fileDirectory,
  };
}

const importOptions = {
  importedAt: '2026-07-26T00:00:00.000Z',
  fingerprint: 'fnv1a64:fixture',
};

describe('custom terrain JSON import', () => {
  it('imports the explicit schema and returns a deterministic summary', () => {
    const result = parseTerrainJson(
      JSON.stringify({
        schemaVersion: 1,
        type: 'terrain-grid',
        name: 'Test DEM',
        width: 2,
        height: 2,
        elevations: [0, 2, null, 6],
        bounds: { west: 100, south: 200, east: 120, north: 220 },
        transform: [10, 0, 100, 0, -10, 220],
        crs: 'EPSG:32615',
        horizontalUnits: 'metres',
        elevationUnits: 'metres',
      }),
      { ...importOptions, filename: 'test.json' },
    );

    expect(result.dataset.name).toBe('Test DEM');
    expect(result.dataset.provenance.classification).toBe('Imported');
    expect(result.dataset.elevations[0]).toBe(0);
    expect(result.summary).toMatchObject({
      dimensions: '2 × 2',
      validCellCount: 3,
      missingCellCount: 1,
      minimum: 0,
      maximum: 6,
      mean: 8 / 3,
      sourceFormat: 'custom-json',
    });
    expect(result.summary.crs).toEqual({
      status: 'known',
      value: { identifier: 'EPSG:32615' },
    });
  });

  it('infers unambiguous nested dimensions and warns about the legacy schema', () => {
    const result = parseTerrainJson(
      JSON.stringify({
        elevations: [
          [1, 2, 3],
          [4, null, 6],
        ],
      }),
      importOptions,
    );

    expect(result.dataset.width).toBe(3);
    expect(result.dataset.height).toBe(2);
    expect(result.dataset.noData.mask[4]).toBe(true);
    expect(result.summary.warnings.join(' ')).toContain('Legacy custom JSON');
  });

  it('rejects malformed dimensions', () => {
    expect(() =>
      parseTerrainJson(
        JSON.stringify({
          width: 3,
          height: 3,
          elevations: [1, 2, 3, 4],
        }),
        importOptions,
      ),
    ).toThrow('expected 9');
  });

  it('rejects safety-limited dimensions before allocating a dataset', () => {
    expect(() =>
      parseTerrainJson(
        JSON.stringify({
          width: MAX_TERRAIN_CELLS / 2 + 1,
          height: 2,
          elevations: [],
        }),
        importOptions,
      ),
    ).toThrow('import limit');
  });

  it('treats zero as valid without explicit zero no-data metadata', () => {
    const result = parseTerrainJson(
      JSON.stringify({
        width: 2,
        height: 2,
        elevations: [0, 5, 10, 15],
      }),
      importOptions,
    );

    expect(result.dataset.noData.mask).toEqual([false, false, false, false]);
    expect(result.summary.minimum).toBe(0);
  });

  it('treats zero as missing when the source explicitly declares it no-data', () => {
    const result = parseTerrainJson(
      JSON.stringify({
        width: 2,
        height: 2,
        elevations: [0, 5, 0, 10],
        noDataValue: 0,
      }),
      importOptions,
    );

    expect(result.dataset.noData.mask).toEqual([true, false, true, false]);
    expect(result.summary).toMatchObject({ validCellCount: 2, missingCellCount: 2, minimum: 5 });
  });

  it('rejects reversed bounds and out-of-range elevations', () => {
    expect(() =>
      parseTerrainJson(
        JSON.stringify({
          width: 2,
          height: 2,
          elevations: [1, 1, 1, 1],
          bounds: { west: 10, south: 0, east: 5, north: 1 },
        }),
        importOptions,
      ),
    ).toThrow('west < east');

    expect(() =>
      parseTerrainJson(
        JSON.stringify({
          width: 2,
          height: 2,
          elevations: [10_000_001, 0, 0, 0],
        }),
        importOptions,
      ),
    ).toThrow('numeric range');
  });

  it.each([
    ['one point', 1, 1, [1]],
    ['one row', 4, 1, [1, 2, 3, 4]],
    ['one column', 1, 4, [1, 2, 3, 4]],
  ])('rejects %s custom JSON as a non-surface', (_label, width, height, elevations) => {
    expect(() =>
      parseTerrainJson(JSON.stringify({ width, height, elevations }), importOptions),
    ).toThrow(TERRAIN_SURFACE_DIMENSIONS_ERROR);
  });

  it.each([
    ['one nested row', [[1, 2, 3]]],
    ['one nested column', [[1], [2], [3]]],
  ])('rejects %s as a non-surface', (_label, elevations) => {
    expect(() => parseTerrainJson(JSON.stringify({ elevations }), importOptions)).toThrow(
      TERRAIN_SURFACE_DIMENSIONS_ERROR,
    );
  });
});

describe('GeoJSON terrain boundary', () => {
  const marker = {
    type: 'regular-elevation-grid',
    horizontalUnits: 'metres',
    elevationUnits: 'metres',
    crs: 'EPSG:32615',
  };

  it('imports a complete explicitly marked regular Point grid', () => {
    const result = parseGeoJsonTerrain(
      JSON.stringify({
        type: 'FeatureCollection',
        terrainGrid: marker,
        features: [point(0, 0, 0), point(10, 0, 2), point(0, 10, 4), point(10, 10, 6)],
      }),
      importOptions,
    );

    expect(result.dataset.elevations).toEqual([0, 2, 4, 6]);
    expect(result.dataset.georeferencing.cellSize).toEqual({
      status: 'known',
      value: { x: 10, y: 10 },
    });
  });

  it('accepts an intentionally sparse grid and preserves its gap', () => {
    const result = parseGeoJsonTerrain(
      JSON.stringify({
        type: 'FeatureCollection',
        terrainGrid: { ...marker, allowSparse: true },
        features: [point(0, 0, 1), point(10, 0, 2), point(0, 10, 3)],
      }),
      importOptions,
    );

    expect(result.dataset.noData.mask).toEqual([false, false, false, true]);
    expect(result.summary.warnings.join(' ')).toContain('intentionally sparse');
  });

  it('detects duplicate and conflicting Point values', () => {
    const duplicate = {
      type: 'FeatureCollection',
      terrainGrid: marker,
      features: [point(0, 0, 1), point(0, 0, 1)],
    };
    expect(() => parseGeoJsonTerrain(JSON.stringify(duplicate), importOptions)).toThrow(
      'duplicate point',
    );

    const conflicting = {
      ...duplicate,
      features: [point(0, 0, 1), point(0, 0, 2)],
    };
    expect(() => parseGeoJsonTerrain(JSON.stringify(conflicting), importOptions)).toThrow(
      'conflicting elevations',
    );
  });

  it('rejects ordinary polygons as vector data, even when a marker is present', () => {
    const polygon = {
      type: 'FeatureCollection',
      terrainGrid: marker,
      features: [
        {
          type: 'Feature',
          properties: { elevation: 10 },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 0],
              ],
            ],
          },
        },
      ],
    };
    expect(() => parseGeoJsonTerrain(JSON.stringify(polygon), importOptions)).toThrow(
      'vector data',
    );
  });

  it('rejects unmarked and irregular Point collections', () => {
    expect(() =>
      parseGeoJsonTerrain(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [point(0, 0, 1)],
        }),
        importOptions,
      ),
    ).toThrow('vector GeoJSON');

    expect(() =>
      parseGeoJsonTerrain(
        JSON.stringify({
          type: 'FeatureCollection',
          terrainGrid: marker,
          features: [
            point(0, 0, 1),
            point(1, 0, 2),
            point(3, 0, 3),
            point(0, 1, 4),
            point(1, 1, 5),
            point(3, 1, 6),
          ],
        }),
        importOptions,
      ),
    ).toThrow('regular x-axis');
  });

  it.each([
    ['one row', [point(0, 0, 1), point(1, 0, 2)]],
    ['one column', [point(0, 0, 1), point(0, 1, 2)]],
  ])('rejects a marked GeoJSON %s as a non-surface', (_label, features) => {
    expect(() =>
      parseGeoJsonTerrain(
        JSON.stringify({
          type: 'FeatureCollection',
          terrainGrid: marker,
          features,
        }),
        importOptions,
      ),
    ).toThrow(TERRAIN_SURFACE_DIMENSIONS_ERROR);
  });
});

describe('GeoTIFF metadata import', () => {
  it('imports a real projected GeoTIFF with CRS, metre units, bounds, spacing, zero, and no-data', async () => {
    const result = await parseGeoTiffTerrain(realFixture('projected-real.tif'), {
      ...importOptions,
      filename: 'projected-real.tif',
    });

    expect(result.dataset).toMatchObject({
      width: 3,
      height: 2,
      elevations: [0, 10, 20, 30, Number.NaN, 50],
      noData: {
        mask: [false, false, false, false, true, false],
        sourceValue: 255,
      },
      bounds: {
        status: 'known',
        value: { west: 500_000, south: 4_499_940, east: 500_090, north: 4_500_000 },
      },
      georeferencing: {
        cellSize: { status: 'known', value: { x: 30, y: 30 } },
        transform: {
          status: 'known',
          value: { values: [30, 0, 500_000, 0, -30, 4_500_000] },
        },
      },
      crs: { status: 'known', value: { identifier: 'EPSG:32615' } },
      horizontalUnits: {
        status: 'known',
        value: { code: 'metre', label: 'metres' },
      },
      elevationUnits: {
        status: 'known',
        value: { code: 'metre', label: 'metres' },
      },
      source: {
        selectedBand: 1,
        sampleType: { status: 'known', value: '8-bit unsigned integer' },
      },
    });
    expect(result.summary).toMatchObject({
      dimensions: '3 × 2',
      validCellCount: 5,
      missingCellCount: 1,
      minimum: 0,
      maximum: 50,
    });
  });

  it('imports a real geographic GeoTIFF and retains degree-spacing limitations', async () => {
    const result = await parseGeoTiffTerrain(realFixture('geographic-real.tif'), {
      ...importOptions,
      filename: 'geographic-real.tif',
    });

    expect(result.dataset).toMatchObject({
      width: 2,
      height: 2,
      elevations: [0, 1, 2, 3],
      noData: { mask: [false, false, false, false], sourceValue: null },
      bounds: {
        status: 'known',
        value: { west: -93, south: 44.8, east: -92.8, north: 45 },
      },
      georeferencing: {
        cellSize: { status: 'known', value: { x: 0.1, y: 0.1 } },
      },
      crs: { status: 'known', value: { identifier: 'EPSG:4326' } },
      horizontalUnits: {
        status: 'known',
        value: { code: 'degree', label: 'degrees' },
      },
      source: {
        selectedBand: 1,
        sampleType: { status: 'known', value: '8-bit unsigned integer' },
      },
    });
    expect(result.summary.warnings.join(' ')).toContain('geographic CRS');
  });

  it('preserves projected CRS, linear units, selected band, sample type, and no-data', async () => {
    const result = await parseGeoTiffImage(fakeGeoTiffImage(projectedFixture), {
      ...importOptions,
      filename: 'projected.tif',
    });

    expect(result.dataset.source.selectedBand).toBe(1);
    expect(result.dataset.source.sampleType).toEqual({
      status: 'known',
      value: '16-bit signed integer',
    });
    expect(result.dataset.crs).toMatchObject({
      status: 'known',
      value: { identifier: 'EPSG:32615' },
    });
    expect(result.dataset.horizontalUnits).toEqual({
      status: 'known',
      value: { code: 'metre', label: 'metres' },
    });
    expect(result.dataset.noData.sourceValue).toBe(-9999);
    expect(result.summary.missingCellCount).toBe(1);
  });

  it('preserves a geographic CRS and warns that degree spacing cannot support slope', async () => {
    const result = await parseGeoTiffImage(fakeGeoTiffImage(geographicFixture), {
      ...importOptions,
      filename: 'geographic.tif',
    });

    expect(result.dataset.crs).toMatchObject({
      status: 'known',
      value: { identifier: 'EPSG:4326' },
    });
    expect(result.dataset.horizontalUnits).toMatchObject({
      status: 'known',
      value: { code: 'degree' },
    });
    expect(result.summary.warnings.join(' ')).toContain('geographic CRS');
  });

  it('keeps missing metadata explicitly unknown and preserves valid zeros', async () => {
    const result = await parseGeoTiffImage(fakeGeoTiffImage(missingMetadataFixture), {
      ...importOptions,
      filename: 'missing-metadata.tif',
    });

    expect(result.dataset.bounds.status).toBe('unknown');
    expect(result.dataset.crs.status).toBe('unknown');
    expect(result.dataset.horizontalUnits.status).toBe('unknown');
    expect(result.dataset.elevations[0]).toBe(0);
    expect(result.dataset.noData.mask[0]).toBe(false);
  });

  it('rejects unsupported sample formats', async () => {
    const fixture = {
      ...missingMetadataFixture,
      fileDirectory: { BitsPerSample: [32], SampleFormat: [5] },
    };

    await expect(
      parseGeoTiffImage(fakeGeoTiffImage(fixture), {
        ...importOptions,
        filename: 'unsupported.tif',
      }),
    ).rejects.toThrow('sample format 5');
  });

  it.each([
    ['one row', 4, 1],
    ['one column', 1, 4],
  ])('rejects a GeoTIFF adapter %s as a non-surface', async (_label, width, height) => {
    const fixture = {
      ...missingMetadataFixture,
      width,
      height,
      values: Array.from({ length: width * height }, (_, index) => index),
    };

    await expect(
      parseGeoTiffImage(fakeGeoTiffImage(fixture), {
        ...importOptions,
        filename: 'profile.tif',
      }),
    ).rejects.toThrow(TERRAIN_SURFACE_DIMENSIONS_ERROR);
  });
});

function point(x: number, y: number, elevation: number) {
  return {
    type: 'Feature',
    properties: { elevation },
    geometry: { type: 'Point', coordinates: [x, y] },
  };
}

function realFixture(filename: string): ArrayBuffer {
  const path = resolve(process.cwd(), 'tests', 'fixtures', 'geotiff', filename);
  const bytes = readFileSync(path);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
