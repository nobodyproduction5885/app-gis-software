import * as THREE from 'three';

export interface ViewBounds {
  readonly center: Readonly<{ x: number; y: number; z: number }>;
  readonly size: Readonly<{ x: number; y: number; z: number }>;
}

export interface PerspectiveFit {
  readonly position: Readonly<{ x: number; y: number; z: number }>;
  readonly target: Readonly<{ x: number; y: number; z: number }>;
  readonly near: number;
  readonly far: number;
  readonly minDistance: number;
  readonly maxDistance: number;
}

export interface OrthographicFit {
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly position: Readonly<{ x: number; y: number; z: number }>;
  readonly target: Readonly<{ x: number; y: number; z: number }>;
  readonly near: number;
  readonly far: number;
  readonly minZoom: number;
  readonly maxZoom: number;
}

export function viewBoundsFromObject(object: THREE.Object3D): ViewBounds {
  object.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(object);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  return Object.freeze({
    center: Object.freeze({ x: center.x, y: center.y, z: center.z }),
    size: Object.freeze({ x: size.x, y: size.y, z: size.z }),
  });
}

export function calculatePerspectiveFit(
  bounds: ViewBounds,
  verticalFieldOfViewDegrees: number,
  aspect: number,
): PerspectiveFit {
  const safeAspect = Math.max(aspect, 0.05);
  const verticalFov = THREE.MathUtils.degToRad(verticalFieldOfViewDegrees);
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * safeAspect);
  const horizontalDistance = bounds.size.x / (2 * Math.tan(horizontalFov / 2));
  const verticalExtent = Math.max(bounds.size.z, bounds.size.y * 1.5);
  const verticalDistance = verticalExtent / (2 * Math.tan(verticalFov / 2));
  const maximumDimension = Math.max(bounds.size.x, bounds.size.y, bounds.size.z, 1);
  const distance = Math.max(horizontalDistance, verticalDistance, maximumDimension * 0.7) * 1.35;
  const target = Object.freeze({ ...bounds.center });
  return Object.freeze({
    position: Object.freeze({
      x: bounds.center.x + distance * 0.55,
      y: bounds.center.y + distance * 0.72,
      z: bounds.center.z + distance,
    }),
    target,
    near: Math.max(distance / 2_000, 0.01),
    far: Math.max(distance * 100, maximumDimension * 200, 1_000),
    minDistance: Math.max(maximumDimension * 0.02, 0.1),
    maxDistance: Math.max(maximumDimension * 30, distance * 4),
  });
}

export function calculateOrthographicFit(bounds: ViewBounds, aspect: number): OrthographicFit {
  const safeAspect = Math.max(aspect, 0.05);
  const terrainWidth = Math.max(bounds.size.x, 1);
  const terrainDepth = Math.max(bounds.size.z, 1);
  let halfWidth = terrainWidth * 0.55;
  let halfHeight = terrainDepth * 0.55;
  if (halfWidth / halfHeight < safeAspect) {
    halfWidth = halfHeight * safeAspect;
  } else {
    halfHeight = halfWidth / safeAspect;
  }
  const maximumDimension = Math.max(terrainWidth, terrainDepth, bounds.size.y, 1);
  const distance = Math.max(maximumDimension * 2, bounds.size.y * 4 + 10);
  return Object.freeze({
    halfWidth,
    halfHeight,
    position: Object.freeze({
      x: bounds.center.x,
      y: bounds.center.y + distance,
      z: bounds.center.z,
    }),
    target: Object.freeze({ ...bounds.center }),
    near: Math.max(distance / 10_000, 0.01),
    far: Math.max(distance * 4, maximumDimension * 10),
    minZoom: 0.1,
    maxZoom: 40,
  });
}

export function applyPerspectiveFit(
  camera: THREE.PerspectiveCamera,
  bounds: ViewBounds,
  aspect: number,
): PerspectiveFit {
  const fit = calculatePerspectiveFit(bounds, camera.fov, aspect);
  camera.aspect = Math.max(aspect, 0.05);
  camera.position.set(fit.position.x, fit.position.y, fit.position.z);
  camera.near = fit.near;
  camera.far = fit.far;
  camera.up.set(0, 1, 0);
  camera.lookAt(fit.target.x, fit.target.y, fit.target.z);
  camera.updateProjectionMatrix();
  return fit;
}

export function applyOrthographicFit(
  camera: THREE.OrthographicCamera,
  bounds: ViewBounds,
  aspect: number,
): OrthographicFit {
  const fit = calculateOrthographicFit(bounds, aspect);
  camera.left = -fit.halfWidth;
  camera.right = fit.halfWidth;
  camera.top = fit.halfHeight;
  camera.bottom = -fit.halfHeight;
  camera.near = fit.near;
  camera.far = fit.far;
  camera.zoom = 1;
  camera.position.set(fit.position.x, fit.position.y, fit.position.z);
  camera.up.set(0, 0, -1);
  camera.lookAt(fit.target.x, fit.target.y, fit.target.z);
  camera.updateProjectionMatrix();
  return fit;
}

export function resizeOrthographicCamera(
  camera: THREE.OrthographicCamera,
  bounds: ViewBounds,
  aspect: number,
): void {
  const fit = calculateOrthographicFit(bounds, aspect);
  camera.left = -fit.halfWidth;
  camera.right = fit.halfWidth;
  camera.top = fit.halfHeight;
  camera.bottom = -fit.halfHeight;
  camera.updateProjectionMatrix();
}
