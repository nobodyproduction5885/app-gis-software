import { copyAndFreezeJson } from './immutable';

export const PROJECTION_ADAPTER_VERSION = '1.0.0' as const;

export type OperationalAxisOrder = 'longitude-latitude' | 'easting-northing';
export type OperationalCrsKind = 'geographic' | 'projected';

export interface OperationalCrsReference {
  readonly identifier: string;
  readonly kind: OperationalCrsKind;
  readonly axisOrder: OperationalAxisOrder;
}

export interface OperationalTransformMetadata {
  readonly method: 'identity' | 'ltw-wgs84-utm' | 'ltw-wgs84-web-mercator';
  readonly version: typeof PROJECTION_ADAPTER_VERSION;
  readonly sourceCrs: OperationalCrsReference;
  readonly targetCrs: OperationalCrsReference;
}

export type OperationalTransformPlan =
  | {
      readonly status: 'supported';
      readonly metadata: OperationalTransformMetadata;
      readonly description: string;
    }
  | { readonly status: 'unsupported'; readonly reason: string };

export const WGS84_CRS: OperationalCrsReference = Object.freeze({
  identifier: 'EPSG:4326',
  kind: 'geographic',
  axisOrder: 'longitude-latitude',
});

export function createOperationalTransformPlan(
  sourceInput: OperationalCrsReference,
  targetInput: OperationalCrsReference,
): OperationalTransformPlan {
  const source = normalizeCrsReference(sourceInput);
  const target = normalizeCrsReference(targetInput);
  if (equivalentOperationalCrs(source, target)) {
    return Object.freeze({
      status: 'supported' as const,
      metadata: transformMetadata('identity', source, target),
      description: `No reprojection: ${source.identifier} already matches ${target.identifier}.`,
    });
  }
  const sourceWgs84 = source.identifier === WGS84_CRS.identifier;
  const targetWgs84 = target.identifier === WGS84_CRS.identifier;
  if (sourceWgs84 === targetWgs84) {
    return Object.freeze({
      status: 'unsupported' as const,
      reason: `The focused v0.7 adapter supports only explicit WGS84 conversion to or from a supported projected project CRS; ${source.identifier} to ${target.identifier} is unavailable.`,
    });
  }
  const projected = sourceWgs84 ? target : source;
  if (projected.kind !== 'projected' || projected.axisOrder !== 'easting-northing') {
    return Object.freeze({
      status: 'unsupported' as const,
      reason: 'The projected CRS must use explicit easting-northing axis order.',
    });
  }
  const method =
    projected.identifier === 'EPSG:3857'
      ? 'ltw-wgs84-web-mercator'
      : parseWgs84Utm(projected.identifier)
        ? 'ltw-wgs84-utm'
        : null;
  if (!method) {
    return Object.freeze({
      status: 'unsupported' as const,
      reason: `CRS ${projected.identifier} has no bundled deterministic definition. v0.7 supports WGS84 Web Mercator and WGS84 UTM zones without dynamic definition or datum-grid downloads.`,
    });
  }
  return Object.freeze({
    status: 'supported' as const,
    metadata: transformMetadata(method, source, target),
    description: `${source.identifier} ${source.axisOrder} → ${target.identifier} ${target.axisOrder} using ${method}@${PROJECTION_ADAPTER_VERSION}.`,
  });
}

export function normalizeOperationalTransformMetadata(
  value: unknown,
): OperationalTransformMetadata {
  const input = plainRecord(value, 'Operational transform');
  exactKeys(input, ['method', 'version', 'sourceCrs', 'targetCrs'], 'Operational transform');
  const sourceCrs = normalizeCrsReference(input.sourceCrs);
  const targetCrs = normalizeCrsReference(input.targetCrs);
  const plan = createOperationalTransformPlan(sourceCrs, targetCrs);
  if (plan.status === 'unsupported') throw new Error(plan.reason);
  if (input.version !== PROJECTION_ADAPTER_VERSION || input.method !== plan.metadata.method) {
    throw new Error(
      'Operational transform metadata does not match the exact focused projection plan.',
    );
  }
  return plan.metadata;
}

export function normalizeCrsReference(value: unknown): OperationalCrsReference {
  const input = plainRecord(value, 'Operational CRS');
  exactKeys(input, ['identifier', 'kind', 'axisOrder'], 'Operational CRS');
  const identifier = normalizeCrsIdentifier(input.identifier);
  const kind = input.kind;
  const axisOrder = input.axisOrder;
  if (kind !== 'geographic' && kind !== 'projected') {
    throw new Error('Operational CRS kind must be geographic or projected.');
  }
  if (axisOrder !== 'longitude-latitude' && axisOrder !== 'easting-northing') {
    throw new Error('Operational CRS axis order is unsupported.');
  }
  if (kind === 'geographic' && axisOrder !== 'longitude-latitude') {
    throw new Error('Geographic operational CRS values must use longitude-latitude axis order.');
  }
  if (kind === 'projected' && axisOrder !== 'easting-northing') {
    throw new Error('Projected operational CRS values must use easting-northing axis order.');
  }
  const knownKind = knownOperationalCrsKind(identifier);
  if (!knownKind) {
    throw new Error(`CRS ${identifier} has no recognized semantics.`);
  }
  if (knownKind !== kind) {
    throw new Error(`Operational CRS ${identifier} is ${knownKind}, not ${kind}.`);
  }
  return copyAndFreezeJson({ identifier, kind, axisOrder });
}

export function normalizeCrsIdentifier(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Operational CRS identifier must be text.');
  const normalized = value
    .trim()
    .toUpperCase()
    .replace(/^URN:OGC:DEF:CRS:EPSG::/, 'EPSG:');
  if (normalized === 'CRS84' || normalized === 'OGC:CRS84' || normalized === 'EPSG:4326') {
    return 'EPSG:4326';
  }
  const match = /^EPSG:(\d{4,6})$/.exec(normalized);
  if (!match || Number(match[1]) < 1) {
    throw new Error(`Unsupported CRS identifier syntax: ${value}.`);
  }
  return `EPSG:${Number(match[1])}`;
}

export function equivalentOperationalCrs(
  firstInput: OperationalCrsReference,
  secondInput: OperationalCrsReference,
): boolean {
  const first = normalizeCrsReference(firstInput);
  const second = normalizeCrsReference(secondInput);
  return (
    first.identifier === second.identifier &&
    first.kind === second.kind &&
    first.axisOrder === second.axisOrder
  );
}

export function knownOperationalCrsKind(identifierInput: string): OperationalCrsKind | null {
  const identifier = normalizeCrsIdentifier(identifierInput);
  if (identifier === 'EPSG:4326' || identifier === 'EPSG:4269') return 'geographic';
  if (
    identifier === 'EPSG:3857' ||
    parseWgs84Utm(identifier) ||
    /^EPSG:269(0[1-9]|1[0-9]|2[0-3])$/.test(identifier)
  ) {
    return 'projected';
  }
  return null;
}

export function parseWgs84Utm(
  identifier: string,
): { readonly zone: number; readonly hemisphere: 'north' | 'south' } | null {
  const match = /^EPSG:(326|327)(\d{2})$/.exec(identifier);
  if (!match) return null;
  const zone = Number(match[2]);
  if (zone < 1 || zone > 60) return null;
  return Object.freeze({ zone, hemisphere: match[1] === '326' ? 'north' : 'south' });
}

function transformMetadata(
  method: OperationalTransformMetadata['method'],
  sourceCrs: OperationalCrsReference,
  targetCrs: OperationalCrsReference,
): OperationalTransformMetadata {
  return copyAndFreezeJson({ method, version: PROJECTION_ADAPTER_VERSION, sourceCrs, targetCrs });
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.prototype.toString.call(value) !== '[object Object]') {
    throw new Error(`${label} must be a plain object.`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== 'string' ||
      key === '__proto__' ||
      key === 'prototype' ||
      key === 'constructor'
    ) {
      throw new Error(`${label} contains an unsafe object key.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error(`${label}.${key} must be an ordinary data property.`);
    }
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  input: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const unexpected = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unexpected.length > 0)
    throw new Error(`${label} contains unsupported fields: ${unexpected.join(', ')}.`);
}
