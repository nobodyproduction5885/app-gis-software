import { USGS_LIMITS } from './constants';
import type { UsgsAoiInput, UsgsOutputCrsProposal, Wgs84BoundingBox } from './types';

const METRES_PER_DEGREE_LATITUDE = 111_320;

export function normalizeUsgsAoi(input: UsgsAoiInput): Wgs84BoundingBox {
  let bounds: Wgs84BoundingBox;
  if (input.mode === 'bbox')
    bounds = { west: input.west, south: input.south, east: input.east, north: input.north };
  else {
    assertCoordinate(input.longitude, input.latitude);
    const halfWidth = input.mode === 'point-radius' ? input.radiusMetres : input.widthMetres / 2;
    const halfHeight = input.mode === 'point-radius' ? input.radiusMetres : input.heightMetres / 2;
    if (
      !Number.isFinite(halfWidth) ||
      !Number.isFinite(halfHeight) ||
      halfWidth <= 0 ||
      halfHeight <= 0
    )
      throw new Error('AOI width, height, or radius must be a positive finite distance.');
    const longitudeScale =
      METRES_PER_DEGREE_LATITUDE * Math.max(Math.cos((input.latitude * Math.PI) / 180), 0.01);
    bounds = {
      west: input.longitude - halfWidth / longitudeScale,
      east: input.longitude + halfWidth / longitudeScale,
      south: input.latitude - halfHeight / METRES_PER_DEGREE_LATITUDE,
      north: input.latitude + halfHeight / METRES_PER_DEGREE_LATITUDE,
    };
  }
  for (const value of Object.values(bounds))
    if (!Number.isFinite(value)) throw new Error('AOI coordinates must be finite decimal degrees.');
  if (bounds.west < -180 || bounds.east > 180 || bounds.south < -90 || bounds.north > 90)
    throw new Error('AOI coordinates must remain within WGS84 longitude and latitude bounds.');
  if (bounds.west >= bounds.east || bounds.south >= bounds.north)
    throw new Error(
      'AOI requires west < east and south < north; zero-area or reversed bounds are unsupported.',
    );
  if (bounds.east - bounds.west > 180)
    throw new Error('AOIs crossing the antimeridian are unsupported.');
  if (
    bounds.east - bounds.west > USGS_LIMITS.maximumAoiLongitudeSpanDegrees ||
    bounds.north - bounds.south > USGS_LIMITS.maximumAoiLatitudeSpanDegrees
  )
    throw new Error(
      `AOI span exceeds the ${USGS_LIMITS.maximumAoiLongitudeSpanDegrees}° × ${USGS_LIMITS.maximumAoiLatitudeSpanDegrees}° limit.`,
    );
  return Object.freeze({
    west: round(bounds.west),
    south: round(bounds.south),
    east: round(bounds.east),
    north: round(bounds.north),
  });
}

export function proposeUtmCrs(aoi: Wgs84BoundingBox): UsgsOutputCrsProposal {
  const longitude = (aoi.west + aoi.east) / 2,
    latitude = (aoi.south + aoi.north) / 2;
  if (aoi.south < -80 || aoi.north > 84)
    return Object.freeze({
      status: 'outside-utm',
      epsg: null,
      zone: null,
      hemisphere: null,
      warning:
        'The AOI lies outside supported UTM latitude limits; projected extraction is unavailable.',
    });
  const westZone = utmZone(aoi.west),
    eastZone = utmZone(Math.min(aoi.east, 179.999999)),
    zone = utmZone(longitude),
    hemisphere = latitude >= 0 ? 'north' : 'south';
  if (westZone !== eastZone)
    return Object.freeze({
      status: 'unsupported-zone-boundary',
      epsg: null,
      zone,
      hemisphere,
      warning: `The AOI crosses UTM zones ${westZone} and ${eastZone}; split the AOI or use an explicitly disclosed geographic workflow.`,
    });
  return Object.freeze({
    status: 'supported',
    epsg: `EPSG:${hemisphere === 'north' ? 326 : 327}${String(zone).padStart(2, '0')}`,
    zone,
    hemisphere,
    warning: null,
  });
}

export function approximateAoiSizeMetres(aoi: Wgs84BoundingBox): { width: number; height: number } {
  const latitude = ((aoi.south + aoi.north) / 2) * (Math.PI / 180);
  return {
    width: (aoi.east - aoi.west) * METRES_PER_DEGREE_LATITUDE * Math.cos(latitude),
    height: (aoi.north - aoi.south) * METRES_PER_DEGREE_LATITUDE,
  };
}
function assertCoordinate(longitude: number, latitude: number) {
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)
    throw new Error('Longitude must be between -180 and 180.');
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)
    throw new Error('Latitude must be between -90 and 90.');
}
function utmZone(longitude: number) {
  return Math.min(60, Math.max(1, Math.floor((longitude + 180) / 6) + 1));
}
function round(value: number) {
  return Number(value.toFixed(9));
}
