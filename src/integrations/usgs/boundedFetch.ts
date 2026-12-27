import { assertAllowedUsgsUrl } from './constants';
import type { UsgsTransport, UsgsTransportOptions } from './types';

export const nativeUsgsTransport: UsgsTransport = Object.freeze({
  request: requestWithNativeFetch,
});

export async function requestWithNativeFetch(
  url: URL,
  options: UsgsTransportOptions,
): Promise<Response> {
  assertAllowedUsgsUrl(url.href);
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new DOMException('USGS request timed out.', 'TimeoutError')),
    options.timeoutMilliseconds,
  );
  const abort = () =>
    controller.abort(
      options.signal?.reason ?? new DOMException('USGS request cancelled.', 'AbortError'),
    );
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: options.acceptedContentTypes.join(', ') },
    });
    assertAllowedUsgsUrl(response.url || url.href);
    if (!response.ok) throw new Error(`USGS request failed with HTTP ${response.status}.`);
    const type = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (!options.acceptedContentTypes.some((accepted) => type.startsWith(accepted.toLowerCase())))
      throw new Error(`USGS response content type ${type || 'unknown'} is unsupported.`);
    const declared = parseContentLength(response.headers.get('content-length'));
    if (declared !== null && declared > options.maximumBytes)
      throw new Error(
        `USGS response declares ${declared.toLocaleString()} bytes, above the ${options.maximumBytes.toLocaleString()}-byte limit.`,
      );
    return response;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
}

export async function readBoundedBytes(
  response: Response,
  maximumBytes: number,
  onProgress?: UsgsTransportOptions['onProgress'],
  options: { readonly signal?: AbortSignal; readonly timeoutMilliseconds?: number } = {},
): Promise<Uint8Array> {
  const declared = parseContentLength(response.headers.get('content-length'));
  if (declared !== null && declared > maximumBytes)
    throw new Error('USGS response exceeds the configured byte limit.');
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maximumBytes)
      throw new Error('USGS response exceeded the configured byte limit.');
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const controller = new AbortController();
  const abort = () =>
    controller.abort(
      options.signal?.reason ?? new DOMException('USGS request cancelled.', 'AbortError'),
    );
  options.signal?.addEventListener('abort', abort, { once: true });
  const timeout = options.timeoutMilliseconds
    ? setTimeout(
        () => controller.abort(new DOMException('USGS response timed out.', 'TimeoutError')),
        options.timeoutMilliseconds,
      )
    : null;
  const aborted = new Promise<never>((_resolve, reject) =>
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
      once: true,
    }),
  );
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new Error('USGS response exceeded the configured byte limit while streaming.');
      }
      chunks.push(value);
      onProgress?.({ transferredBytes: total, totalBytes: declared });
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
}

export async function readBoundedJson(
  response: Response,
  maximumBytes: number,
  options: { readonly signal?: AbortSignal; readonly timeoutMilliseconds?: number } = {},
): Promise<unknown> {
  const bytes = await readBoundedBytes(response, maximumBytes, undefined, options);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('USGS returned malformed JSON.');
  }
}

function parseContentLength(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
