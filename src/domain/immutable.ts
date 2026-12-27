export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Defensively copies and freezes the JSON-like metadata accepted by persisted projects.
 * Cycles, undefined values, functions, symbols, bigint values, and class instances are rejected.
 */
export function copyAndFreezeJson<T>(value: T, path = 'value'): T {
  return copyValue(value, path, new WeakSet<object>());
}

function copyValue<T>(value: T, path: string, ancestors: WeakSet<object>): T {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (typeof value !== 'object') {
    throw new Error(`${path} contains unsupported ${typeof value} data.`);
  }

  const object = value as object;
  if (ancestors.has(object)) {
    throw new Error(`${path} contains cyclic data.`);
  }
  ancestors.add(object);

  if (Array.isArray(value)) {
    const copy = value.map((entry, index) => copyValue(entry, `${path}[${index}]`, ancestors));
    ancestors.delete(object);
    return Object.freeze(copy) as T;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.prototype.toString.call(value) !== '[object Object]') {
    ancestors.delete(object);
    throw new Error(`${path} contains unsupported non-plain data.`);
  }

  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) {
      ancestors.delete(object);
      throw new Error(`${path} contains forbidden object key ${key}.`);
    }
    if (entry === undefined) {
      ancestors.delete(object);
      throw new Error(`${path}.${key} contains unsupported undefined data.`);
    }
    copy[key] = copyValue(entry, `${path}.${key}`, ancestors);
  }
  ancestors.delete(object);
  return Object.freeze(copy) as T;
}

export function assertNonEmptyText(value: string, label: string, maximumLength: number): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`${label} is required.`);
  }
  if (normalized.length > maximumLength) {
    throw new Error(`${label} must be ${maximumLength.toLocaleString()} characters or fewer.`);
  }
  return normalized;
}

export function normalizeOptionalText(
  value: string | undefined,
  label: string,
  maximumLength: number,
): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (!normalized) return undefined;
  if (normalized.length > maximumLength) {
    throw new Error(`${label} must be ${maximumLength.toLocaleString()} characters or fewer.`);
  }
  return normalized;
}

export function normalizeTags(tags: readonly string[] | undefined): readonly string[] {
  const normalized = [...new Set((tags ?? []).map((tag) => tag.trim()).filter(Boolean))];
  if (normalized.length > 50) {
    throw new Error('A record may have at most 50 tags.');
  }
  for (const tag of normalized) {
    if (tag.length > 80) {
      throw new Error('Tags must be 80 characters or fewer.');
    }
  }
  return Object.freeze(normalized);
}

export function assertIsoTimestamp(value: string, label: string): string {
  if (!value || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be a valid ISO date/time.`);
  }
  return value;
}
