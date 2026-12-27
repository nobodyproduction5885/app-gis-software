const DEFAULT_WEST = 500_000;
const DEFAULT_NORTH = 4_500_000;
const NODATA = -9_999;

/**
 * Builds the deterministic Float32 GeoTIFF returned by the packaged smoke's
 * approved USGS ImageServer fixture route. The interior no-data region keeps
 * the real interpolation worker active long enough to observe and cancel it,
 * without replacing the official acquisition or adding a production control.
 */
export function buildUsgsCancellationFixture({ width, height, cellSizeMetres }) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 3 ||
    height < 3 ||
    width * height > 1_000_000 ||
    !Number.isFinite(cellSizeMetres) ||
    cellSizeMetres <= 0
  ) {
    throw new Error('USGS cancellation fixture dimensions or spacing are outside the safe bound.');
  }
  const east = DEFAULT_WEST + width * cellSizeMetres;
  const south = DEFAULT_NORTH - height * cellSizeMetres;
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const boundary = row === 0 || column === 0 || row === height - 1 || column === width - 1;
      values[row * width + column] = boundary ? 100 : NODATA;
    }
  }
  const tiff = encodeSingleBandGeoTiff({
    width,
    height,
    values,
    pixelScale: [cellSizeMetres, cellSizeMetres, 0],
    tiepoint: [0, 0, 0, DEFAULT_WEST, DEFAULT_NORTH, 0],
    geoKeys: [
      1, 1, 0, 5, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 32615, 3076, 0, 1, 9001, 4099, 0, 1,
      9001,
    ],
    noData: String(NODATA),
  });
  const exportResponse = Object.freeze({
    href: 'https://elevation.nationalmap.gov/arcgis/rest/directories/arcgisoutput/fixture.tif',
    width,
    height,
    extent: Object.freeze({
      xmin: DEFAULT_WEST,
      ymin: south,
      xmax: east,
      ymax: DEFAULT_NORTH,
      spatialReference: Object.freeze({ wkid: 32615 }),
    }),
  });
  return Object.freeze({
    width,
    height,
    cellSizeMetres,
    noDataValue: NODATA,
    missingCellCount: (width - 2) * (height - 2),
    exportResponse,
    exportResponseBytes: Buffer.from(`${JSON.stringify(exportResponse)}\n`, 'utf8'),
    tiff,
  });
}

function encodeSingleBandGeoTiff({ width, height, values, pixelScale, tiepoint, geoKeys, noData }) {
  const entries = [
    entry(256, 4, 1, width),
    entry(257, 4, 1, height),
    entry(258, 3, 1, 32),
    entry(259, 3, 1, 1),
    entry(262, 3, 1, 1),
    entry(273, 4, 1, 0),
    entry(277, 3, 1, 1),
    entry(278, 4, 1, height),
    entry(279, 4, 1, width * height * 4),
    entry(284, 3, 1, 1),
    entry(339, 3, 1, 3),
    entry(33550, 12, 3, doubles(pixelScale)),
    entry(33922, 12, 6, doubles(tiepoint)),
    entry(34735, 3, geoKeys.length, shorts(geoKeys)),
    entry(42113, 2, noData.length + 1, ascii(noData)),
  ].sort((first, second) => first.tag - second.tag);
  const ifdStart = 8;
  let extraOffset = ifdStart + 2 + entries.length * 12 + 4;
  for (const item of entries) {
    if (!item.bytes) continue;
    item.offset = extraOffset;
    extraOffset += item.bytes.byteLength;
    if (extraOffset % 2) extraOffset += 1;
  }
  const stripOffset = extraOffset;
  entries.find((item) => item.tag === 273).value = stripOffset;
  const output = new Uint8Array(stripOffset + width * height * 4);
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
  values.forEach((value, index) => view.setFloat32(stripOffset + index * 4, value, true));
  return output;
}

function entry(tag, type, count, value) {
  const bytes =
    ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : null;
  return { tag, type, count, value, bytes, offset: 0 };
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
  return Uint8Array.from([...value].map((character) => character.charCodeAt(0)).concat(0));
}
