export interface UsgsOperationSnapshot {
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly intentRevision: number;
  readonly candidateId?: string;
}

export interface UsgsOperationCurrentState {
  readonly projectId: string;
  readonly projectSessionGeneration: number;
  readonly intentRevision: number;
  readonly candidateId: string | null;
}

export function nextUsgsIntentRevision(
  currentRevision: number,
  operationActive: boolean,
): number | null {
  if (!Number.isSafeInteger(currentRevision) || currentRevision < 0)
    throw new Error('USGS intent revision must be a non-negative safe integer.');
  return operationActive ? null : currentRevision + 1;
}

export function isUsgsOperationSnapshotCurrent(
  operation: UsgsOperationSnapshot,
  current: UsgsOperationCurrentState,
): boolean {
  return (
    operation.projectId === current.projectId &&
    operation.projectSessionGeneration === current.projectSessionGeneration &&
    operation.intentRevision === current.intentRevision &&
    (operation.candidateId === undefined || operation.candidateId === current.candidateId)
  );
}
