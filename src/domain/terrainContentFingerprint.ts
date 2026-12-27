import { fingerprintBytes } from './provenance';

const CONTENT_ENCODING_HEADER_BYTES = 12;
const FLOAT64_BYTES = 8;
const CONTENT_ENCODING_MAGIC = 0x3152544c; // ASCII "LTR1" in little-endian byte order.
const CANONICAL_MASKED_NAN_BITS = 0x7ff8000000000000n;

/**
 * Fingerprints canonical terrain-result content, independently of layer identity.
 *
 * Encoding v1 is: ASCII `LTR1`, Uint32LE width, Uint32LE height, one Float64LE
 * value per cell, then one Uint8 no-data flag per cell. Masked elevations use one
 * canonical quiet-NaN bit pattern so hidden payload bits cannot affect or evade the
 * digest. Valid values must be finite; Object.is semantics intentionally distinguish
 * positive zero from negative zero.
 *
 * FNV-1a remains the project's deterministic evidence format. Trust-boundary
 * correctness for supported methods additionally requires exact algorithm-result
 * comparison and does not rely on this digest as a collision-resistant proof.
 */
export function terrainResultContentFingerprint(
  width: number,
  height: number,
  elevations: ArrayLike<number>,
  noDataMask: ArrayLike<number | boolean>,
): string {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Terrain result-content dimensions must be positive safe integers.');
  }
  if (width > 0xffff_ffff || height > 0xffff_ffff) {
    throw new Error('Terrain result-content dimensions exceed the canonical Uint32 encoding.');
  }
  const cellCount = width * height;
  if (
    !Number.isSafeInteger(cellCount) ||
    cellCount !== elevations.length ||
    cellCount !== noDataMask.length
  ) {
    throw new Error('Terrain result-content arrays must match the declared dimensions.');
  }

  const elevationOffset = CONTENT_ENCODING_HEADER_BYTES;
  const maskOffset = elevationOffset + cellCount * FLOAT64_BYTES;
  const bytes = new Uint8Array(maskOffset + cellCount);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, CONTENT_ENCODING_MAGIC, true);
  view.setUint32(4, width, true);
  view.setUint32(8, height, true);

  for (let index = 0; index < cellCount; index += 1) {
    const rawMask = noDataMask[index];
    if (rawMask !== false && rawMask !== true && rawMask !== 0 && rawMask !== 1) {
      throw new Error(`Terrain result-content mask cell ${index} must be boolean or Uint8 0/1.`);
    }
    const masked = rawMask === true || rawMask === 1;
    const value = elevations[index];
    if (!masked && !Number.isFinite(value)) {
      throw new Error(`Terrain result-content cell ${index} must be finite or marked no-data.`);
    }
    const valueOffset = elevationOffset + index * FLOAT64_BYTES;
    if (masked) {
      view.setBigUint64(valueOffset, CANONICAL_MASKED_NAN_BITS, true);
    } else {
      view.setFloat64(valueOffset, value, true);
    }
    bytes[maskOffset + index] = masked ? 1 : 0;
  }

  return fingerprintBytes(bytes);
}
