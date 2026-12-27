import { deflateSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'build', 'icon-source.svg');
const output = path.join(root, 'build', 'icons');
const sizes = [16, 24, 32, 48, 64, 128, 256];

await readFile(source, 'utf8');
await mkdir(output, { recursive: true });

const pngs = sizes.map((size) => renderPng(size));
await writeFile(path.join(output, 'icon.png'), pngs.at(-1));
await writeFile(path.join(output, 'icon.ico'), encodeIco(sizes, pngs));
console.log(`Generated ${sizes.join(', ')} px icon entries from ${path.relative(root, source)}.`);

function renderPng(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const scale = size / 256;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;
      let color = roundedRect(px, py, 8, 8, 240, 240, 52) ? [16, 43, 37, 255] : [0, 0, 0, 0];
      color = contourColor(px, py, color);
      const markerDistance = Math.hypot(px - 143, py - 119);
      if (markerDistance <= 26) color = [255, 244, 207, 255];
      if (markerDistance <= 18) color = [241, 184, 75, 255];
      if (markerDistance <= 6) color = [16, 43, 37, 255];
      const offset = (y * size + x) * 4;
      pixels.set(color, offset);
    }
  }

  const scanlines = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    scanlines[row] = 0;
    pixels.copy(scanlines, row + 1, y * size * 4, (y + 1) * size * 4);
  }
  return png([
    chunk('IHDR', ihdr(size, size)),
    chunk('IDAT', deflateSync(scanlines, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function contourColor(x, y, fallback) {
  const lines = [
    { y: 174 - 0.34 * x + 15 * Math.sin(x / 28), width: 7, color: [104, 178, 141, 255] },
    { y: 216 - 0.24 * x + 12 * Math.sin((x + 18) / 25), width: 6, color: [47, 118, 93, 255] },
    { y: 133 - 0.36 * x + 13 * Math.sin((x + 8) / 27), width: 6, color: [167, 215, 173, 255] },
  ];
  for (const line of lines) {
    if (x >= 26 && x <= 230 && Math.abs(y - line.y) <= line.width) return line.color;
  }
  return fallback;
}

function roundedRect(x, y, left, top, width, height, radius) {
  if (x < left || y < top || x > left + width || y > top + height) return false;
  const cx = Math.max(left + radius, Math.min(x, left + width - radius));
  const cy = Math.max(top + radius, Math.min(y, top + height - radius));
  return Math.hypot(x - cx, y - cy) <= radius;
}

function png(chunks) {
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]);
}

function ihdr(width, height) {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data.set([8, 6, 0, 0, 0], 8);
  return data;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return result;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const value of buffer) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeIco(iconSizes, images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = 6 + index * 16;
    header[entry] = iconSizes[index] === 256 ? 0 : iconSizes[index];
    header[entry + 1] = iconSizes[index] === 256 ? 0 : iconSizes[index];
    header[entry + 2] = 0;
    header[entry + 3] = 0;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  return Buffer.concat([header, ...images]);
}
