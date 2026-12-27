import { describe, expect, it } from 'vitest';
import { createParcel } from '../../src/domain/parcel';
import { selectBoundedParcelEditContext } from '../../src/rendering/parcelEditContext';

describe('bounded parcel editor context', () => {
  it('excludes the edited parcel and reuses only whole immutable parcel objects within budget', () => {
    const edited = parcel('edited', 0);
    const first = parcel('first', 10);
    const second = parcel('second', 20);
    const selection = selectBoundedParcelEditContext([edited, first, second], edited.id, 5);
    expect(selection.parcels).toEqual([first]);
    expect(selection.parcels[0]).toBe(first);
    expect(selection.vertexCount).toBe(4);
    expect(selection.truncated).toBe(true);
    expect(Object.isFrozen(selection.parcels)).toBe(true);
  });

  it('allows an explicit zero context budget without affecting persisted parcels', () => {
    const source = parcel('source', 0);
    const before = JSON.stringify(source);
    const selection = selectBoundedParcelEditContext([source], null, 0);
    expect(selection.parcels).toEqual([]);
    expect(selection.truncated).toBe(true);
    expect(JSON.stringify(source)).toBe(before);
  });
});

function parcel(id: string, offset: number) {
  return createParcel({
    id,
    name: id,
    polygon: [
      [offset, 0],
      [offset + 4, 0],
      [offset + 4, 4],
      [offset, 4],
      [offset, 0],
    ],
    status: 'active',
    createdAt: '2026-08-12T00:00:00.000Z',
    updatedAt: '2026-08-12T00:00:00.000Z',
  });
}
