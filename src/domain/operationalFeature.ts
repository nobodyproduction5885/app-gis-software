import {
  assertIsoTimestamp,
  assertNonEmptyText,
  copyAndFreezeJson,
  normalizeOptionalText,
  normalizeTags,
} from './immutable';
import {
  countOperationalGeometryCoordinates,
  equalOperationalGeometry,
  fingerprintOperationalGeometry,
  normalizeOperationalGeometry,
  operationalGeometryCoordinates,
  type OperationalGeometry,
  type OperationalGeometryKind,
  type OperationalLineStringGeometry,
  type OperationalPointGeometry,
  type OperationalPolygonGeometry,
} from './operationalGeometry';
import {
  OPERATIONAL_FEATURE_BUDGETS,
  OPERATIONAL_STYLE_BOUNDS,
  estimateOperationalStoredAllocationBytes,
  measureOperationalMetadata,
  type OperationalMetadataUsage,
} from './operationalPolicy';
import {
  normalizeCrsIdentifier,
  normalizeCrsReference,
  normalizeOperationalTransformMetadata,
  type OperationalAxisOrder,
  type OperationalCrsKind,
  type OperationalCrsReference,
  type OperationalTransformMetadata,
} from './operationalProjectionContract';
import { fingerprintText, type ProvenanceClassification } from './provenance';
import { transformOperationalGeometry } from './projectionAdapter';
import { assertIdentifier, type DomainFactories } from './records';

export {
  OPERATIONAL_FEATURE_BUDGETS,
  OPERATIONAL_STYLE_BOUNDS,
  countOperationalGeometryCoordinates,
  fingerprintOperationalGeometry,
  normalizeCrsIdentifier,
  normalizeCrsReference,
  normalizeOperationalGeometry,
  operationalGeometryCoordinates,
};
export type {
  OperationalAxisOrder,
  OperationalCrsKind,
  OperationalCrsReference,
  OperationalGeometry,
  OperationalGeometryKind,
  OperationalLineStringGeometry,
  OperationalPointGeometry,
  OperationalPolygonGeometry,
  OperationalTransformMetadata,
};

export const DEFAULT_OPERATIONAL_LIMITATION =
  'Operational geometry is user-entered or imported context and is not survey, cadastral, legal-boundary, engineering, routing, or navigation evidence.';

export type OperationalFeatureStatus = 'planned' | 'active' | 'inactive' | 'archived';
export type OperationalSourceFormat = 'geojson' | 'user';
export type OperationalLabelMode = 'none' | 'name' | 'category';
export type OperationalLinePattern = 'solid' | 'dashed';

export type OperationalPropertyValue = string | number | boolean | null;
export type OperationalProperties = Readonly<Record<string, OperationalPropertyValue>>;

export interface OperationalLayerSource {
  readonly format: OperationalSourceFormat;
  readonly filename: string | null;
  readonly fingerprint: string | null;
}

export interface OperationalLayerStyle {
  readonly color: string;
  readonly fillColor: string;
  readonly lineWidth: number;
  readonly pointSize: number;
  readonly fillOpacity: number;
  readonly linePattern: OperationalLinePattern;
  readonly labelMode: OperationalLabelMode;
}

export type OperationalFeatureStyleOverride = Readonly<Partial<OperationalLayerStyle>>;

export interface OperationalFeatureProvenance {
  readonly classification: ProvenanceClassification;
  readonly sourceFeatureIndex: number | null;
  readonly sourcePartIndex: number | null;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
  readonly editLineage?: OperationalGeometryEditLineage | null;
  readonly copyAudit?: OperationalFeatureCopyAudit | null;
}

/** Historical record-copy audit; IDs here are never live foreign keys. */
export interface OperationalFeatureCopyAudit {
  readonly copiedFromFeatureId: string;
  readonly copiedFromGeometryFingerprint: string;
  readonly copiedFromSourceGeometryFingerprint: string | null;
  readonly copiedAt: string;
  readonly copyMethod: 'ltw-record-copy';
  readonly version: '1.0.0';
}

export interface OperationalGeometryEditLineage {
  readonly method: 'ltw-manual-geometry-edit';
  readonly version: '1.0.0';
  readonly baseTransformedGeometryFingerprint: string;
  readonly resultGeometryFingerprint: string;
  readonly editedAt: string;
  readonly projectContentRevision: number;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface OperationalFeatureLayer {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly order: number;
  readonly visible: boolean;
  readonly style: OperationalLayerStyle;
  readonly source: OperationalLayerSource;
  readonly sourceCrs: OperationalCrsReference | null;
  readonly projectCrs: OperationalCrsReference | null;
  readonly transform: OperationalTransformMetadata | null;
  readonly provenance: ProvenanceClassification;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly featureIds: readonly string[];
}

export interface OperationalFeature {
  readonly id: string;
  readonly layerId: string;
  readonly geometry: OperationalGeometry;
  readonly sourceGeometry: OperationalGeometry | null;
  readonly geometryFingerprint: string;
  readonly sourceGeometryFingerprint: string | null;
  readonly category: string;
  readonly name: string;
  readonly description: string;
  readonly status: OperationalFeatureStatus;
  readonly tags: readonly string[];
  readonly properties: OperationalProperties;
  readonly styleOverride: OperationalFeatureStyleOverride;
  readonly provenance: OperationalFeatureProvenance;
  readonly transform: OperationalTransformMetadata | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OperationalFeatureLayerInput extends Omit<
  OperationalFeatureLayer,
  'id' | 'createdAt' | 'updatedAt' | 'description' | 'style' | 'warnings' | 'limitations'
> {
  readonly id?: string;
  readonly description?: string;
  readonly style?: Partial<OperationalLayerStyle>;
  readonly warnings?: readonly string[];
  readonly limitations?: readonly string[];
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface OperationalFeatureInput extends Omit<
  OperationalFeature,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'description'
  | 'tags'
  | 'properties'
  | 'styleOverride'
  | 'geometryFingerprint'
  | 'sourceGeometryFingerprint'
> {
  readonly id?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly styleOverride?: Partial<OperationalLayerStyle>;
  readonly geometryFingerprint?: string;
  readonly sourceGeometryFingerprint?: string | null;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface OperationalFeatureCollections {
  readonly layers: readonly OperationalFeatureLayer[];
  readonly features: readonly OperationalFeature[];
  readonly coordinateCount: number;
  readonly projectCoordinateCount: number;
  readonly sourceCoordinateCount: number;
  readonly totalStoredCoordinateCount: number;
  readonly propertyBytes: number;
  readonly metadataBytes: number;
  readonly metadataStructuralBytes: number;
  readonly estimatedDecodedAllocationBytes: number;
}

export const DEFAULT_OPERATIONAL_LAYER_STYLE: OperationalLayerStyle = Object.freeze({
  color: '#1fb6ff',
  fillColor: '#1fb6ff',
  lineWidth: 2,
  pointSize: 10,
  fillOpacity: 0.2,
  linePattern: 'solid',
  labelMode: 'none',
});

export const OPERATIONAL_CATEGORY_SUGGESTIONS = Object.freeze([
  'road',
  'trail',
  'fence',
  'gate',
  'utility',
  'culvert',
  'well',
  'structure',
  'water',
  'hazard',
  'access',
  'custom',
] as const);

const VALIDATED_LAYERS = new WeakSet<object>();
const VALIDATED_FEATURES = new WeakSet<object>();
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const FINGERPRINT = /^fnv1a64:[0-9a-f]{16}$/;
const TEXT_ENCODER = new TextEncoder();
const METADATA_USAGE = new WeakMap<object, OperationalMetadataUsage>();

export function createOperationalFeatureLayer(
  input: OperationalFeatureLayerInput,
  factories: DomainFactories = {},
): OperationalFeatureLayer {
  const createdAt = assertIsoTimestamp(
    input.createdAt ?? factories.clock?.() ?? new Date().toISOString(),
    'Operational layer created timestamp',
  );
  const updatedAt = assertIsoTimestamp(
    input.updatedAt ?? factories.clock?.() ?? createdAt,
    'Operational layer updated timestamp',
  );
  if (Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error('Operational layer updated timestamp cannot precede its created timestamp.');
  }
  if (!Number.isSafeInteger(input.order) || input.order < 0) {
    throw new Error('Operational layer order must be a non-negative safe integer.');
  }
  if (typeof input.visible !== 'boolean') {
    throw new Error('Operational layer visibility must be a boolean.');
  }
  if (!Array.isArray(input.featureIds)) {
    throw new Error('Operational layer feature IDs must be an array.');
  }
  if (input.featureIds.length > OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerLayer) {
    throw new Error(
      `An operational layer may contain at most ${OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerLayer.toLocaleString()} features.`,
    );
  }
  const featureIds = input.featureIds.map((id, index) =>
    assertIdentifier(id, `Operational layer feature ID ${index + 1}`),
  );
  if (new Set(featureIds).size !== featureIds.length) {
    throw new Error('Operational layer feature IDs must be unique and stably ordered.');
  }
  const provenance = normalizeClassification(input.provenance, 'Operational layer provenance');
  const source = normalizeLayerSource(input.source);
  const sourceCrs = input.sourceCrs === null ? null : normalizeCrsReference(input.sourceCrs);
  const projectCrs = input.projectCrs === null ? null : normalizeCrsReference(input.projectCrs);
  const transform =
    input.transform === null ? null : normalizeOperationalTransformMetadata(input.transform);
  if (transform) {
    if (!sourceCrs || !projectCrs) {
      throw new Error(
        'Operational layer transform metadata requires source and project CRS values.',
      );
    }
    if (
      crsKey(transform.sourceCrs) !== crsKey(sourceCrs) ||
      crsKey(transform.targetCrs) !== crsKey(projectCrs)
    ) {
      throw new Error(
        'Operational layer transform metadata must match its source and project CRS.',
      );
    }
  }
  if (source.format === 'geojson' && (!sourceCrs || !projectCrs || !transform)) {
    throw new Error(
      'Imported GeoJSON layers require explicit source, project, and transform CRS metadata.',
    );
  }
  if (source.format === 'user' && (source.filename !== null || source.fingerprint !== null)) {
    throw new Error('User-created operational layers cannot claim imported source-file metadata.');
  }

  const layer = copyAndFreezeJson({
    id: assertIdentifier(
      input.id ?? factories.id?.() ?? defaultId('operational-layer'),
      'Operational layer ID',
    ),
    name: assertNonEmptyText(input.name, 'Operational layer name', 200),
    description:
      normalizeOptionalText(input.description, 'Operational layer description', 20_000) ?? '',
    order: input.order,
    visible: input.visible,
    style: normalizeLayerStyle(input.style),
    source,
    sourceCrs,
    projectCrs,
    transform,
    provenance,
    warnings: normalizeMessages(input.warnings, 'Operational layer warnings'),
    limitations: normalizeMessages(
      input.limitations ?? [DEFAULT_OPERATIONAL_LIMITATION],
      'Operational layer limitations',
    ),
    createdAt,
    updatedAt,
    featureIds,
  });
  VALIDATED_LAYERS.add(layer);
  return layer;
}

export function createOperationalFeature(
  input: OperationalFeatureInput,
  factories: DomainFactories = {},
): OperationalFeature {
  return createOperationalFeatureInternal(input, factories);
}

/** Rebinds only identity/timestamps on an already fully validated immutable Imported feature. */
export function rebindValidatedOperationalImportFeature(input: {
  readonly feature: OperationalFeature;
  readonly id: string;
  readonly layerId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}): OperationalFeature {
  if (
    !isValidatedOperationalFeature(input.feature) ||
    input.feature.provenance.classification !== 'Imported' ||
    input.feature.sourceGeometry === null ||
    input.feature.transform === null
  ) {
    throw new Error('Only a fully validated immutable Imported feature may be rebound.');
  }
  const createdAt = assertIsoTimestamp(input.createdAt, 'Operational feature created timestamp');
  const updatedAt = assertIsoTimestamp(input.updatedAt, 'Operational feature updated timestamp');
  if (Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error('Operational feature updated timestamp cannot precede its created timestamp.');
  }
  const feature = Object.freeze({
    ...input.feature,
    id: assertIdentifier(input.id, 'Operational feature ID'),
    layerId: assertIdentifier(input.layerId, 'Operational feature layer ID'),
    createdAt,
    updatedAt,
  });
  VALIDATED_FEATURES.add(feature);
  return feature;
}

function createOperationalFeatureInternal(
  input: OperationalFeatureInput,
  factories: DomainFactories,
): OperationalFeature {
  const createdAt = assertIsoTimestamp(
    input.createdAt ?? factories.clock?.() ?? new Date().toISOString(),
    'Operational feature created timestamp',
  );
  const updatedAt = assertIsoTimestamp(
    input.updatedAt ?? factories.clock?.() ?? createdAt,
    'Operational feature updated timestamp',
  );
  if (Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error('Operational feature updated timestamp cannot precede its created timestamp.');
  }
  const geometry = normalizeOperationalGeometry(input.geometry);
  const sourceGeometry =
    input.sourceGeometry === null ? null : normalizeOperationalGeometry(input.sourceGeometry);
  const geometryFingerprint = fingerprintOperationalGeometry(geometry);
  if (
    input.geometryFingerprint !== undefined &&
    input.geometryFingerprint !== geometryFingerprint
  ) {
    throw new Error(
      'Operational feature geometry fingerprint does not match its normalized geometry.',
    );
  }
  const sourceGeometryFingerprint = sourceGeometry
    ? fingerprintOperationalGeometry(sourceGeometry)
    : null;
  if (
    input.sourceGeometryFingerprint !== undefined &&
    input.sourceGeometryFingerprint !== sourceGeometryFingerprint
  ) {
    throw new Error('Operational feature source fingerprint does not match its source geometry.');
  }
  const statusValues: readonly OperationalFeatureStatus[] = [
    'planned',
    'active',
    'inactive',
    'archived',
  ];
  if (!statusValues.includes(input.status)) {
    throw new Error(`Unsupported operational feature status: ${String(input.status)}.`);
  }
  const provenance = normalizeFeatureProvenance(input.provenance);
  const transform =
    input.transform === null ? null : normalizeOperationalTransformMetadata(input.transform);
  if (sourceGeometry && !transform) {
    throw new Error('Imported source geometry requires explicit transformation metadata.');
  }
  if (!sourceGeometry && transform) {
    throw new Error('Operational feature transform metadata requires preserved source geometry.');
  }
  if (!sourceGeometry && provenance.classification === 'Imported') {
    throw new Error('Imported operational features must preserve bounded source geometry.');
  }
  if (!sourceGeometry && provenance.editLineage) {
    throw new Error('Operational edit lineage requires preserved imported source geometry.');
  }
  if (sourceGeometry && provenance.classification === 'Imported') {
    if (provenance.editLineage) {
      throw new Error('Imported operational features cannot claim manual-edit lineage.');
    }
    const rederived = transformOperationalGeometry(sourceGeometry, transform!);
    const rederivedFingerprint = fingerprintOperationalGeometry(rederived);
    if (
      geometryFingerprint !== rederivedFingerprint ||
      !equalOperationalGeometry(geometry, rederived)
    ) {
      throw new Error(
        'Imported operational feature project geometry must exactly equal its deterministic source transformation.',
      );
    }
  } else if (sourceGeometry) {
    if (provenance.classification !== 'Derived' || !provenance.editLineage) {
      throw new Error(
        'A manually changed imported feature must be Derived with explicit geometry-edit lineage.',
      );
    }
    const baseGeometry = transformOperationalGeometry(sourceGeometry, transform!);
    const baseFingerprint = fingerprintOperationalGeometry(baseGeometry);
    if (provenance.editLineage.baseTransformedGeometryFingerprint !== baseFingerprint) {
      throw new Error(
        'Operational edit lineage base fingerprint does not match the source transform.',
      );
    }
    if (provenance.editLineage.resultGeometryFingerprint !== geometryFingerprint) {
      throw new Error(
        'Operational edit lineage result fingerprint does not match project geometry.',
      );
    }
  }
  const feature = copyAndFreezeJson({
    id: assertIdentifier(
      input.id ?? factories.id?.() ?? defaultId('operational-feature'),
      'Operational feature ID',
    ),
    layerId: assertIdentifier(input.layerId, 'Operational feature layer ID'),
    geometry,
    sourceGeometry,
    geometryFingerprint,
    sourceGeometryFingerprint,
    category: assertNonEmptyText(input.category, 'Operational feature category', 120),
    name: assertNonEmptyText(input.name, 'Operational feature name', 200),
    description:
      normalizeOptionalText(input.description, 'Operational feature description', 20_000) ?? '',
    status: input.status,
    tags: normalizeTags(input.tags),
    properties: normalizeOperationalProperties(input.properties),
    styleOverride: normalizeStyleOverride(input.styleOverride),
    provenance,
    transform,
    createdAt,
    updatedAt,
  });
  VALIDATED_FEATURES.add(feature);
  return feature;
}

export function isValidatedOperationalFeatureLayer(
  value: unknown,
): value is OperationalFeatureLayer {
  return value !== null && typeof value === 'object' && VALIDATED_LAYERS.has(value);
}

export function isValidatedOperationalFeature(value: unknown): value is OperationalFeature {
  return value !== null && typeof value === 'object' && VALIDATED_FEATURES.has(value);
}

export function validateOperationalFeatureCollections(
  layerInputs: readonly (OperationalFeatureLayer | OperationalFeatureLayerInput)[],
  featureInputs: readonly (OperationalFeature | OperationalFeatureInput)[],
): OperationalFeatureCollections {
  if (!Array.isArray(layerInputs) || !Array.isArray(featureInputs)) {
    throw new Error('Operational feature collections must be arrays.');
  }
  if (layerInputs.length > OPERATIONAL_FEATURE_BUDGETS.maximumLayers) {
    throw new Error(
      `A project may contain at most ${OPERATIONAL_FEATURE_BUDGETS.maximumLayers} operational layers.`,
    );
  }
  if (featureInputs.length > OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject) {
    throw new Error(
      `A project may contain at most ${OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject.toLocaleString()} operational features.`,
    );
  }
  let metadataBytes = 0;
  let metadataStructuralBytes = 0;
  function accountMetadata<T extends object>(record: T): T {
    let usage = METADATA_USAGE.get(record);
    if (!usage) {
      usage = measureOperationalMetadata(record);
      METADATA_USAGE.set(record, usage);
    }
    metadataBytes += usage.metadataBytes;
    metadataStructuralBytes += usage.metadataStructuralBytes;
    if (metadataBytes > OPERATIONAL_FEATURE_BUDGETS.maximumAggregateMetadataBytes) {
      throw new Error('Operational metadata exceeds the aggregate UTF-8 byte budget.');
    }
    if (
      estimateOperationalStoredAllocationBytes({
        projectCoordinateCount: 0,
        sourceCoordinateCount: 0,
        propertyBytes: 0,
        metadataBytes,
        metadataStructuralBytes,
        featureCount: 0,
        layerCount: 0,
      }) > OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes
    ) {
      throw new Error('Operational metadata exceeds the decoded allocation budget.');
    }
    return record;
  }
  // Stop a metadata-heavy input while admitting records, before cloning every feature.
  const layers = layerInputs.map((layer) =>
    accountMetadata(
      isValidatedOperationalFeatureLayer(layer) ? layer : createOperationalFeatureLayer(layer),
    ),
  );
  const features = featureInputs.map((feature) =>
    accountMetadata(
      isValidatedOperationalFeature(feature) ? feature : createOperationalFeature(feature),
    ),
  );
  const layerIds = new Set<string>();
  const featureIds = new Set<string>();
  const orderedLayers = [...layers].sort(
    (left, right) => left.order - right.order || left.id.localeCompare(right.id),
  );
  for (let index = 0; index < orderedLayers.length; index += 1) {
    const layer = orderedLayers[index];
    if (layerIds.has(layer.id)) throw new Error(`Duplicate operational layer ID ${layer.id}.`);
    layerIds.add(layer.id);
    if (layer.order !== index) {
      throw new Error('Operational layer order must be contiguous and deterministic from zero.');
    }
  }
  const featureById = new Map<string, OperationalFeature>();
  let projectCoordinateCount = 0;
  let sourceCoordinateCount = 0;
  let propertyBytes = 0;
  for (const feature of features) {
    if (featureIds.has(feature.id))
      throw new Error(`Duplicate operational feature ID ${feature.id}.`);
    featureIds.add(feature.id);
    featureById.set(feature.id, feature);
    if (!layerIds.has(feature.layerId)) {
      throw new Error(
        `Operational feature ${feature.id} links to missing layer ${feature.layerId}.`,
      );
    }
    projectCoordinateCount += countOperationalGeometryCoordinates(feature.geometry);
    sourceCoordinateCount += feature.sourceGeometry
      ? countOperationalGeometryCoordinates(feature.sourceGeometry)
      : 0;
    propertyBytes += operationalPropertyBytes(feature.properties);
    if (projectCoordinateCount > OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates) {
      throw new Error(
        `Operational features exceed the ${OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates.toLocaleString()}-coordinate project-geometry budget.`,
      );
    }
    if (
      sourceCoordinateCount > OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates
    ) {
      throw new Error(
        `Operational features exceed the ${OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates.toLocaleString()}-coordinate retained-source budget.`,
      );
    }
    if (
      projectCoordinateCount + sourceCoordinateCount >
      OPERATIONAL_FEATURE_BUDGETS.maximumTotalStoredCoordinates
    ) {
      throw new Error(
        `Operational features exceed the ${OPERATIONAL_FEATURE_BUDGETS.maximumTotalStoredCoordinates.toLocaleString()}-coordinate total stored-geometry budget.`,
      );
    }
    if (propertyBytes > OPERATIONAL_FEATURE_BUDGETS.maximumAggregatePropertyBytes) {
      throw new Error(
        `Operational properties exceed the ${OPERATIONAL_FEATURE_BUDGETS.maximumAggregatePropertyBytes.toLocaleString()}-byte project budget.`,
      );
    }
  }
  const referenced = new Set<string>();
  for (const layer of layers) {
    if (layer.featureIds.length > OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerLayer) {
      throw new Error(`Operational layer ${layer.id} exceeds its feature budget.`);
    }
    for (const featureId of layer.featureIds) {
      const feature = featureById.get(featureId);
      if (!feature)
        throw new Error(`Operational layer ${layer.id} references missing feature ${featureId}.`);
      if (feature.layerId !== layer.id) {
        throw new Error(`Operational feature ${featureId} disagrees with layer ${layer.id}.`);
      }
      if (referenced.has(featureId)) {
        throw new Error(`Operational feature ${featureId} is referenced more than once.`);
      }
      if (
        feature.transform &&
        (!layer.projectCrs || crsKey(feature.transform.targetCrs) !== crsKey(layer.projectCrs))
      ) {
        throw new Error('Operational transform target must match its layer CRS.');
      }
      referenced.add(featureId);
    }
  }
  if (referenced.size !== features.length) {
    const orphan = features.find((feature) => !referenced.has(feature.id));
    throw new Error(`Operational feature ${orphan?.id ?? 'unknown'} is not ordered by its layer.`);
  }
  const estimatedDecodedAllocationBytes = estimateOperationalStoredAllocationBytes({
    projectCoordinateCount,
    sourceCoordinateCount,
    propertyBytes,
    metadataBytes,
    metadataStructuralBytes,
    featureCount: features.length,
    layerCount: layers.length,
  });
  if (
    estimatedDecodedAllocationBytes >
    OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes
  ) {
    throw new Error(
      `Operational features exceed the ${OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes.toLocaleString()}-byte decoded allocation budget.`,
    );
  }
  return Object.freeze({
    layers: Object.freeze(layers),
    features: Object.freeze(features),
    coordinateCount: projectCoordinateCount,
    projectCoordinateCount,
    sourceCoordinateCount,
    totalStoredCoordinateCount: projectCoordinateCount + sourceCoordinateCount,
    propertyBytes,
    metadataBytes,
    metadataStructuralBytes,
    estimatedDecodedAllocationBytes,
  });
}

export function deterministicOperationalId(prefix: string, seed: string): string {
  const normalizedPrefix = assertNonEmptyText(prefix, 'Operational ID prefix', 80)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-');
  return `${normalizedPrefix}-${fingerprintText(seed).slice('fnv1a64:'.length)}`;
}

export function operationalPropertyBytes(properties: OperationalProperties): number {
  return TEXT_ENCODER.encode(JSON.stringify(properties)).byteLength;
}

function normalizeOperationalProperties(
  value: Readonly<Record<string, unknown>> | undefined,
): OperationalProperties {
  if (value === undefined) return Object.freeze({});
  const input = plainRecord(value, 'Operational feature properties');
  const keys = Object.keys(input).sort((left, right) => left.localeCompare(right));
  if (keys.length > OPERATIONAL_FEATURE_BUDGETS.maximumPropertiesPerFeature) {
    throw new Error(
      `Operational properties may contain at most ${OPERATIONAL_FEATURE_BUDGETS.maximumPropertiesPerFeature} entries.`,
    );
  }
  const output: Record<string, OperationalPropertyValue> = {};
  for (const key of keys) {
    if (!key.trim() || key !== key.trim()) {
      throw new Error(
        'Operational property keys must be non-empty without surrounding whitespace.',
      );
    }
    if (TEXT_ENCODER.encode(key).byteLength > OPERATIONAL_FEATURE_BUDGETS.maximumPropertyKeyBytes) {
      throw new Error(`Operational property key ${key} exceeds its byte budget.`);
    }
    const entry = input[key];
    if (
      entry !== null &&
      typeof entry !== 'string' &&
      typeof entry !== 'number' &&
      typeof entry !== 'boolean'
    ) {
      throw new Error(`Operational property ${key} must be a scalar JSON value.`);
    }
    if (typeof entry === 'number' && !Number.isFinite(entry)) {
      throw new Error(`Operational property ${key} must be finite.`);
    }
    if (
      typeof entry === 'string' &&
      TEXT_ENCODER.encode(entry).byteLength > OPERATIONAL_FEATURE_BUDGETS.maximumPropertyValueBytes
    ) {
      throw new Error(`Operational property ${key} exceeds its value byte budget.`);
    }
    output[key] = entry;
  }
  const frozen = copyAndFreezeJson(output);
  if (
    operationalPropertyBytes(frozen) > OPERATIONAL_FEATURE_BUDGETS.maximumPropertyBytesPerFeature
  ) {
    throw new Error('Operational feature properties exceed the per-feature byte budget.');
  }
  return frozen;
}

function normalizeLayerStyle(
  value: Partial<OperationalLayerStyle> | undefined,
): OperationalLayerStyle {
  const input = value === undefined ? {} : plainRecord(value, 'Operational layer style');
  exactKeys(
    input,
    ['color', 'fillColor', 'lineWidth', 'pointSize', 'fillOpacity', 'linePattern', 'labelMode'],
    'Operational layer style',
  );
  const style = { ...DEFAULT_OPERATIONAL_LAYER_STYLE, ...input } as OperationalLayerStyle;
  if (!HEX_COLOR.test(style.color) || !HEX_COLOR.test(style.fillColor)) {
    throw new Error('Operational style colors must use six-digit hexadecimal syntax.');
  }
  if (
    !Number.isFinite(style.lineWidth) ||
    style.lineWidth < OPERATIONAL_STYLE_BOUNDS.lineWidth.minimum ||
    style.lineWidth > OPERATIONAL_STYLE_BOUNDS.lineWidth.maximum
  ) {
    throw new Error(
      `Operational style line width must be between ${OPERATIONAL_STYLE_BOUNDS.lineWidth.minimum} and ${OPERATIONAL_STYLE_BOUNDS.lineWidth.maximum} pixels.`,
    );
  }
  if (
    !Number.isFinite(style.pointSize) ||
    style.pointSize < OPERATIONAL_STYLE_BOUNDS.pointSize.minimum ||
    style.pointSize > OPERATIONAL_STYLE_BOUNDS.pointSize.maximum
  ) {
    throw new Error(
      `Operational style point size must be between ${OPERATIONAL_STYLE_BOUNDS.pointSize.minimum} and ${OPERATIONAL_STYLE_BOUNDS.pointSize.maximum} pixels.`,
    );
  }
  if (
    !Number.isFinite(style.fillOpacity) ||
    style.fillOpacity < OPERATIONAL_STYLE_BOUNDS.fillOpacity.minimum ||
    style.fillOpacity > OPERATIONAL_STYLE_BOUNDS.fillOpacity.maximum
  ) {
    throw new Error(
      `Operational style fill opacity must be between ${OPERATIONAL_STYLE_BOUNDS.fillOpacity.minimum} and ${OPERATIONAL_STYLE_BOUNDS.fillOpacity.maximum}.`,
    );
  }
  if (style.linePattern !== 'solid' && style.linePattern !== 'dashed') {
    throw new Error('Operational style line pattern is unsupported.');
  }
  if (!['none', 'name', 'category'].includes(style.labelMode)) {
    throw new Error('Operational style label mode is unsupported.');
  }
  return copyAndFreezeJson(style);
}

function normalizeStyleOverride(
  value: Partial<OperationalLayerStyle> | undefined,
): OperationalFeatureStyleOverride {
  if (value === undefined) return Object.freeze({});
  const input = plainRecord(value, 'Operational feature style override');
  exactKeys(
    input,
    ['color', 'fillColor', 'lineWidth', 'pointSize', 'fillOpacity', 'linePattern', 'labelMode'],
    'Operational feature style override',
  );
  const normalized = normalizeLayerStyle({ ...DEFAULT_OPERATIONAL_LAYER_STYLE, ...input });
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(input) as (keyof OperationalLayerStyle)[])
    result[key] = normalized[key];
  return copyAndFreezeJson(result) as OperationalFeatureStyleOverride;
}

function normalizeLayerSource(value: unknown): OperationalLayerSource {
  const input = plainRecord(value, 'Operational layer source');
  exactKeys(input, ['format', 'filename', 'fingerprint'], 'Operational layer source');
  if (input.format !== 'geojson' && input.format !== 'user') {
    throw new Error('Operational source format must be geojson or user.');
  }
  const filename =
    input.filename === null
      ? null
      : typeof input.filename === 'string'
        ? assertNonEmptyText(input.filename, 'Operational source filename', 500)
        : invalid<string>('Operational source filename must be text or null.');
  const fingerprint =
    input.fingerprint === null
      ? null
      : typeof input.fingerprint === 'string' && FINGERPRINT.test(input.fingerprint)
        ? input.fingerprint
        : invalid<string>('Operational source fingerprint is invalid.');
  if (input.format === 'geojson' && (!filename || !fingerprint)) {
    throw new Error('GeoJSON operational sources require filename and fingerprint metadata.');
  }
  return copyAndFreezeJson({ format: input.format, filename, fingerprint });
}

function normalizeFeatureProvenance(value: unknown): OperationalFeatureProvenance {
  const input = plainRecord(value, 'Operational feature provenance');
  exactKeys(
    input,
    [
      'classification',
      'sourceFeatureIndex',
      'sourcePartIndex',
      'warnings',
      'limitations',
      'editLineage',
      'copyAudit',
    ],
    'Operational feature provenance',
  );
  const classification = normalizeClassification(
    input.classification,
    'Operational feature provenance',
  );
  const sourceFeatureIndex = nullableIndex(input.sourceFeatureIndex, 'Source feature index');
  const sourcePartIndex = nullableIndex(input.sourcePartIndex, 'Source part index');
  if (classification === 'Imported' && sourceFeatureIndex === null) {
    throw new Error('Imported operational feature provenance requires a source feature index.');
  }
  return copyAndFreezeJson({
    classification,
    sourceFeatureIndex,
    sourcePartIndex,
    warnings: normalizeMessages(
      input.warnings as readonly string[],
      'Operational feature warnings',
    ),
    limitations: normalizeMessages(
      input.limitations as readonly string[],
      'Operational feature limitations',
    ),
    copyAudit: input.copyAudit == null ? null : normalizeCopyAudit(input.copyAudit),
    editLineage:
      input.editLineage === undefined || input.editLineage === null
        ? null
        : normalizeEditLineage(input.editLineage),
  });
}

function normalizeCopyAudit(value: unknown): OperationalFeatureCopyAudit {
  const label = 'Operational copy audit';
  const input = plainRecord(value, label);
  const {
    copiedFromFeatureId,
    copiedFromGeometryFingerprint,
    copiedFromSourceGeometryFingerprint,
    copiedAt,
    copyMethod,
    version,
  } = input;
  if (copyMethod !== 'ltw-record-copy' || version !== '1.0.0')
    throw new Error(label + ' method or version is unsupported.');
  if (
    typeof copiedFromGeometryFingerprint !== 'string' ||
    !FINGERPRINT.test(copiedFromGeometryFingerprint) ||
    (copiedFromSourceGeometryFingerprint !== null &&
      (typeof copiedFromSourceGeometryFingerprint !== 'string' ||
        !FINGERPRINT.test(copiedFromSourceGeometryFingerprint)))
  )
    throw new Error(label + ' fingerprints are invalid.');
  const normalized: OperationalFeatureCopyAudit = {
    copiedFromFeatureId: assertIdentifier(copiedFromFeatureId as string, 'Copied-from feature ID'),
    copiedFromGeometryFingerprint,
    copiedFromSourceGeometryFingerprint,
    copiedAt: assertIsoTimestamp(copiedAt as string, label + ' timestamp'),
    copyMethod,
    version,
  };
  exactKeys(input, Object.keys(normalized), label);
  return copyAndFreezeJson(normalized);
}

export function duplicateOperationalFeature(input: {
  readonly feature: OperationalFeature;
  readonly id: string;
  readonly layerId: string;
  readonly copiedAt: string;
}): OperationalFeature {
  const source = isValidatedOperationalFeature(input.feature)
    ? input.feature
    : createOperationalFeature(input.feature);
  if (input.id === source.id) throw new Error('A record copy requires a new feature ID.');
  return createOperationalFeature({
    ...source,
    id: input.id,
    layerId: input.layerId,
    name: `${source.name} copy`,
    provenance: {
      ...source.provenance,
      copyAudit: {
        copiedFromFeatureId: source.id,
        copiedFromGeometryFingerprint: source.geometryFingerprint,
        copiedFromSourceGeometryFingerprint: source.sourceGeometryFingerprint,
        copiedAt: input.copiedAt,
        copyMethod: 'ltw-record-copy',
        version: '1.0.0',
      },
    },
    createdAt: input.copiedAt,
    updatedAt: input.copiedAt,
  });
}

function normalizeEditLineage(value: unknown): OperationalGeometryEditLineage {
  const input = plainRecord(value, 'Operational geometry edit lineage');
  exactKeys(
    input,
    [
      'method',
      'version',
      'baseTransformedGeometryFingerprint',
      'resultGeometryFingerprint',
      'editedAt',
      'projectContentRevision',
      'warnings',
      'limitations',
    ],
    'Operational geometry edit lineage',
  );
  if (input.method !== 'ltw-manual-geometry-edit' || input.version !== '1.0.0') {
    throw new Error('Operational geometry edit lineage method or version is unsupported.');
  }
  if (
    typeof input.baseTransformedGeometryFingerprint !== 'string' ||
    !FINGERPRINT.test(input.baseTransformedGeometryFingerprint) ||
    typeof input.resultGeometryFingerprint !== 'string' ||
    !FINGERPRINT.test(input.resultGeometryFingerprint)
  ) {
    throw new Error('Operational geometry edit lineage fingerprints are invalid.');
  }
  const rawProjectContentRevision = input.projectContentRevision;
  if (
    !Number.isSafeInteger(rawProjectContentRevision) ||
    (rawProjectContentRevision as number) < 0
  ) {
    throw new Error('Operational geometry edit lineage project revision is invalid.');
  }
  const projectContentRevision = rawProjectContentRevision as number;
  const editedAt = assertIsoTimestamp(
    input.editedAt as string,
    'Operational geometry edit timestamp',
  );
  return copyAndFreezeJson({
    method: 'ltw-manual-geometry-edit' as const,
    version: '1.0.0' as const,
    baseTransformedGeometryFingerprint: input.baseTransformedGeometryFingerprint,
    resultGeometryFingerprint: input.resultGeometryFingerprint,
    editedAt,
    projectContentRevision,
    warnings: normalizeMessages(
      input.warnings as readonly string[],
      'Operational geometry edit warnings',
    ),
    limitations: normalizeMessages(
      input.limitations as readonly string[],
      'Operational geometry edit limitations',
    ),
  });
}

function normalizeClassification(value: unknown, label: string): ProvenanceClassification {
  if (!['Imported', 'Observed', 'Derived', 'Estimated'].includes(String(value))) {
    throw new Error(`${label} classification is unsupported.`);
  }
  return value as ProvenanceClassification;
}

function normalizeMessages(value: readonly string[] | undefined, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 100) {
    throw new Error(`${label} must contain at most 100 entries.`);
  }
  return Object.freeze(
    value.map((entry, index) => assertNonEmptyText(entry, `${label} entry ${index + 1}`, 2_000)),
  );
}

function nullableIndex(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`${label} must be a non-negative safe integer or null.`);
  }
  return value as number;
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.prototype.toString.call(value) !== '[object Object]') {
    throw new Error(`${label} must be a plain object.`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== 'string' ||
      key === '__proto__' ||
      key === 'prototype' ||
      key === 'constructor'
    ) {
      throw new Error(`${label} contains an unsafe object key.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error(`${label}.${key} must be an ordinary data property.`);
    }
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  input: Record<string, unknown>,
  allowedKeys: readonly string[],
  label: string,
): void {
  const allowed = new Set(allowedKeys);
  const unknown = Object.keys(input).filter((key) => !allowed.has(key));
  if (unknown.length > 0)
    throw new Error(`${label} contains unsupported field(s): ${unknown.sort().join(', ')}.`);
}

function crsKey(value: OperationalCrsReference): string {
  return `${value.identifier}|${value.kind}|${value.axisOrder}`;
}

function defaultId(prefix: string): string {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 0x1_0000_0000).toString(36)}`;
}

function invalid<T>(message: string): T {
  throw new Error(message);
}
