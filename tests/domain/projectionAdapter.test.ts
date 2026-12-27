import { describe, expect, it } from 'vitest';
import {
  WGS84_CRS,
  createProjectionPlan,
  equivalentOperationalCrs,
  projectOperationalCrs,
  projectionAdapterSupportedIdentifiers,
  transformOperationalCoordinate,
} from '../../src/domain/projectionAdapter';
import type { ProjectSpatialReference } from '../../src/domain/spatialReference';
import type { UnitCode } from '../../src/domain/terrain';
import { PROJECT_UTM_15N } from '../helpers/operationalFixture';

describe('focused operational projection adapter', () => {
  it('normalizes identity and enumerates only bundled definitions', () => {
    const identity = createProjectionPlan(WGS84_CRS, { ...WGS84_CRS, identifier: 'epsg:4326' });
    expect(identity.status).toBe('supported');
    if (identity.status === 'supported') expect(identity.metadata.method).toBe('identity');
    expect(equivalentOperationalCrs(WGS84_CRS, { ...WGS84_CRS })).toBe(true);
    expect(projectionAdapterSupportedIdentifiers()).toHaveLength(122);
  });

  it('matches a known UTM 15N fixture and round-trips within numerical tolerance', () => {
    const forward = createProjectionPlan(WGS84_CRS, PROJECT_UTM_15N);
    expect(forward.status).toBe('supported');
    if (forward.status !== 'supported') return;
    const projected = transformOperationalCoordinate([-93, 45], forward.metadata);
    expect(projected[0]).toBeCloseTo(500_000, 5);
    expect(projected[1]).toBeCloseTo(4_982_950.4002, 2);

    const inverse = createProjectionPlan(PROJECT_UTM_15N, WGS84_CRS);
    expect(inverse.status).toBe('supported');
    if (inverse.status !== 'supported') return;
    const restored = transformOperationalCoordinate(projected, inverse.metadata);
    expect(restored[0]).toBeCloseTo(-93, 7);
    expect(restored[1]).toBeCloseTo(45, 7);
  });

  it('supports bounded Web Mercator and rejects unsupported CRS and hostile extents', () => {
    const mercator = {
      identifier: 'EPSG:3857',
      kind: 'projected' as const,
      axisOrder: 'easting-northing' as const,
    };
    const plan = createProjectionPlan(WGS84_CRS, mercator);
    expect(plan.status).toBe('supported');
    if (plan.status === 'supported') {
      expect(transformOperationalCoordinate([0, 0], plan.metadata)).toEqual([0, 0]);
      expect(() => transformOperationalCoordinate([0, 86], plan.metadata)).toThrow(
        /Web Mercator extent/,
      );
    }
    expect(
      createProjectionPlan(WGS84_CRS, {
        identifier: 'EPSG:26915',
        kind: 'projected',
        axisOrder: 'easting-northing',
      }),
    ).toMatchObject({ status: 'unsupported' });
    const utm = createProjectionPlan(WGS84_CRS, PROJECT_UTM_15N);
    if (utm.status === 'supported') {
      expect(() => transformOperationalCoordinate([-70, 45], utm.metadata)).toThrow(
        /working extent/,
      );
      expect(() => transformOperationalCoordinate([-93, -1], utm.metadata)).toThrow(/hemisphere/);
    }
  });

  it.each([
    ['EPSG:4326', 'degree', 'geographic', 'longitude-latitude'],
    ['EPSG:4269', 'degree', 'geographic', 'longitude-latitude'],
    ['EPSG:3857', 'metre', 'projected', 'easting-northing'],
    ['EPSG:32615', 'metre', 'projected', 'easting-northing'],
    ['EPSG:26915', 'metre', 'projected', 'easting-northing'],
  ] as const)(
    'derives truthful %s semantics from %s horizontal units',
    (identifier, unit, kind, axisOrder) => {
      expect(projectOperationalCrs(projectReference(identifier, unit))).toEqual({
        identifier,
        kind,
        axisOrder,
      });
    },
  );

  it('allows matching identity for known unsupported definitions without pretending reprojection', () => {
    expect(() => projectOperationalCrs(projectReference('EPSG:9999', 'metre'))).toThrow(
      /recognized semantics/,
    );
    const nad83Utm = projectOperationalCrs(projectReference('EPSG:26915', 'metre'));
    expect(createProjectionPlan(nad83Utm, nad83Utm)).toMatchObject({
      status: 'supported',
      metadata: { method: 'identity' },
    });
    expect(createProjectionPlan(WGS84_CRS, nad83Utm)).toMatchObject({ status: 'unsupported' });
  });

  it('fails closed on inconsistent, unknown, and unsupported project CRS metadata', () => {
    expect(() => projectOperationalCrs(projectReference('EPSG:4326', 'metre'))).toThrow(
      /horizontal units/i,
    );
    expect(() => projectOperationalCrs(projectReference('EPSG:3857', 'degree'))).toThrow(
      /horizontal units/i,
    );
    expect(() => projectOperationalCrs(projectReference('EPSG:32615', 'degree'))).toThrow(
      /horizontal units/i,
    );
    expect(() => projectOperationalCrs(projectReference('EPSG:4269', 'foot'))).toThrow(
      /horizontal units/i,
    );
    expect(() =>
      projectOperationalCrs({
        ...projectReference('EPSG:32615', 'metre'),
        status: 'unknown',
        crs: { status: 'unknown', reason: 'Synthetic unknown CRS.' },
        horizontalUnits: { status: 'unknown', reason: 'Synthetic unknown units.' },
      }),
    ).toThrow(/unavailable/i);
    expect(() =>
      projectOperationalCrs({
        ...projectReference('EPSG:32615', 'metre'),
        status: 'unsupported',
        crs: { status: 'unsupported', reason: 'Synthetic unsupported CRS.', raw: {} },
      }),
    ).toThrow(/unavailable/i);
  });
});

function projectReference(identifier: string, unit: UnitCode): ProjectSpatialReference {
  return {
    id: 'project-spatial-reference',
    status: 'known',
    crs: { status: 'known', value: { identifier } },
    horizontalUnits: { status: 'known', value: { code: unit, label: unit } },
    establishedByTerrainLayerId: 'synthetic-terrain',
    establishedBySourceFingerprint: 'fnv1a64:0000000000000000',
  };
}
