import { sha256Bytes } from '../domain/sha256';

export interface NativeSessionRequest {
  readonly sessionId: string;
  readonly generation: number;
}

export interface NativeDocumentBridge {
  bindSession(request: NativeSessionRequest): Promise<unknown>;
  rotateSession(
    request: NativeSessionRequest & {
      readonly nextSessionId: string;
      readonly nextGeneration: number;
    },
  ): Promise<unknown>;
  endSession(request: NativeSessionRequest): Promise<unknown>;
  bindDocumentIdentity(
    request: NativeSessionRequest & {
      readonly documentId: string;
      readonly projectId: string;
    },
  ): Promise<unknown>;
  chooseOpen(request: NativeSessionRequest): Promise<unknown>;
  openRecent(request: NativeSessionRequest & { readonly recentId: string }): Promise<unknown>;
  adoptDocumentCandidate(
    request: NativeSessionRequest & {
      readonly nextSessionId: string;
      readonly nextGeneration: number;
      readonly candidateToken: string;
      readonly sha256: string;
      readonly documentId: string;
      readonly projectId: string;
    },
  ): Promise<unknown>;
  discardDocumentCandidate(
    request: NativeSessionRequest & { readonly candidateToken: string },
  ): Promise<unknown>;
  chooseSaveAs(
    request: NativeSessionRequest & { readonly suggestedFilename: string },
  ): Promise<unknown>;
  chooseAttachment(request: NativeSessionRequest): Promise<unknown>;
  chooseAttachmentExport(
    request: NativeSessionRequest & { readonly suggestedFilename: string },
  ): Promise<unknown>;
  chooseOperationalImport(request: NativeSessionRequest): Promise<unknown>;
  chooseOperationalExport(
    request: NativeSessionRequest & { readonly suggestedFilename: string },
  ): Promise<unknown>;
  beginRead(
    request: NativeSessionRequest & { readonly sourceId: string; readonly purpose: string },
  ): Promise<unknown>;
  readChunk(
    request: NativeSessionRequest & { readonly transferId: string; readonly offset: number },
  ): Promise<unknown>;
  finishRead(request: NativeSessionRequest & { readonly transferId: string }): Promise<unknown>;
  beginWrite(
    request: NativeSessionRequest & {
      readonly purpose: string;
      readonly destinationId: string | null;
      readonly totalBytes: number;
      readonly sha256: string;
      readonly recoveryMetadata: {
        readonly documentId: string;
        readonly projectId: string;
        readonly openedContentFingerprint: string | null;
        readonly documentRevision: number;
        readonly projectSchemaVersion: number;
        readonly bundleFormatVersion: number;
        readonly applicationVersion: string;
        readonly createdAt: string;
      } | null;
    },
  ): Promise<unknown>;
  writeChunk(
    request: NativeSessionRequest & {
      readonly transferId: string;
      readonly offset: number;
      readonly bytes: Uint8Array;
    },
  ): Promise<unknown>;
  commitWrite(
    request: NativeSessionRequest & { readonly transferId: string; readonly sha256: string },
  ): Promise<unknown>;
  cancelTransfer(request: NativeSessionRequest & { readonly transferId: string }): Promise<unknown>;
  queryBoundDocument(
    request: NativeSessionRequest & { readonly prepareCandidate?: true },
  ): Promise<unknown>;
  queryRecoveryCatalog(request: Record<string, never>): Promise<unknown>;
  queryRecovery(request: NativeSessionRequest & { readonly recoveryId: string }): Promise<unknown>;
  discardRecovery(request: { readonly recoveryId: string }): Promise<unknown>;
  queryRecentDocuments(request: Record<string, never>): Promise<unknown>;
  updateRecentDocuments(request: { readonly removeRecentId: string }): Promise<unknown>;
}

export function nativeDocumentBridge(): NativeDocumentBridge | null {
  return (window.landTerrain?.documents as NativeDocumentBridge | undefined) ?? null;
}

export async function readNativeTransfer(
  bridge: NativeDocumentBridge,
  session: NativeSessionRequest,
  sourceId: string,
  purpose:
    | 'document-candidate'
    | 'canonical-document'
    | 'attachment-import'
    | 'operational-geojson-import'
    | 'recovery',
): Promise<{ readonly bytes: Uint8Array; readonly sha256: string }> {
  const begun = readObject(
    await bridge.beginRead({ ...session, sourceId, purpose }),
    'read transfer',
  );
  const transferId = readText(begun.transferId, 'read transfer ID');
  const totalBytes = readSafeSize(begun.totalBytes, 'read transfer byte total');
  const maximumChunkBytes = readSafeSize(begun.maximumChunkBytes, 'read transfer chunk bound');
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  try {
    while (offset < totalBytes) {
      const response = readObject(
        await bridge.readChunk({ ...session, transferId, offset }),
        'read chunk',
      );
      if (response.offset !== offset || !(response.bytes instanceof Uint8Array))
        throw new Error('Native read chunk did not preserve exact ordering and bytes.');
      if (
        response.bytes.byteLength === 0 ||
        response.bytes.byteLength > maximumChunkBytes ||
        offset + response.bytes.byteLength > totalBytes
      )
        throw new Error('Native read chunk exceeded its declared bounds.');
      bytes.set(response.bytes, offset);
      offset += response.bytes.byteLength;
    }
    const finished = readObject(
      await bridge.finishRead({ ...session, transferId }),
      'read completion',
    );
    const sha256 = readSha256(finished.sha256, 'native read SHA-256');
    if (finished.totalBytes !== totalBytes || sha256Bytes(bytes) !== sha256)
      throw new Error('Native read completion did not match its transferred bytes.');
    return Object.freeze({ bytes, sha256 });
  } catch (error) {
    await bridge.cancelTransfer({ ...session, transferId }).catch(() => undefined);
    throw error;
  }
}

export async function writeNativeTransfer(
  bridge: NativeDocumentBridge,
  session: NativeSessionRequest,
  request: {
    readonly bytes: Uint8Array;
    readonly purpose:
      | 'document-save'
      | 'document-save-as'
      | 'attachment-export'
      | 'operational-geojson-export'
      | 'recovery';
    readonly destinationId?: string | null;
    readonly recoveryMetadata?: {
      readonly documentId: string;
      readonly projectId: string;
      readonly openedContentFingerprint: string | null;
      readonly documentRevision: number;
      readonly projectSchemaVersion: number;
      readonly bundleFormatVersion: number;
      readonly applicationVersion: string;
      readonly createdAt: string;
    };
  },
): Promise<Record<string, unknown>> {
  const sha256 = sha256Bytes(request.bytes);
  const begun = readObject(
    await bridge.beginWrite({
      ...session,
      purpose: request.purpose,
      destinationId: request.destinationId ?? null,
      totalBytes: request.bytes.byteLength,
      sha256,
      recoveryMetadata: request.recoveryMetadata ?? null,
    }),
    'write transfer',
  );
  const transferId = readText(begun.transferId, 'write transfer ID');
  const maximumChunkBytes = readSafeSize(begun.maximumChunkBytes, 'write chunk bound');
  let offset = 0;
  try {
    while (offset < request.bytes.byteLength) {
      const chunk = request.bytes.slice(offset, offset + maximumChunkBytes);
      const response = readObject(
        await bridge.writeChunk({ ...session, transferId, offset, bytes: chunk }),
        'write chunk',
      );
      offset += chunk.byteLength;
      if (response.nextOffset !== offset) throw new Error('Native write did not advance exactly.');
    }
    return readObject(
      await bridge.commitWrite({ ...session, transferId, sha256 }),
      'write completion',
    );
  } catch (error) {
    await bridge.cancelTransfer({ ...session, transferId }).catch(() => undefined);
    throw error;
  }
}

function readObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`Native ${label} response is invalid.`);
  return value as Record<string, unknown>;
}
function readText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${label} is invalid.`);
  return value;
}
function readSafeSize(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new Error(`${label} is invalid.`);
  return value as number;
}
function readSha256(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value))
    throw new Error(`${label} is invalid.`);
  return value;
}
