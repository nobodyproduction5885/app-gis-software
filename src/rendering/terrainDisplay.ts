import * as THREE from 'three';
import type { TerrainColorRamp } from '../domain/project';
import {
  type TerrainDataset,
  type TerrainStatistics,
  type UnitDefinition,
} from '../domain/terrain';
import {
  getTerrainDisplayDimensions,
  MAX_RENDER_MESH_VERTICES,
  sampleTerrainAxis,
} from './terrainSampling';
export {
  getTerrainDisplayDimensions,
  MAX_RENDER_MESH_VERTICES,
  sampleTerrainAxis,
  type TerrainDisplayDimensions,
} from './terrainSampling';

export const TERRAIN_OBJECT_NAME = 'terrain-surface';

export interface TerrainDisplayGrid {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly width: number;
  readonly height: number;
  readonly sourceColumnIndices: readonly number[];
  readonly sourceRowIndices: readonly number[];
  readonly elevations: readonly number[];
  readonly noDataMask: readonly boolean[];
  readonly sourceCellsPerRenderedVertex: number;
  readonly reduced: boolean;
}

export interface RenderTransform {
  readonly width: number;
  readonly height: number;
  readonly minimum: number;
  readonly relief: number;
  readonly elevationOffset: number;
  readonly elevationScale: number;
  readonly mode: string;
}

export interface TerrainMeshResult {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly transform: RenderTransform;
  readonly displayGrid: TerrainDisplayGrid;
  readonly indexMode: 'original' | 'filtered-typed';
  readonly filteredTriangleCount: number;
}

export interface TerrainPresentation {
  readonly colorRamp: TerrainColorRamp;
  readonly wireframe: boolean;
  readonly opacity: number;
}

const DEFAULT_TERRAIN_PRESENTATION: TerrainPresentation = Object.freeze({
  colorRamp: 'elevation',
  wireframe: false,
  opacity: 1,
});

export function terrainDisplayResolutionLabel(dataset: TerrainDataset): string {
  const dimensions = getTerrainDisplayDimensions(dataset.width, dataset.height);
  if (dimensions.width === dataset.width && dimensions.height === dataset.height) {
    return `${dimensions.width.toLocaleString()} × ${dimensions.height.toLocaleString()} (full source grid)`;
  }
  const ratio = (dataset.width * dataset.height) / (dimensions.width * dimensions.height);
  return `${dataset.width.toLocaleString()} × ${dataset.height.toLocaleString()} source → ${dimensions.width.toLocaleString()} × ${dimensions.height.toLocaleString()} display (${ratio.toFixed(1)} source cells/display vertex)`;
}

export function createTerrainDisplayGrid(
  dataset: TerrainDataset,
  vertexBudget = MAX_RENDER_MESH_VERTICES,
): TerrainDisplayGrid {
  const dimensions = getTerrainDisplayDimensions(dataset.width, dataset.height, vertexBudget);
  const sourceColumnIndices = sampleTerrainAxis(dataset.width, dimensions.width);
  const sourceRowIndices = sampleTerrainAxis(dataset.height, dimensions.height);
  const elevations = new Array<number>(dimensions.width * dimensions.height);
  const noDataMask = new Array<boolean>(dimensions.width * dimensions.height);

  let displayIndex = 0;
  for (const sourceRow of sourceRowIndices) {
    const sourceRowOffset = sourceRow * dataset.width;
    for (const sourceColumn of sourceColumnIndices) {
      const sourceIndex = sourceRowOffset + sourceColumn;
      elevations[displayIndex] = dataset.elevations[sourceIndex];
      noDataMask[displayIndex] = dataset.noData.mask[sourceIndex];
      displayIndex += 1;
    }
  }

  const renderedVertices = dimensions.width * dimensions.height;
  return Object.freeze({
    sourceWidth: dataset.width,
    sourceHeight: dataset.height,
    width: dimensions.width,
    height: dimensions.height,
    sourceColumnIndices: Object.freeze(sourceColumnIndices),
    sourceRowIndices: Object.freeze(sourceRowIndices),
    elevations: Object.freeze(elevations),
    noDataMask: Object.freeze(noDataMask),
    sourceCellsPerRenderedVertex: (dataset.width * dataset.height) / renderedVertices,
    reduced: dimensions.width !== dataset.width || dimensions.height !== dataset.height,
  });
}

export function createTerrainMesh(
  dataset: TerrainDataset,
  summary: TerrainStatistics,
  verticalExaggeration: number,
  presentation: Partial<TerrainPresentation> = DEFAULT_TERRAIN_PRESENTATION,
): TerrainMeshResult {
  if (summary.validCellCount === 0) {
    throw new Error('The active terrain layer has no valid elevation cells to render.');
  }

  const displayGrid = createTerrainDisplayGrid(dataset);
  const transform = createRenderTransform(dataset, summary, verticalExaggeration);
  const geometry = new THREE.PlaneGeometry(
    transform.width,
    transform.height,
    displayGrid.width - 1,
    displayGrid.height - 1,
  );
  const positions = geometry.getAttribute('position');
  const expectedPositionCount = displayGrid.width * displayGrid.height;
  if (positions.count !== expectedPositionCount) {
    geometry.dispose();
    throw new Error(
      `Terrain display geometry has ${positions.count} positions but expected ${expectedPositionCount}.`,
    );
  }
  const colors = new Float32Array(positions.count * 3);
  const minimum = summary.minimum ?? 0;
  const relief = summary.relief ?? 0;
  const color = new THREE.Color();
  const resolvedPresentation = { ...DEFAULT_TERRAIN_PRESENTATION, ...presentation };

  for (let index = 0; index < positions.count; index += 1) {
    const missing = displayGrid.noDataMask[index];
    const elevation = missing ? minimum : displayGrid.elevations[index];
    positions.setZ(index, (elevation - transform.elevationOffset) * transform.elevationScale);

    const normalized = missing || relief === 0 ? 0.5 : (elevation - minimum) / relief;
    setTerrainColor(color, normalized, missing, resolvedPresentation.colorRamp);
    colors[index * 3] = color.r;
    colors[index * 3 + 1] = color.g;
    colors[index * 3 + 2] = color.b;
  }

  positions.needsUpdate = true;
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  let indexMode: TerrainMeshResult['indexMode'] = 'original';
  let filteredTriangleCount = 0;
  const hasMissingDisplayCells = displayGrid.noDataMask.some(Boolean);
  const originalIndex = geometry.getIndex();
  if (hasMissingDisplayCells && originalIndex) {
    const filteredIndices = new Uint32Array(originalIndex.count);
    let writeOffset = 0;

    for (let offset = 0; offset < originalIndex.count; offset += 3) {
      const a = originalIndex.getX(offset);
      const b = originalIndex.getX(offset + 1);
      const c = originalIndex.getX(offset + 2);
      if (displayGrid.noDataMask[a] || displayGrid.noDataMask[b] || displayGrid.noDataMask[c]) {
        filteredTriangleCount += 1;
        continue;
      }
      filteredIndices[writeOffset] = a;
      filteredIndices[writeOffset + 1] = b;
      filteredIndices[writeOffset + 2] = c;
      writeOffset += 3;
    }

    geometry.setIndex(new THREE.BufferAttribute(filteredIndices.subarray(0, writeOffset), 1));
    indexMode = 'filtered-typed';
  }

  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.02,
    side: THREE.DoubleSide,
    wireframe: resolvedPresentation.wireframe,
    opacity: resolvedPresentation.opacity,
    transparent: resolvedPresentation.opacity < 1,
    depthWrite: resolvedPresentation.opacity >= 1,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = TERRAIN_OBJECT_NAME;
  mesh.rotation.x = -Math.PI / 2;

  return Object.freeze({
    mesh,
    transform,
    displayGrid,
    indexMode,
    filteredTriangleCount,
  });
}

export function updateTerrainMeshPresentation(
  result: TerrainMeshResult,
  dataset: TerrainDataset,
  summary: TerrainStatistics,
  verticalExaggeration: number,
  presentation: TerrainPresentation,
): RenderTransform {
  const transform = updateTerrainVerticalExaggeration(
    result,
    dataset,
    summary,
    verticalExaggeration,
  );
  updateTerrainColors(result, summary, presentation.colorRamp);
  updateTerrainMaterial(result, presentation.wireframe, presentation.opacity);
  return transform;
}

export function updateTerrainVerticalExaggeration(
  result: TerrainMeshResult,
  dataset: TerrainDataset,
  summary: TerrainStatistics,
  verticalExaggeration: number,
): RenderTransform {
  const transform = createRenderTransform(dataset, summary, verticalExaggeration);
  const positions = result.mesh.geometry.getAttribute('position');
  const minimum = summary.minimum ?? 0;

  for (let index = 0; index < positions.count; index += 1) {
    const missing = result.displayGrid.noDataMask[index];
    const elevation = missing ? minimum : result.displayGrid.elevations[index];
    positions.setZ(index, (elevation - transform.elevationOffset) * transform.elevationScale);
  }
  positions.needsUpdate = true;
  result.mesh.geometry.computeVertexNormals();
  return transform;
}

export function updateTerrainColors(
  result: TerrainMeshResult,
  summary: TerrainStatistics,
  colorRamp: TerrainColorRamp,
): void {
  const colors = result.mesh.geometry.getAttribute('color');
  const color = new THREE.Color();
  const minimum = summary.minimum ?? 0;
  const relief = summary.relief ?? 0;
  for (let index = 0; index < colors.count; index += 1) {
    const missing = result.displayGrid.noDataMask[index];
    const elevation = missing ? minimum : result.displayGrid.elevations[index];
    const normalized = missing || relief === 0 ? 0.5 : (elevation - minimum) / relief;
    setTerrainColor(color, normalized, missing, colorRamp);
    colors.setXYZ(index, color.r, color.g, color.b);
  }
  colors.needsUpdate = true;
}

export function updateTerrainMaterial(
  result: TerrainMeshResult,
  wireframe: boolean,
  opacity: number,
): void {
  result.mesh.material.wireframe = wireframe;
  result.mesh.material.opacity = opacity;
  result.mesh.material.transparent = opacity < 1;
  result.mesh.material.depthWrite = opacity >= 1;
  result.mesh.material.needsUpdate = true;
}

export function replaceTerrainObject(scene: THREE.Scene, next: THREE.Object3D | null): void {
  for (const existing of [...scene.children]) {
    if (existing.name === TERRAIN_OBJECT_NAME) {
      scene.remove(existing);
      disposeTerrainObject(existing);
    }
  }
  if (next) {
    scene.add(next);
  }
}

export function disposeTerrainObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const geometry = child.geometry as THREE.BufferGeometry;
    const attributeNames = Object.keys(geometry.attributes);
    geometry.dispose();
    geometry.setIndex(null);
    for (const attributeName of attributeNames) {
      geometry.deleteAttribute(attributeName);
    }

    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) {
      material.dispose();
    }
    child.material = [] as unknown as THREE.Material;
  });
}

export function createRenderTransform(
  dataset: TerrainDataset,
  summary: TerrainStatistics,
  verticalExaggeration: number,
): RenderTransform {
  const xCells = Math.max(dataset.width - 1, 1);
  const yCells = Math.max(dataset.height - 1, 1);
  const cellSize = dataset.georeferencing.cellSize;
  const sourceWidth = cellSize.status === 'known' ? cellSize.value.x * xCells : xCells;
  const sourceHeight = cellSize.status === 'known' ? cellSize.value.y * yCells : yCells;
  const sourceMaximum = Math.max(sourceWidth, sourceHeight, 1);
  const width = (sourceWidth / sourceMaximum) * 100;
  const height = (sourceHeight / sourceMaximum) * 100;
  const minimum = summary.minimum ?? 0;
  const relief = summary.relief ?? 0;

  let elevationScale = relief > 0 ? (20 / relief) * verticalExaggeration : 0;
  let mode = relief > 0 ? 'Relative display scale' : 'Flat terrain';

  if (dataset.horizontalUnits.status === 'known' && dataset.elevationUnits.status === 'known') {
    const horizontalScale = unitToMetres(dataset.horizontalUnits.value);
    const elevationUnitScale = unitToMetres(dataset.elevationUnits.value);
    if (horizontalScale !== null && elevationUnitScale !== null) {
      const worldPerMetre = 100 / (sourceMaximum * horizontalScale);
      elevationScale = elevationUnitScale * worldPerMetre * verticalExaggeration;
      mode = 'Physical horizontal/elevation scale';
    }
  }

  return Object.freeze({
    width,
    height,
    minimum,
    relief,
    elevationOffset: minimum + relief / 2,
    elevationScale,
    mode,
  });
}

function unitToMetres(unit: UnitDefinition): number | null {
  if (unit.code === 'metre') return 1;
  if (unit.code === 'foot') return 0.3048;
  return null;
}

function setTerrainColor(
  color: THREE.Color,
  normalized: number,
  missing: boolean,
  ramp: TerrainColorRamp,
): void {
  if (missing) {
    color.setRGB(0.08, 0.1, 0.12);
    return;
  }
  const value = Math.max(0, Math.min(1, normalized));
  if (ramp === 'grayscale') {
    const lightness = 0.18 + value * 0.72;
    color.setRGB(lightness, lightness, lightness);
    return;
  }
  if (ramp === 'high-contrast') {
    if (value < 0.25) color.setRGB(0.05, 0.2 + value * 1.2, 0.75);
    else if (value < 0.5) color.setRGB(0.1, 0.7, 0.35);
    else if (value < 0.75) color.setRGB(0.92, 0.7, 0.08);
    else color.setRGB(0.8, 0.12, 0.08);
    return;
  }
  if (ramp === 'lit') {
    const lightness = 0.32 + value * 0.35;
    color.setHSL(0.11, 0.22, lightness);
    return;
  }
  color.setHSL(0.33 - value * 0.25, 0.72, 0.32 + value * 0.28);
}
