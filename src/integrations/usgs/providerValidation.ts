import type { JsonValue } from '../../domain/immutable';

export function assertPlainProviderObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label} must be an object.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new Error(`${label} must be a plain object.`);
  for (const key of Object.keys(value))
    if (key === '__proto__' || key === 'prototype' || key === 'constructor')
      throw new Error(`${label} contains forbidden key ${key}.`);
  return value as Record<string, unknown>;
}

export function boundedProviderMetadata(
  value: Record<string, unknown>,
  keys: readonly string[],
): Readonly<Record<string, JsonValue>> {
  const result: Record<string, JsonValue> = {};
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === 'string') result[key] = candidate.slice(0, 500);
    else if (typeof candidate === 'number' && Number.isFinite(candidate)) result[key] = candidate;
    else if (typeof candidate === 'boolean' || candidate === null) result[key] = candidate;
  }
  return Object.freeze(result);
}

export function requiredString(
  record: Record<string, unknown>,
  key: string,
  label: string,
  maximum = 2_000,
): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim() === '' || value.length > maximum)
    throw new Error(`${label} is missing or invalid.`);
  return value.trim();
}
export function optionalString(
  record: Record<string, unknown>,
  key: string,
  maximum = 2_000,
): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim() && value.length <= maximum ? value.trim() : null;
}
export function optionalFiniteNumber(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
