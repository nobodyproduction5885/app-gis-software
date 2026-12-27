import { describe, expect, it } from 'vitest';
import {
  clientPointToParcelProjectCoordinate,
  createParcelEditViewport,
  createTerrainSurfaceParcelEditViewport,
  parcelProjectPath,
  parcelViewportToProjectCoordinate,
  projectCoordinateToParcelViewport,
} from '../../src/rendering/parcelEditViewport';
import type { ParcelGraphicalEditMapping } from '../../src/rendering/parcelEditMapping';
import { parseTerrainJson } from '../../src/domain/import';
import { gridToProject } from '../../src/rendering/affineTransform';

describe('north-up parcel edit viewport', () => {
  it('fits a rotated terrain footprint while preserving aspect and north-up orientation', () => {
    const viewport = createParcelEditViewport(mapping({ values: [2, 0.5, 100, 1, -3, 200] }));
    expect(viewport.terrainFootprint).toHaveLength(4);
    for (const corner of viewport.terrainFootprint) {
      const rendered = projectCoordinateToParcelViewport(viewport, corner);
      expect(rendered.x).toBeGreaterThanOrEqual(0);
      expect(rendered.x).toBeLessThanOrEqual(viewport.width);
      expect(rendered.y).toBeGreaterThanOrEqual(0);
      expect(rendered.y).toBeLessThanOrEqual(viewport.height);
    }

    const south = projectCoordinateToParcelViewport(viewport, [110, viewport.projectBounds.south]);
    const north = projectCoordinateToParcelViewport(viewport, [110, viewport.projectBounds.north]);
    expect(north.y).toBeLessThan(south.y);
  });

  it('round-trips project, viewport, and client coordinates deterministically', () => {
    const viewport = createParcelEditViewport(mapping({ values: [2, 0, 100, 0, -2, 200] }));
    const source = [108.5, 191.25] as const;
    const rendered = projectCoordinateToParcelViewport(viewport, source);
    const restored = parcelViewportToProjectCoordinate(viewport, rendered);
    expect(restored[0]).toBeCloseTo(source[0], 12);
    expect(restored[1]).toBeCloseTo(source[1], 12);

    const client = clientPointToParcelProjectCoordinate(
      viewport,
      { x: rendered.x * 2 + 10, y: rendered.y * 2 + 20 },
      { left: 10, top: 20, width: viewport.width * 2, height: viewport.height * 2 },
    );
    expect(client[0]).toBeCloseTo(source[0], 12);
    expect(client[1]).toBeCloseTo(source[1], 12);
  });

  it('creates explicit open and closed SVG paths', () => {
    const viewport = createParcelEditViewport(mapping({ values: [1, 0, 0, 0, -1, 9] }));
    const coordinates = [
      [1, 1],
      [8, 1],
      [8, 8],
    ] as const;
    expect(parcelProjectPath(viewport, coordinates, false)).toMatch(/^M .+ L .+ L .+$/);
    expect(parcelProjectPath(viewport, coordinates, true)).toMatch(/ Z$/);
  });

  it('projects rotated and skewed affine coordinates onto the real terrain grid plane', () => {
    const transform = { values: [2, 0.5, 100, 1, -3, 200] } as const;
    const terrain = parseTerrainJson(
      JSON.stringify({
        schemaVersion: 1,
        type: 'terrain-grid',
        name: 'Skewed edit surface',
        width: 10,
        height: 10,
        elevations: new Array<number>(100).fill(1),
        transform: transform.values,
        crs: { identifier: 'EPSG:32615' },
        horizontalUnits: 'metres',
        elevationUnits: 'metres',
      }),
      { filename: 'skewed.json', importedAt: '2026-08-12T00:00:00.000Z' },
    ).dataset;
    const viewport = createTerrainSurfaceParcelEditViewport(mapping(transform), terrain, 900, 600);
    const project = gridToProject(transform, 6, 4);
    const rendered = projectCoordinateToParcelViewport(viewport, [project.x, project.y]);
    const surface = viewport.terrainSurface!;
    const world = {
      x: (6 / 9 - 0.5) * surface.renderedWidth,
      z: (4 / 9 - 0.5) * surface.renderedHeight,
    };

    expect(viewport.projection).toBe('terrain-surface');
    expect(rendered.x).toBeCloseTo(
      surface.projection.halfWidth +
        world.x * surface.projection.right.x +
        world.z * surface.projection.right.z,
      12,
    );
    expect(rendered.y).toBeCloseTo(
      surface.projection.halfHeight -
        (world.x * surface.projection.up.x + world.z * surface.projection.up.z),
      12,
    );
    const restored = parcelViewportToProjectCoordinate(viewport, rendered);
    expect(restored[0]).toBeCloseTo(project.x, 12);
    expect(restored[1]).toBeCloseTo(project.y, 12);
    expect(viewport.width / viewport.height).toBeCloseTo(900 / 600, 12);

    const renderedNorth = projectCoordinateToParcelViewport(viewport, [project.x, project.y + 1]);
    expect(renderedNorth.y).toBeLessThan(rendered.y);
  });
});

function mapping(
  transform: Extract<ParcelGraphicalEditMapping, { status: 'available' }>['transform'],
): Extract<ParcelGraphicalEditMapping, { status: 'available' }> {
  return Object.freeze({
    status: 'available',
    activeTerrainLayerId: 'terrain',
    terrainClassification: 'Imported',
    width: 10,
    height: 10,
    transform,
    crsIdentifier: 'EPSG:32615',
    horizontalUnit: 'metre',
    compatibilityFingerprint: 'fnv1a64:mapping',
  });
}
