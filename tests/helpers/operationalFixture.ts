import {
  createOperationalFeature,
  createOperationalFeatureLayer,
  type OperationalCrsReference,
  type OperationalFeature,
  type OperationalFeatureLayer,
  type OperationalGeometry,
} from '../../src/domain/operationalFeature';
import { createLandProject, type LandProject } from '../../src/domain/project';
import { createProjectFixture, FIXED_TIME } from './projectFixture';

export const PROJECT_UTM_15N: OperationalCrsReference = Object.freeze({
  identifier: 'EPSG:32615',
  kind: 'projected',
  axisOrder: 'easting-northing',
});

export function createOperationalLayerFixture(
  featureIds: readonly string[] = ['operational-feature-road'],
): OperationalFeatureLayer {
  return createOperationalFeatureLayer({
    id: 'operational-layer-access',
    name: 'Access and infrastructure',
    description: 'Synthetic operational context.',
    order: 0,
    visible: true,
    source: { format: 'user', filename: null, fingerprint: null },
    sourceCrs: null,
    projectCrs: PROJECT_UTM_15N,
    transform: null,
    provenance: 'Observed',
    warnings: [],
    limitations: ['Synthetic test geometry; not survey or navigation evidence.'],
    featureIds,
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
  });
}

export function createOperationalFeatureFixture(
  geometry: OperationalGeometry = {
    type: 'LineString',
    coordinates: [
      [500_000, 4_100_000],
      [500_010, 4_099_990],
    ],
  },
): OperationalFeature {
  return createOperationalFeature({
    id: 'operational-feature-road',
    layerId: 'operational-layer-access',
    geometry,
    sourceGeometry: null,
    category: 'road',
    name: 'North access road',
    description: 'Synthetic road centerline.',
    status: 'active',
    tags: ['access'],
    properties: { surface: 'gravel', inspected: true },
    styleOverride: {},
    provenance: {
      classification: 'Observed',
      sourceFeatureIndex: null,
      sourcePartIndex: null,
      warnings: [],
      limitations: ['Synthetic test geometry; not survey or navigation evidence.'],
    },
    transform: null,
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
  });
}

export function createOperationalProjectFixture(): LandProject {
  const base = createProjectFixture();
  const feature = createOperationalFeatureFixture();
  const layer = createOperationalLayerFixture([feature.id]);
  return createLandProject({
    ...base,
    operationalFeatureLayers: [layer],
    operationalFeatures: [feature],
    settings: {
      ...base.settings,
      selectedOperationalLayerId: layer.id,
      selectedOperationalFeatureId: feature.id,
    },
  });
}
