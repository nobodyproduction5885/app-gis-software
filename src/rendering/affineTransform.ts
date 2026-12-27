import type { AffineTransform } from '../domain/terrain';

export interface GridCoordinate {
  readonly column: number;
  readonly row: number;
}

export interface ProjectCoordinate {
  readonly x: number;
  readonly y: number;
}

export type AffineInverseResult =
  | { readonly status: 'available'; readonly value: GridCoordinate }
  | { readonly status: 'unavailable'; readonly warning: string };

export function gridToProject(
  transform: AffineTransform,
  column: number,
  row: number,
): ProjectCoordinate {
  const [a, b, c, d, e, f] = transform.values;
  return Object.freeze({
    x: a * column + b * row + c,
    y: d * column + e * row + f,
  });
}

export function projectToGrid(
  transform: AffineTransform,
  x: number,
  y: number,
): AffineInverseResult {
  const [a, b, c, d, e, f] = transform.values;
  const determinant = affineDeterminant(transform);
  if (isSingularAffine(transform)) {
    return {
      status: 'unavailable',
      warning: 'Parcel placement is unavailable because the terrain affine transform is singular.',
    };
  }

  const translatedX = x - c;
  const translatedY = y - f;
  return {
    status: 'available',
    value: Object.freeze({
      column: (e * translatedX - b * translatedY) / determinant,
      row: (-d * translatedX + a * translatedY) / determinant,
    }),
  };
}

export function affineDeterminant(transform: AffineTransform): number {
  const [a, b, , d, e] = transform.values;
  return a * e - b * d;
}

export function isSingularAffine(transform: AffineTransform): boolean {
  const [a, b, , d, e] = transform.values;
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(d), Math.abs(e), 1);
  return Math.abs(affineDeterminant(transform)) <= Number.EPSILON * scale * scale * 32;
}
