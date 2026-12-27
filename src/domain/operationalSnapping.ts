import {
  OPERATIONAL_FEATURE_BUDGETS,
  operationalGeometryCoordinates,
  type OperationalFeature,
} from './operationalFeature';
import type { Parcel, ProjectCoordinate } from './parcel';

export type OperationalSnapKind =
  'operational-vertex' | 'parcel-vertex' | 'display-grid' | 'selected-terrain-cell';

export interface OperationalSnapCandidate {
  readonly id: string;
  readonly kind: OperationalSnapKind;
  readonly projectCoordinate: ProjectCoordinate;
  readonly screen: Readonly<{ x: number; y: number }>;
  readonly priority: number;
  readonly label: string;
}

export interface OperationalSnapIndex {
  readonly candidateCount: number;
  readonly cellSizePixels: number;
  readonly buckets: ReadonlyMap<string, readonly OperationalSnapCandidate[]>;
}

export interface OperationalSnapResult {
  readonly candidate: OperationalSnapCandidate;
  readonly screenDistancePixels: number;
}

export interface BuildOperationalSnapIndexOptions {
  readonly features: readonly OperationalFeature[];
  readonly parcels: readonly Pick<Parcel, 'id' | 'name' | 'polygon'>[];
  readonly selectedFeatureId: string | null;
  readonly projectToScreen: (coordinate: ProjectCoordinate) => Readonly<{ x: number; y: number }>;
  readonly displayGridCoordinates?: readonly ProjectCoordinate[];
  readonly selectedTerrainCellCoordinate?: ProjectCoordinate | null;
  readonly enabledKinds?: readonly OperationalSnapKind[];
  readonly cellSizePixels?: number;
  readonly candidateBudget?: number;
}

export function buildOperationalSnapIndex(
  options: BuildOperationalSnapIndexOptions,
): OperationalSnapIndex {
  const budget = options.candidateBudget ?? OPERATIONAL_FEATURE_BUDGETS.maximumSnapTargets;
  if (
    !Number.isSafeInteger(budget) ||
    budget < 1 ||
    budget > OPERATIONAL_FEATURE_BUDGETS.maximumSnapTargets
  ) {
    throw new Error('Operational snap-target budget is invalid.');
  }
  const cellSizePixels = options.cellSizePixels ?? 24;
  if (!Number.isFinite(cellSizePixels) || cellSizePixels < 4 || cellSizePixels > 128) {
    throw new Error('Operational snap-index cell size must be between 4 and 128 pixels.');
  }
  const enabled = new Set<OperationalSnapKind>(
    options.enabledKinds ?? [
      'operational-vertex',
      'parcel-vertex',
      'display-grid',
      'selected-terrain-cell',
    ],
  );
  const candidates: OperationalSnapCandidate[] = [];
  const add = (
    id: string,
    kind: OperationalSnapKind,
    coordinate: ProjectCoordinate,
    priority: number,
    label: string,
  ) => {
    if (!enabled.has(kind) || candidates.length >= budget) return;
    const screen = options.projectToScreen(coordinate);
    if (!Number.isFinite(screen.x) || !Number.isFinite(screen.y)) {
      throw new Error('Operational snap projection produced a non-finite screen coordinate.');
    }
    candidates.push(
      Object.freeze({
        id,
        kind,
        projectCoordinate: Object.freeze([coordinate[0], coordinate[1]]) as ProjectCoordinate,
        screen: Object.freeze({ x: screen.x, y: screen.y }),
        priority,
        label,
      }),
    );
  };
  const orderedFeatures = options.selectedFeatureId
    ? [
        ...options.features.filter((feature) => feature.id === options.selectedFeatureId),
        ...options.features.filter((feature) => feature.id !== options.selectedFeatureId),
      ]
    : options.features;
  for (const feature of orderedFeatures) {
    operationalGeometryCoordinates(feature.geometry).forEach((coordinate, index) =>
      add(
        `feature:${feature.id}:${index}`,
        'operational-vertex',
        coordinate,
        feature.id === options.selectedFeatureId ? 0 : 10,
        `${feature.name} vertex ${index + 1}`,
      ),
    );
  }
  for (const parcel of options.parcels) {
    parcel.polygon
      .slice(0, -1)
      .forEach((coordinate, index) =>
        add(
          `parcel:${parcel.id}:${index}`,
          'parcel-vertex',
          coordinate,
          20,
          `${parcel.name} parcel vertex ${index + 1}`,
        ),
      );
  }
  for (const [index, coordinate] of (options.displayGridCoordinates ?? []).entries()) {
    add(`grid:${index}`, 'display-grid', coordinate, 30, 'Display-grid intersection');
  }
  if (options.selectedTerrainCellCoordinate) {
    add(
      'selected-terrain-cell',
      'selected-terrain-cell',
      options.selectedTerrainCellCoordinate,
      5,
      'Selected terrain cell',
    );
  }
  const buckets = new Map<string, OperationalSnapCandidate[]>();
  for (const candidate of candidates) {
    const key = bucketKey(candidate.screen.x, candidate.screen.y, cellSizePixels);
    const bucket = buckets.get(key) ?? [];
    bucket.push(candidate);
    buckets.set(key, bucket);
  }
  const frozenBuckets = new Map<string, readonly OperationalSnapCandidate[]>();
  for (const [key, bucket] of buckets) {
    frozenBuckets.set(
      key,
      Object.freeze(
        bucket.sort(
          (left, right) => left.priority - right.priority || left.id.localeCompare(right.id),
        ),
      ),
    );
  }
  return Object.freeze({
    candidateCount: candidates.length,
    cellSizePixels,
    buckets: frozenBuckets,
  });
}

export function findOperationalSnap(
  index: OperationalSnapIndex,
  screen: Readonly<{ x: number; y: number }>,
  tolerancePixels = 12,
): OperationalSnapResult | null {
  if (!Number.isFinite(screen.x) || !Number.isFinite(screen.y)) {
    throw new Error('Operational snap query requires finite screen coordinates.');
  }
  if (!Number.isFinite(tolerancePixels) || tolerancePixels < 0 || tolerancePixels > 48) {
    throw new Error('Operational snap tolerance must be between 0 and 48 pixels.');
  }
  const radius = Math.ceil(tolerancePixels / index.cellSizePixels);
  const centerX = Math.floor(screen.x / index.cellSizePixels);
  const centerY = Math.floor(screen.y / index.cellSizePixels);
  let best: OperationalSnapResult | null = null;
  for (let y = centerY - radius; y <= centerY + radius; y += 1) {
    for (let x = centerX - radius; x <= centerX + radius; x += 1) {
      for (const candidate of index.buckets.get(`${x}:${y}`) ?? []) {
        const distance = Math.hypot(candidate.screen.x - screen.x, candidate.screen.y - screen.y);
        if (distance > tolerancePixels) continue;
        const result = Object.freeze({ candidate, screenDistancePixels: distance });
        if (
          !best ||
          distance < best.screenDistancePixels ||
          (distance === best.screenDistancePixels &&
            (candidate.priority < best.candidate.priority ||
              (candidate.priority === best.candidate.priority && candidate.id < best.candidate.id)))
        ) {
          best = result;
        }
      }
    }
  }
  return best;
}

function bucketKey(x: number, y: number, cellSize: number): string {
  return `${Math.floor(x / cellSize)}:${Math.floor(y / cellSize)}`;
}
