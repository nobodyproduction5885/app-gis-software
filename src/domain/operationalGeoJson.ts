import { assertIsoTimestamp, copyAndFreezeJson } from './immutable';
import {
  DEFAULT_OPERATIONAL_LIMITATION,
  OPERATIONAL_FEATURE_BUDGETS,
  createOperationalFeature,
  createOperationalFeatureLayer,
  deterministicOperationalId,
  fingerprintOperationalGeometry,
  normalizeCrsReference,
  normalizeOperationalGeometry,
  operationalPropertyBytes,
  operationalGeometryCoordinates,
  rebindValidatedOperationalImportFeature,
  validateOperationalFeatureCollections,
  type OperationalCrsReference,
  type OperationalFeature,
  type OperationalFeatureLayer,
  type OperationalGeometry,
  type OperationalGeometryKind,
  type OperationalProperties,
  type OperationalPropertyValue,
  type OperationalTransformMetadata,
} from './operationalFeature';
import {
  estimateOperationalImportAllocationBytes,
  estimateOperationalStoredAllocationBytes,
  measureOperationalMetadata,
  type OperationalMetadataUsage,
} from './operationalPolicy';
import { normalizeOperationalTransformMetadata } from './operationalProjectionContract';
import { fingerprintBytes } from './provenance';
import { sha256Bytes } from './sha256';
import {
  WGS84_CRS,
  createProjectionPlan,
  equivalentOperationalCrs,
  projectOperationalCrs,
  transformOperationalGeometry,
} from './projectionAdapter';
import type { DomainFactories } from './records';
import type { LandProject } from './project';

export type GeoJsonSourceContract = 'rfc7946-wgs84' | 'matching-project-crs';
export type OperationalImportCollisionStrategy = 'reject' | 'replace-layer' | 'keep-both';

export interface OperationalImportContext {
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly projectContentRevision: number;
  readonly projectCrs: OperationalCrsReference;
  readonly existingLayerIds?: readonly string[];
  readonly existingFeatureIds?: readonly string[];
  readonly existingProjectCoordinateCount?: number;
  readonly existingSourceCoordinateCount?: number;
  readonly existingTotalStoredCoordinateCount?: number;
  readonly existingPropertyBytes?: number;
  readonly existingMetadataBytes?: number;
  readonly existingMetadataStructuralBytes?: number;
  readonly existingFeatureCount?: number;
  readonly existingLayerCount?: number;
}

export interface OperationalImportBudgetSummary {
  readonly fileBytes: number;
  readonly decodedBytes: number;
  readonly decodedCodeUnits: number;
  readonly sourceFeatureCount: number;
  readonly normalizedFeatureCount: number;
  readonly projectCoordinateCount: number;
  readonly sourceCoordinateCount: number;
  readonly totalStoredCoordinateCount: number;
  readonly propertyBytes: number;
  readonly metadataBytes: number;
  readonly metadataStructuralBytes: number;
  readonly estimatedDecodedAllocationBytes: number;
  readonly maximumFileBytes: number;
  readonly maximumFeatures: number;
  readonly maximumProjectCoordinates: number;
  readonly maximumSourceCoordinates: number;
  readonly maximumTotalStoredCoordinates: number;
  readonly maximumDecodedAllocationBytes: number;
  readonly maximumPropertyBytes: number;
}

export interface OperationalImportCandidate {
  readonly stableId: string;
  readonly sourceFeatureIndex: number;
  readonly sourcePartIndex: number | null;
  readonly sourceGeometry: OperationalGeometry;
  readonly projectGeometry: OperationalGeometry;
  readonly sourceGeometryFingerprint: string;
  readonly projectGeometryFingerprint: string;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly status: OperationalFeature['status'];
  readonly tags: readonly string[];
  readonly properties: OperationalProperties;
  readonly warnings: readonly string[];
}

export interface OperationalGeoJsonImportReview {
  readonly reviewId: string;
  readonly format: 'GeoJSON FeatureCollection';
  readonly filename: string;
  readonly sourceFingerprint: string;
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly projectContentRevision: number;
  readonly sourceContract: GeoJsonSourceContract;
  readonly sourceCrs: OperationalCrsReference;
  readonly projectCrs: OperationalCrsReference;
  readonly transform: OperationalTransformMetadata;
  readonly reprojectionRequired: boolean;
  readonly transformDescription: string;
  readonly sourceFeatureCount: number;
  readonly normalizedFeatureCount: number;
  readonly geometryCounts: Readonly<Record<OperationalGeometryKind, number>>;
  readonly bounds: readonly [number, number, number, number];
  readonly categories: readonly string[];
  readonly retainedPropertyNames: readonly string[];
  readonly omittedPropertyNames: readonly string[];
  readonly collisions: readonly string[];
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
  readonly budget: OperationalImportBudgetSummary;
  readonly layerId: string;
  readonly candidates: readonly OperationalImportCandidate[];
}

export interface OperationalGeoJsonImportCommit {
  readonly layer: OperationalFeatureLayer;
  readonly features: readonly OperationalFeature[];
  readonly replaceLayerIds: readonly string[];
  readonly reviewId: string;
}

export interface BuildOperationalGeoJsonReviewOptions {
  readonly filename: string;
  readonly bytes: Uint8Array | ArrayBuffer;
  readonly sourceContract: GeoJsonSourceContract;
  readonly context: OperationalImportContext;
  readonly signal?: AbortSignal;
  readonly deadlineMs?: number;
  readonly now?: () => number;
  readonly onSourceFingerprint?: (sourceFingerprint: string) => void;
}

export interface CommitOperationalGeoJsonReviewOptions {
  readonly review: OperationalGeoJsonImportReview;
  readonly context: OperationalImportContext;
  readonly collisionStrategy: OperationalImportCollisionStrategy;
  readonly importedAt: string;
  readonly layerName?: string;
  readonly factories?: DomainFactories;
}

export interface OperationalGeoJsonExport {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly featureCount: number;
  readonly targetCrs: OperationalCrsReference;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface ExportOperationalGeoJsonOptions {
  readonly layers: readonly OperationalFeatureLayer[];
  readonly features: readonly OperationalFeature[];
  readonly projectCrs: OperationalCrsReference;
  readonly selectedLayerIds?: readonly string[];
  readonly selectedFeatureIds?: readonly string[];
  readonly target: 'project-crs' | 'wgs84';
  readonly filename?: string;
  readonly generatedAt: string;
  readonly sourceProjectUpdatedAt: string;
}

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });
const TEXT_ENCODER = new TextEncoder();
const DEFAULT_DEADLINE_MS = 10_000;
const TRUSTED_IMPORT_REVIEWS = new WeakSet<object>();
const VERIFIED_WORKER_CANDIDATES = new WeakMap<object, OperationalFeature>();
const FINGERPRINT = /^fnv1a64:[0-9a-f]{16}$/;
const RESERVED_LTW_PROPERTIES = Object.freeze([
  'ltwFeatureId',
  'ltwLayerId',
  'ltwLayerName',
  'ltwName',
  'ltwDescription',
  'ltwCategory',
  'ltwStatus',
  'ltwTags',
  'ltwGeometryFingerprint',
  'ltwSourceGeometryFingerprint',
  'ltwProvenance',
] as const);

export function buildOperationalGeoJsonImportReview(
  options: BuildOperationalGeoJsonReviewOptions,
): OperationalGeoJsonImportReview {
  const context = normalizeOperationalImportContext(options.context);
  const startedAt = (options.now ?? performanceNow)();
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > 60_000) {
    throw new Error('Operational import deadline must be between 1 and 60,000 milliseconds.');
  }
  checkCancelled(options.signal);
  const filename = safeFilename(options.filename);
  const source =
    options.bytes instanceof Uint8Array ? options.bytes : new Uint8Array(options.bytes);
  if (source.byteLength === 0 || source.byteLength > OPERATIONAL_FEATURE_BUDGETS.maximumFileBytes) {
    throw new Error(
      `GeoJSON file bytes must be between 1 and ${OPERATIONAL_FEATURE_BUDGETS.maximumFileBytes.toLocaleString()}.`,
    );
  }
  const preparseAllocation = estimateOperationalImportAllocationBytes({
    fileBytes: source.byteLength,
    decodedCodeUnits: source.byteLength,
    projectCoordinateCount: 0,
    sourceCoordinateCount: 0,
    propertyBytes: 0,
    metadataBytes: 0,
    metadataStructuralBytes: 0,
    featureCount: 0,
  });
  if (preparseAllocation > OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes) {
    throw new Error('GeoJSON decoded allocation would exceed the bounded import budget.');
  }
  const sourceFingerprint = fingerprintBytes(source);
  options.onSourceFingerprint?.(sourceFingerprint);
  let text: string;
  try {
    text = TEXT_DECODER.decode(source);
  } catch (error) {
    throw new Error(
      `GeoJSON file is not valid UTF-8: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
  checkDeadline(startedAt, deadlineMs, options.now);
  checkCancelled(options.signal);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `GeoJSON is malformed JSON: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
  assertSafeJsonTree(parsed, 'GeoJSON', 0);
  checkDeadline(startedAt, deadlineMs, options.now);

  const root = plainRecord(parsed, 'GeoJSON root');
  if (root.type !== 'FeatureCollection' || !Array.isArray(root.features)) {
    throw new Error('Operational import requires one GeoJSON FeatureCollection.');
  }
  if (root.features.length > OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject) {
    throw new Error('GeoJSON source feature count exceeds the project feature budget.');
  }
  const sourceCrs =
    options.sourceContract === 'rfc7946-wgs84'
      ? WGS84_CRS
      : normalizeCrsReference(context.projectCrs);
  const projectCrs = normalizeCrsReference(context.projectCrs);
  if (
    options.sourceContract === 'rfc7946-wgs84' &&
    Object.prototype.hasOwnProperty.call(root, 'crs')
  ) {
    throw new Error(
      'RFC 7946 GeoJSON must not use a legacy crs member; WGS84 longitude/latitude is explicit.',
    );
  }
  const projection = createProjectionPlan(sourceCrs, projectCrs);
  if (projection.status === 'unsupported') throw new Error(projection.reason);

  const retainedNames = new Set<string>();
  const omittedNames = new Set<string>();
  const warnings: string[] = [];
  const candidates: OperationalImportCandidate[] = [];
  const geometryCounts: Record<OperationalGeometryKind, number> = {
    Point: 0,
    LineString: 0,
    Polygon: 0,
  };
  const categories = new Set<string>();
  let projectCoordinateCount = 0;
  let sourceCoordinateCount = 0;
  let propertyBytes = 0;
  const bounds = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];

  for (
    let sourceFeatureIndex = 0;
    sourceFeatureIndex < root.features.length;
    sourceFeatureIndex += 1
  ) {
    checkDeadline(startedAt, deadlineMs, options.now);
    checkCancelled(options.signal);
    const feature = plainRecord(
      root.features[sourceFeatureIndex],
      `GeoJSON feature ${sourceFeatureIndex + 1}`,
    );
    if (feature.type !== 'Feature')
      throw new Error(`GeoJSON feature ${sourceFeatureIndex + 1} has an unsupported type.`);
    if (feature.geometry === null)
      throw new Error(`GeoJSON feature ${sourceFeatureIndex + 1} has null geometry.`);
    const normalizedParts = normalizeGeoJsonGeometry(feature.geometry, sourceFeatureIndex);
    const propertiesReview = reviewProperties(feature.properties, sourceFeatureIndex);
    propertiesReview.retainedNames.forEach((name) => retainedNames.add(name));
    propertiesReview.omittedNames.forEach((name) => omittedNames.add(name));
    propertyBytes += propertiesReview.propertyBytes * normalizedParts.length;
    if (propertyBytes > OPERATIONAL_FEATURE_BUDGETS.maximumAggregatePropertyBytes) {
      throw new Error('GeoJSON properties exceed the aggregate project byte budget.');
    }
    for (let partIndex = 0; partIndex < normalizedParts.length; partIndex += 1) {
      const sourceGeometry = normalizedParts[partIndex];
      const coordinates = operationalGeometryCoordinates(sourceGeometry);
      sourceCoordinateCount += coordinates.length;
      for (const [x, y] of coordinates) {
        validateSourceCoordinate([x, y], sourceCrs);
        bounds[0] = Math.min(bounds[0], x);
        bounds[1] = Math.min(bounds[1], y);
        bounds[2] = Math.max(bounds[2], x);
        bounds[3] = Math.max(bounds[3], y);
      }
      const projectGeometry = transformOperationalGeometry(sourceGeometry, projection.metadata);
      projectCoordinateCount += operationalGeometryCoordinates(projectGeometry).length;
      assertImportBudgets(
        context,
        projectCoordinateCount,
        sourceCoordinateCount,
        propertyBytes,
        candidates.length + 1,
        source.byteLength,
        text.length,
      );
      geometryCounts[sourceGeometry.type] += 1;
      categories.add(propertiesReview.category);
      const partWarnings = [...propertiesReview.warnings];
      if (normalizedParts.length > 1) {
        partWarnings.push(
          `Source feature ${sourceFeatureIndex + 1} was deterministically expanded into ${normalizedParts.length} ${sourceGeometry.type} features.`,
        );
      }
      candidates.push(
        copyAndFreezeJson({
          stableId: deterministicOperationalId(
            'operational-feature',
            `${sourceFingerprint}|${sourceFeatureIndex}|${partIndex}|${fingerprintOperationalGeometry(sourceGeometry)}`,
          ),
          sourceFeatureIndex,
          sourcePartIndex: normalizedParts.length === 1 ? null : partIndex,
          sourceGeometry,
          projectGeometry,
          sourceGeometryFingerprint: fingerprintOperationalGeometry(sourceGeometry),
          projectGeometryFingerprint: fingerprintOperationalGeometry(projectGeometry),
          name:
            normalizedParts.length === 1
              ? propertiesReview.name
              : `${propertiesReview.name} (${partIndex + 1}/${normalizedParts.length})`,
          description: propertiesReview.description,
          category: propertiesReview.category,
          status: propertiesReview.status,
          tags: propertiesReview.tags,
          properties: propertiesReview.properties,
          warnings: partWarnings,
        }),
      );
    }
  }
  if (candidates.length === 0)
    throw new Error('GeoJSON FeatureCollection contains no supported features.');
  if (candidates.length > OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject) {
    throw new Error('Normalized GeoJSON features exceed the project feature budget.');
  }
  const layerId = deterministicOperationalId('operational-layer', sourceFingerprint);
  const existingLayerIds = new Set(options.context.existingLayerIds ?? []);
  const existingFeatureIds = new Set(options.context.existingFeatureIds ?? []);
  const collisions = [
    ...(existingLayerIds.has(layerId) ? [layerId] : []),
    ...candidates
      .filter((candidate) => existingFeatureIds.has(candidate.stableId))
      .map((candidate) => candidate.stableId),
  ];
  if (root.features.length !== candidates.length) {
    warnings.push(
      `${root.features.length.toLocaleString()} source features normalized to ${candidates.length.toLocaleString()} stable point/line/polygon features.`,
    );
  }
  const reviewId = deterministicOperationalId(
    'operational-review',
    `${context.projectId}|${context.projectSessionGeneration}|${context.projectContentRevision}|${sourceFingerprint}|${options.sourceContract}`,
  );
  const reviewContents = {
    reviewId,
    format: 'GeoJSON FeatureCollection' as const,
    filename,
    sourceFingerprint,
    projectId: context.projectId,
    projectSessionGeneration: context.projectSessionGeneration,
    projectContentRevision: context.projectContentRevision,
    sourceContract: options.sourceContract,
    sourceCrs,
    projectCrs,
    transform: projection.metadata,
    reprojectionRequired: !equivalentOperationalCrs(sourceCrs, projectCrs),
    transformDescription: projection.description,
    sourceFeatureCount: root.features.length,
    normalizedFeatureCount: candidates.length,
    geometryCounts,
    bounds: bounds as [number, number, number, number],
    categories: [...categories].sort((left, right) => left.localeCompare(right)),
    retainedPropertyNames: [...retainedNames].sort((left, right) => left.localeCompare(right)),
    omittedPropertyNames: [...omittedNames].sort((left, right) => left.localeCompare(right)),
    collisions: [...new Set(collisions)].sort((left, right) => left.localeCompare(right)),
    warnings,
    limitations: [DEFAULT_OPERATIONAL_LIMITATION],
    layerId,
    candidates,
  };
  const metadata = measureOperationalMetadata(reviewContents);
  assertImportBudgets(
    context,
    projectCoordinateCount,
    sourceCoordinateCount,
    propertyBytes,
    candidates.length,
    source.byteLength,
    text.length,
    metadata,
  );
  const estimatedDecodedAllocationBytes = combinedDecodedAllocation(
    context,
    source.byteLength,
    text.length,
    projectCoordinateCount,
    sourceCoordinateCount,
    propertyBytes,
    candidates.length,
    metadata,
  );
  const review = copyAndFreezeJson({
    ...reviewContents,
    budget: {
      fileBytes: source.byteLength,
      decodedBytes: TEXT_ENCODER.encode(text).byteLength,
      decodedCodeUnits: text.length,
      sourceFeatureCount: root.features.length,
      normalizedFeatureCount: candidates.length,
      projectCoordinateCount: context.existingProjectCoordinateCount + projectCoordinateCount,
      sourceCoordinateCount: context.existingSourceCoordinateCount + sourceCoordinateCount,
      totalStoredCoordinateCount:
        context.existingTotalStoredCoordinateCount + projectCoordinateCount + sourceCoordinateCount,
      propertyBytes: context.existingPropertyBytes + propertyBytes,
      metadataBytes: context.existingMetadataBytes + metadata.metadataBytes,
      metadataStructuralBytes:
        context.existingMetadataStructuralBytes + metadata.metadataStructuralBytes,
      estimatedDecodedAllocationBytes,
      maximumFileBytes: OPERATIONAL_FEATURE_BUDGETS.maximumFileBytes,
      maximumFeatures: OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject,
      maximumProjectCoordinates: OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates,
      maximumSourceCoordinates:
        OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates,
      maximumTotalStoredCoordinates: OPERATIONAL_FEATURE_BUDGETS.maximumTotalStoredCoordinates,
      maximumDecodedAllocationBytes:
        OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes,
      maximumPropertyBytes: OPERATIONAL_FEATURE_BUDGETS.maximumAggregatePropertyBytes,
    },
  });
  TRUSTED_IMPORT_REVIEWS.add(review);
  return review;
}

/**
 * Time-sliced final admission for a structured-cloned result from the static import worker.
 * It rechecks binding, exact source transformation, canonical geometry/fingerprints, IDs,
 * transform plan, and every budget without repeating JSON parsing on one blocking renderer task.
 */
export async function admitOperationalGeoJsonImportWorkerReview(
  value: unknown,
  contextInput: OperationalImportContext,
  isCancelled: () => boolean = () => false,
): Promise<OperationalGeoJsonImportReview> {
  const context = normalizeOperationalImportContext(contextInput);
  const raw = plainRecord(value, 'Operational import worker review');
  const candidateInputs = raw.candidates;
  const header = copyAndFreezeJson({
    reviewId: raw.reviewId,
    format: raw.format,
    filename: raw.filename,
    sourceFingerprint: raw.sourceFingerprint,
    projectId: raw.projectId,
    projectSessionGeneration: raw.projectSessionGeneration,
    projectContentRevision: raw.projectContentRevision,
    sourceContract: raw.sourceContract,
    sourceCrs: raw.sourceCrs,
    projectCrs: raw.projectCrs,
    transform: raw.transform,
    reprojectionRequired: raw.reprojectionRequired,
    transformDescription: raw.transformDescription,
    sourceFeatureCount: raw.sourceFeatureCount,
    normalizedFeatureCount: raw.normalizedFeatureCount,
    geometryCounts: raw.geometryCounts,
    bounds: raw.bounds,
    categories: raw.categories,
    retainedPropertyNames: raw.retainedPropertyNames,
    omittedPropertyNames: raw.omittedPropertyNames,
    collisions: raw.collisions,
    warnings: raw.warnings,
    limitations: raw.limitations,
    budget: raw.budget,
    layerId: raw.layerId,
  }) as Omit<OperationalGeoJsonImportReview, 'candidates'>;
  if (
    header.format !== 'GeoJSON FeatureCollection' ||
    safeFilename(header.filename) !== header.filename ||
    typeof header.sourceFingerprint !== 'string' ||
    !FINGERPRINT.test(header.sourceFingerprint) ||
    (header.sourceContract !== 'rfc7946-wgs84' && header.sourceContract !== 'matching-project-crs')
  ) {
    throw new Error('Operational import worker review identity is invalid.');
  }
  if (
    header.projectId !== context.projectId ||
    header.projectSessionGeneration !== context.projectSessionGeneration ||
    header.projectContentRevision !== context.projectContentRevision
  ) {
    throw new Error('Operational import worker review is stale for the active project revision.');
  }
  const sourceCrs = normalizeCrsReference(header.sourceCrs);
  const projectCrs = normalizeCrsReference(header.projectCrs);
  const transform = normalizeOperationalTransformMetadata(header.transform);
  if (
    crsKey(sourceCrs) !== crsKey(transform.sourceCrs) ||
    crsKey(projectCrs) !== crsKey(transform.targetCrs) ||
    crsKey(projectCrs) !== crsKey(context.projectCrs)
  ) {
    throw new Error('Operational import worker review CRS binding is invalid.');
  }
  if (
    !Array.isArray(candidateInputs) ||
    candidateInputs.length === 0 ||
    candidateInputs.length > OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject
  ) {
    throw new Error('Operational import worker review contains no candidates.');
  }
  const candidateIds = new Set<string>();
  const candidates: OperationalImportCandidate[] = [];
  let sliceStartedAt = performanceNow();
  for (let index = 0; index < candidateInputs.length; index += 1) {
    if (isCancelled()) throw cancellationError();
    const candidate = plainRecord(
      candidateInputs[index],
      `Operational import worker candidate ${index + 1}`,
    ) as unknown as OperationalImportCandidate;
    if (
      !Number.isSafeInteger(candidate.sourceFeatureIndex) ||
      candidate.sourceFeatureIndex < 0 ||
      (candidate.sourcePartIndex !== null &&
        (!Number.isSafeInteger(candidate.sourcePartIndex) || candidate.sourcePartIndex < 0))
    ) {
      throw new Error(`Operational import worker candidate ${index + 1} lineage is invalid.`);
    }
    const verified = createOperationalFeature({
      id: candidate.stableId,
      layerId: header.layerId,
      geometry: candidate.projectGeometry,
      sourceGeometry: candidate.sourceGeometry,
      geometryFingerprint: candidate.projectGeometryFingerprint,
      sourceGeometryFingerprint: candidate.sourceGeometryFingerprint,
      category: candidate.category,
      name: candidate.name,
      description: candidate.description,
      status: candidate.status,
      tags: candidate.tags,
      properties: candidate.properties,
      styleOverride: {},
      provenance: {
        classification: 'Imported',
        sourceFeatureIndex: candidate.sourceFeatureIndex,
        sourcePartIndex: candidate.sourcePartIndex,
        warnings: candidate.warnings,
        limitations: header.limitations,
        editLineage: null,
      },
      transform,
      createdAt: '2000-01-01T00:00:00.000Z',
      updatedAt: '2000-01-01T00:00:00.000Z',
    });
    const partIndex = candidate.sourcePartIndex ?? 0;
    const expectedId = deterministicOperationalId(
      'operational-feature',
      `${header.sourceFingerprint}|${candidate.sourceFeatureIndex}|${partIndex}|${verified.sourceGeometryFingerprint}`,
    );
    if (candidate.stableId !== expectedId || candidateIds.has(candidate.stableId)) {
      throw new Error(`Operational import worker candidate ${index + 1} stable ID is invalid.`);
    }
    candidateIds.add(candidate.stableId);
    const verifiedCandidate = Object.freeze({
      stableId: verified.id,
      sourceFeatureIndex: candidate.sourceFeatureIndex,
      sourcePartIndex: candidate.sourcePartIndex,
      sourceGeometry: verified.sourceGeometry!,
      projectGeometry: verified.geometry,
      sourceGeometryFingerprint: verified.sourceGeometryFingerprint!,
      projectGeometryFingerprint: verified.geometryFingerprint,
      name: verified.name,
      description: verified.description,
      category: verified.category,
      status: verified.status,
      tags: verified.tags,
      properties: verified.properties,
      warnings: verified.provenance.warnings,
    });
    VERIFIED_WORKER_CANDIDATES.set(verifiedCandidate, verified);
    candidates.push(verifiedCandidate);
    if (performanceNow() - sliceStartedAt >= 8 && index + 1 < candidateInputs.length) {
      await yieldToRenderer();
      sliceStartedAt = performanceNow();
    }
  }
  const review = Object.freeze({
    ...header,
    sourceCrs,
    projectCrs,
    transform,
    candidates: Object.freeze(candidates),
  });
  if (
    review.normalizedFeatureCount !== review.candidates.length ||
    review.layerId !== deterministicOperationalId('operational-layer', review.sourceFingerprint) ||
    review.reviewId !==
      deterministicOperationalId(
        'operational-review',
        `${context.projectId}|${context.projectSessionGeneration}|${context.projectContentRevision}|${review.sourceFingerprint}|${review.sourceContract}`,
      )
  ) {
    throw new Error('Operational import worker review deterministic identity is invalid.');
  }
  assertReviewBudgetBinding(review, context);
  TRUSTED_IMPORT_REVIEWS.add(review);
  return review;
}

export function commitOperationalGeoJsonImportReview(
  options: CommitOperationalGeoJsonReviewOptions,
): OperationalGeoJsonImportCommit {
  const { review, context } = options;
  if (!TRUSTED_IMPORT_REVIEWS.has(review)) {
    throw new Error(
      'Operational import review was not admitted from the bounded static worker or local validator.',
    );
  }
  const normalizedContext = normalizeOperationalImportContext(context);
  if (
    review.projectId !== normalizedContext.projectId ||
    review.projectSessionGeneration !== normalizedContext.projectSessionGeneration ||
    review.projectContentRevision !== normalizedContext.projectContentRevision
  ) {
    throw new Error(
      'Operational import review is stale; the active project/session/revision changed.',
    );
  }
  if (options.collisionStrategy === 'reject' && review.collisions.length > 0) {
    throw new Error(
      'Operational import has stable-ID collisions that require an explicit handling choice.',
    );
  }
  assertReviewBudgetBinding(review, normalizedContext);
  const existingLayerIds = new Set(normalizedContext.existingLayerIds);
  const existingFeatureIds = new Set(normalizedContext.existingFeatureIds);
  const replaceLayerIds =
    options.collisionStrategy === 'replace-layer' && existingLayerIds.has(review.layerId)
      ? [review.layerId]
      : [];
  const keepBoth = options.collisionStrategy === 'keep-both';
  const layerId = keepBoth
    ? (options.factories?.id?.() ??
      deterministicOperationalId(
        'operational-layer-copy',
        `${review.reviewId}|${options.importedAt}`,
      ))
    : review.layerId;
  const features = review.candidates.map((candidate) => {
    const id =
      keepBoth && existingFeatureIds.has(candidate.stableId)
        ? (options.factories?.id?.() ??
          deterministicOperationalId(
            'operational-feature-copy',
            `${candidate.stableId}|${options.importedAt}`,
          ))
        : candidate.stableId;
    const verifiedFeature = VERIFIED_WORKER_CANDIDATES.get(candidate);
    if (verifiedFeature) {
      return rebindValidatedOperationalImportFeature({
        feature: verifiedFeature,
        id,
        layerId,
        createdAt: options.importedAt,
        updatedAt: options.importedAt,
      });
    }
    return createOperationalFeature({
      id,
      layerId,
      geometry: candidate.projectGeometry,
      sourceGeometry: candidate.sourceGeometry,
      geometryFingerprint: candidate.projectGeometryFingerprint,
      sourceGeometryFingerprint: candidate.sourceGeometryFingerprint,
      category: candidate.category,
      name: candidate.name,
      description: candidate.description,
      status: candidate.status,
      tags: candidate.tags,
      properties: candidate.properties,
      styleOverride: {},
      provenance: {
        classification: 'Imported',
        sourceFeatureIndex: candidate.sourceFeatureIndex,
        sourcePartIndex: candidate.sourcePartIndex,
        warnings: candidate.warnings,
        limitations: review.limitations,
        editLineage: null,
      },
      transform: review.transform,
      createdAt: options.importedAt,
      updatedAt: options.importedAt,
    });
  });
  const layer = createOperationalFeatureLayer({
    id: layerId,
    name: options.layerName?.trim() || filenameStem(review.filename),
    description: `Imported from ${review.filename} after explicit ${review.sourceCrs.identifier} to ${review.projectCrs.identifier} review.`,
    order: 0,
    visible: true,
    style: {},
    source: { format: 'geojson', filename: review.filename, fingerprint: review.sourceFingerprint },
    sourceCrs: review.sourceCrs,
    projectCrs: review.projectCrs,
    transform: review.transform,
    provenance: 'Imported',
    warnings: review.warnings,
    limitations: review.limitations,
    createdAt: options.importedAt,
    updatedAt: options.importedAt,
    featureIds: features.map((feature) => feature.id),
  });
  const admitted = validateOperationalFeatureCollections([layer], features);
  assertImportBudgets(
    normalizedContext,
    admitted.projectCoordinateCount,
    admitted.sourceCoordinateCount,
    admitted.propertyBytes,
    features.length,
    review.budget.fileBytes,
    review.budget.decodedCodeUnits,
    admitted,
  );
  return Object.freeze({
    layer,
    features: Object.freeze(features),
    replaceLayerIds: Object.freeze(replaceLayerIds),
    reviewId: review.reviewId,
  });
}

/** Build review and commit budgets from the same admitted project ledger. */
export function operationalImportContextForProject(
  project: LandProject,
  projectSessionGeneration: number,
  projectContentRevision: number,
): OperationalImportContext {
  const counts = validateOperationalFeatureCollections(
    project.operationalFeatureLayers,
    project.operationalFeatures,
  );
  return {
    projectId: project.id,
    projectSessionGeneration,
    projectContentRevision,
    projectCrs: projectOperationalCrs(project.spatialReference),
    existingLayerIds: counts.layers.map((layer) => layer.id),
    existingFeatureIds: counts.features.map((feature) => feature.id),
    existingProjectCoordinateCount: counts.projectCoordinateCount,
    existingSourceCoordinateCount: counts.sourceCoordinateCount,
    existingTotalStoredCoordinateCount: counts.totalStoredCoordinateCount,
    existingPropertyBytes: counts.propertyBytes,
    existingMetadataBytes: counts.metadataBytes,
    existingMetadataStructuralBytes: counts.metadataStructuralBytes,
    existingFeatureCount: counts.features.length,
    existingLayerCount: counts.layers.length,
  };
}

/** Pure preparation stays with the lazy import module; the state owner guards links and commits. */
export function prepareOperationalGeoJsonProjectCommit(
  project: LandProject,
  projectSessionGeneration: number,
  projectContentRevision: number,
  options: Omit<CommitOperationalGeoJsonReviewOptions, 'context'>,
) {
  const commit = commitOperationalGeoJsonImportReview({
    ...options,
    context: operationalImportContextForProject(
      project,
      projectSessionGeneration,
      projectContentRevision,
    ),
  });
  const replacedLayerIds = new Set(commit.replaceLayerIds);
  const replacedFeatureIds = new Set(
    project.operationalFeatures
      .filter((feature) => replacedLayerIds.has(feature.layerId))
      .map((feature) => feature.id),
  );
  const incomingFeatureIds = new Set(commit.features.map((feature) => feature.id));
  for (const feature of commit.features) {
    if (
      project.operationalFeatures.some(
        (candidate) => candidate.id === feature.id && !replacedFeatureIds.has(candidate.id),
      )
    ) {
      throw new Error(
        `Imported operational feature ${feature.id} collides outside the replaced layer.`,
      );
    }
  }
  const retainedLayers = project.operationalFeatureLayers.filter(
    (layer) => !replacedLayerIds.has(layer.id),
  );
  const replacedOrder = project.operationalFeatureLayers.find((layer) =>
    replacedLayerIds.has(layer.id),
  )?.order;
  const insertionIndex = Math.min(replacedOrder ?? retainedLayers.length, retainedLayers.length);
  const ordered = [...retainedLayers];
  ordered.splice(insertionIndex, 0, commit.layer);
  const layers = ordered.map((layer, order) =>
    layer.order === order
      ? layer
      : createOperationalFeatureLayer({ ...layer, order, updatedAt: options.importedAt }),
  );
  const features = [
    ...project.operationalFeatures.filter((feature) => !replacedFeatureIds.has(feature.id)),
    ...commit.features,
  ];
  return {
    layers,
    features,
    removedFeatureIds: new Set([...replacedFeatureIds].filter((id) => !incomingFeatureIds.has(id))),
    selectedLayerId: commit.layer.id,
    selectedFeatureId: commit.features[0]?.id ?? null,
  };
}

export function exportOperationalGeoJson(
  options: ExportOperationalGeoJsonOptions,
): OperationalGeoJsonExport {
  const admitted = validateOperationalFeatureCollections(options.layers, options.features);
  const generatedAt = assertExportTimestamp(options.generatedAt, 'GeoJSON generated timestamp');
  const sourceProjectUpdatedAt = assertExportTimestamp(
    options.sourceProjectUpdatedAt,
    'GeoJSON source-project timestamp',
  );
  const projectCrs = normalizeCrsReference(options.projectCrs);
  for (const layer of admitted.layers) {
    if (
      layer.featureIds.length > 0 &&
      (!layer.projectCrs || !equivalentOperationalCrs(layer.projectCrs, projectCrs))
    ) {
      throw new Error('Operational export layer must use the exact project CRS semantics.');
    }
  }
  const targetCrs = options.target === 'wgs84' ? WGS84_CRS : projectCrs;
  const projection = createProjectionPlan(projectCrs, targetCrs);
  if (projection.status === 'unsupported') throw new Error(projection.reason);
  const selectedLayers = new Set(
    options.selectedLayerIds ?? admitted.layers.map((layer) => layer.id),
  );
  const selectedFeatures = options.selectedFeatureIds ? new Set(options.selectedFeatureIds) : null;
  const featureById = new Map(admitted.features.map((feature) => [feature.id, feature]));
  const ordered: Array<{ layer: OperationalFeatureLayer; feature: OperationalFeature }> = [];
  for (const layer of [...admitted.layers].sort(
    (left, right) => left.order - right.order || left.id.localeCompare(right.id),
  )) {
    if (!selectedLayers.has(layer.id)) continue;
    for (const id of layer.featureIds) {
      if (selectedFeatures && !selectedFeatures.has(id)) continue;
      const feature = featureById.get(id);
      if (!feature || feature.layerId !== layer.id)
        throw new Error(`Operational export feature ${id} is missing or mislinked.`);
      ordered.push({ layer, feature });
    }
  }
  if (ordered.length === 0) throw new Error('Operational export selection contains no features.');
  for (const { feature } of ordered) {
    const collisions = Object.keys(feature.properties).filter((key) =>
      RESERVED_LTW_PROPERTIES.includes(key as (typeof RESERVED_LTW_PROPERTIES)[number]),
    );
    if (collisions.length > 0) {
      throw new Error(
        `Operational export properties collide with reserved LTW metadata: ${collisions.sort().join(', ')}.`,
      );
    }
  }
  const warnings = [
    ...new Set(
      ordered.flatMap(({ layer, feature }) => [...layer.warnings, ...feature.provenance.warnings]),
    ),
  ];
  const limitations = [DEFAULT_OPERATIONAL_LIMITATION];
  const payload = {
    type: 'FeatureCollection',
    ltw: {
      schemaVersion: 2,
      generatedAt,
      sourceProjectUpdatedAt,
      projectCrs,
      targetCrs,
      transform: projection.metadata,
      warnings,
      limitations,
    },
    features: ordered.map(({ layer, feature }) => ({
      type: 'Feature',
      id: feature.id,
      geometry: transformOperationalGeometry(feature.geometry, projection.metadata),
      properties: {
        ...feature.properties,
        ltwFeatureId: feature.id,
        ltwLayerId: layer.id,
        ltwLayerName: layer.name,
        ltwName: feature.name,
        ltwDescription: feature.description,
        ltwCategory: feature.category,
        ltwStatus: feature.status,
        ltwTags: feature.tags,
        ltwGeometryFingerprint: feature.geometryFingerprint,
        ltwSourceGeometryFingerprint: feature.sourceGeometryFingerprint,
        ltwProvenance: feature.provenance.classification,
      },
    })),
  };
  const serialized = `${stableStringify(payload)}\n`;
  const bytes = TEXT_ENCODER.encode(serialized);
  if (bytes.byteLength > OPERATIONAL_FEATURE_BUDGETS.maximumFileBytes) {
    throw new Error('Deterministic GeoJSON export exceeds the operational file-byte budget.');
  }
  return Object.freeze({
    filename: safeExportFilename(options.filename ?? 'operational-features.geojson'),
    bytes,
    sha256: sha256Bytes(bytes),
    featureCount: ordered.length,
    targetCrs,
    warnings: Object.freeze(warnings),
    limitations: Object.freeze(limitations),
  });
}

function normalizeGeoJsonGeometry(
  value: unknown,
  featureIndex: number,
): readonly OperationalGeometry[] {
  const geometry = plainRecord(value, `GeoJSON feature ${featureIndex + 1} geometry`);
  const type = geometry.type;
  if (type === 'GeometryCollection') throw new Error('GeoJSON GeometryCollection is unsupported.');
  if (type === 'Point' || type === 'LineString' || type === 'Polygon') {
    return Object.freeze([
      normalizeOperationalGeometry({ type, coordinates: geometry.coordinates }),
    ]);
  }
  if (type === 'MultiPoint') {
    if (!Array.isArray(geometry.coordinates))
      throw new Error('GeoJSON MultiPoint coordinates must be an array.');
    return Object.freeze(
      geometry.coordinates.map((coordinates) =>
        normalizeOperationalGeometry({ type: 'Point', coordinates }),
      ),
    );
  }
  if (type === 'MultiLineString') {
    if (!Array.isArray(geometry.coordinates))
      throw new Error('GeoJSON MultiLineString coordinates must be an array.');
    return Object.freeze(
      geometry.coordinates.map((coordinates) =>
        normalizeOperationalGeometry({ type: 'LineString', coordinates }),
      ),
    );
  }
  if (type === 'MultiPolygon') {
    if (!Array.isArray(geometry.coordinates))
      throw new Error('GeoJSON MultiPolygon coordinates must be an array.');
    return Object.freeze(
      geometry.coordinates.map((coordinates) =>
        normalizeOperationalGeometry({ type: 'Polygon', coordinates }),
      ),
    );
  }
  throw new Error(`Unsupported GeoJSON geometry type: ${String(type)}.`);
}

function reviewProperties(
  value: unknown,
  featureIndex: number,
): {
  readonly properties: OperationalProperties;
  readonly retainedNames: readonly string[];
  readonly omittedNames: readonly string[];
  readonly propertyBytes: number;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly status: OperationalFeature['status'];
  readonly tags: readonly string[];
  readonly warnings: readonly string[];
} {
  if (value === null || value === undefined) {
    return Object.freeze({
      properties: Object.freeze({}),
      retainedNames: Object.freeze([]),
      omittedNames: Object.freeze([]),
      propertyBytes: 2,
      name: `Feature ${featureIndex + 1}`,
      description: '',
      category: 'custom',
      status: 'active' as const,
      tags: Object.freeze([]),
      warnings: Object.freeze([]),
    });
  }
  const input = plainRecord(value, `GeoJSON feature ${featureIndex + 1} properties`);
  const retained: Record<string, OperationalPropertyValue> = {};
  const omitted: string[] = [];
  const warnings: string[] = [];
  if (
    Object.prototype.hasOwnProperty.call(input, 'ltwTags') &&
    (!Array.isArray(input.ltwTags) || input.ltwTags.some((tag) => typeof tag !== 'string'))
  ) {
    throw new Error(`GeoJSON feature ${featureIndex + 1} ltwTags must be an array of strings.`);
  }
  for (const key of Object.keys(input).sort((left, right) => left.localeCompare(right))) {
    if (RESERVED_LTW_PROPERTIES.includes(key as (typeof RESERVED_LTW_PROPERTIES)[number])) {
      continue;
    }
    const entry = input[key];
    if (
      entry === null ||
      typeof entry === 'string' ||
      typeof entry === 'boolean' ||
      (typeof entry === 'number' && Number.isFinite(entry))
    ) {
      retained[key] = entry;
    } else {
      omitted.push(key);
    }
  }
  if (omitted.length > 0) warnings.push(`Omitted non-scalar properties: ${omitted.join(', ')}.`);
  const semanticName = input.ltwName ?? retained.name;
  const semanticDescription = input.ltwDescription ?? retained.description;
  const semanticCategory = input.ltwCategory ?? retained.category;
  const semanticStatus = input.ltwStatus ?? retained.status;
  const name =
    typeof semanticName === 'string' && semanticName.trim()
      ? semanticName.trim().slice(0, 200)
      : `Feature ${featureIndex + 1}`;
  const description =
    typeof semanticDescription === 'string' ? semanticDescription.trim().slice(0, 20_000) : '';
  const category =
    typeof semanticCategory === 'string' && semanticCategory.trim()
      ? semanticCategory.trim().slice(0, 120)
      : 'custom';
  const statusValues: readonly OperationalFeature['status'][] = [
    'planned',
    'active',
    'inactive',
    'archived',
  ];
  const status = statusValues.includes(semanticStatus as OperationalFeature['status'])
    ? (semanticStatus as OperationalFeature['status'])
    : 'active';
  if (semanticStatus !== undefined && status === 'active' && semanticStatus !== 'active') {
    warnings.push(
      'Unsupported status property was retained as metadata while operational status defaulted to active.',
    );
  }
  const tags = Array.isArray(input.ltwTags)
    ? input.ltwTags
    : typeof retained.tags === 'string'
      ? retained.tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];
  const normalizedFeature = createOperationalFeature({
    id: `property-review-${featureIndex}`,
    layerId: 'property-review-layer',
    geometry: { type: 'Point', coordinates: [0, 0] },
    sourceGeometry: null,
    category,
    name,
    description,
    status,
    tags,
    properties: retained,
    styleOverride: {},
    provenance: {
      classification: 'Observed',
      sourceFeatureIndex: null,
      sourcePartIndex: null,
      warnings: [],
      limitations: [DEFAULT_OPERATIONAL_LIMITATION],
    },
    transform: null,
    createdAt: '2000-01-01T00:00:00.000Z',
    updatedAt: '2000-01-01T00:00:00.000Z',
  });
  const normalized = normalizedFeature.properties;
  return Object.freeze({
    properties: normalized,
    retainedNames: Object.freeze(Object.keys(normalized)),
    omittedNames: Object.freeze(omitted),
    propertyBytes: TEXT_ENCODER.encode(JSON.stringify(normalized)).byteLength,
    name,
    description,
    category,
    status,
    tags: normalizedFeature.tags,
    warnings: Object.freeze(warnings),
  });
}

function validateSourceCoordinate(
  [x, y]: readonly [number, number],
  sourceCrs: OperationalCrsReference,
): void {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new Error('GeoJSON coordinates must be finite.');
  if (sourceCrs.identifier === 'EPSG:4326' && (x < -180 || x > 180 || y < -90 || y > 90)) {
    throw new Error('RFC 7946 longitude/latitude is outside the supported world extent.');
  }
}

function assertSafeJsonTree(value: unknown, path: string, depth: number): void {
  if (depth > 12) throw new Error(`${path} exceeds the supported JSON nesting depth.`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path} contains a non-finite number.`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates * 2) {
      throw new Error(`${path} exceeds the bounded array allocation budget.`);
    }
    value.forEach((entry, index) => assertSafeJsonTree(entry, `${path}[${index}]`, depth + 1));
    return;
  }
  const input = plainRecord(value, path);
  for (const [key, entry] of Object.entries(input)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      throw new Error(`${path} contains forbidden object key ${key}.`);
    }
    assertSafeJsonTree(entry, `${path}.${key}`, depth + 1);
  }
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label} must be a plain object.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.prototype.toString.call(value) !== '[object Object]') {
    throw new Error(`${label} must be a plain object.`);
  }
  return value as Record<string, unknown>;
}

function safeFilename(value: string): string {
  const filename = value.trim();
  if (!filename || filename.length > 500 || /[\\/\0]/.test(filename)) {
    throw new Error(
      'Operational import filename must be a bounded basename without a private path.',
    );
  }
  if (!/\.(?:geojson|json)$/i.test(filename))
    throw new Error('Operational import requires a .geojson or .json file.');
  return filename;
}

function safeExportFilename(value: string): string {
  const filename = safeFilename(value);
  return filename.toLowerCase().endsWith('.geojson')
    ? filename
    : `${filename.replace(/\.json$/i, '')}.geojson`;
}

function filenameStem(value: string): string {
  return value.replace(/\.(?:geojson|json)$/i, '').trim() || 'Imported operational layer';
}

function checkCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Operational import was cancelled.', 'AbortError');
}

function cancellationError(): DOMException {
  return new DOMException('Operational import was cancelled.', 'AbortError');
}

function yieldToRenderer(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0));
}

function checkDeadline(
  startedAt: number,
  deadlineMs: number,
  now: (() => number) | undefined,
): void {
  if ((now ?? performanceNow)() - startedAt > deadlineMs) {
    throw new Error(`Operational import exceeded its ${deadlineMs.toLocaleString()} ms deadline.`);
  }
}

function performanceNow(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

interface NormalizedOperationalImportContext extends OperationalImportContext {
  readonly existingLayerIds: readonly string[];
  readonly existingFeatureIds: readonly string[];
  readonly existingProjectCoordinateCount: number;
  readonly existingSourceCoordinateCount: number;
  readonly existingTotalStoredCoordinateCount: number;
  readonly existingPropertyBytes: number;
  readonly existingMetadataBytes: number;
  readonly existingMetadataStructuralBytes: number;
  readonly existingFeatureCount: number;
  readonly existingLayerCount: number;
}

function normalizeOperationalImportContext(
  input: OperationalImportContext,
): NormalizedOperationalImportContext {
  if (!input || typeof input !== 'object') {
    throw new Error('Operational import context is unavailable.');
  }
  if (typeof input.projectId !== 'string' || !input.projectId.trim()) {
    throw new Error('Operational import project ID is invalid.');
  }
  if (
    !Number.isSafeInteger(input.projectSessionGeneration) ||
    input.projectSessionGeneration < 0 ||
    !Number.isSafeInteger(input.projectContentRevision) ||
    input.projectContentRevision < 0
  ) {
    throw new Error('Operational import project generation or revision is invalid.');
  }
  const existingLayerIds = normalizeIdList(input.existingLayerIds, 'layer');
  const existingFeatureIds = normalizeIdList(input.existingFeatureIds, 'feature');
  const existingProjectCoordinateCount = nonNegativeCount(
    input.existingProjectCoordinateCount ?? 0,
    'existing project-coordinate count',
  );
  const existingSourceCoordinateCount = nonNegativeCount(
    input.existingSourceCoordinateCount ?? 0,
    'existing source-coordinate count',
  );
  const derivedTotal = existingProjectCoordinateCount + existingSourceCoordinateCount;
  const existingTotalStoredCoordinateCount = nonNegativeCount(
    input.existingTotalStoredCoordinateCount ?? derivedTotal,
    'existing total stored-coordinate count',
  );
  if (existingTotalStoredCoordinateCount !== derivedTotal) {
    throw new Error('Operational import existing stored-coordinate totals are inconsistent.');
  }
  const existingPropertyBytes = nonNegativeCount(
    input.existingPropertyBytes ?? 0,
    'existing property-byte count',
  );
  const existingMetadataBytes = nonNegativeCount(
    input.existingMetadataBytes ?? 0,
    'existing metadata-byte count',
  );
  const existingMetadataStructuralBytes = nonNegativeCount(
    input.existingMetadataStructuralBytes ?? 0,
    'existing metadata structure estimate',
  );
  const existingFeatureCount = nonNegativeCount(
    input.existingFeatureCount ?? existingFeatureIds.length,
    'existing feature count',
  );
  const existingLayerCount = nonNegativeCount(
    input.existingLayerCount ?? existingLayerIds.length,
    'existing layer count',
  );
  if (
    existingFeatureCount !== existingFeatureIds.length ||
    existingLayerCount !== existingLayerIds.length
  ) {
    throw new Error('Operational import existing IDs and collection counts are inconsistent.');
  }
  return Object.freeze({
    ...input,
    projectId: input.projectId,
    projectCrs: normalizeCrsReference(input.projectCrs),
    existingLayerIds,
    existingFeatureIds,
    existingProjectCoordinateCount,
    existingSourceCoordinateCount,
    existingTotalStoredCoordinateCount,
    existingPropertyBytes,
    existingMetadataBytes,
    existingMetadataStructuralBytes,
    existingFeatureCount,
    existingLayerCount,
  });
}

function assertImportBudgets(
  context: NormalizedOperationalImportContext,
  incomingProjectCoordinates: number,
  incomingSourceCoordinates: number,
  incomingPropertyBytes: number,
  incomingFeatureCount: number,
  fileBytes: number,
  decodedCodeUnits: number,
  metadata: OperationalMetadataUsage = { metadataBytes: 0, metadataStructuralBytes: 0 },
): void {
  if (
    context.existingMetadataBytes + metadata.metadataBytes >
    OPERATIONAL_FEATURE_BUDGETS.maximumAggregateMetadataBytes
  ) {
    throw new Error('GeoJSON exceeds the complete operational metadata UTF-8 byte budget.');
  }
  const projectCoordinates = context.existingProjectCoordinateCount + incomingProjectCoordinates;
  const sourceCoordinates = context.existingSourceCoordinateCount + incomingSourceCoordinates;
  const totalCoordinates = projectCoordinates + sourceCoordinates;
  if (projectCoordinates > OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates) {
    throw new Error('GeoJSON exceeds the complete project-geometry coordinate budget.');
  }
  if (sourceCoordinates > OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates) {
    throw new Error('GeoJSON exceeds the complete retained-source coordinate budget.');
  }
  if (totalCoordinates > OPERATIONAL_FEATURE_BUDGETS.maximumTotalStoredCoordinates) {
    throw new Error('GeoJSON exceeds the complete total stored-geometry coordinate budget.');
  }
  if (
    context.existingFeatureCount + incomingFeatureCount >
    OPERATIONAL_FEATURE_BUDGETS.maximumFeaturesPerProject
  ) {
    throw new Error('GeoJSON exceeds the complete project feature budget.');
  }
  if (
    context.existingPropertyBytes + incomingPropertyBytes >
    OPERATIONAL_FEATURE_BUDGETS.maximumAggregatePropertyBytes
  ) {
    throw new Error('GeoJSON exceeds the complete project property-byte budget.');
  }
  const allocation = combinedDecodedAllocation(
    context,
    fileBytes,
    decodedCodeUnits,
    incomingProjectCoordinates,
    incomingSourceCoordinates,
    incomingPropertyBytes,
    incomingFeatureCount,
    metadata,
  );
  if (allocation > OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes) {
    throw new Error('GeoJSON exceeds the complete decoded operational allocation budget.');
  }
}

function combinedDecodedAllocation(
  context: NormalizedOperationalImportContext,
  fileBytes: number,
  decodedCodeUnits: number,
  incomingProjectCoordinates: number,
  incomingSourceCoordinates: number,
  incomingPropertyBytes: number,
  incomingFeatureCount: number,
  metadata: OperationalMetadataUsage,
): number {
  return (
    estimateOperationalStoredAllocationBytes({
      projectCoordinateCount: context.existingProjectCoordinateCount,
      sourceCoordinateCount: context.existingSourceCoordinateCount,
      propertyBytes: context.existingPropertyBytes,
      metadataBytes: context.existingMetadataBytes,
      metadataStructuralBytes: context.existingMetadataStructuralBytes,
      featureCount: context.existingFeatureCount,
      layerCount: context.existingLayerCount,
    }) +
    estimateOperationalImportAllocationBytes({
      fileBytes,
      decodedCodeUnits,
      projectCoordinateCount: incomingProjectCoordinates,
      sourceCoordinateCount: incomingSourceCoordinates,
      propertyBytes: incomingPropertyBytes,
      ...metadata,
      featureCount: incomingFeatureCount,
    })
  );
}

function assertReviewBudgetBinding(
  review: OperationalGeoJsonImportReview,
  context: NormalizedOperationalImportContext,
): void {
  const metadata = measureOperationalMetadata(review);
  const incomingProjectCoordinates = review.candidates.reduce(
    (sum, candidate) => sum + operationalGeometryCoordinates(candidate.projectGeometry).length,
    0,
  );
  const incomingSourceCoordinates = review.candidates.reduce(
    (sum, candidate) => sum + operationalGeometryCoordinates(candidate.sourceGeometry).length,
    0,
  );
  const incomingPropertyBytes = review.candidates.reduce(
    (sum, candidate) => sum + operationalPropertyBytes(candidate.properties),
    0,
  );
  assertImportBudgets(
    context,
    incomingProjectCoordinates,
    incomingSourceCoordinates,
    incomingPropertyBytes,
    review.candidates.length,
    review.budget.fileBytes,
    review.budget.decodedCodeUnits,
    metadata,
  );
  const expectedAllocation = combinedDecodedAllocation(
    context,
    review.budget.fileBytes,
    review.budget.decodedCodeUnits,
    incomingProjectCoordinates,
    incomingSourceCoordinates,
    incomingPropertyBytes,
    review.candidates.length,
    metadata,
  );
  if (
    review.budget.projectCoordinateCount !==
      context.existingProjectCoordinateCount + incomingProjectCoordinates ||
    review.budget.sourceCoordinateCount !==
      context.existingSourceCoordinateCount + incomingSourceCoordinates ||
    review.budget.totalStoredCoordinateCount !==
      context.existingTotalStoredCoordinateCount +
        incomingProjectCoordinates +
        incomingSourceCoordinates ||
    review.budget.metadataBytes !== context.existingMetadataBytes + metadata.metadataBytes ||
    review.budget.metadataStructuralBytes !==
      context.existingMetadataStructuralBytes + metadata.metadataStructuralBytes ||
    review.budget.propertyBytes !== context.existingPropertyBytes + incomingPropertyBytes ||
    review.budget.estimatedDecodedAllocationBytes !== expectedAllocation ||
    review.budget.maximumProjectCoordinates !==
      OPERATIONAL_FEATURE_BUDGETS.maximumProjectGeometryCoordinates ||
    review.budget.maximumSourceCoordinates !==
      OPERATIONAL_FEATURE_BUDGETS.maximumRetainedSourceGeometryCoordinates ||
    review.budget.maximumTotalStoredCoordinates !==
      OPERATIONAL_FEATURE_BUDGETS.maximumTotalStoredCoordinates ||
    review.budget.maximumDecodedAllocationBytes !==
      OPERATIONAL_FEATURE_BUDGETS.maximumDecodedOperationalAllocationBytes
  ) {
    throw new Error('Operational import review budget binding is invalid or stale.');
  }
}

function normalizeIdList(value: readonly string[] | undefined, label: string): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new Error(`Operational import existing ${label} IDs are invalid.`);
  }
  if (new Set(value).size !== value.length) {
    throw new Error(`Operational import existing ${label} IDs must be unique.`);
  }
  return Object.freeze([...value]);
}

function nonNegativeCount(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Operational import ${label} must be a non-negative safe integer.`);
  }
  return value;
}

function crsKey(value: OperationalCrsReference): string {
  return `${value.identifier}|${value.kind}|${value.axisOrder}`;
}

function assertExportTimestamp(value: string, label: string): string {
  return assertIsoTimestamp(value, label);
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, sortJson(entry)]),
  );
}
