import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyOrthographicFit,
  calculateOrthographicFit,
  calculatePerspectiveFit,
  resizeOrthographicCamera,
  type ViewBounds,
} from '../../src/rendering/cameraController';

function bounds(x: number, y: number, z: number): ViewBounds {
  return {
    center: { x: 10, y: 5, z: -20 },
    size: { x, y, z },
  };
}

describe('terrain camera fitting', () => {
  it.each([
    ['flat', bounds(100, 0, 100)],
    ['high relief', bounds(100, 500, 100)],
    ['extremely wide', bounds(10_000, 10, 2)],
    ['extremely tall', bounds(2, 10, 10_000)],
  ])('produces safe perspective planes and a finite fit for %s terrain', (_name, viewBounds) => {
    const fit = calculatePerspectiveFit(viewBounds, 55, 16 / 9);

    expect(Object.values(fit.position).every(Number.isFinite)).toBe(true);
    expect(fit.near).toBeGreaterThan(0);
    expect(fit.far).toBeGreaterThan(fit.near);
    expect(fit.maxDistance).toBeGreaterThan(fit.minDistance);
  });

  it('fits orthographic terrain to aspect without clipping and enforces north up', () => {
    const camera = new THREE.OrthographicCamera();
    const viewBounds = bounds(200, 20, 50);
    const fit = applyOrthographicFit(camera, viewBounds, 2);

    expect(fit.halfWidth / fit.halfHeight).toBeCloseTo(2, 8);
    expect(camera.left).toBe(-fit.halfWidth);
    expect(camera.right).toBe(fit.halfWidth);
    expect(camera.top).toBe(fit.halfHeight);
    expect(camera.bottom).toBe(-fit.halfHeight);
    expect(camera.up.toArray()).toEqual([0, 0, -1]);
    expect(camera.near).toBeGreaterThan(0);
    expect(camera.far).toBeGreaterThan(camera.near);
  });

  it('resizes an orthographic view deterministically without moving its camera', () => {
    const camera = new THREE.OrthographicCamera();
    const viewBounds = bounds(400, 10, 100);
    applyOrthographicFit(camera, viewBounds, 1);
    const position = camera.position.clone();
    resizeOrthographicCamera(camera, viewBounds, 2);
    const expected = calculateOrthographicFit(viewBounds, 2);

    expect(camera.position.toArray()).toEqual(position.toArray());
    expect(camera.left).toBe(-expected.halfWidth);
    expect(camera.top).toBe(expected.halfHeight);
  });
});
