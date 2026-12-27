import { describe, expect, it } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import {
  createOperationalFeature,
  createOperationalFeatureLayer,
  normalizeCrsReference,
} from '../../src/domain/operationalFeature';
import {
  projectOperationalCrs,
  createProjectionPlan,
  WGS84_CRS,
} from '../../src/domain/projectionAdapter';
import {
  createOperationalFeatureFixture,
  createOperationalLayerFixture,
} from '../helpers/operationalFixture';
import { correctionReference } from '../helpers/operationalReviewCorrectionFixture';

describe('complete operational layer/project CRS admission', () => {
  it.each([
    ['EPSG:4326', 'degree', 'geographic'],
    ['EPSG:4269', 'degree', 'geographic'],
    ['EPSG:3857', 'metre', 'projected'],
    ['EPSG:32615', 'metre', 'projected'],
    ['EPSG:26915', 'metre', 'projected'],
  ] as const)('admits truthful %s identity and editing semantics', (identifier, unit, kind) => {
    const reference = correctionReference(identifier, unit);
    const crs = projectOperationalCrs(reference);
    const feature = createOperationalFeatureFixture({ type: 'Point', coordinates: [1, 2] });
    const layer = createOperationalFeatureLayer({
      ...createOperationalLayerFixture([feature.id]),
      projectCrs: crs,
    });
    const project = createLandProject({
      name: 'Synthetic identity',
      spatialReference: reference,
      operationalFeatureLayers: [layer],
      operationalFeatures: [feature],
    });
    expect(crs.kind).toBe(kind);
    expect(createProjectionPlan(crs, crs)).toMatchObject({
      status: 'supported',
      metadata: { method: 'identity' },
    });
    expect(project.operationalFeatureLayers[0].projectCrs).toEqual(crs);
    if (identifier === 'EPSG:4269' || identifier === 'EPSG:26915')
      expect(createProjectionPlan(WGS84_CRS, crs)).toMatchObject({ status: 'unsupported' });
  });
  it.each([
    ['EPSG:4326', 'metre'],
    ['EPSG:4269', 'foot'],
    ['EPSG:3857', 'degree'],
    ['EPSG:32615', 'foot'],
    ['EPSG:26915', 'foot'],
    ['EPSG:9999', 'metre'],
    ['EPSG:32699', 'metre'],
    ['EPSG:26999', 'metre'],
  ] as const)('rejects unsupported or incompatible %s/%s semantics', (identifier, unit) => {
    expect(() => projectOperationalCrs(correctionReference(identifier, unit))).toThrow(
      /semantics|horizontal units/i,
    );
  });
  it('allows an empty unbound user layer but rejects its first unbound feature and hostile kind/axis', () => {
    const layer = createOperationalFeatureLayer({
      ...createOperationalLayerFixture([]),
      projectCrs: null,
    });
    expect(
      createLandProject({ name: 'Before CRS', operationalFeatureLayers: [layer] })
        .operationalFeatureLayers[0].projectCrs,
    ).toBeNull();
    const feature = createOperationalFeature({
      ...createOperationalFeatureFixture(),
      layerId: layer.id,
    });
    expect(() =>
      createLandProject({
        name: 'Unbound populated',
        operationalFeatureLayers: [{ ...layer, featureIds: [feature.id] }],
        operationalFeatures: [feature],
      }),
    ).toThrow(/bound.*exact project CRS/i);
    expect(() =>
      normalizeCrsReference({
        identifier: 'EPSG:4269',
        kind: 'projected',
        axisOrder: 'easting-northing',
      }),
    ).toThrow(/geographic/i);
    expect(() =>
      normalizeCrsReference({
        identifier: 'EPSG:32615',
        kind: 'projected',
        axisOrder: 'longitude-latitude',
      }),
    ).toThrow(/axis order/i);
    expect(() =>
      normalizeCrsReference({
        identifier: 'EPSG:9999',
        kind: 'projected',
        axisOrder: 'easting-northing',
      }),
    ).toThrow(/recognized semantics/i);
  });
});
