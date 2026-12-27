import { parseGeoTiffTerrain, type TerrainImportResult } from '../../domain/import';
import { assertAllowedUsgsUrl, USGS_LIMITS } from './constants';
import { nativeUsgsTransport, readBoundedBytes } from './boundedFetch';
import type { UsgsDownloadProgress, UsgsProduct, UsgsTransport } from './types';

type GeoTiffClient = Parameters<(typeof import('geotiff'))['fromCustomClient']>[0];

export interface UsgsProductPreflight {
  readonly productId: string;
  readonly url: string;
  readonly finalOrigin: string;
  readonly declaredBytes: number;
  readonly width: number;
  readonly height: number;
  readonly totalCells: number;
}

export async function preflightPublishedProduct(
  product: UsgsProduct,
  options: { readonly signal?: AbortSignal; readonly inspect?: typeof inspectRemoteGeoTiff } = {},
): Promise<UsgsProductPreflight> {
  if (!/^(geotiff|tiff)$/i.test(product.format))
    throw new Error(
      'Complete-product import supports GeoTIFF only; archives and point clouds are unavailable.',
    );
  if (product.byteSize === null)
    throw new Error(
      'Complete-product import is unavailable because TNMAccess did not declare a byte size. Use a bounded extract.',
    );
  if (!Number.isSafeInteger(product.byteSize) || product.byteSize <= 0)
    throw new Error('Complete-product import requires a positive safe declared byte size.');
  if (product.byteSize > USGS_LIMITS.geotiffDownloadBytes)
    throw new Error('Complete product exceeds the download-byte cap. Use a bounded extract.');
  const url = assertAllowedUsgsUrl(product.downloadUrl);
  const inspected = await (options.inspect ?? inspectRemoteGeoTiff)(url, options.signal);
  assertAllowedUsgsUrl(inspected.finalUrl);
  if (inspected.declaredBytes !== product.byteSize)
    throw new Error('Remote product byte size differs from the TNMAccess catalog declaration.');
  const totalCells = inspected.width * inspected.height;
  if (
    inspected.width < 2 ||
    inspected.height < 2 ||
    !Number.isSafeInteger(totalCells) ||
    totalCells > USGS_LIMITS.maximumTerrainCells
  )
    throw new Error(
      'Complete product dimensions exceed the supported terrain-surface limit. Use a bounded extract.',
    );
  return Object.freeze({
    productId: product.id,
    url: url.href,
    finalOrigin: new URL(inspected.finalUrl).origin,
    declaredBytes: inspected.declaredBytes,
    width: inspected.width,
    height: inspected.height,
    totalCells,
  });
}

export async function acquirePublishedProduct(
  product: UsgsProduct,
  preflight: UsgsProductPreflight,
  options: {
    readonly signal?: AbortSignal;
    readonly transport?: UsgsTransport;
    readonly importedAt?: string;
    readonly onProgress?: (progress: UsgsDownloadProgress) => void;
  } = {},
): Promise<{
  readonly result: TerrainImportResult;
  readonly responseBytes: number;
  readonly finalOrigin: string;
}> {
  if (preflight.productId !== product.id || preflight.url !== product.downloadUrl)
    throw new Error('Complete-product confirmation does not match the immutable preflight.');
  const response = await (options.transport ?? nativeUsgsTransport).request(
    assertAllowedUsgsUrl(preflight.url),
    {
      signal: options.signal,
      timeoutMilliseconds: USGS_LIMITS.downloadTimeoutMilliseconds,
      maximumBytes: USGS_LIMITS.geotiffDownloadBytes,
      acceptedContentTypes: ['image/tiff', 'image/geotiff', 'application/octet-stream'],
      onProgress: options.onProgress,
    },
  );
  const bytes = await readBoundedBytes(
    response,
    USGS_LIMITS.geotiffDownloadBytes,
    options.onProgress,
    { signal: options.signal, timeoutMilliseconds: USGS_LIMITS.downloadTimeoutMilliseconds },
  );
  if (bytes.byteLength !== preflight.declaredBytes)
    throw new Error('Downloaded product byte count differs from the confirmed preflight.');
  const result = await parseGeoTiffTerrain(asExactArrayBuffer(bytes), {
    filename: product.title.replace(/[^a-z0-9._-]+/gi, '-').slice(0, 180) + '.tif',
    importedAt: options.importedAt,
  });
  if (result.dataset.width !== preflight.width || result.dataset.height !== preflight.height)
    throw new Error('Downloaded product dimensions differ from the confirmed preflight.');
  const finalUrl = assertAllowedUsgsUrl(response.url || preflight.url);
  if (finalUrl.href !== new URL(preflight.url).href)
    throw new Error('Downloaded product final URL differs from the confirmed preflight URL.');
  return Object.freeze({
    result,
    responseBytes: bytes.byteLength,
    finalOrigin: finalUrl.origin,
  });
}

export async function inspectRemoteGeoTiff(
  url: URL,
  signal?: AbortSignal,
): Promise<{
  readonly finalUrl: string;
  readonly declaredBytes: number;
  readonly width: number;
  readonly height: number;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), USGS_LIMITS.requestTimeoutMilliseconds);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const head = await fetch(url, {
      method: 'HEAD',
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    });
    if (!head.ok) throw new Error(`Product preflight failed with HTTP ${head.status}.`);
    const finalHeadUrl = assertAllowedUsgsUrl(head.url || url.href);
    const declaredBytes = Number(head.headers.get('content-length'));
    if (
      !Number.isSafeInteger(declaredBytes) ||
      declaredBytes <= 0 ||
      declaredBytes > USGS_LIMITS.geotiffDownloadBytes
    )
      throw new Error('Product preflight requires a bounded declared byte size.');
    const { fromCustomClient } = await import('geotiff');
    const tiff = await fromCustomClient(
      new GuardedRangeClient(finalHeadUrl, declaredBytes) as unknown as GeoTiffClient,
      { allowFullFile: false, blockSize: 65_536, cacheSize: 4 },
      controller.signal,
    );
    const image = await tiff.getImage(0);
    const width = image.getWidth(),
      height = image.getHeight();
    await tiff.close();
    return { finalUrl: finalHeadUrl.href, declaredBytes, width, height };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export class GuardedRangeClient {
  readonly url: string;
  private transferred = 0;

  constructor(
    url: URL,
    private readonly declaredBytes: number,
  ) {
    this.url = url.href;
  }

  async request({
    headers = {},
    signal,
  }: {
    readonly headers?: HeadersInit;
    readonly signal?: AbortSignal;
  } = {}): Promise<GuardedRangeResponse> {
    const range = new Headers(headers).get('range');
    const match = range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!match) throw new Error('GeoTIFF preflight requires one bounded byte-range request.');
    const rangeHeader = range as string;
    const start = Number(match[1]),
      end = Number(match[2]);
    const requested = end - start + 1;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      requested > 65_537
    ) {
      throw new Error('GeoTIFF preflight requested an unsafe remote byte range.');
    }
    const response = await fetch(this.url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal,
      headers: { Accept: 'image/tiff, application/octet-stream', Range: rangeHeader },
    });
    const finalUrl = assertAllowedUsgsUrl(response.url || this.url);
    if (finalUrl.href !== this.url)
      throw new Error('Product range response URL differs from the approved HEAD response URL.');
    if (response.status !== 206)
      throw new Error('Remote product does not support bounded byte-range preflight.');
    const contentRange = response.headers.get('content-range');
    const parsedRange = contentRange?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
    if (
      !parsedRange ||
      Number(parsedRange[1]) !== start ||
      Number(parsedRange[2]) !== end ||
      Number(parsedRange[3]) !== this.declaredBytes
    )
      throw new Error('Remote product returned an invalid or mismatched Content-Range.');
    const type = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (
      !['image/tiff', 'image/geotiff', 'application/octet-stream'].some((value) =>
        type.startsWith(value),
      )
    ) {
      throw new Error(`Remote product range content type ${type || 'unknown'} is unsupported.`);
    }
    const bytes = await readBoundedBytes(response, requested, undefined, {
      signal,
      timeoutMilliseconds: USGS_LIMITS.requestTimeoutMilliseconds,
    });
    if (bytes.byteLength !== requested)
      throw new Error('Remote product range body length differs from the requested range.');
    this.transferred += bytes.byteLength;
    if (this.transferred > USGS_LIMITS.catalogResponseBytes)
      throw new Error('GeoTIFF dimension preflight exceeded its aggregate range-byte budget.');
    return new GuardedRangeResponse(response.status, response.headers, bytes);
  }
}

function asExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength)
    return bytes.buffer as ArrayBuffer;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

class GuardedRangeResponse {
  constructor(
    readonly status: number,
    private readonly headers: Headers,
    private readonly bytes: Uint8Array,
  ) {}

  get ok(): boolean {
    return this.status >= 200 && this.status <= 299;
  }
  getHeader(name: string): string | null {
    return this.headers.get(name);
  }
  async getData(): Promise<ArrayBuffer> {
    return this.bytes.slice().buffer as ArrayBuffer;
  }
}
