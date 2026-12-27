import { describe, expect, it } from 'vitest';
import { calculateParcelArea, createParcel, MAX_PARCEL_VERTICES } from '../../src/domain/parcel';
import { spatialReferenceFromTerrain } from '../../src/domain/spatialReference';
import { createTerrainDataset, knownMetadata, unknownMetadata } from '../../src/domain/terrain';
import { createProjectFixture, FIXED_TIME } from '../helpers/projectFixture';

describe('parcel geometry and area', () => {
  it('validates a closed finite ring and calculates projected metre acres', () => {
    const project = createProjectFixture();
    const result = calculateParcelArea(project.parcels[0], project.spatialReference);
    expect(result).toMatchObject({
      status: 'available',
      squareUnits: 10_000,
      squareUnitLabel: 'square metres',
      method: 'planar-shoelace',
    });
    if (result.status === 'available') {
      expect(result.acres).toBeCloseTo(2.47105, 5);
    }
  });

  it.each([
    [
      'not closed',
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    ],
    [
      'too few distinct',
      [
        [0, 0],
        [1, 0],
        [0, 0],
        [0, 0],
      ],
    ],
    [
      'non-finite',
      [
        [0, 0],
        [Number.NaN, 0],
        [1, 1],
        [0, 0],
      ],
    ],
  ])('rejects %s polygon rings', (_label, polygon) => {
    expect(() =>
      createParcel({
        id: 'bad',
        name: 'Bad',
        polygon: polygon as [number, number][],
        status: 'active',
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      }),
    ).toThrow();
  });

  it('reports geographic and unknown-unit area as unavailable', () => {
    const parcel = createProjectFixture().parcels[0];
    const base = createProjectFixture().terrainLayers[0];
    const geographic = createTerrainDataset({
      ...base,
      id: 'geographic',
      horizontalUnits: knownMetadata({ code: 'degree', label: 'degrees' }),
      crs: knownMetadata({ identifier: 'EPSG:4326' }),
    });
    const unknown = createTerrainDataset({
      ...base,
      id: 'unknown',
      horizontalUnits: unknownMetadata('missing'),
      crs: unknownMetadata('missing'),
    });
    expect(calculateParcelArea(parcel, spatialReferenceFromTerrain(geographic))).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('geographic'),
    });
    expect(calculateParcelArea(parcel, spatialReferenceFromTerrain(unknown))).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('CRS is unknown'),
    });
  });

  it('rejects proper crossings, collinear overlap, and non-adjacent endpoint touches', () => {
    const invalidRings = [
      [
        [0, 0],
        [4, 0],
        [3, 5],
        [5, 3],
        [0, 0],
      ],
      [
        [0, 0],
        [4, 0],
        [2, 0],
        [2, 3],
        [0, 0],
      ],
      [
        [0, 0],
        [4, 0],
        [2, 2],
        [4, 4],
        [2, 2],
        [0, 4],
        [0, 0],
      ],
    ];
    for (const polygon of invalidRings) {
      expect(() =>
        createParcel({
          id: 'invalid-simple-ring',
          name: 'Invalid',
          polygon: polygon as [number, number][],
          status: 'active',
          createdAt: FIXED_TIME,
          updatedAt: FIXED_TIME,
        }),
      ).toThrow('must be simple');
    }
  });

  it('accepts adjacent closure endpoints and a valid concave polygon', () => {
    const parcel = createParcel({
      id: 'concave',
      name: 'Concave',
      polygon: [
        [0, 0],
        [4, 0],
        [4, 4],
        [2, 2],
        [0, 4],
        [0, 0],
      ],
      status: 'active',
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
    });
    expect(parcel.polygon).toHaveLength(6);
  });

  it('bounds quadratic intersection validation with a documented vertex limit', () => {
    const ring: [number, number][] = Array.from({ length: MAX_PARCEL_VERTICES + 1 }, (_, index) => [
      index,
      index % 2,
    ]);
    ring.push(ring[0]);
    expect(() =>
      createParcel({
        id: 'too-many',
        name: 'Too many',
        polygon: ring,
        status: 'active',
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      }),
    ).toThrow(`${MAX_PARCEL_VERTICES}`);
  });
});
