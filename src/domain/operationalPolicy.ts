export const OPERATIONAL_FEATURE_BUDGETS = Object.freeze({
  maximumLayers: 32,
  maximumFeaturesPerLayer: 2_500,
  maximumFeaturesPerProject: 10_000,
  maximumCoordinatesPerFeature: 2_000,
  maximumProjectGeometryCoordinates: 100_000,
  maximumRetainedSourceGeometryCoordinates: 75_000,
  maximumTotalStoredCoordinates: 150_000,
  maximumFileBytes: 16 * 1024 * 1024,
  maximumDecodedOperationalAllocationBytes: 128 * 1024 * 1024,
  maximumPropertiesPerFeature: 64,
  maximumPropertyKeyBytes: 256,
  maximumPropertyValueBytes: 8 * 1024,
  maximumPropertyBytesPerFeature: 64 * 1024,
  maximumAggregatePropertyBytes: 4 * 1024 * 1024,
  maximumAggregateMetadataBytes: 6 * 1024 * 1024,
  maximumRenderedVertices: 60_000,
  maximumRenderedSegments: 30_000,
  maximumRenderedMarkers: 5_000,
  maximumRenderedLabels: 250,
  maximumPickingIndexEntries: 60_000,
  maximumSnapTargets: 4_096,
  maximumEditHistoryEntries: 100,
});

export const OPERATIONAL_STYLE_BOUNDS = Object.freeze({
  lineWidth: Object.freeze({ minimum: 1, maximum: 8, step: 1 }),
  pointSize: Object.freeze({ minimum: 4, maximum: 24, step: 1 }),
  fillOpacity: Object.freeze({ minimum: 0, maximum: 0.6, step: 0.05 }),
});

/** Admission estimates are deterministic policy, never a claim about exact JS heap or RSS. */
export const OPERATIONAL_METADATA_DECODED_MULTIPLIER = 4;

export interface OperationalMetadataUsage {
  readonly metadataBytes: number;
  readonly metadataStructuralBytes: number;
}

const METADATA_ENCODER = new TextEncoder();
const NON_METADATA_FIELDS = new Set([
  'geometry',
  'projectGeometry',
  'sourceGeometry',
  'properties',
  'budget',
]);

/**
 * Exact sum of UTF-8 string VALUE bytes, counting each stored occurrence. Fixed schema keys
 * are not variable metadata. Geometry and property payloads have their own ledgers; excluding
 * them here prevents charging properties twice. Arrays, slots, objects and string headers
 * receive explicit conservative structural charges, including empty arrays and null slots.
 * Call with domain-normalized records or a validated import review, not arbitrary objects.
 */
export function measureOperationalMetadata(value: unknown): OperationalMetadataUsage {
  let metadataBytes = 0;
  let metadataStructuralBytes = 0;
  function visit(entry: unknown): void {
    if (typeof entry === 'string') {
      metadataBytes += METADATA_ENCODER.encode(entry).byteLength;
      metadataStructuralBytes += 32;
    } else if (Array.isArray(entry)) {
      metadataStructuralBytes += 32 + entry.length * 16;
      for (const child of entry) visit(child);
    } else if (entry !== null && typeof entry === 'object') {
      metadataStructuralBytes += 64;
      for (const [key, child] of Object.entries(entry)) {
        if (NON_METADATA_FIELDS.has(key)) continue;
        metadataStructuralBytes += 16;
        visit(child);
      }
    }
  }
  visit(value);
  return Object.freeze({ metadataBytes, metadataStructuralBytes });
}

/** Coordinate pairs: 64 bytes; property JSON UTF-8: 2x; variable metadata UTF-8: 4x.
 * Structural metadata and fixed record charges are additional conservative allowances.
 * Whole-process RSS is measured separately by performance/package acceptance.
 */
export function estimateOperationalStoredAllocationBytes(input: {
  readonly projectCoordinateCount: number;
  readonly sourceCoordinateCount: number;
  readonly propertyBytes: number;
  readonly metadataBytes: number;
  readonly metadataStructuralBytes: number;
  readonly featureCount: number;
  readonly layerCount: number;
}): number {
  if (Object.values(input).some((value) => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error('Operational allocation inputs must be non-negative safe integers.');
  }
  return (
    (input.projectCoordinateCount + input.sourceCoordinateCount) * 64 +
    input.propertyBytes * 2 +
    input.metadataBytes * OPERATIONAL_METADATA_DECODED_MULTIPLIER +
    input.metadataStructuralBytes +
    input.featureCount * 1_024 +
    input.layerCount * 2_048
  );
}

/** Transferred bytes, UTF-16 text, conservative parsed-tree allowance, and admitted output. */
export function estimateOperationalImportAllocationBytes(input: {
  readonly fileBytes: number;
  readonly decodedCodeUnits: number;
  readonly projectCoordinateCount: number;
  readonly sourceCoordinateCount: number;
  readonly propertyBytes: number;
  readonly metadataBytes: number;
  readonly metadataStructuralBytes: number;
  readonly featureCount: number;
}): number {
  if (
    !Number.isSafeInteger(input.fileBytes) ||
    input.fileBytes < 0 ||
    !Number.isSafeInteger(input.decodedCodeUnits) ||
    input.decodedCodeUnits < 0
  ) {
    throw new Error('Operational import allocation inputs must be non-negative safe integers.');
  }
  return (
    input.fileBytes * 4 +
    input.decodedCodeUnits * 2 +
    estimateOperationalStoredAllocationBytes({
      projectCoordinateCount: input.projectCoordinateCount,
      sourceCoordinateCount: input.sourceCoordinateCount,
      propertyBytes: input.propertyBytes,
      metadataBytes: input.metadataBytes,
      metadataStructuralBytes: input.metadataStructuralBytes,
      featureCount: input.featureCount,
      layerCount: 1,
    })
  );
}
