import { USGS_EPQS_ENDPOINT, USGS_EPQS_WARNING, USGS_LIMITS } from './constants';
import { nativeUsgsTransport, readBoundedJson } from './boundedFetch';
import {
  assertPlainProviderObject,
  optionalFiniteNumber,
  optionalString,
} from './providerValidation';
import type { UsgsEpqsResult, UsgsTransport } from './types';

export async function verifyPointWithEpqs(
  longitude: number,
  latitude: number,
  options: {
    readonly units?: 'metres' | 'feet';
    readonly signal?: AbortSignal;
    readonly transport?: UsgsTransport;
  } = {},
): Promise<UsgsEpqsResult> {
  if (
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180 ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90
  )
    throw new Error('EPQS requires valid WGS84 longitude and latitude.');
  const units = options.units ?? 'metres';
  const url = new URL(USGS_EPQS_ENDPOINT);
  for (const [key, value] of Object.entries({
    x: String(longitude),
    y: String(latitude),
    wkid: '4326',
    units: units === 'metres' ? 'Meters' : 'Feet',
    includeDate: 'true',
  }))
    url.searchParams.set(key, value);
  const response = await (options.transport ?? nativeUsgsTransport).request(url, {
    signal: options.signal,
    timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
    maximumBytes: USGS_LIMITS.epqsResponseBytes,
    acceptedContentTypes: ['application/json'],
  });
  return normalizeEpqsResponse(
    await readBoundedJson(response, USGS_LIMITS.epqsResponseBytes, {
      signal: options.signal,
      timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
    }),
    units,
  );
}

export function normalizeEpqsResponse(value: unknown, units: 'metres' | 'feet'): UsgsEpqsResult {
  const raw = assertPlainProviderObject(value, 'EPQS response');
  if (raw.error) throw new Error('EPQS returned a provider error.');
  const location = assertPlainProviderObject(raw.location, 'EPQS location');
  const longitude = optionalFiniteNumber(location, 'x'),
    latitude = optionalFiniteNumber(location, 'y');
  const elevation =
    typeof raw.value === 'string' ? Number(raw.value) : optionalFiniteNumber(raw, 'value');
  if (longitude === null || latitude === null || elevation === null || !Number.isFinite(elevation))
    throw new Error('EPQS did not return a usable elevation value.');
  const attributes =
    raw.attributes && typeof raw.attributes === 'object'
      ? assertPlainProviderObject(raw.attributes, 'EPQS attributes')
      : {};
  return Object.freeze({
    longitude,
    latitude,
    value: elevation,
    units,
    rasterId: raw.rasterId === null || raw.rasterId === undefined ? null : String(raw.rasterId),
    resolution: optionalFiniteNumber(raw, 'resolution'),
    sourceDate: optionalString(attributes, 'AcquisitionDate', 100),
    warning: USGS_EPQS_WARNING,
  });
}
