export type TerrainProcessingState = null | {
  readonly projectId: string;
  readonly operationId: number;
  readonly kind: 'initial-fill' | 'recompute';
  readonly sourceLayerId: string;
  readonly targetDerivedLayerId: string;
};
