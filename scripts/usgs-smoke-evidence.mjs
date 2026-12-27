import { createHash } from 'node:crypto';

export const APPROVED_USGS_ORIGINS = Object.freeze([
  'https://tnmaccess.nationalmap.gov',
  'https://elevation.nationalmap.gov',
  'https://epqs.nationalmap.gov',
  'https://prd-tnm.s3.amazonaws.com',
]);

const approvedOrigins = new Set(APPROVED_USGS_ORIGINS);

export function offlineGuardOrigins(mode) {
  if (mode !== 'fixture' && mode !== 'live')
    throw new Error('Packaged USGS mode must be fixture or live.');
  return APPROVED_USGS_ORIGINS;
}

export function approvedUsgsRequest(url) {
  const parsed = new URL(url);
  return approvedOrigins.has(parsed.origin);
}

export function deriveOfflineRequestEvidence(launch2Requests, launch3Requests) {
  const launch2 = validateObservedUrls(launch2Requests, 'launch 2');
  const launch3 = validateObservedUrls(launch3Requests, 'launch 3');
  return Object.freeze({
    launch2: Object.freeze({ count: launch2.length, urls: Object.freeze(launch2) }),
    launch3: Object.freeze({ count: launch3.length, urls: Object.freeze(launch3) }),
    total: launch2.length + launch3.length,
  });
}

export function assertOfflineLaunchQuiet(evidence, launch) {
  const phase = launch === 2 ? evidence.launch2 : evidence.launch3;
  if (phase.count > 0)
    throw new Error(
      `Offline launch ${launch} attempted approved USGS request(s): ${phase.urls.join(', ')}`,
    );
}

export function buildStoredProjectEvidence(project) {
  if (!isPlainObject(project)) throw new Error('Stored project evidence must be a plain object.');
  const acquisitions = sortRecords(project.terrainAcquisitions, 'terrain acquisitions');
  const verifications = sortRecords(project.terrainVerifications, 'terrain verifications');
  const layerTruth = sortRecords(project.terrainLayers, 'terrain layers').map((layer) => ({
    id: layer.id,
    width: layer.width,
    height: layer.height,
    fingerprint: layer.source?.fingerprint,
    values: layer.elevations,
    mask: layer.noData?.mask,
    provenance: layer.provenance?.classification,
    crs: layer.crs,
  }));
  const layers = layerTruth.map(({ id, width, height, fingerprint, provenance, crs }) => ({
    id,
    width,
    height,
    fingerprint,
    provenance,
    crs,
  }));
  const provenance = {
    activeTerrainLayerId: project.activeTerrainLayerId,
    terrainLayers: layerTruth,
    terrainAcquisitions: acquisitions,
    terrainVerifications: verifications,
  };
  const canonicalProvenance = canonicalSerialize(provenance);
  return Object.freeze({
    summary: Object.freeze({
      id: project.id,
      schemaVersion: project.schemaVersion,
      layers,
      active: project.activeTerrainLayerId,
      acquisitionCount: acquisitions.length,
      verificationCount: verifications.length,
      provenanceSha256: sha256(canonicalProvenance),
    }),
    canonicalProvenance,
  });
}

export function assertEquivalentStoredEvidence(expected, actual, stage) {
  if (expected.canonicalProvenance !== actual.canonicalProvenance)
    throw new Error(
      `${stage} changed persisted terrain acquisition or verification provenance (${expected.summary.provenanceSha256} != ${actual.summary.provenanceSha256}).`,
    );
  if (canonicalSerialize(expected.summary) !== canonicalSerialize(actual.summary))
    throw new Error(`${stage} changed stored project evidence.`);
}

export function canonicalSerialize(value) {
  return JSON.stringify(normalizeJson(value, new Set()));
}

function normalizeJson(value, ancestors) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Evidence cannot contain non-finite numbers.');
    return value;
  }
  if (typeof value !== 'object') throw new Error('Evidence contains an unsupported value.');
  if (ancestors.has(value)) throw new Error('Evidence cannot contain cyclic values.');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => normalizeJson(entry, ancestors));
    if (!isPlainObject(value))
      throw new Error('Evidence must contain only JSON-like plain objects.');
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, normalizeJson(value[key], ancestors)]),
    );
  } finally {
    ancestors.delete(value);
  }
}

function sortRecords(value, label) {
  if (!Array.isArray(value)) throw new Error(`Stored ${label} must be an array.`);
  return [...value].sort((left, right) => {
    if (typeof left?.id !== 'string' || typeof right?.id !== 'string')
      throw new Error(`Stored ${label} require stable IDs.`);
    return left.id.localeCompare(right.id);
  });
}

function validateObservedUrls(value, label) {
  if (!Array.isArray(value)) throw new Error(`Offline ${label} requests must be an array.`);
  return value.map((url) => {
    if (typeof url !== 'string' || !approvedUsgsRequest(url))
      throw new Error(`Offline ${label} evidence contains an invalid request URL.`);
    return url;
  });
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
