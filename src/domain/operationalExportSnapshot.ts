import type { OperationalGeoJsonExport } from './operationalGeoJson';

export interface OperationalExportBinding {
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly contentRevision: number;
  readonly exportTarget: string;
  readonly exportScope: string;
  readonly selectedLayerId: string | null;
  readonly selectedFeatureId: string | null;
  readonly markedFeatureIds: readonly string[];
}
export type OperationalExportDestination = 'browser' | 'native';
export interface OperationalExportSnapshot {
  readonly canConsume: (
    binding: OperationalExportBinding,
    destination: OperationalExportDestination,
  ) => boolean;
  readonly consume: (
    binding: OperationalExportBinding,
    destination: OperationalExportDestination,
  ) => OperationalGeoJsonExport;
  readonly invalidate: () => void;
}
export function operationalExportBindingKey(binding: OperationalExportBinding): string {
  return JSON.stringify({ ...binding, markedFeatureIds: [...binding.markedFeatureIds].sort() });
}

/** Explicitly prepared, immutable bytes; one consumption per destination, no time cache. */
export function prepareOperationalExportSnapshot(
  binding: OperationalExportBinding,
  exported: OperationalGeoJsonExport,
): OperationalExportSnapshot {
  const key = operationalExportBindingKey(binding);
  const owned = { ...exported, bytes: exported.bytes.slice() };
  const consumed = new Set<OperationalExportDestination>();
  let active = true;
  const matches = (current: OperationalExportBinding) => {
    if (operationalExportBindingKey(current) !== key) active = false;
    return active;
  };
  return Object.freeze({
    canConsume: (current: OperationalExportBinding, destination: OperationalExportDestination) =>
      matches(current) && !consumed.has(destination),
    consume: (current: OperationalExportBinding, destination: OperationalExportDestination) => {
      if (!matches(current) || consumed.has(destination)) {
        throw new Error(
          'Prepare a new export snapshot; this snapshot changed or was already consumed.',
        );
      }
      consumed.add(destination);
      // A transfer or caller mutation can never alter the other destination's immutable bytes.
      return Object.freeze({ ...owned, bytes: owned.bytes.slice() });
    },
    invalidate: () => {
      active = false;
    },
  });
}
