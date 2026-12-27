import { describe, expect, it } from 'vitest';
import {
  createGapInterpolationResult,
  gapInterpolationTargetId,
  interpolateMissingElevations,
} from '../../src/domain/analysis';
import {
  commitInterpolationPreview,
  createInterpolationPreview,
  interpolationPreviewIsCurrent,
  interpolationPreviewResultsEquivalent,
  type CurrentInterpolationContext,
  type InterpolationPreview,
} from '../../src/domain/interpolationPreview';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
} from '../../src/domain/interpolationMethods';
import { deterministicLayerId } from '../../src/domain/provenance';
import {
  cloneTerrainDataset,
  createTerrainDataset,
  unknownMetadata,
} from '../../src/domain/terrain';

function terrain() {
  return createTerrainDataset({
    name: 'Preview fixture',
    source: {
      filename: 'preview.json',
      format: 'custom-json',
      importedAt: '2026-08-12T00:00:00.000Z',
      fingerprint: 'fnv1a64:4444444444444444',
      selectedBand: null,
      sampleType: unknownMetadata('fixture'),
    },
    width: 3,
    height: 3,
    elevations: [0, 0, 100, 0, Number.NaN, 100, 100, 100, 100],
    noData: {
      mask: [false, false, false, false, true, false, false, false, false],
      sourceValue: null,
    },
    bounds: unknownMetadata('fixture'),
    georeferencing: {
      transform: unknownMetadata('fixture'),
      cellSize: unknownMetadata('fixture'),
    },
    horizontalUnits: unknownMetadata('fixture'),
    elevationUnits: unknownMetadata('fixture'),
    crs: unknownMetadata('fixture'),
    warnings: [],
    provenance: { classification: 'Imported', warnings: [], limitations: [] },
  });
}

const ownership = Object.freeze({
  projectId: 'project-preview',
  projectSessionGeneration: 7,
  contentRevision: 11,
  operationId: 13,
});

function previewFor(source = terrain(), operationId = ownership.operationId) {
  const result = interpolateMissingElevations(source, {
    methodId: NEAREST_VALID_CELL_METHOD_ID,
    maximumDistanceCells: null,
    generatedAt: '2026-08-12T00:01:00.000Z',
  });
  return createInterpolationPreview(source, result, { ...ownership, operationId });
}

function contextFor(
  preview: InterpolationPreview,
  overrides: Partial<CurrentInterpolationContext> = {},
): CurrentInterpolationContext {
  return {
    sourceDataset: preview.sourceDataset,
    ...preview.ownership,
    expectedPreviewId: preview.id,
    expectedMethodId: preview.method,
    expectedMethodVersion: preview.methodVersion,
    expectedParameters: preview.parameters,
    ...overrides,
  };
}

describe('immutable interpolation preview', () => {
  it('binds the exact source, method, ownership and deterministic target identity', () => {
    const source = terrain();
    const preview = previewFor(source);

    expect(preview).toMatchObject({
      modelVersion: 1,
      sourceDatasetId: source.id,
      sourceFingerprint: source.source.fingerprint,
      sourceDimensions: { width: 3, height: 3, cellCount: 9 },
      method: NEAREST_VALID_CELL_METHOD_ID,
      methodVersion: '1.0.0',
      parameters: { maximumDistanceCells: null },
      ownership,
      changedCellCount: 1,
      unresolvedCellCount: 0,
      beforeNoDataCellCount: 1,
      afterNoDataCellCount: 0,
      resultIdentityFingerprint: preview.derivedDataset.source.fingerprint,
      resultContentFingerprint:
        preview.derivedDataset.provenance.classification === 'Derived'
          ? preview.derivedDataset.provenance.resultContentFingerprint
          : undefined,
      createdAt: '2026-08-12T00:01:00.000Z',
    });
    expect(preview.sourceDataset).toBe(source);
    expect(preview.targetDerivedLayerId).toBe(preview.derivedDataset.id);
    expect(Object.isFrozen(preview)).toBe(true);
    expect(Object.isFrozen(preview.ownership)).toBe(true);
    expect(Object.isFrozen(preview.parameters)).toBe(true);
    expect(Object.isFrozen(preview.sourceDimensions)).toBe(true);
    expect(Object.isFrozen(preview.limitations)).toBe(true);
  });

  it('rejects incomplete ownership and contradictory method provenance', () => {
    const source = terrain();
    const result = interpolateMissingElevations(source, {
      generatedAt: '2026-08-12T00:01:00.000Z',
    });
    expect(() =>
      createInterpolationPreview(source, result, {
        ...ownership,
        operationId: undefined,
      } as unknown as typeof ownership),
    ).toThrow('operationId');
    expect(() =>
      createInterpolationPreview(
        source,
        { ...result, parameters: { maxIterations: 1, minimumNeighbors: 2 } },
        ownership,
      ),
    ).toThrow('not bound');
  });

  it('commits the exact previewed terrain object and arrays without rerunning or copying', () => {
    const source = terrain();
    const preview = previewFor(source);
    const committed = commitInterpolationPreview(preview, contextFor(preview));

    expect(committed.dataset).toBe(preview.derivedDataset);
    expect(committed.dataset.elevations).toBe(preview.derivedDataset.elevations);
    expect(committed.dataset.noData.mask).toBe(preview.derivedDataset.noData.mask);
    expect(committed.after).toBe(preview.after);
  });

  it.each([
    ['project ID', { projectId: 'project-replaced' }],
    ['project session', { projectSessionGeneration: 8 }],
    ['content revision', { contentRevision: 12 }],
    ['operation ID', { operationId: 14 }],
  ] as const)('rejects stale %s ownership', (_label, overrides) => {
    const source = terrain();
    const preview = previewFor(source);
    const context = contextFor(preview, overrides);

    expect(interpolationPreviewIsCurrent(preview, context)).toBe(false);
    expect(() => commitInterpolationPreview(preview, context)).toThrow('stale');
  });

  it('rejects a semantically equivalent but different source object identity', () => {
    const source = terrain();
    const preview = previewFor(source);
    const reopenedSource = cloneTerrainDataset(source);

    expect(reopenedSource).not.toBe(source);
    expect(() =>
      commitInterpolationPreview(preview, contextFor(preview, { sourceDataset: reopenedSource })),
    ).toThrow('stale');
  });

  it.each([
    ['active preview ID', { expectedPreviewId: 'terrain-preview:other' }],
    ['selected method', { expectedMethodId: FOUR_NEIGHBOR_MEAN_METHOD_ID }],
    ['selected method version', { expectedMethodVersion: '9.9.9' }],
    ['selected parameters', { expectedParameters: { maximumDistanceCells: 1 } }],
  ] as const)('rejects an independently changed %s', (_label, overrides) => {
    const preview = previewFor();

    expect(interpolationPreviewIsCurrent(preview, contextFor(preview, overrides))).toBe(false);
    expect(() => commitInterpolationPreview(preview, contextFor(preview, overrides))).toThrow(
      'stale',
    );
  });

  it.each([
    [
      'source dimensions',
      (preview: InterpolationPreview) => ({
        ...preview,
        sourceDimensions: Object.freeze({ width: 2, height: 3, cellCount: 6 }),
      }),
    ],
    [
      'result identity fingerprint',
      (preview: InterpolationPreview) => ({
        ...preview,
        resultIdentityFingerprint: 'fnv1a64:ffffffffffffffff',
      }),
    ],
    [
      'result content fingerprint',
      (preview: InterpolationPreview) => ({
        ...preview,
        resultContentFingerprint: 'fnv1a64:ffffffffffffffff',
      }),
    ],
    [
      'before no-data count',
      (preview: InterpolationPreview) => ({ ...preview, beforeNoDataCellCount: 99 }),
    ],
    [
      'after no-data count',
      (preview: InterpolationPreview) => ({ ...preview, afterNoDataCellCount: 99 }),
    ],
    [
      'creation timestamp',
      (preview: InterpolationPreview) => ({
        ...preview,
        createdAt: '2026-08-12T09:00:00.000Z',
      }),
    ],
    [
      'limitations',
      (preview: InterpolationPreview) => ({
        ...preview,
        limitations: Object.freeze(['Fabricated limitation']),
      }),
    ],
  ] as const)('rejects hostile %s preview metadata', (_label, tamper) => {
    const preview = previewFor();
    const hostile = Object.freeze(tamper(preview)) as InterpolationPreview;

    expect(() => commitInterpolationPreview(hostile, contextFor(hostile))).toThrow('integrity');
  });

  it('recognizes equal output from independent runs while keeping operation previews distinct', () => {
    const source = terrain();
    const first = previewFor(source, 13);
    const second = previewFor(source, 14);

    expect(first.id).not.toBe(second.id);
    expect(first.derivedDataset).not.toBe(second.derivedDataset);
    expect(interpolationPreviewResultsEquivalent(first, second)).toBe(true);
  });

  it('uses stable identities for equal requests and different identities for different methods', () => {
    const source = terrain();
    const nearestA = gapInterpolationTargetId(source, {
      methodId: NEAREST_VALID_CELL_METHOD_ID,
      maximumDistanceCells: null,
    });
    const nearestB = gapInterpolationTargetId(source, {
      methodId: NEAREST_VALID_CELL_METHOD_ID,
      methodParameters: { maximumDistanceCells: null },
    });
    const mean = gapInterpolationTargetId(source, {
      methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
      maxIterations: 25,
      minimumNeighbors: 2,
    });

    expect(nearestA).toBe(nearestB);
    expect(mean).not.toBe(nearestA);
    expect(mean).toBe(
      deterministicLayerId(
        'terrain-derived',
        `${source.id}:${FOUR_NEIGHBOR_MEAN_METHOD_ID}:${JSON.stringify({
          maxIterations: 25,
          minimumNeighbors: 2,
        })}`,
      ),
    );
  });

  it('preserves the source arrays and records complete method provenance', () => {
    const source = terrain();
    const elevations = source.elevations;
    const mask = source.noData.mask;
    const preview = previewFor(source);

    expect(source.elevations).toBe(elevations);
    expect(source.noData.mask).toBe(mask);
    expect(preview.derivedDataset.provenance).toMatchObject({
      classification: 'Derived',
      sourceLayerIds: [source.id],
      method: {
        name: NEAREST_VALID_CELL_METHOD_ID,
        version: '1.0.0',
        parameters: { maximumDistanceCells: null },
      },
      generatedAt: '2026-08-12T00:01:00.000Z',
    });
  });

  it('does not construct a Derived preview result whose declared work cannot be reopened', () => {
    const source = largeTerrain(25_005);
    const elevations = [...source.elevations];
    const mask = [...source.noData.mask];

    expect(() =>
      createGapInterpolationResult(
        source,
        {
          elevations,
          mask,
          changedCellCount: 0,
          unresolvedCellCount: 1,
        },
        {
          maxIterations: 1_000,
          minimumNeighbors: 1,
          generatedAt: '2026-08-15T00:00:00.000Z',
        },
      ),
    ).toThrow('estimated work of 25,005,000 cell passes');
    expect(source.elevations).toEqual(elevations);
    expect(source.noData.mask).toEqual(mask);
  });
});

function largeTerrain(cellCount: number) {
  const template = terrain();
  const elevations = new Array<number>(cellCount).fill(10);
  const mask = new Array<boolean>(cellCount).fill(false);
  elevations[cellCount - 1] = Number.NaN;
  mask[cellCount - 1] = true;
  return createTerrainDataset({
    ...template,
    width: cellCount / 5,
    height: 5,
    elevations,
    noData: { mask, sourceValue: null },
  });
}
