import { describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '../../src/domain/sha256';
import {
  readNativeTransfer,
  writeNativeTransfer,
  type NativeDocumentBridge,
} from '../../src/native/nativeDocumentBridge';

const session = { sessionId: 'synthetic-session', generation: 7 };

describe('bounded renderer native-document transfers', () => {
  it('reassembles exact ordered read chunks and verifies the main-process digest', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    let offset = 0;
    const bridge = bridgeWith({
      beginRead: vi.fn().mockResolvedValue({
        transferId: 'read-1',
        totalBytes: bytes.byteLength,
        maximumChunkBytes: 2,
      }),
      readChunk: vi.fn(async (request: { offset: number }) => {
        const chunk = bytes.slice(offset, offset + 2);
        const response = {
          offset: request.offset,
          bytes: chunk,
          done: offset + chunk.length === 5,
        };
        offset += chunk.length;
        return response;
      }),
      finishRead: vi.fn().mockResolvedValue({
        totalBytes: bytes.byteLength,
        sha256: sha256Bytes(bytes),
      }),
    });
    await expect(
      readNativeTransfer(bridge, session, 'source-1', 'canonical-document'),
    ).resolves.toEqual({ bytes, sha256: sha256Bytes(bytes) });
    expect(bridge.cancelTransfer).not.toHaveBeenCalled();
  });

  it('cancels a reordered read and sends bounded sequential write chunks', async () => {
    const bad = bridgeWith({
      beginRead: vi.fn().mockResolvedValue({
        transferId: 'bad-read',
        totalBytes: 2,
        maximumChunkBytes: 2,
      }),
      readChunk: vi.fn().mockResolvedValue({
        offset: 1,
        bytes: new Uint8Array([1, 2]),
        done: true,
      }),
    });
    await expect(
      readNativeTransfer(bad, session, 'source-1', 'canonical-document'),
    ).rejects.toThrow(/exact ordering/i);
    expect(bad.cancelTransfer).toHaveBeenCalledWith({ ...session, transferId: 'bad-read' });

    const offsets: number[] = [];
    const bytes = new Uint8Array([9, 8, 7, 6, 5]);
    const good = bridgeWith({
      beginWrite: vi.fn().mockResolvedValue({ transferId: 'write-1', maximumChunkBytes: 2 }),
      writeChunk: vi.fn(async (request: { offset: number; bytes: Uint8Array }) => {
        offsets.push(request.offset);
        return { nextOffset: request.offset + request.bytes.byteLength };
      }),
      commitWrite: vi.fn().mockResolvedValue({ status: 'saved', sha256: sha256Bytes(bytes) }),
    });
    await writeNativeTransfer(good, session, { bytes, purpose: 'document-save' });
    expect(offsets).toEqual([0, 2, 4]);
    expect(good.commitWrite).toHaveBeenCalledWith({
      ...session,
      transferId: 'write-1',
      sha256: sha256Bytes(bytes),
    });
  });
});

function bridgeWith(overrides: Partial<NativeDocumentBridge>): NativeDocumentBridge {
  return {
    bindSession: vi.fn(),
    chooseOpen: vi.fn(),
    openRecent: vi.fn(),
    adoptDocumentCandidate: vi.fn(),
    discardDocumentCandidate: vi.fn(),
    chooseSaveAs: vi.fn(),
    chooseAttachment: vi.fn(),
    chooseAttachmentExport: vi.fn(),
    beginRead: vi.fn(),
    readChunk: vi.fn(),
    finishRead: vi.fn(),
    beginWrite: vi.fn(),
    writeChunk: vi.fn(),
    commitWrite: vi.fn(),
    cancelTransfer: vi.fn().mockResolvedValue({ status: 'cancelled' }),
    queryBoundDocument: vi.fn(),
    queryRecovery: vi.fn(),
    discardRecovery: vi.fn(),
    queryRecentDocuments: vi.fn(),
    updateRecentDocuments: vi.fn(),
    ...overrides,
  };
}
