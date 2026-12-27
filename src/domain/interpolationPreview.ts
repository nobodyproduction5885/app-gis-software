import type { GapInterpolationResult } from './analysis';
import {
  interpolationMethodDefinition,
  interpolationMethodIdentity,
  type InterpolationMethodId,
  type InterpolationParameters,
} from './interpolationMethods';
import { deterministicLayerId } from './provenance';
import type { TerrainDataset, TerrainStatistics } from './terrain';
import { terrainResultContentFingerprint } from './terrainContentFingerprint';

export const INTERPOLATION_PREVIEW_MODEL_VERSION = 1;

export interface InterpolationPreviewOwnership {
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly contentRevision: number;
  readonly operationId: number;
}

/**
 * An immutable, transient analysis result. It deliberately retains the exact
 * source object and exact Derived dataset so commit can reuse preview bytes
 * without rerunning an algorithm or copying a full terrain grid.
 */
export interface InterpolationPreview {
  readonly modelVersion: typeof INTERPOLATION_PREVIEW_MODEL_VERSION;
  readonly id: string;
  readonly sourceDataset: TerrainDataset;
  readonly sourceDatasetId: string;
  readonly sourceFingerprint: string;
  readonly sourceDimensions: InterpolationPreviewSourceDimensions;
  readonly targetDerivedLayerId: string;
  readonly method: GapInterpolationResult['method'];
  readonly methodVersion: string;
  readonly parameters: GapInterpolationResult['parameters'];
  readonly ownership: InterpolationPreviewOwnership;
  readonly derivedDataset: TerrainDataset;
  readonly resultIdentityFingerprint: string;
  readonly resultContentFingerprint: string;
  readonly createdAt: string;
  readonly changedCellCount: number;
  readonly unresolvedCellCount: number;
  readonly beforeNoDataCellCount: number;
  readonly afterNoDataCellCount: number;
  readonly before: TerrainStatistics;
  readonly after: TerrainStatistics;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface InterpolationPreviewSourceDimensions {
  readonly width: number;
  readonly height: number;
  readonly cellCount: number;
}

export interface CurrentInterpolationContext extends InterpolationPreviewOwnership {
  readonly sourceDataset: TerrainDataset;
  readonly expectedPreviewId: string;
  readonly expectedMethodId: InterpolationMethodId;
  readonly expectedMethodVersion: string;
  readonly expectedParameters: InterpolationParameters;
}

export function createInterpolationPreview(
  source: TerrainDataset,
  result: GapInterpolationResult,
  ownership: InterpolationPreviewOwnership,
): InterpolationPreview {
  const copiedOwnership = validateAndFreezeOwnership(ownership);
  validateResultBinding(source, result);
  const definition = interpolationMethodDefinition(result.method);
  const provenance = result.dataset.provenance;
  if (provenance.classification !== 'Derived') {
    throw new Error('Interpolation result is not bound to Derived provenance.');
  }
  const resultContentFingerprint = provenance.resultContentFingerprint;
  if (resultContentFingerprint === undefined) {
    throw new Error('Interpolation result is missing result-content evidence.');
  }
  const methodIdentity = interpolationMethodIdentity({
    methodId: result.method,
    methodVersion: result.methodVersion,
    parameters: result.parameters,
  });
  const id = deterministicLayerId(
    'terrain-preview',
    [
      copiedOwnership.projectId,
      copiedOwnership.projectSessionGeneration,
      copiedOwnership.operationId,
      source.id,
      source.source.fingerprint,
      methodIdentity,
    ].join(':'),
  );

  return Object.freeze({
    modelVersion: INTERPOLATION_PREVIEW_MODEL_VERSION,
    id,
    sourceDataset: source,
    sourceDatasetId: source.id,
    sourceFingerprint: source.source.fingerprint,
    sourceDimensions: Object.freeze({
      width: source.width,
      height: source.height,
      cellCount: source.width * source.height,
    }),
    targetDerivedLayerId: result.targetDerivedLayerId,
    method: result.method,
    methodVersion: result.methodVersion,
    parameters: result.parameters,
    ownership: copiedOwnership,
    derivedDataset: result.dataset,
    resultIdentityFingerprint: result.dataset.source.fingerprint,
    resultContentFingerprint,
    createdAt: provenance.generatedAt,
    changedCellCount: result.changedCellCount,
    unresolvedCellCount: result.unresolvedCellCount,
    beforeNoDataCellCount: result.before.missingCellCount,
    afterNoDataCellCount: result.after.missingCellCount,
    before: result.before,
    after: result.after,
    warnings: Object.freeze([...result.warnings]),
    limitations: Object.freeze([...definition.limitations]),
  });
}

export function interpolationPreviewIsCurrent(
  preview: InterpolationPreview,
  context: CurrentInterpolationContext,
): boolean {
  return (
    preview.sourceDataset === context.sourceDataset &&
    preview.sourceDatasetId === context.sourceDataset.id &&
    preview.sourceFingerprint === context.sourceDataset.source.fingerprint &&
    preview.ownership.projectId === context.projectId &&
    preview.ownership.projectSessionGeneration === context.projectSessionGeneration &&
    preview.ownership.contentRevision === context.contentRevision &&
    preview.ownership.operationId === context.operationId &&
    preview.id === context.expectedPreviewId &&
    preview.method === context.expectedMethodId &&
    preview.methodVersion === context.expectedMethodVersion &&
    parameterRecordsEqual(preview.parameters, context.expectedParameters)
  );
}

/**
 * Returns the exact previewed result for project insertion. No algorithm runs
 * and the Derived terrain object/arrays retain reference identity.
 */
export function commitInterpolationPreview(
  preview: InterpolationPreview,
  context: CurrentInterpolationContext,
): GapInterpolationResult {
  if (!interpolationPreviewIsCurrent(preview, context)) {
    throw stalePreviewError();
  }
  validatePreviewIntegrity(preview);
  return Object.freeze({
    dataset: preview.derivedDataset,
    changedCellCount: preview.changedCellCount,
    unresolvedCellCount: preview.unresolvedCellCount,
    before: preview.before,
    after: preview.after,
    method: preview.method,
    methodVersion: preview.methodVersion,
    parameters: preview.parameters,
    sourceDatasetId: preview.sourceDatasetId,
    targetDerivedLayerId: preview.targetDerivedLayerId,
    warnings: preview.warnings,
  });
}

export function interpolationPreviewResultsEquivalent(
  left: InterpolationPreview,
  right: InterpolationPreview,
): boolean {
  if (
    left.sourceDatasetId !== right.sourceDatasetId ||
    left.sourceFingerprint !== right.sourceFingerprint ||
    left.sourceDimensions.width !== right.sourceDimensions.width ||
    left.sourceDimensions.height !== right.sourceDimensions.height ||
    left.sourceDimensions.cellCount !== right.sourceDimensions.cellCount ||
    left.targetDerivedLayerId !== right.targetDerivedLayerId ||
    left.method !== right.method ||
    left.methodVersion !== right.methodVersion ||
    !parameterRecordsEqual(left.parameters, right.parameters) ||
    left.changedCellCount !== right.changedCellCount ||
    left.unresolvedCellCount !== right.unresolvedCellCount
  ) {
    return false;
  }

  const leftTerrain = left.derivedDataset;
  const rightTerrain = right.derivedDataset;
  if (
    leftTerrain.width !== rightTerrain.width ||
    leftTerrain.height !== rightTerrain.height ||
    leftTerrain.elevations.length !== rightTerrain.elevations.length
  ) {
    return false;
  }
  for (let index = 0; index < leftTerrain.elevations.length; index += 1) {
    if (
      !Object.is(leftTerrain.elevations[index], rightTerrain.elevations[index]) ||
      leftTerrain.noData.mask[index] !== rightTerrain.noData.mask[index]
    ) {
      return false;
    }
  }
  return true;
}

function validateAndFreezeOwnership(
  ownership: InterpolationPreviewOwnership,
): InterpolationPreviewOwnership {
  if (ownership.projectId.trim().length === 0) {
    throw new Error('Interpolation preview ownership requires a project ID.');
  }
  for (const [name, value] of [
    ['projectSessionGeneration', ownership.projectSessionGeneration],
    ['contentRevision', ownership.contentRevision],
    ['operationId', ownership.operationId],
  ] as const) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Interpolation preview ${name} must be a non-negative safe integer.`);
    }
  }
  return Object.freeze({
    projectId: ownership.projectId,
    projectSessionGeneration: ownership.projectSessionGeneration,
    contentRevision: ownership.contentRevision,
    operationId: ownership.operationId,
  });
}

function validateResultBinding(source: TerrainDataset, result: GapInterpolationResult): void {
  const definition = interpolationMethodDefinition(result.method);
  const provenance = result.dataset.provenance;
  if (
    result.sourceDatasetId !== source.id ||
    result.targetDerivedLayerId !== result.dataset.id ||
    result.dataset.width !== source.width ||
    result.dataset.height !== source.height ||
    provenance.classification !== 'Derived' ||
    provenance.sourceLayerIds.length !== 1 ||
    provenance.sourceLayerIds[0] !== source.id ||
    provenance.sourceFingerprint !== source.source.fingerprint ||
    provenance.resultContentFingerprint === undefined ||
    provenance.resultContentFingerprint !==
      terrainResultContentFingerprint(
        result.dataset.width,
        result.dataset.height,
        result.dataset.elevations,
        result.dataset.noData.mask,
      ) ||
    provenance.method.name !== result.method ||
    provenance.method.version !== result.methodVersion ||
    !parameterRecordsEqual(provenance.method.parameters, result.parameters) ||
    !stringArraysEqual(provenance.warnings, result.warnings) ||
    !stringArraysEqual(provenance.limitations, definition.limitations)
  ) {
    throw new Error('Interpolation result is not bound to the declared source and method.');
  }
}

function parameterRecordsEqual(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): boolean {
  const leftEntries = Object.entries(left).sort(([a], [b]) => a.localeCompare(b));
  const rightEntries = Object.entries(right).sort(([a], [b]) => a.localeCompare(b));
  if (leftEntries.length !== rightEntries.length) return false;
  return leftEntries.every(
    ([name, value], index) =>
      name === rightEntries[index]?.[0] && Object.is(value, rightEntries[index]?.[1]),
  );
}

function validatePreviewIntegrity(preview: InterpolationPreview): void {
  const provenance = preview.derivedDataset.provenance;
  if (provenance.classification !== 'Derived') {
    throw new Error('Interpolation preview integrity check failed.');
  }
  if (
    preview.targetDerivedLayerId !== preview.derivedDataset.id ||
    preview.sourceDatasetId !== preview.sourceDataset.id ||
    preview.sourceFingerprint !== preview.sourceDataset.source.fingerprint ||
    preview.sourceDimensions.width !== preview.sourceDataset.width ||
    preview.sourceDimensions.height !== preview.sourceDataset.height ||
    preview.sourceDimensions.cellCount !==
      preview.sourceDataset.width * preview.sourceDataset.height ||
    preview.resultIdentityFingerprint !== preview.derivedDataset.source.fingerprint ||
    preview.resultContentFingerprint !== provenance.resultContentFingerprint ||
    preview.beforeNoDataCellCount !== preview.before.missingCellCount ||
    preview.afterNoDataCellCount !== preview.after.missingCellCount ||
    preview.createdAt !== provenance.generatedAt ||
    !stringArraysEqual(preview.limitations, provenance.limitations)
  ) {
    throw new Error('Interpolation preview integrity check failed.');
  }
  validateResultBinding(preview.sourceDataset, {
    dataset: preview.derivedDataset,
    changedCellCount: preview.changedCellCount,
    unresolvedCellCount: preview.unresolvedCellCount,
    before: preview.before,
    after: preview.after,
    method: preview.method,
    methodVersion: preview.methodVersion,
    parameters: preview.parameters,
    sourceDatasetId: preview.sourceDatasetId,
    targetDerivedLayerId: preview.targetDerivedLayerId,
    warnings: preview.warnings,
  });
}

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function stalePreviewError(): Error {
  const error = new Error(
    'Interpolation preview is stale because its source, project session, revision, operation, active preview, method, version, or parameters changed.',
  );
  error.name = 'StaleInterpolationPreviewError';
  return error;
}
