import { summarizeTerrain, type TerrainDataset, type TerrainStatistics } from './terrain';

let statisticsByTerrain = new WeakMap<TerrainDataset, TerrainStatistics>();
let computationCount = 0;

/**
 * Returns statistics for an immutable terrain object.
 *
 * Terrain datasets are deeply immutable, so object identity is a complete and
 * safe cache key. A recomputed Derived layer with the same stable ID is still a
 * different object and therefore receives a fresh calculation.
 */
export function terrainStatisticsFor(dataset: TerrainDataset): TerrainStatistics {
  const cached = statisticsByTerrain.get(dataset);
  if (cached) return cached;

  const statistics = summarizeTerrain(dataset);
  statisticsByTerrain.set(dataset, statistics);
  computationCount += 1;
  return statistics;
}

/** Test/performance instrumentation; application behavior does not depend on it. */
export function terrainStatisticsComputationCount(): number {
  return computationCount;
}

/** Replaces the WeakMap so tests can start from a deterministic empty cache. */
export function resetTerrainStatisticsCache(): void {
  statisticsByTerrain = new WeakMap<TerrainDataset, TerrainStatistics>();
  computationCount = 0;
}
