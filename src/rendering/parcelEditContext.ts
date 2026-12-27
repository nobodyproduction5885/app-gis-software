import type { Parcel } from '../domain/parcel';
import { MAX_PARCEL_EDIT_CONTEXT_VERTICES } from '../domain/parcelEditSession';

export interface ParcelEditContextSelection {
  readonly parcels: readonly Parcel[];
  readonly vertexCount: number;
  readonly truncated: boolean;
  readonly vertexBudget: number;
}

/** Selects whole immutable parcel rings without truncating or copying their coordinates. */
export function selectBoundedParcelEditContext(
  parcels: readonly Parcel[],
  editedParcelId: string | null,
  vertexBudget = MAX_PARCEL_EDIT_CONTEXT_VERTICES,
): ParcelEditContextSelection {
  if (
    !Number.isInteger(vertexBudget) ||
    vertexBudget < 0 ||
    vertexBudget > MAX_PARCEL_EDIT_CONTEXT_VERTICES
  ) {
    throw new Error(
      `Parcel editor context budget must be an integer from 0 to ${MAX_PARCEL_EDIT_CONTEXT_VERTICES.toLocaleString()} vertices.`,
    );
  }
  const selected: Parcel[] = [];
  let vertexCount = 0;
  let truncated = false;
  for (const parcel of parcels) {
    if (parcel.id === editedParcelId) continue;
    const parcelVertexCount = Math.max(0, parcel.polygon.length - 1);
    if (parcelVertexCount > vertexBudget - vertexCount) {
      truncated = true;
      continue;
    }
    selected.push(parcel);
    vertexCount += parcelVertexCount;
  }
  return Object.freeze({
    parcels: Object.freeze(selected),
    vertexCount,
    truncated,
    vertexBudget,
  });
}
