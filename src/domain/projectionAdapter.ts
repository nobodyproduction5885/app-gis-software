import { normalizeOperationalGeometry, type OperationalGeometry } from './operationalGeometry';
import {
  PROJECTION_ADAPTER_VERSION,
  WGS84_CRS,
  createOperationalTransformPlan,
  equivalentOperationalCrs,
  knownOperationalCrsKind,
  normalizeCrsIdentifier,
  normalizeOperationalTransformMetadata,
  parseWgs84Utm,
  type OperationalCrsReference,
  type OperationalTransformMetadata,
  type OperationalTransformPlan,
} from './operationalProjectionContract';
import type { ProjectCoordinate } from './parcel';
import type { ProjectSpatialReference } from './spatialReference';

export { PROJECTION_ADAPTER_VERSION, WGS84_CRS, equivalentOperationalCrs, knownOperationalCrsKind };
export type ProjectionPlan = OperationalTransformPlan;

const WGS84_SEMI_MAJOR = 6_378_137;
const WGS84_FLATTENING = 1 / 298.257_223_563;
const WGS84_ECCENTRICITY_SQUARED = WGS84_FLATTENING * (2 - WGS84_FLATTENING);
const WGS84_SECOND_ECCENTRICITY_SQUARED =
  WGS84_ECCENTRICITY_SQUARED / (1 - WGS84_ECCENTRICITY_SQUARED);
const UTM_SCALE = 0.9996;
const WEB_MERCATOR_MAX_LATITUDE = 85.051_128_779_806_6;

export function projectOperationalCrs(reference: ProjectSpatialReference): OperationalCrsReference {
  if (
    reference.status !== 'known' ||
    reference.crs.status !== 'known' ||
    reference.horizontalUnits.status !== 'known'
  ) {
    throw new Error(
      `Operational CRS is unavailable because the project spatial reference or horizontal units are ${reference.status}.`,
    );
  }
  const identifier = normalizeCrsIdentifier(reference.crs.value.identifier);
  const unitCode = reference.horizontalUnits.value.code;
  const kind = knownOperationalCrsKind(identifier);
  if (!kind) {
    throw new Error(`CRS ${identifier} has no recognized semantics.`);
  }
  const expectedUnit = kind === 'geographic' ? 'degree' : 'metre';
  if (unitCode !== expectedUnit) {
    throw new Error(
      `CRS ${identifier} requires ${expectedUnit} horizontal units; received ${unitCode}.`,
    );
  }
  return Object.freeze({
    identifier,
    kind,
    axisOrder: kind === 'geographic' ? 'longitude-latitude' : 'easting-northing',
  });
}

export function createProjectionPlan(
  sourceInput: OperationalCrsReference,
  targetInput: OperationalCrsReference,
): ProjectionPlan {
  return createOperationalTransformPlan(sourceInput, targetInput);
}

export function transformOperationalCoordinate(
  coordinate: ProjectCoordinate,
  metadataInput: OperationalTransformMetadata,
): ProjectCoordinate {
  const metadata = normalizeOperationalTransformMetadata(metadataInput);
  assertFiniteCoordinate(coordinate, 'Projection input');
  if (metadata.method === 'identity')
    return Object.freeze([normalizeZero(coordinate[0]), normalizeZero(coordinate[1])]);
  const forward = metadata.sourceCrs.identifier === WGS84_CRS.identifier;
  let result: ProjectCoordinate;
  if (metadata.method === 'ltw-wgs84-web-mercator') {
    result = forward ? wgs84ToWebMercator(coordinate) : webMercatorToWgs84(coordinate);
  } else {
    const projectedIdentifier = forward
      ? metadata.targetCrs.identifier
      : metadata.sourceCrs.identifier;
    const definition = parseWgs84Utm(projectedIdentifier);
    if (!definition)
      throw new Error(`Bundled UTM definition ${projectedIdentifier} is unavailable.`);
    result = forward
      ? wgs84ToUtm(coordinate, definition.zone, definition.hemisphere)
      : utmToWgs84(coordinate, definition.zone, definition.hemisphere);
  }
  assertFiniteCoordinate(result, 'Projection result');
  return Object.freeze([normalizeZero(result[0]), normalizeZero(result[1])]);
}

export function transformOperationalGeometry(
  geometryInput: OperationalGeometry,
  metadata: OperationalTransformMetadata,
): OperationalGeometry {
  const geometry = normalizeOperationalGeometry(geometryInput);
  switch (geometry.type) {
    case 'Point':
      return normalizeOperationalGeometry({
        type: 'Point',
        coordinates: transformOperationalCoordinate(geometry.coordinates, metadata),
      });
    case 'LineString':
      return normalizeOperationalGeometry({
        type: 'LineString',
        coordinates: geometry.coordinates.map((coordinate) =>
          transformOperationalCoordinate(coordinate, metadata),
        ),
      });
    case 'Polygon':
      return normalizeOperationalGeometry({
        type: 'Polygon',
        coordinates: [
          geometry.coordinates[0].map((coordinate) =>
            transformOperationalCoordinate(coordinate, metadata),
          ),
        ],
      });
  }
}

export function projectionAdapterSupportedIdentifiers(): readonly string[] {
  const identifiers = ['EPSG:4326', 'EPSG:3857'];
  for (let zone = 1; zone <= 60; zone += 1) {
    identifiers.push(`EPSG:${32600 + zone}`, `EPSG:${32700 + zone}`);
  }
  return Object.freeze(identifiers);
}

function wgs84ToWebMercator([longitude, latitude]: ProjectCoordinate): ProjectCoordinate {
  assertLongitudeLatitude(longitude, latitude);
  if (Math.abs(latitude) > WEB_MERCATOR_MAX_LATITUDE) {
    throw new Error(
      `Latitude ${latitude} is outside the bounded Web Mercator extent ±${WEB_MERCATOR_MAX_LATITUDE}.`,
    );
  }
  const x = WGS84_SEMI_MAJOR * degreesToRadians(longitude);
  const y =
    latitude === 0
      ? 0
      : WGS84_SEMI_MAJOR * Math.log(Math.tan(Math.PI / 4 + degreesToRadians(latitude) / 2));
  return Object.freeze([x, y]);
}

function webMercatorToWgs84([x, y]: ProjectCoordinate): ProjectCoordinate {
  const maximum = Math.PI * WGS84_SEMI_MAJOR;
  if (Math.abs(x) > maximum || Math.abs(y) > maximum) {
    throw new Error('Web Mercator coordinate is outside the supported world extent.');
  }
  const longitude = radiansToDegrees(x / WGS84_SEMI_MAJOR);
  const latitude = radiansToDegrees(2 * Math.atan(Math.exp(y / WGS84_SEMI_MAJOR)) - Math.PI / 2);
  assertLongitudeLatitude(longitude, latitude);
  return Object.freeze([longitude, latitude]);
}

function wgs84ToUtm(
  [longitude, latitude]: ProjectCoordinate,
  zone: number,
  hemisphere: 'north' | 'south',
): ProjectCoordinate {
  assertLongitudeLatitude(longitude, latitude);
  if (latitude < -80 || latitude > 84) {
    throw new Error('WGS84 UTM conversion is bounded to latitudes from 80°S through 84°N.');
  }
  if ((hemisphere === 'north' && latitude < 0) || (hemisphere === 'south' && latitude > 0)) {
    throw new Error(
      `Latitude ${latitude} is incompatible with the target UTM ${hemisphere} hemisphere.`,
    );
  }
  const centralMeridian = zone * 6 - 183;
  if (Math.abs(normalizeLongitudeDifference(longitude - centralMeridian)) > 6) {
    throw new Error(
      `Longitude ${longitude} is outside the bounded ±6° working extent of UTM zone ${zone}.`,
    );
  }
  const latitudeRadians = degreesToRadians(latitude);
  const longitudeRadians = degreesToRadians(longitude);
  const centralRadians = degreesToRadians(centralMeridian);
  const sinLatitude = Math.sin(latitudeRadians);
  const cosLatitude = Math.cos(latitudeRadians);
  const tanLatitude = Math.tan(latitudeRadians);
  const n = WGS84_SEMI_MAJOR / Math.sqrt(1 - WGS84_ECCENTRICITY_SQUARED * sinLatitude ** 2);
  const t = tanLatitude ** 2;
  const c = WGS84_SECOND_ECCENTRICITY_SQUARED * cosLatitude ** 2;
  const a = cosLatitude * (longitudeRadians - centralRadians);
  const m = meridionalArc(latitudeRadians);
  const easting =
    500_000 +
    UTM_SCALE *
      n *
      (a +
        ((1 - t + c) * a ** 3) / 6 +
        ((5 - 18 * t + t ** 2 + 72 * c - 58 * WGS84_SECOND_ECCENTRICITY_SQUARED) * a ** 5) / 120);
  const northing =
    UTM_SCALE *
      (m +
        n *
          tanLatitude *
          (a ** 2 / 2 +
            ((5 - t + 9 * c + 4 * c ** 2) * a ** 4) / 24 +
            ((61 - 58 * t + t ** 2 + 600 * c - 330 * WGS84_SECOND_ECCENTRICITY_SQUARED) * a ** 6) /
              720)) +
    (hemisphere === 'south' ? 10_000_000 : 0);
  if (easting < 100_000 || easting > 900_000 || northing < 0 || northing > 10_000_000) {
    throw new Error('Projected UTM result is outside the supported easting/northing extent.');
  }
  return Object.freeze([easting, northing]);
}

function utmToWgs84(
  [easting, northing]: ProjectCoordinate,
  zone: number,
  hemisphere: 'north' | 'south',
): ProjectCoordinate {
  if (easting < 100_000 || easting > 900_000 || northing < 0 || northing > 10_000_000) {
    throw new Error('UTM coordinate is outside the supported easting/northing extent.');
  }
  const x = easting - 500_000;
  const y = northing - (hemisphere === 'south' ? 10_000_000 : 0);
  const m = y / UTM_SCALE;
  const e1 =
    (1 - Math.sqrt(1 - WGS84_ECCENTRICITY_SQUARED)) /
    (1 + Math.sqrt(1 - WGS84_ECCENTRICITY_SQUARED));
  const mu =
    m /
    (WGS84_SEMI_MAJOR *
      (1 -
        WGS84_ECCENTRICITY_SQUARED / 4 -
        (3 * WGS84_ECCENTRICITY_SQUARED ** 2) / 64 -
        (5 * WGS84_ECCENTRICITY_SQUARED ** 3) / 256));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const tanPhi1 = Math.tan(phi1);
  const n1 = WGS84_SEMI_MAJOR / Math.sqrt(1 - WGS84_ECCENTRICITY_SQUARED * sinPhi1 ** 2);
  const r1 =
    (WGS84_SEMI_MAJOR * (1 - WGS84_ECCENTRICITY_SQUARED)) /
    (1 - WGS84_ECCENTRICITY_SQUARED * sinPhi1 ** 2) ** 1.5;
  const t1 = tanPhi1 ** 2;
  const c1 = WGS84_SECOND_ECCENTRICITY_SQUARED * cosPhi1 ** 2;
  const d = x / (n1 * UTM_SCALE);
  const latitude =
    phi1 -
    ((n1 * tanPhi1) / r1) *
      (d ** 2 / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * WGS84_SECOND_ECCENTRICITY_SQUARED) * d ** 4) /
          24 +
        ((61 +
          90 * t1 +
          298 * c1 +
          45 * t1 ** 2 -
          252 * WGS84_SECOND_ECCENTRICITY_SQUARED -
          3 * c1 ** 2) *
          d ** 6) /
          720);
  const longitude =
    degreesToRadians(zone * 6 - 183) +
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * WGS84_SECOND_ECCENTRICITY_SQUARED + 24 * t1 ** 2) *
        d ** 5) /
        120) /
      cosPhi1;
  const result = Object.freeze([
    radiansToDegrees(longitude),
    radiansToDegrees(latitude),
  ]) as ProjectCoordinate;
  assertLongitudeLatitude(result[0], result[1]);
  return result;
}

function meridionalArc(latitudeRadians: number): number {
  const e2 = WGS84_ECCENTRICITY_SQUARED;
  return (
    WGS84_SEMI_MAJOR *
    ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * latitudeRadians -
      ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * latitudeRadians) +
      ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * latitudeRadians) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * latitudeRadians))
  );
}

function assertFiniteCoordinate(value: ProjectCoordinate, label: string): void {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !Number.isFinite(value[0]) ||
    !Number.isFinite(value[1])
  ) {
    throw new Error(`${label} must contain exactly two finite coordinates.`);
  }
}

function assertLongitudeLatitude(longitude: number, latitude: number): void {
  if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) {
    throw new Error('WGS84 longitude/latitude is outside the supported world extent.');
  }
}

function normalizeLongitudeDifference(value: number): number {
  let normalized = value;
  while (normalized > 180) normalized -= 360;
  while (normalized < -180) normalized += 360;
  return normalized;
}

function degreesToRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function radiansToDegrees(value: number): number {
  return (value * 180) / Math.PI;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}
