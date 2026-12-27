import { validateDimensions } from '../domain/terrain';

/** Maximum vertices allocated for an interactive display mesh. */
export const MAX_RENDER_MESH_VERTICES = 160_000;

export interface TerrainDisplayDimensions {
  readonly width: number;
  readonly height: number;
}

export function getTerrainDisplayDimensions(
  sourceWidth: number,
  sourceHeight: number,
  vertexBudget = MAX_RENDER_MESH_VERTICES,
): TerrainDisplayDimensions {
  validateDimensions(sourceWidth, sourceHeight);
  if (!Number.isInteger(vertexBudget) || vertexBudget < 4) {
    throw new Error('Render vertex budget must be an integer of at least 4.');
  }
  return Object.freeze(renderDimensions(sourceWidth, sourceHeight, vertexBudget));
}

export function sampleTerrainAxis(sourceLength: number, displayLength: number): number[] {
  if (displayLength === sourceLength) {
    return Array.from({ length: sourceLength }, (_, index) => index);
  }
  if (displayLength === 1) return [0];

  return Array.from({ length: displayLength }, (_, index) =>
    Math.round((index * (sourceLength - 1)) / (displayLength - 1)),
  );
}

function renderDimensions(
  sourceWidth: number,
  sourceHeight: number,
  vertexBudget: number,
): TerrainDisplayDimensions {
  if (sourceWidth * sourceHeight <= vertexBudget) {
    return { width: sourceWidth, height: sourceHeight };
  }

  const sourceSegmentAspect = (sourceWidth - 1) / (sourceHeight - 1);
  const maximumWidth = Math.min(sourceWidth, Math.floor(vertexBudget / 2));
  const targetWidth = Math.sqrt(vertexBudget * sourceSegmentAspect);
  const fullHeightWidth = vertexBudget / sourceHeight;
  const widthCandidates = new Set<number>([2, maximumWidth, sourceWidth]);

  for (const center of [targetWidth, fullHeightWidth]) {
    const rounded = Math.round(center);
    for (let offset = -2; offset <= 2; offset += 1) {
      widthCandidates.add(rounded + offset);
    }
  }

  let best = { width: 2, height: 2 };
  let bestAspectError = Number.POSITIVE_INFINITY;
  let bestVertexCount = 0;

  for (const candidate of widthCandidates) {
    const width = clampInteger(candidate, 2, maximumWidth);
    const maximumHeight = Math.min(sourceHeight, Math.floor(vertexBudget / width));
    if (maximumHeight < 2) continue;

    const idealHeight = 1 + (width - 1) / sourceSegmentAspect;
    const heightCandidates = new Set<number>([
      2,
      maximumHeight,
      sourceHeight,
      Math.floor(idealHeight),
      Math.ceil(idealHeight),
    ]);

    for (const heightCandidate of heightCandidates) {
      const height = clampInteger(heightCandidate, 2, maximumHeight);
      const vertexCount = width * height;
      const displaySegmentAspect = (width - 1) / (height - 1);
      const aspectError = Math.abs(Math.log(displaySegmentAspect / sourceSegmentAspect));

      if (
        aspectError < bestAspectError - Number.EPSILON ||
        (Math.abs(aspectError - bestAspectError) <= Number.EPSILON && vertexCount > bestVertexCount)
      ) {
        best = { width, height };
        bestAspectError = aspectError;
        bestVertexCount = vertexCount;
      }
    }
  }

  return best;
}

function clampInteger(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, Math.trunc(value)));
}
