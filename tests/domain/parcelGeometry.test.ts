import { describe, expect, it } from 'vitest';
import {
  auditParcelGeometry,
  createParcelEditGeometry,
  fingerprintParcelGeometry,
  fingerprintParcelRing,
  PARCEL_NEAR_DUPLICATE_TOLERANCE_PROJECT_UNITS,
  parcelEditGeometryFromRing,
  parcelEditGeometryToRing,
} from '../../src/domain/parcelGeometry';
import {
  createProjectSpatialReference,
  PROJECT_SPATIAL_REFERENCE_ID,
  type ProjectSpatialReference,
} from '../../src/domain/spatialReference';

describe('parcel geometry editing and audit', () => {
  it('defensively copies geometry and produces stable semantic fingerprints', () => {
    const callerVertices: [number, number][] = [
      [-0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ];
    const geometry = createParcelEditGeometry(callerVertices, true);
    const sameGeometry = createParcelEditGeometry(
      [
        [0, 0],
        [4, 0],
        [4, 3],
        [0, 3],
      ],
      true,
    );
    const initialFingerprint = fingerprintParcelGeometry(geometry);

    callerVertices[0][0] = 100;
    callerVertices.push([100, 100]);

    expect(geometry.vertices).toEqual([
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ]);
    expect(Object.isFrozen(geometry.vertices)).toBe(true);
    expect(Object.isFrozen(geometry.vertices[0])).toBe(true);
    expect(initialFingerprint).toBe(fingerprintParcelGeometry(sameGeometry));
    expect(
      fingerprintParcelGeometry(createParcelEditGeometry(sameGeometry.vertices, false)),
    ).not.toBe(initialFingerprint);
  });

  it('round-trips explicit closure without storing a duplicate edit vertex', () => {
    const ring = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ] as const;
    const geometry = parcelEditGeometryFromRing(ring);
    expect(geometry.closed).toBe(true);
    expect(geometry.vertices).toHaveLength(4);
    expect(parcelEditGeometryToRing(geometry)).toEqual(ring);
    expect(fingerprintParcelRing(ring)).toBe(fingerprintParcelGeometry(geometry));
  });

  it('reports projected segment lengths, perimeter, area, and out-of-terrain portions', () => {
    const geometry = createParcelEditGeometry(
      [
        [-1, 1],
        [3, 1],
        [3, 4],
        [-1, 4],
      ],
      true,
    );
    const audit = auditParcelGeometry(geometry, {
      spatialReference: projectedReference(),
      terrainExtent: {
        transform: { values: [1, 0, 0, 0, -1, 4] },
        width: 5,
        height: 5,
      },
    });

    expect(audit.isDomainValid).toBe(true);
    expect(audit.segmentMeasurements.map((entry) => entry.length)).toEqual([
      expect.objectContaining({ status: 'available', value: 4, unit: 'metre' }),
      expect.objectContaining({ status: 'available', value: 3, unit: 'metre' }),
      expect.objectContaining({ status: 'available', value: 4, unit: 'metre' }),
      expect.objectContaining({ status: 'available', value: 3, unit: 'metre' }),
    ]);
    expect(audit.perimeter).toEqual(expect.objectContaining({ status: 'available', value: 14 }));
    expect(audit.area).toEqual(
      expect.objectContaining({ status: 'available', squareUnits: 12, method: 'planar-shoelace' }),
    );
    expect(audit.outsideVertexIndices).toEqual([0, 3]);
    expect(audit.outsideSegmentIndices).toEqual([0, 2, 3]);
    expect(audit.issues).toContainEqual(expect.objectContaining({ code: 'outside-terrain' }));

    const firstVertexOnly = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [-1, 1],
          [3, 1],
          [3, 3],
          [1, 3],
        ],
        true,
      ),
      {
        terrainExtent: {
          transform: { values: [1, 0, 0, 0, -1, 4] },
          width: 5,
          height: 5,
        },
      },
    );
    expect(firstVertexOnly.outsideSegmentIndices).toEqual([0, 3]);
  });

  it('explains closure, duplicate, crossing, touch, overlap, and zero-area defects', () => {
    const open = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [0, 0],
          [2, 0],
          [2, 2],
        ],
        false,
      ),
    );
    expect(open.issues.map((entry) => entry.code)).toContain('invalid-closure');

    const duplicate = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [0, 0],
          [2, 0],
          [2, 0],
          [0, 2],
          [2, 0],
        ],
        true,
      ),
    );
    expect(duplicate.issues.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(['consecutive-duplicate', 'duplicate-vertex']),
    );

    const crossing = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [0, 0],
          [3, 3],
          [0, 3],
          [3, 0],
        ],
        true,
      ),
    );
    expect(crossing.issues.map((entry) => entry.code)).toContain('self-intersection');

    const touching = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [0, 0],
          [4, 0],
          [4, 4],
          [2, 0],
          [0, 4],
        ],
        true,
      ),
    );
    expect(touching.issues.map((entry) => entry.code)).toContain('non-adjacent-touch');

    const overlap = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [0, 0],
          [4, 0],
          [4, 4],
          [1, 0],
          [3, 0],
          [0, 4],
        ],
        true,
      ),
    );
    expect(overlap.issues.map((entry) => entry.code)).toContain('collinear-overlap');

    const zeroArea = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
        true,
      ),
    );
    expect(zeroArea.issues.map((entry) => entry.code)).toContain('zero-area');
    expect(zeroArea.isDomainValid).toBe(false);
  });

  it('warns deterministically about numerical near-duplicates without inventing invalidity', () => {
    const withinTolerance = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [500_000, 4_900_000],
          [500_010, 4_900_000],
          [500_010, 4_900_010],
          [500_000, 4_900_000 + PARCEL_NEAR_DUPLICATE_TOLERANCE_PROJECT_UNITS / 2],
        ],
        true,
      ),
      { spatialReference: projectedReference() },
    );
    expect(withinTolerance.isDomainValid).toBe(true);
    expect(withinTolerance.issues).toContainEqual(
      expect.objectContaining({
        code: 'near-duplicate-vertex',
        severity: 'warning',
        vertexIndices: [0, 3],
      }),
    );

    const outsideTolerance = auditParcelGeometry(
      createParcelEditGeometry(
        [
          [500_000, 4_900_000],
          [500_010, 4_900_000],
          [500_010, 4_900_010],
          [500_000, 4_900_000 + PARCEL_NEAR_DUPLICATE_TOLERANCE_PROJECT_UNITS * 2],
        ],
        true,
      ),
    );
    expect(outsideTolerance.issues.map((entry) => entry.code)).not.toContain(
      'near-duplicate-vertex',
    );
  });

  it('withholds measurements for unknown and geographic references', () => {
    const geometry = createParcelEditGeometry(
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      true,
    );
    const unknownAudit = auditParcelGeometry(geometry, {
      spatialReference: createProjectSpatialReference({
        id: PROJECT_SPATIAL_REFERENCE_ID,
        status: 'unknown',
        crs: { status: 'unknown', reason: 'Fixture has no CRS.' },
        horizontalUnits: { status: 'unknown', reason: 'Fixture has no units.' },
        establishedByTerrainLayerId: null,
        establishedBySourceFingerprint: null,
      }),
    });
    expect(unknownAudit.perimeter.status).toBe('unavailable');
    expect(unknownAudit.area.status).toBe('unavailable');
    expect(unknownAudit.measurementUnavailableReasons.join(' ')).toContain('CRS is unknown');

    const geographicAudit = auditParcelGeometry(geometry, {
      spatialReference: geographicReference(),
    });
    expect(geographicAudit.perimeter.status).toBe('unavailable');
    expect(geographicAudit.area).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        reason: expect.stringContaining('geographic'),
      }),
    );
  });

  it('classifies singular terrain mapping as unavailable without changing geometry validity', () => {
    const geometry = createParcelEditGeometry(
      [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
      ],
      true,
    );
    const audit = auditParcelGeometry(geometry, {
      spatialReference: projectedReference(),
      terrainExtent: { transform: { values: [1, 2, 0, 2, 4, 0] }, width: 5, height: 5 },
    });
    expect(audit.isDomainValid).toBe(true);
    expect(audit.mappingWarnings.join(' ')).toContain('singular');
    expect(audit.outsideVertexIndices).toEqual([]);
  });
});

function projectedReference(): ProjectSpatialReference {
  return createProjectSpatialReference({
    id: PROJECT_SPATIAL_REFERENCE_ID,
    status: 'known',
    crs: { status: 'known', value: { identifier: 'EPSG:32615' } },
    horizontalUnits: { status: 'known', value: { code: 'metre', label: 'metres' } },
    establishedByTerrainLayerId: 'terrain-source',
    establishedBySourceFingerprint: 'fnv1a64:source',
  });
}

function geographicReference(): ProjectSpatialReference {
  return createProjectSpatialReference({
    id: PROJECT_SPATIAL_REFERENCE_ID,
    status: 'known',
    crs: { status: 'known', value: { identifier: 'EPSG:4326' } },
    horizontalUnits: { status: 'known', value: { code: 'degree', label: 'degrees' } },
    establishedByTerrainLayerId: 'terrain-source',
    establishedBySourceFingerprint: 'fnv1a64:source',
  });
}
