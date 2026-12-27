import { createLandProject, type LandProject } from '../../src/domain/project';
import {
  createOperationalFeature,
  createOperationalFeatureLayer,
} from '../../src/domain/operationalFeature';
import {
  buildOperationalGeoJsonImportReview,
  commitOperationalGeoJsonImportReview,
} from '../../src/domain/operationalGeoJson';
import type { ProjectSpatialReference } from '../../src/domain/spatialReference';
import type { UnitCode } from '../../src/domain/terrain';
import {
  createOperationalFeatureFixture,
  createOperationalLayerFixture,
  createOperationalProjectFixture,
  PROJECT_UTM_15N,
} from './operationalFixture';

export const CORRECTION_TIME = '2026-09-07T12:00:00.000Z';
export function correctionReference(identifier: string, code: UnitCode): ProjectSpatialReference {
  return {
    id: 'project-spatial-reference',
    status: 'known',
    crs: { status: 'known', value: { identifier } },
    horizontalUnits: { status: 'known', value: { code, label: code } },
    establishedByTerrainLayerId: null,
    establishedBySourceFingerprint: null,
  };
}
export function importedCorrectionProject(): LandProject {
  const context = {
    projectId: 'project-imported-correction',
    projectSessionGeneration: 1,
    projectContentRevision: 0,
    projectCrs: PROJECT_UTM_15N,
  };
  const review = buildOperationalGeoJsonImportReview({
    filename: 'synthetic-correction.geojson',
    bytes: new TextEncoder().encode(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-93, 45] },
            properties: { name: 'Imported gate', ltwTags: ['north, access', '東京 🌿', 'other'] },
          },
        ],
      }),
    ),
    sourceContract: 'rfc7946-wgs84',
    context,
  });
  const committed = commitOperationalGeoJsonImportReview({
    review,
    context,
    collisionStrategy: 'reject',
    importedAt: CORRECTION_TIME,
  });
  return createLandProject({
    id: context.projectId,
    name: 'Synthetic imported correction',
    spatialReference: correctionReference('EPSG:32615', 'metre'),
    operationalFeatureLayers: [committed.layer],
    operationalFeatures: committed.features,
    createdAt: CORRECTION_TIME,
    updatedAt: CORRECTION_TIME,
  });
}

/** 16 points; individually valid, near-limit strings; metadata alone exceeds 6 MiB. */
export function metadataHeavyProject(): LandProject {
  const base = createOperationalProjectFixture();
  const template = createOperationalFeature({
    ...createOperationalFeatureFixture({ type: 'Point', coordinates: [1, 2] }),
    description: 'd'.repeat(20_000),
    properties: {},
    tags: Array.from({ length: 50 }, (_, index) => 't'.repeat(77) + String(index).padStart(3, '0')),
    provenance: {
      classification: 'Observed',
      sourceFeatureIndex: null,
      sourcePartIndex: null,
      warnings: Array.from({ length: 100 }, () => 'w'.repeat(2_000)),
      limitations: Array.from({ length: 100 }, () => 'l'.repeat(2_000)),
    },
  });
  const features = Array.from({ length: 16 }, (_, index) => ({
    ...template,
    id: 'metadata-feature-' + index,
  }));
  const layer = createOperationalFeatureLayer({
    ...createOperationalLayerFixture(features.map((feature) => feature.id)),
    description: template.description,
    warnings: template.provenance.warnings,
    limitations: template.provenance.limitations,
  });
  return {
    ...base,
    operationalFeatureLayers: [layer],
    operationalFeatures: features,
    settings: { ...base.settings, selectedOperationalFeatureId: null },
  };
}

export function rewriteBundleProject(
  bundle: Uint8Array,
  change: (project: LandProject) => LandProject,
): Uint8Array {
  const oldLength = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength).getUint32(
    12,
    true,
  );
  const manifest = JSON.parse(new TextDecoder().decode(bundle.subarray(20, 20 + oldLength)));
  manifest.project = change(manifest.project);
  const encoded = new TextEncoder().encode(JSON.stringify(manifest));
  const payload = bundle.subarray(20 + oldLength);
  const result = new Uint8Array(20 + encoded.length + payload.length);
  result.set(bundle.subarray(0, 20));
  new DataView(result.buffer).setUint32(12, encoded.length, true);
  result.set(encoded, 20);
  result.set(payload, 20 + encoded.length);
  return result;
}
