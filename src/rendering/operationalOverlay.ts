import * as THREE from 'three';
import type {
  OperationalFeature,
  OperationalFeatureLayer,
  OperationalLayerStyle,
} from '../domain/operationalFeature';
import { OPERATIONAL_FEATURE_BUDGETS } from '../domain/operationalFeature';
import type { AffineTransform, TerrainDataset } from '../domain/terrain';
import { projectToGrid } from './affineTransform';
import type { RenderTransform, TerrainDisplayGrid } from './terrainDisplay';

export const OPERATIONAL_OVERLAY_OBJECT_NAME = 'operational-feature-overlay';
export const OPERATIONAL_DRAPE_OFFSET = 0.52;
export const MAX_OPERATIONAL_STYLE_BATCHES = 256;

export interface OperationalOverlayResult {
  readonly object: THREE.Group;
  readonly warnings: readonly string[];
  readonly renderedFeatureIds: readonly string[];
  readonly vertexCount: number;
  readonly segmentCount: number;
  readonly markerCount: number;
  readonly labelCount: number;
  readonly pickingEntryCount: number;
  readonly truncated: boolean;
}

export interface CreateOperationalOverlayOptions {
  readonly visibleFeatureIds?: ReadonlySet<string> | null;
  readonly vertexBudget?: number;
  readonly segmentBudget?: number;
  readonly markerBudget?: number;
  readonly labelBudget?: number;
  readonly pickingEntryBudget?: number;
}

interface GridCoordinate {
  readonly column: number;
  readonly row: number;
}

interface TerrainPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface StyleBatch {
  readonly key: string;
  readonly style: OperationalLayerStyle;
  readonly selected: boolean;
  readonly pointPositions: number[];
  readonly pointFeatureIds: string[];
  readonly segmentPositions: number[];
  readonly segmentFeatureIds: string[];
  readonly fillPositions: number[];
  readonly fillFeatureIds: string[];
}

interface MutableBudget {
  vertices: number;
  segments: number;
  markers: number;
  labels: number;
  pickingEntries: number;
  truncated: boolean;
}

interface PlacementCounts {
  outside: number;
  noData: number;
  unavailable: number;
  omitted: number;
}

export function createOperationalOverlay(
  layers: readonly OperationalFeatureLayer[],
  features: readonly OperationalFeature[],
  selectedFeatureId: string | null,
  dataset: TerrainDataset,
  displayGrid: TerrainDisplayGrid,
  renderTransform: RenderTransform,
  options: CreateOperationalOverlayOptions = {},
): OperationalOverlayResult {
  const group = new THREE.Group();
  group.name = OPERATIONAL_OVERLAY_OBJECT_NAME;
  group.rotation.x = -Math.PI / 2;
  const warnings: string[] = [];
  if (dataset.georeferencing.transform.status !== 'known') {
    warnings.push(
      `Operational overlays are unavailable because the terrain affine transform is ${dataset.georeferencing.transform.status}.`,
    );
    return frozenResult(group, warnings, [], emptyBudget());
  }

  const vertexBudget = Math.min(
    options.vertexBudget ?? OPERATIONAL_FEATURE_BUDGETS.maximumRenderedVertices,
    OPERATIONAL_FEATURE_BUDGETS.maximumRenderedVertices,
  );
  const segmentBudget = Math.min(
    options.segmentBudget ?? OPERATIONAL_FEATURE_BUDGETS.maximumRenderedSegments,
    OPERATIONAL_FEATURE_BUDGETS.maximumRenderedSegments,
  );
  const markerBudget = Math.min(
    options.markerBudget ?? OPERATIONAL_FEATURE_BUDGETS.maximumRenderedMarkers,
    OPERATIONAL_FEATURE_BUDGETS.maximumRenderedMarkers,
  );
  const labelBudget = Math.min(
    options.labelBudget ?? OPERATIONAL_FEATURE_BUDGETS.maximumRenderedLabels,
    OPERATIONAL_FEATURE_BUDGETS.maximumRenderedLabels,
  );
  const pickingEntryBudget = Math.min(
    options.pickingEntryBudget ?? OPERATIONAL_FEATURE_BUDGETS.maximumPickingIndexEntries,
    OPERATIONAL_FEATURE_BUDGETS.maximumPickingIndexEntries,
  );
  const budget = emptyBudget();
  const placements: PlacementCounts = { outside: 0, noData: 0, unavailable: 0, omitted: 0 };
  const layerById = new Map(layers.map((layer) => [layer.id, layer]));
  const featureById = new Map(features.map((feature) => [feature.id, feature]));
  const visibleFeatureIds = options.visibleFeatureIds ?? null;
  const affineTransform = dataset.georeferencing.transform.value;
  const orderedLayers = [...layers]
    .filter((layer) => layer.visible)
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  const ordered: OperationalFeature[] = [];
  for (const layer of orderedLayers) {
    for (const featureId of layer.featureIds) {
      const feature = featureById.get(featureId);
      if (feature && (!visibleFeatureIds || visibleFeatureIds.has(feature.id)))
        ordered.push(feature);
    }
  }
  if (selectedFeatureId) {
    ordered.sort((left, right) =>
      left.id === selectedFeatureId ? -1 : right.id === selectedFeatureId ? 1 : 0,
    );
  }

  const batches = new Map<string, StyleBatch>();
  const renderedFeatureIds: string[] = [];
  const renderedFeatureSet = new Set<string>();
  let styleFallbackUsed = false;

  for (const feature of ordered) {
    if (budget.truncated) break;
    const layer = layerById.get(feature.layerId);
    if (!layer) continue;
    const selected = feature.id === selectedFeatureId;
    const effectiveStyle = selected
      ? selectedStyle({ ...layer.style, ...feature.styleOverride })
      : ({ ...layer.style, ...feature.styleOverride } as OperationalLayerStyle);
    let batchKey = `${layer.id}|${styleKey(effectiveStyle)}|${selected ? 'selected' : 'normal'}`;
    if (!batches.has(batchKey) && batches.size >= MAX_OPERATIONAL_STYLE_BATCHES) {
      styleFallbackUsed = true;
      batchKey = `${layer.id}|${styleKey(layer.style)}|normal`;
    }
    let batch = batches.get(batchKey);
    if (!batch) {
      const style = styleFallbackUsed && !selected ? layer.style : effectiveStyle;
      batch = {
        key: batchKey,
        style,
        selected,
        pointPositions: [],
        pointFeatureIds: [],
        segmentPositions: [],
        segmentFeatureIds: [],
        fillPositions: [],
        fillFeatureIds: [],
      };
      batches.set(batchKey, batch);
    }

    const before = budget.vertices;
    const labelAnchor = mapFeature(
      feature,
      batch,
      affineTransform,
      displayGrid,
      renderTransform,
      budget,
      placements,
      { vertexBudget, segmentBudget, markerBudget, pickingEntryBudget },
    );
    if (budget.vertices > before) {
      if (!renderedFeatureSet.has(feature.id)) {
        renderedFeatureSet.add(feature.id);
        renderedFeatureIds.push(feature.id);
      }
      if (
        labelAnchor &&
        effectiveStyle.labelMode !== 'none' &&
        budget.labels < labelBudget &&
        budget.vertices < vertexBudget &&
        budget.pickingEntries < pickingEntryBudget
      ) {
        const label = createLabelSprite(
          effectiveStyle.labelMode === 'category' ? feature.category : feature.name,
          effectiveStyle.color,
          feature.id,
          labelAnchor,
        );
        if (label) {
          group.add(label);
          budget.labels += 1;
          budget.vertices += 1;
          budget.pickingEntries += 1;
        }
      }
    }
  }

  for (const batch of batches.values()) addBatchObjects(group, batch);
  if (styleFallbackUsed) {
    warnings.push(
      `Operational overlay reached its ${MAX_OPERATIONAL_STYLE_BATCHES.toLocaleString()}-style batch budget; later feature overrides used their bounded layer style for display only.`,
    );
  }
  if (placements.outside > 0) {
    warnings.push(
      `${placements.outside.toLocaleString()} operational feature${placements.outside === 1 ? '' : 's'} extended outside the active terrain; outside portions were omitted without changing stored geometry.`,
    );
  }
  if (placements.noData > 0) {
    warnings.push(
      `${placements.noData.toLocaleString()} operational feature${placements.noData === 1 ? '' : 's'} crossed terrain no-data; visible spans or fills were split or omitted without inventing elevation.`,
    );
  }
  if (placements.unavailable > 0) {
    warnings.push(
      `${placements.unavailable.toLocaleString()} operational feature${placements.unavailable === 1 ? '' : 's'} could not be placed through the active terrain affine transform.`,
    );
  }
  if (placements.omitted > 0) {
    warnings.push(
      `${placements.omitted.toLocaleString()} operational feature${placements.omitted === 1 ? '' : 's'} had no renderable terrain-supported geometry.`,
    );
  }
  if (budget.truncated || budget.labels >= labelBudget) {
    warnings.push(
      `Operational display reached a renderer or picking budget; selected geometry was prioritized and omitted geometry remains unchanged in project records.`,
    );
  }
  return frozenResult(group, [...new Set(warnings)], renderedFeatureIds, budget);
}

export function operationalFeatureIdFromIntersection(
  intersection: THREE.Intersection,
): string | null {
  const direct = intersection.object.userData.operationalFeatureId as string | undefined;
  if (direct) return direct;
  if (intersection.object instanceof THREE.Points) {
    const ids = intersection.object.userData.pointFeatureIds as readonly string[] | undefined;
    return intersection.index === undefined ? null : (ids?.[intersection.index] ?? null);
  }
  if (intersection.object instanceof THREE.LineSegments) {
    const ids = intersection.object.userData.segmentFeatureIds as readonly string[] | undefined;
    return intersection.index === undefined
      ? null
      : (ids?.[Math.floor(intersection.index / 2)] ?? null);
  }
  if (intersection.object instanceof THREE.Mesh) {
    const ids = intersection.object.userData.fillFeatureIds as readonly string[] | undefined;
    return intersection.faceIndex === undefined || intersection.faceIndex === null
      ? null
      : (ids?.[intersection.faceIndex] ?? null);
  }
  return null;
}

export function disposeOperationalOverlay(object: THREE.Object3D): void {
  object.traverse((child) => {
    if ('geometry' in child && child.geometry instanceof THREE.BufferGeometry) {
      child.geometry.dispose();
      for (const attributeName of Object.keys(child.geometry.attributes)) {
        child.geometry.deleteAttribute(attributeName);
      }
    }
    if ('material' in child) {
      const value = child.material as THREE.Material | readonly THREE.Material[] | undefined;
      const materials = Array.isArray(value) ? value : value ? [value] : [];
      for (const material of materials) {
        if (material instanceof THREE.SpriteMaterial) material.map?.dispose();
        material.dispose();
      }
      child.material = [] as unknown as THREE.Material;
    }
    child.userData.pointFeatureIds = [];
    child.userData.segmentFeatureIds = [];
    child.userData.fillFeatureIds = [];
    delete child.userData.operationalFeatureId;
  });
  object.clear();
}

function mapFeature(
  feature: OperationalFeature,
  batch: StyleBatch,
  affineTransform: AffineTransform,
  displayGrid: TerrainDisplayGrid,
  renderTransform: RenderTransform,
  budget: MutableBudget,
  placements: PlacementCounts,
  limits: {
    readonly vertexBudget: number;
    readonly segmentBudget: number;
    readonly markerBudget: number;
    readonly pickingEntryBudget: number;
  },
): TerrainPoint | null {
  const gridCoordinates = coordinatesForFeature(feature).map(([x, y]) =>
    projectToGrid(affineTransform, x, y),
  );
  if (gridCoordinates.some((coordinate) => coordinate.status === 'unavailable')) {
    placements.unavailable += 1;
    placements.omitted += 1;
    return null;
  }
  const coordinates = gridCoordinates.map((coordinate) => {
    if (coordinate.status !== 'available') throw new Error('Unreachable affine mapping state.');
    return coordinate.value;
  });
  let outside = false;
  let noData = false;
  let anchor: TerrainPoint | null = null;
  const addPoint = (coordinate: GridCoordinate) => {
    if (!insideSourceGrid(coordinate, displayGrid)) {
      outside = true;
      return;
    }
    const point = displayedTerrainPoint(displayGrid, renderTransform, coordinate);
    if (!point) {
      noData = true;
      return;
    }
    anchor ??= point;
    if (
      budget.markers >= limits.markerBudget ||
      budget.vertices >= limits.vertexBudget ||
      budget.pickingEntries >= limits.pickingEntryBudget
    ) {
      budget.truncated = true;
      return;
    }
    batch.pointPositions.push(point.x, point.y, point.z);
    batch.pointFeatureIds.push(feature.id);
    budget.markers += 1;
    budget.vertices += 1;
    budget.pickingEntries += 1;
  };
  const addEdge = (start: GridCoordinate, end: GridCoordinate) => {
    const result = appendDrapedSegment(
      start,
      end,
      feature.id,
      batch,
      displayGrid,
      renderTransform,
      budget,
      limits,
    );
    outside ||= result.outside;
    noData ||= result.noData;
    anchor ??= result.anchor;
  };

  if (feature.geometry.type === 'Point') {
    addPoint(coordinates[0]);
  } else {
    for (let index = 1; index < coordinates.length; index += 1) {
      addEdge(coordinates[index - 1], coordinates[index]);
      if (budget.truncated) break;
    }
    if (feature.geometry.type === 'Polygon' && !budget.truncated && batch.style.fillOpacity > 0) {
      const fill = appendDrapedPolygonFill(
        coordinates.slice(0, -1),
        feature.id,
        batch,
        displayGrid,
        renderTransform,
        budget,
        limits,
      );
      outside ||= fill.outside;
      noData ||= fill.noData;
      anchor ??= fill.anchor;
    }
  }
  if (outside) placements.outside += 1;
  if (noData) placements.noData += 1;
  if (!anchor) placements.omitted += 1;
  return anchor;
}

function appendDrapedSegment(
  start: GridCoordinate,
  end: GridCoordinate,
  featureId: string,
  batch: StyleBatch,
  displayGrid: TerrainDisplayGrid,
  renderTransform: RenderTransform,
  budget: MutableBudget,
  limits: {
    readonly vertexBudget: number;
    readonly segmentBudget: number;
    readonly pickingEntryBudget: number;
  },
): { readonly outside: boolean; readonly noData: boolean; readonly anchor: TerrainPoint | null } {
  const clipped = clipGridSegment(
    start,
    end,
    displayGrid.sourceWidth - 1,
    displayGrid.sourceHeight - 1,
  );
  if (!clipped) return { outside: true, noData: false, anchor: null };
  const startDisplay = sourceToDisplayCoordinate(displayGrid, clipped.start);
  const endDisplay = sourceToDisplayCoordinate(displayGrid, clipped.end);
  const subdivisions = Math.max(
    1,
    Math.ceil(
      Math.max(
        Math.abs(endDisplay.column - startDisplay.column),
        Math.abs(endDisplay.row - startDisplay.row),
      ) * 2,
    ),
  );
  let previous: TerrainPoint | null = null;
  let anchor: TerrainPoint | null = null;
  let noData = false;
  for (let step = 0; step <= subdivisions; step += 1) {
    const fraction = step / subdivisions;
    const point = displayedTerrainPoint(displayGrid, renderTransform, {
      column: clipped.start.column + (clipped.end.column - clipped.start.column) * fraction,
      row: clipped.start.row + (clipped.end.row - clipped.start.row) * fraction,
    });
    if (!point) {
      noData = true;
      previous = null;
      continue;
    }
    anchor ??= point;
    if (previous) {
      if (
        budget.segments >= limits.segmentBudget ||
        budget.vertices + 2 > limits.vertexBudget ||
        budget.pickingEntries >= limits.pickingEntryBudget
      ) {
        budget.truncated = true;
        break;
      }
      batch.segmentPositions.push(previous.x, previous.y, previous.z, point.x, point.y, point.z);
      batch.segmentFeatureIds.push(featureId);
      budget.segments += 1;
      budget.vertices += 2;
      budget.pickingEntries += 1;
    }
    previous = point;
  }
  return { outside: clipped.clipped, noData, anchor };
}

function appendDrapedPolygonFill(
  ring: readonly GridCoordinate[],
  featureId: string,
  batch: StyleBatch,
  displayGrid: TerrainDisplayGrid,
  renderTransform: RenderTransform,
  budget: MutableBudget,
  limits: { readonly vertexBudget: number; readonly pickingEntryBudget: number },
): { readonly outside: boolean; readonly noData: boolean; readonly anchor: TerrainPoint | null } {
  if (ring.some((coordinate) => !insideSourceGrid(coordinate, displayGrid))) {
    return { outside: true, noData: false, anchor: null };
  }
  const triangles = THREE.ShapeUtils.triangulateShape(
    ring.map((coordinate) => new THREE.Vector2(coordinate.column, coordinate.row)),
    [],
  );
  let noData = false;
  let anchor: TerrainPoint | null = null;
  for (const triangle of triangles) {
    const subject = triangle.map((index) => ring[index]);
    const minimumColumn = Math.min(...subject.map((point) => point.column));
    const maximumColumn = Math.max(...subject.map((point) => point.column));
    const minimumRow = Math.min(...subject.map((point) => point.row));
    const maximumRow = Math.max(...subject.map((point) => point.row));
    const columnRange = displayCellRange(
      displayGrid.sourceColumnIndices,
      minimumColumn,
      maximumColumn,
    );
    const rowRange = displayCellRange(displayGrid.sourceRowIndices, minimumRow, maximumRow);
    for (let row = rowRange.start; row <= rowRange.end; row += 1) {
      for (let column = columnRange.start; column <= columnRange.end; column += 1) {
        const topLeft = row * displayGrid.width + column;
        const topRight = topLeft + 1;
        const bottomLeft = (row + 1) * displayGrid.width + column;
        const bottomRight = bottomLeft + 1;
        const c0 = displayGrid.sourceColumnIndices[column];
        const c1 = displayGrid.sourceColumnIndices[column + 1];
        const r0 = displayGrid.sourceRowIndices[row];
        const r1 = displayGrid.sourceRowIndices[row + 1];
        for (const terrainTriangle of [
          {
            indices: [topLeft, bottomLeft, topRight],
            points: [
              { column: c0, row: r0 },
              { column: c0, row: r1 },
              { column: c1, row: r0 },
            ],
          },
          {
            indices: [bottomLeft, bottomRight, topRight],
            points: [
              { column: c0, row: r1 },
              { column: c1, row: r1 },
              { column: c1, row: r0 },
            ],
          },
        ] as const) {
          if (
            terrainTriangle.indices.some(
              (index) =>
                displayGrid.noDataMask[index] || !Number.isFinite(displayGrid.elevations[index]),
            )
          ) {
            if (clipConvexPolygon(subject, terrainTriangle.points).length >= 3) noData = true;
            continue;
          }
          const clipped = clipConvexPolygon(subject, terrainTriangle.points);
          for (let index = 1; index < clipped.length - 1; index += 1) {
            if (
              budget.vertices + 3 > limits.vertexBudget ||
              budget.pickingEntries >= limits.pickingEntryBudget
            ) {
              budget.truncated = true;
              return { outside: false, noData, anchor };
            }
            const renderTriangle = [clipped[0], clipped[index], clipped[index + 1]].map((point) =>
              displayedTerrainPoint(displayGrid, renderTransform, point),
            );
            if (renderTriangle.some((point) => point === null)) {
              noData = true;
              continue;
            }
            for (const point of renderTriangle as readonly TerrainPoint[]) {
              anchor ??= point;
              batch.fillPositions.push(point.x, point.y, point.z);
            }
            batch.fillFeatureIds.push(featureId);
            budget.vertices += 3;
            budget.pickingEntries += 1;
          }
        }
      }
    }
  }
  return { outside: false, noData, anchor };
}

function addBatchObjects(group: THREE.Group, batch: StyleBatch): void {
  if (batch.pointPositions.length > 0) {
    const geometry = geometryFor(batch.pointPositions);
    const material = new THREE.PointsMaterial({
      color: batch.style.color,
      size: batch.style.pointSize,
      sizeAttenuation: false,
      depthTest: true,
      depthWrite: false,
    });
    const points = new THREE.Points(geometry, material);
    points.name = batch.selected ? 'selected-operational-points' : 'operational-points';
    points.userData.pointFeatureIds = Object.freeze([...batch.pointFeatureIds]);
    points.renderOrder = batch.selected ? 9 : 7;
    group.add(points);
  }
  if (batch.segmentPositions.length > 0) {
    const geometry = geometryFor(batch.segmentPositions);
    const material =
      batch.style.linePattern === 'dashed'
        ? new THREE.LineDashedMaterial({
            color: batch.style.color,
            linewidth: batch.style.lineWidth,
            dashSize: 2,
            gapSize: 1,
            depthTest: true,
            depthWrite: false,
          })
        : new THREE.LineBasicMaterial({
            color: batch.style.color,
            linewidth: batch.style.lineWidth,
            depthTest: true,
            depthWrite: false,
          });
    const lines = new THREE.LineSegments(geometry, material);
    if (material instanceof THREE.LineDashedMaterial) lines.computeLineDistances();
    lines.name = batch.selected ? 'selected-operational-lines' : 'operational-lines';
    lines.userData.segmentFeatureIds = Object.freeze([...batch.segmentFeatureIds]);
    lines.renderOrder = batch.selected ? 9 : 7;
    group.add(lines);
  }
  if (batch.fillPositions.length > 0) {
    const geometry = geometryFor(batch.fillPositions);
    const material = new THREE.MeshBasicMaterial({
      color: batch.style.fillColor,
      opacity: batch.style.fillOpacity,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = batch.selected ? 'selected-operational-fills' : 'operational-fills';
    mesh.userData.fillFeatureIds = Object.freeze([...batch.fillFeatureIds]);
    mesh.renderOrder = batch.selected ? 8 : 6;
    group.add(mesh);
  }
}

function createLabelSprite(
  text: string,
  color: string,
  featureId: string,
  position: TerrainPoint,
): THREE.Sprite | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = 'rgba(10, 18, 24, 0.86)';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = color;
  context.lineWidth = 4;
  context.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
  context.fillStyle = '#ffffff';
  context.font = '700 24px system-ui, sans-serif';
  context.textBaseline = 'middle';
  context.fillText(text.slice(0, 28), 12, canvas.height / 2, canvas.width - 24);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const material = new THREE.SpriteMaterial({ map: texture, depthTest: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.name = 'operational-label';
  sprite.userData.operationalFeatureId = featureId;
  sprite.position.set(position.x, position.y, position.z + 1.4);
  sprite.scale.set(18, 4.5, 1);
  sprite.renderOrder = 10;
  return sprite;
}

function coordinatesForFeature(
  feature: OperationalFeature,
): readonly (readonly [number, number])[] {
  switch (feature.geometry.type) {
    case 'Point':
      return [feature.geometry.coordinates];
    case 'LineString':
      return feature.geometry.coordinates;
    case 'Polygon':
      return feature.geometry.coordinates[0];
  }
}

function selectedStyle(style: OperationalLayerStyle): OperationalLayerStyle {
  return {
    ...style,
    color: '#00efff',
    fillColor: '#00efff',
    lineWidth: Math.min(8, style.lineWidth + 1),
    pointSize: Math.min(32, style.pointSize + 3),
    fillOpacity: Math.min(0.65, Math.max(0.25, style.fillOpacity + 0.12)),
  };
}

function styleKey(style: OperationalLayerStyle): string {
  return [
    style.color,
    style.fillColor,
    style.lineWidth,
    style.pointSize,
    style.fillOpacity,
    style.linePattern,
    style.labelMode,
  ].join('|');
}

function geometryFor(positions: readonly number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

function displayedTerrainPoint(
  displayGrid: TerrainDisplayGrid,
  transform: RenderTransform,
  source: GridCoordinate,
): TerrainPoint | null {
  const column = locateAxis(displayGrid.sourceColumnIndices, source.column);
  const row = locateAxis(displayGrid.sourceRowIndices, source.row);
  const topLeft = row.lower * displayGrid.width + column.lower;
  const topRight = topLeft + 1;
  const bottomLeft = (row.lower + 1) * displayGrid.width + column.lower;
  const bottomRight = bottomLeft + 1;
  const tx = column.fraction;
  const ty = row.fraction;
  const triangle =
    tx + ty <= 1
      ? [
          [topLeft, 1 - tx - ty],
          [bottomLeft, ty],
          [topRight, tx],
        ]
      : [
          [bottomLeft, 1 - tx],
          [bottomRight, tx + ty - 1],
          [topRight, 1 - ty],
        ];
  if (
    triangle.some(
      ([index, weight]) =>
        weight > Number.EPSILON &&
        (displayGrid.noDataMask[index] || !Number.isFinite(displayGrid.elevations[index])),
    )
  ) {
    return null;
  }
  const elevation = triangle.reduce(
    (sum, [index, weight]) => sum + displayGrid.elevations[index] * weight,
    0,
  );
  return {
    x: (source.column / (displayGrid.sourceWidth - 1) - 0.5) * transform.width,
    y: (0.5 - source.row / (displayGrid.sourceHeight - 1)) * transform.height,
    z:
      (elevation - transform.elevationOffset) * transform.elevationScale + OPERATIONAL_DRAPE_OFFSET,
  };
}

function sourceToDisplayCoordinate(
  displayGrid: TerrainDisplayGrid,
  source: GridCoordinate,
): GridCoordinate {
  return {
    column: locateAxis(displayGrid.sourceColumnIndices, source.column).continuousIndex,
    row: locateAxis(displayGrid.sourceRowIndices, source.row).continuousIndex,
  };
}

function insideSourceGrid(coordinate: GridCoordinate, displayGrid: TerrainDisplayGrid): boolean {
  return (
    coordinate.column >= 0 &&
    coordinate.row >= 0 &&
    coordinate.column <= displayGrid.sourceWidth - 1 &&
    coordinate.row <= displayGrid.sourceHeight - 1
  );
}

function locateAxis(
  indices: readonly number[],
  value: number,
): { readonly lower: number; readonly fraction: number; readonly continuousIndex: number } {
  if (value <= indices[0]) return { lower: 0, fraction: 0, continuousIndex: 0 };
  const last = indices.length - 1;
  if (value >= indices[last]) return { lower: last - 1, fraction: 1, continuousIndex: last };
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (indices[middle] <= value) low = middle;
    else high = middle;
  }
  const fraction = (value - indices[low]) / (indices[high] - indices[low]);
  return { lower: low, fraction, continuousIndex: low + fraction };
}

function displayCellRange(
  indices: readonly number[],
  minimum: number,
  maximum: number,
): { readonly start: number; readonly end: number } {
  const lastCell = indices.length - 2;
  return {
    start: Math.max(0, Math.min(lastCell, locateAxis(indices, minimum).lower)),
    end: Math.max(0, Math.min(lastCell, locateAxis(indices, maximum).lower)),
  };
}

function clipGridSegment(
  start: GridCoordinate,
  end: GridCoordinate,
  maximumColumn: number,
  maximumRow: number,
): {
  readonly start: GridCoordinate;
  readonly end: GridCoordinate;
  readonly clipped: boolean;
} | null {
  const deltaColumn = end.column - start.column;
  const deltaRow = end.row - start.row;
  let entering = 0;
  let leaving = 1;
  for (const [p, q] of [
    [-deltaColumn, start.column],
    [deltaColumn, maximumColumn - start.column],
    [-deltaRow, start.row],
    [deltaRow, maximumRow - start.row],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const ratio = q / p;
    if (p < 0) entering = Math.max(entering, ratio);
    else leaving = Math.min(leaving, ratio);
    if (entering > leaving) return null;
  }
  return {
    start: {
      column: start.column + deltaColumn * entering,
      row: start.row + deltaRow * entering,
    },
    end: {
      column: start.column + deltaColumn * leaving,
      row: start.row + deltaRow * leaving,
    },
    clipped: entering > 0 || leaving < 1,
  };
}

function clipConvexPolygon(
  subject: readonly GridCoordinate[],
  clip: readonly GridCoordinate[],
): readonly GridCoordinate[] {
  let output = [...subject];
  const orientation = polygonSignedArea(clip) >= 0 ? 1 : -1;
  for (let edgeIndex = 0; edgeIndex < clip.length; edgeIndex += 1) {
    const edgeStart = clip[edgeIndex];
    const edgeEnd = clip[(edgeIndex + 1) % clip.length];
    const input = output;
    output = [];
    if (input.length === 0) break;
    let start = input[input.length - 1];
    for (const end of input) {
      const endInside = cross(edgeStart, edgeEnd, end) * orientation >= -1e-9;
      const startInside = cross(edgeStart, edgeEnd, start) * orientation >= -1e-9;
      if (endInside) {
        if (!startInside) output.push(lineIntersection(start, end, edgeStart, edgeEnd));
        output.push(end);
      } else if (startInside) {
        output.push(lineIntersection(start, end, edgeStart, edgeEnd));
      }
      start = end;
    }
  }
  return output;
}

function lineIntersection(
  a: GridCoordinate,
  b: GridCoordinate,
  c: GridCoordinate,
  d: GridCoordinate,
): GridCoordinate {
  const abColumn = b.column - a.column;
  const abRow = b.row - a.row;
  const cdColumn = d.column - c.column;
  const cdRow = d.row - c.row;
  const denominator = abColumn * cdRow - abRow * cdColumn;
  if (Math.abs(denominator) <= Number.EPSILON) return b;
  const t = ((c.column - a.column) * cdRow - (c.row - a.row) * cdColumn) / denominator;
  return { column: a.column + t * abColumn, row: a.row + t * abRow };
}

function cross(a: GridCoordinate, b: GridCoordinate, point: GridCoordinate): number {
  return (b.column - a.column) * (point.row - a.row) - (b.row - a.row) * (point.column - a.column);
}

function polygonSignedArea(points: readonly GridCoordinate[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    area += current.column * next.row - next.column * current.row;
  }
  return area / 2;
}

function emptyBudget(): MutableBudget {
  return { vertices: 0, segments: 0, markers: 0, labels: 0, pickingEntries: 0, truncated: false };
}

function frozenResult(
  object: THREE.Group,
  warnings: readonly string[],
  renderedFeatureIds: readonly string[],
  budget: MutableBudget,
): OperationalOverlayResult {
  return Object.freeze({
    object,
    warnings: Object.freeze([...warnings]),
    renderedFeatureIds: Object.freeze([...renderedFeatureIds]),
    vertexCount: budget.vertices,
    segmentCount: budget.segments,
    markerCount: budget.markers,
    labelCount: budget.labels,
    pickingEntryCount: budget.pickingEntries,
    truncated: budget.truncated,
  });
}
