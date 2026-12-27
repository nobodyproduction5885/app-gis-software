import { writeFileSync } from 'node:fs';
import { URL } from 'node:url';
import { writeArrayBuffer } from 'geotiff';

const projected = writeArrayBuffer([0, 10, 20, 30, 255, 50], {
  width: 3,
  height: 2,
  BitsPerSample: [8],
  SampleFormat: [1],
  GDAL_NODATA: '255',
  ModelPixelScale: [30, 30, 0],
  ModelTiepoint: [0, 0, 0, 500_000, 4_500_000, 0],
  GTModelTypeGeoKey: 1,
  GTRasterTypeGeoKey: 1,
  ProjectedCSTypeGeoKey: 32615,
  ProjLinearUnitsGeoKey: 9001,
  VerticalUnitsGeoKey: 9001,
  GeoKeyDirectory: [
    1, 1, 0, 5, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 32615, 3076, 0, 1, 9001, 4099, 0, 1, 9001,
  ],
});

const geographic = writeArrayBuffer([0, 1, 2, 3], {
  width: 2,
  height: 2,
  BitsPerSample: [8],
  SampleFormat: [1],
  ModelPixelScale: [0.1, 0.1, 0],
  ModelTiepoint: [0, 0, 0, -93, 45, 0],
  GTModelTypeGeoKey: 2,
  GTRasterTypeGeoKey: 1,
  GeographicTypeGeoKey: 4326,
  GeogAngularUnitsGeoKey: 9102,
  GeoKeyDirectory: [1, 1, 0, 4, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326, 2054, 0, 1, 9102],
});

writeFileSync(
  new URL('../tests/fixtures/geotiff/projected-real.tif', import.meta.url),
  new Uint8Array(projected),
);
writeFileSync(
  new URL('../tests/fixtures/geotiff/geographic-real.tif', import.meta.url),
  new Uint8Array(geographic),
);

const usgsValues = [0, 10, 20, 30, -9999, 50];
const projectedGeoKeys = (epsg = 32615) => [
  1,
  1,
  0,
  5,
  1024,
  0,
  1,
  1,
  1025,
  0,
  1,
  1,
  3072,
  0,
  1,
  epsg,
  3076,
  0,
  1,
  9001,
  4099,
  0,
  1,
  9001,
];
const geographicGeoKeys = [
  1, 1, 0, 4, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326, 2054, 0, 1, 9102,
];

function writeUsgsFixture(name, options) {
  writeFileSync(
    new URL(`../tests/fixtures/usgs/${name}`, import.meta.url),
    encodeSingleBandGeoTiff({ width: 3, height: 2, values: usgsValues, ...options }),
  );
}

const projectedOptions = {
  pixelScale: [30, 30, 0],
  tiepoint: [0, 0, 0, 500_000, 4_500_000, 0],
  geoKeys: projectedGeoKeys(),
  noData: '-9999',
};
writeUsgsFixture('bounded-extract-sample.tif', projectedOptions);
writeUsgsFixture('extract-wrong-epsg.tif', {
  ...projectedOptions,
  geoKeys: projectedGeoKeys(32614),
});
writeUsgsFixture('extract-geographic.tif', {
  values: [0, 1, 2, 3, 4, 5],
  pixelScale: [0.001, 0.001, 0],
  tiepoint: [0, 0, 0, -93, 45, 0],
  geoKeys: geographicGeoKeys,
});
writeUsgsFixture('extract-missing-transform.tif', {
  geoKeys: projectedGeoKeys(),
  noData: '-9999',
});
writeUsgsFixture('extract-unknown-crs.tif', {
  pixelScale: projectedOptions.pixelScale,
  tiepoint: projectedOptions.tiepoint,
  noData: '-9999',
});
writeUsgsFixture('extract-zero-spacing.tif', {
  ...projectedOptions,
  pixelScale: [0, 30, 0],
});
writeUsgsFixture('extract-negative-spacing.tif', {
  ...projectedOptions,
  pixelScale: [-30, 30, 0],
});
writeUsgsFixture('extract-singular-transform.tif', {
  geoKeys: projectedGeoKeys(),
  noData: '-9999',
  transformation: [30, 0, 0, 500_000, 0, 0, 0, 4_500_000, 0, 0, 1, 0, 0, 0, 0, 1],
});
writeUsgsFixture('extract-shifted-bounds.tif', {
  ...projectedOptions,
  tiepoint: [0, 0, 0, 500_100, 4_500_000, 0],
});
writeUsgsFixture('extract-wrong-spacing.tif', {
  ...projectedOptions,
  pixelScale: [20, 20, 0],
});
writeUsgsFixture('extract-wrong-sample.tif', {
  ...projectedOptions,
  values: [0, 10, 20, 30, 255, 50],
  bitsPerSample: 8,
  sampleFormat: 1,
  noData: '255',
});
writeUsgsFixture('extract-missing-nodata.tif', {
  ...projectedOptions,
  values: [0, 10, 20, 30, 40, 50],
  noData: undefined,
});

function encodeSingleBandGeoTiff({
  width,
  height,
  values,
  bitsPerSample = 32,
  sampleFormat = 3,
  pixelScale,
  tiepoint,
  transformation,
  geoKeys,
  noData,
}) {
  const entries = [
    entry(256, 4, 1, width),
    entry(257, 4, 1, height),
    entry(258, 3, 1, bitsPerSample),
    entry(259, 3, 1, 1),
    entry(262, 3, 1, 1),
    entry(273, 4, 1, 0),
    entry(277, 3, 1, 1),
    entry(278, 4, 1, height),
    entry(279, 4, 1, width * height * (bitsPerSample / 8)),
    entry(284, 3, 1, 1),
    entry(339, 3, 1, sampleFormat),
  ];
  if (pixelScale) entries.push(entry(33550, 12, 3, doubles(pixelScale)));
  if (tiepoint) entries.push(entry(33922, 12, 6, doubles(tiepoint)));
  if (transformation) entries.push(entry(34264, 12, 16, doubles(transformation)));
  if (geoKeys) entries.push(entry(34735, 3, geoKeys.length, shorts(geoKeys)));
  if (noData !== undefined) entries.push(entry(42113, 2, noData.length + 1, ascii(noData)));
  entries.sort((first, second) => first.tag - second.tag);

  const ifdStart = 8;
  const extrasStart = ifdStart + 2 + entries.length * 12 + 4;
  let extraOffset = extrasStart;
  for (const item of entries) {
    if (item.bytes) {
      item.offset = extraOffset;
      extraOffset += item.bytes.byteLength;
      if (extraOffset % 2) extraOffset += 1;
    }
  }
  const stripOffset = extraOffset;
  entries.find((item) => item.tag === 273).value = stripOffset;
  const bytesPerSample = bitsPerSample / 8;
  const output = new Uint8Array(stripOffset + width * height * bytesPerSample);
  const view = new DataView(output.buffer);
  output.set([0x49, 0x49, 0x2a, 0x00], 0);
  view.setUint32(4, ifdStart, true);
  view.setUint16(ifdStart, entries.length, true);
  entries.forEach((item, index) => {
    const offset = ifdStart + 2 + index * 12;
    view.setUint16(offset, item.tag, true);
    view.setUint16(offset + 2, item.type, true);
    view.setUint32(offset + 4, item.count, true);
    if (item.bytes) {
      view.setUint32(offset + 8, item.offset, true);
      output.set(item.bytes, item.offset);
    } else if (item.type === 3) view.setUint16(offset + 8, item.value, true);
    else view.setUint32(offset + 8, item.value, true);
  });
  view.setUint32(ifdStart + 2 + entries.length * 12, 0, true);
  values.forEach((value, index) => {
    const offset = stripOffset + index * bytesPerSample;
    if (bitsPerSample === 32 && sampleFormat === 3) view.setFloat32(offset, value, true);
    else view.setUint8(offset, value);
  });
  return output;
}

function entry(tag, type, count, value) {
  return { tag, type, count, value, bytes: value instanceof Uint8Array ? value : null, offset: 0 };
}
function doubles(values) {
  const bytes = new Uint8Array(values.length * 8);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setFloat64(index * 8, value, true));
  return bytes;
}
function shorts(values) {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setUint16(index * 2, value, true));
  return bytes;
}
function ascii(value) {
  return new TextEncoder().encode(`${value}\0`);
}
