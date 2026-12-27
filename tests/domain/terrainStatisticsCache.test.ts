import { beforeEach, describe, expect, it } from 'vitest';
import { buildImportSummary } from '../../src/domain/import';
import { cloneTerrainDataset } from '../../src/domain/terrain';
import {
  resetTerrainStatisticsCache,
  terrainStatisticsComputationCount,
  terrainStatisticsFor,
} from '../../src/domain/terrainStatisticsCache';
import { createProjectFixture } from '../helpers/projectFixture';

describe('immutable terrain statistics cache', () => {
  beforeEach(() => resetTerrainStatisticsCache());

  it('scans each immutable terrain identity once and preserves exact no-data statistics', () => {
    const source = createProjectFixture().terrainLayers[0];
    const first = terrainStatisticsFor(source);
    const second = terrainStatisticsFor(source);
    const importSummary = buildImportSummary(source, first);

    expect(second).toBe(first);
    expect(terrainStatisticsComputationCount()).toBe(1);
    expect(first).toEqual({
      totalCellCount: 4,
      validCellCount: 3,
      missingCellCount: 1,
      minimum: 0,
      maximum: 3,
      mean: 5 / 3,
      relief: 3,
    });
    expect(importSummary.missingCellCount).toBe(first.missingCellCount);
  });

  it('keys by object identity rather than stable layer ID', () => {
    const source = createProjectFixture().terrainLayers[0];
    const recomputedSameId = cloneTerrainDataset(source);

    expect(recomputedSameId.id).toBe(source.id);
    expect(recomputedSameId).not.toBe(source);
    expect(terrainStatisticsFor(source)).toEqual(terrainStatisticsFor(recomputedSameId));
    expect(terrainStatisticsComputationCount()).toBe(2);
  });

  it('calculates only an uncached layer when switching identities and reuses the source later', () => {
    const [source, derived] = createProjectFixture().terrainLayers;

    const sourceStatistics = terrainStatisticsFor(source);
    expect(terrainStatisticsComputationCount()).toBe(1);
    terrainStatisticsFor(derived);
    expect(terrainStatisticsComputationCount()).toBe(2);
    expect(terrainStatisticsFor(source)).toBe(sourceStatistics);
    expect(terrainStatisticsComputationCount()).toBe(2);

    resetTerrainStatisticsCache();
    expect(terrainStatisticsComputationCount()).toBe(0);
  });
});
