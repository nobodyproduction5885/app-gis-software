import { assertNonEmptyText, copyAndFreezeJson } from './immutable';

export type ProvenanceClassification = 'Imported' | 'Observed' | 'Derived' | 'Estimated';

export type ParameterValue = string | number | boolean | null;

export interface MethodMetadata {
  readonly name: string;
  readonly version: string;
  readonly parameters: Readonly<Record<string, ParameterValue>>;
}

export interface SourceProvenance {
  readonly classification: Exclude<ProvenanceClassification, 'Derived'>;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface DerivedProvenance {
  readonly classification: 'Derived';
  readonly sourceLayerIds: readonly string[];
  readonly method: MethodMetadata;
  readonly units: string;
  readonly generatedAt: string;
  /** Deterministic fingerprint of the immutable source bytes/values used by the method. */
  readonly sourceFingerprint?: string;
  /** Fingerprint of canonical result dimensions, elevations, and no-data mask. */
  readonly resultContentFingerprint?: string;
  readonly changedCellCount?: number;
  readonly unresolvedCellCount?: number;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export type TerrainProvenance = SourceProvenance | DerivedProvenance;

export const TERRAIN_FINGERPRINT_PATTERN = /^fnv1a64:[0-9a-f]{16}$/;
export const MAX_PROVENANCE_SOURCE_LAYERS = 32;
export const MAX_PROVENANCE_MESSAGES = 100;
export const MAX_PROVENANCE_MESSAGE_LENGTH = 2_000;
export const MAX_METHOD_PARAMETERS = 50;

export interface TerrainProvenanceContext {
  readonly layerId: string;
  readonly cellCount: number;
}

/**
 * Constructs provenance at the terrain trust boundary.
 *
 * Types are deliberately not trusted here: bundles and IndexedDB records arrive as
 * ordinary structured data. Unknown fields are rejected so reports cannot present
 * unsupported caller-controlled claims as provenance truth.
 */
export function createTerrainProvenance(
  value: unknown,
  context: TerrainProvenanceContext,
): TerrainProvenance {
  const input = plainRecord(value, 'Terrain provenance');
  const classification = input.classification;
  if (classification !== 'Derived') {
    if (
      classification !== 'Imported' &&
      classification !== 'Observed' &&
      classification !== 'Estimated'
    ) {
      throw new Error('Terrain provenance classification is unsupported.');
    }
    assertExactKeys(input, ['classification', 'warnings', 'limitations'], 'Terrain provenance');
    return copyAndFreezeJson({
      classification,
      warnings: boundedTextArray(input.warnings, 'Terrain provenance warnings'),
      limitations: boundedTextArray(input.limitations, 'Terrain provenance limitations'),
    });
  }

  assertExactKeys(
    input,
    [
      'classification',
      'sourceLayerIds',
      'method',
      'units',
      'generatedAt',
      'sourceFingerprint',
      'resultContentFingerprint',
      'changedCellCount',
      'unresolvedCellCount',
      'warnings',
      'limitations',
    ],
    'Derived provenance',
  );
  if (!Array.isArray(input.sourceLayerIds) || input.sourceLayerIds.length === 0) {
    throw new Error('Derived provenance requires at least one source layer ID.');
  }
  if (input.sourceLayerIds.length > MAX_PROVENANCE_SOURCE_LAYERS) {
    throw new Error(
      `Derived provenance may reference at most ${MAX_PROVENANCE_SOURCE_LAYERS} source layers.`,
    );
  }
  const sourceLayerIdValues = denseOrdinaryJsonArray(
    input.sourceLayerIds,
    'Derived provenance source layer IDs',
    MAX_PROVENANCE_SOURCE_LAYERS,
  );
  const sourceLayerIds = sourceLayerIdValues.map((sourceId, index) =>
    stableIdentifier(sourceId, `Derived provenance source layer ID ${index + 1}`),
  );
  if (new Set(sourceLayerIds).size !== sourceLayerIds.length) {
    throw new Error('Derived provenance source layer IDs must be unique.');
  }
  if (sourceLayerIds.includes(context.layerId)) {
    throw new Error(`Derived terrain ${context.layerId} cannot reference itself as a source.`);
  }

  const methodInput = plainRecord(input.method, 'Derived provenance method');
  assertExactKeys(methodInput, ['name', 'version', 'parameters'], 'Derived provenance method');
  const method = {
    name: requiredText(methodInput.name, 'Derived provenance method name', 200),
    version: requiredText(methodInput.version, 'Derived provenance method version', 100),
    parameters: methodParameters(methodInput.parameters),
  };
  const generatedAt = isoTimestamp(input.generatedAt, 'Derived provenance generation timestamp');
  const units = requiredText(input.units, 'Derived provenance units', 200);
  const sourceFingerprint = optionalFingerprint(
    input,
    'sourceFingerprint',
    'Derived provenance source fingerprint',
  );
  const resultContentFingerprint = optionalFingerprint(
    input,
    'resultContentFingerprint',
    'Derived provenance result-content fingerprint',
  );
  const changedCellCount = optionalCellCount(
    input,
    'changedCellCount',
    'Derived provenance changed-cell count',
    context.cellCount,
  );
  const unresolvedCellCount = optionalCellCount(
    input,
    'unresolvedCellCount',
    'Derived provenance unresolved-cell count',
    context.cellCount,
  );

  return copyAndFreezeJson({
    classification: 'Derived' as const,
    sourceLayerIds,
    method,
    units,
    generatedAt,
    ...(sourceFingerprint === undefined ? {} : { sourceFingerprint }),
    ...(resultContentFingerprint === undefined ? {} : { resultContentFingerprint }),
    ...(changedCellCount === undefined ? {} : { changedCellCount }),
    ...(unresolvedCellCount === undefined ? {} : { unresolvedCellCount }),
    warnings: boundedTextArray(input.warnings, 'Derived provenance warnings'),
    limitations: boundedTextArray(input.limitations, 'Derived provenance limitations'),
  });
}

export function isTerrainFingerprint(value: unknown): value is string {
  return typeof value === 'string' && TERRAIN_FINGERPRINT_PATTERN.test(value);
}

function plainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (!isPlainObjectPrototype(prototype)) {
    throw new Error(`${label} must be a plain object.`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw new Error(`${label} must contain only JSON object keys.`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || 'get' in descriptor || 'set' in descriptor) {
      throw new Error(`${label}.${key} must be an ordinary JSON field.`);
    }
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      throw new Error(`${label} contains forbidden object key ${key}.`);
    }
  }
  return value as Record<string, unknown>;
}

function isPlainObjectPrototype(prototype: object | null): boolean {
  if (prototype === null || prototype === Object.prototype) return true;
  // Structured clones can originate in another realm (for example IndexedDB), so
  // identity with this realm's Object.prototype is insufficient. A genuine foreign
  // Object.prototype still terminates the chain and has the same intrinsic own keys;
  // class instances and caller-supplied inheritance do not.
  if (Object.getPrototypeOf(prototype) !== null) return false;
  const expectedKeys = Reflect.ownKeys(Object.prototype);
  const actualKeys = Reflect.ownKeys(prototype);
  if (
    actualKeys.length !== expectedKeys.length ||
    expectedKeys.some((key) => !actualKeys.includes(key))
  ) {
    return false;
  }
  const constructor = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
  return typeof constructor === 'function' && constructor.name === 'Object';
}

function assertExactKeys(
  input: Record<string, unknown>,
  allowedKeys: readonly string[],
  label: string,
): void {
  const allowed = new Set(allowedKeys);
  const unknown = Object.keys(input)
    .filter((key) => !allowed.has(key))
    .sort((left, right) => left.localeCompare(right));
  if (unknown.length > 0) {
    throw new Error(`${label} contains unsupported field(s): ${unknown.join(', ')}.`);
  }
}

function boundedTextArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_PROVENANCE_MESSAGES) {
    throw new Error(`${label} must contain at most ${MAX_PROVENANCE_MESSAGES} entries.`);
  }
  const entries = denseOrdinaryJsonArray(value, label, MAX_PROVENANCE_MESSAGES);
  return Object.freeze(
    entries.map((entry, index) =>
      requiredText(entry, `${label} entry ${index + 1}`, MAX_PROVENANCE_MESSAGE_LENGTH),
    ),
  );
}

/**
 * Accepts structured-clone arrays from another realm while rejecting array-shaped
 * objects that cannot be represented as an ordinary dense JSON array. Frozen data
 * properties remain valid; accessors, holes, custom prototypes, and extra keys do not.
 */
function denseOrdinaryJsonArray(
  value: unknown,
  label: string,
  maximumLength: number,
): readonly unknown[] {
  if (!Array.isArray(value) || value.length > maximumLength) {
    throw new Error(`${label} must be a dense ordinary JSON array.`);
  }
  if (!isOrdinaryArrayPrototype(Object.getPrototypeOf(value))) {
    throw new Error(`${label} must be a dense ordinary JSON array.`);
  }

  const indexKeys = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const key = String(index);
    indexKeys.add(key);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) {
      throw new Error(
        `${label} must be a dense ordinary JSON array; entry ${index + 1} is missing.`,
      );
    }
    if (
      !descriptor.enumerable ||
      !('value' in descriptor) ||
      'get' in descriptor ||
      'set' in descriptor
    ) {
      throw new Error(`${label} entry ${index + 1} must be an ordinary JSON array value.`);
    }
  }

  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length' || (typeof key === 'string' && indexKeys.has(key))) continue;
    if (typeof key !== 'string') {
      throw new Error(`${label} must contain only ordinary JSON array keys.`);
    }
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      throw new Error(`${label} contains forbidden array key ${key}.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor?.enumerable) {
      throw new Error(`${label} contains unsupported enumerable array key ${key}.`);
    }
    throw new Error(`${label} must contain only ordinary JSON array keys.`);
  }

  return value;
}

function isOrdinaryArrayPrototype(prototype: object | null): boolean {
  if (prototype === Array.prototype) return true;
  if (!prototype || !Array.isArray(prototype)) return false;
  if (!isPlainObjectPrototype(Object.getPrototypeOf(prototype))) return false;

  const expectedKeys = Reflect.ownKeys(Array.prototype);
  const actualKeys = Reflect.ownKeys(prototype);
  if (
    actualKeys.length !== expectedKeys.length ||
    expectedKeys.some((key) => !actualKeys.includes(key))
  ) {
    return false;
  }
  const constructor = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
  return typeof constructor === 'function' && constructor.name === 'Array';
}

function methodParameters(value: unknown): Readonly<Record<string, ParameterValue>> {
  const input = plainRecord(value, 'Derived provenance method parameters');
  const keys = Object.keys(input);
  if (keys.length > MAX_METHOD_PARAMETERS) {
    throw new Error(
      `Derived provenance method parameters may contain at most ${MAX_METHOD_PARAMETERS} entries.`,
    );
  }
  const parameters: Record<string, ParameterValue> = {};
  for (const key of keys) {
    const normalizedKey = assertNonEmptyText(key, 'Derived provenance parameter name', 100);
    if (normalizedKey !== key) {
      throw new Error('Derived provenance parameter names cannot contain surrounding whitespace.');
    }
    const parameter = input[key];
    if (
      parameter !== null &&
      typeof parameter !== 'string' &&
      typeof parameter !== 'number' &&
      typeof parameter !== 'boolean'
    ) {
      throw new Error(`Derived provenance parameter ${key} must contain a supported scalar value.`);
    }
    if (typeof parameter === 'number' && !Number.isFinite(parameter)) {
      throw new Error(`Derived provenance parameter ${key} must be finite.`);
    }
    if (typeof parameter === 'string' && parameter.length > 2_000) {
      throw new Error(`Derived provenance parameter ${key} must be 2,000 characters or fewer.`);
    }
    parameters[key] = parameter;
  }
  return Object.freeze(parameters);
}

function stableIdentifier(value: unknown, label: string): string {
  const id = requiredText(value, label, 200);
  if (id !== value) throw new Error(`${label} cannot contain surrounding whitespace.`);
  return id;
}

function requiredText(value: unknown, label: string, maximumLength: number): string {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  return assertNonEmptyText(value, label, maximumLength);
}

function isoTimestamp(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a valid ISO date/time.`);
  }
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match) throw new Error(`${label} must be a valid ISO date/time.`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[7] === 'Z' ? 0 : Number(match[9]);
  const offsetMinute = match[7] === 'Z' ? 0 : Number(match[10]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth =
    month >= 1 && month <= 12
      ? [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
      : 0;
  if (
    day < 1 ||
    day > daysInMonth ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59 ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw new Error(`${label} must be a valid ISO date/time.`);
  }
  return value;
}

function optionalFingerprint(
  input: Record<string, unknown>,
  key: 'sourceFingerprint' | 'resultContentFingerprint',
  label: string,
): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(input, key)) return undefined;
  const value = input[key];
  if (!isTerrainFingerprint(value)) {
    throw new Error(`${label} must use the canonical fnv1a64 fingerprint syntax.`);
  }
  return value;
}

function optionalCellCount(
  input: Record<string, unknown>,
  key: 'changedCellCount' | 'unresolvedCellCount',
  label: string,
  maximum: number,
): number | undefined {
  if (!Object.prototype.hasOwnProperty.call(input, key)) return undefined;
  const value = input[key];
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > maximum) {
    throw new Error(`${label} must be a non-negative safe integer no greater than ${maximum}.`);
  }
  return value as number;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const UINT_64_MASK = 0xffffffffffffffffn;

export function fingerprintBytes(bytes: Uint8Array): string {
  let hash = FNV_OFFSET;

  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & UINT_64_MASK;
  }

  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

export function fingerprintText(value: string): string {
  return fingerprintBytes(new TextEncoder().encode(value));
}

export function deterministicLayerId(prefix: string, identity: string): string {
  return `${prefix}-${fingerprintText(identity).slice('fnv1a64:'.length)}`;
}
