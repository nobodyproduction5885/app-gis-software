import { describe, expect, it } from 'vitest';
import {
  buildOperationalSnapIndex,
  findOperationalSnap,
} from '../../src/domain/operationalSnapping';
import { createOperationalFeatureFixture } from '../helpers/operationalFixture';

describe('bounded deterministic operational snapping', () => {
  it('indexes enabled targets and chooses distance, then priority, then stable ID', () => {
    const feature = createOperationalFeatureFixture({
      type: 'Point',
      coordinates: [10, 10],
    });
    const index = buildOperationalSnapIndex({
      features: [feature],
      parcels: [
        {
          id: 'parcel-a',
          name: 'Parcel A',
          polygon: [
            [10, 10],
            [20, 10],
            [20, 20],
            [10, 20],
            [10, 10],
          ],
        },
      ],
      selectedFeatureId: feature.id,
      projectToScreen: ([x, y]) => ({ x, y }),
      displayGridCoordinates: [[10, 10]],
      selectedTerrainCellCoordinate: [10, 10],
    });
    expect(index.candidateCount).toBe(7);
    const snap = findOperationalSnap(index, { x: 10, y: 10 });
    expect(snap?.candidate.kind).toBe('operational-vertex');
    expect(snap?.candidate.priority).toBe(0);
    expect(snap?.screenDistancePixels).toBe(0);
  });

  it('honors target kinds, candidate budgets, screen tolerance, and finite projections', () => {
    const feature = createOperationalFeatureFixture();
    const index = buildOperationalSnapIndex({
      features: [feature],
      parcels: [],
      selectedFeatureId: null,
      projectToScreen: ([x, y]) => ({ x: x / 1000, y: y / 1000 }),
      enabledKinds: ['operational-vertex'],
      candidateBudget: 1,
    });
    expect(index.candidateCount).toBe(1);
    expect(findOperationalSnap(index, { x: 0, y: 0 }, 1)).toBeNull();
    expect(() =>
      buildOperationalSnapIndex({
        features: [feature],
        parcels: [],
        selectedFeatureId: null,
        projectToScreen: () => ({ x: Number.NaN, y: 0 }),
      }),
    ).toThrow(/non-finite/);
    expect(() => findOperationalSnap(index, { x: 0, y: 0 }, 49)).toThrow(/between 0 and 48/);
  });
});
