import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import nodePath, { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const native = require('../../electron/native-document-store.js') as {
  IO_CHUNK_BYTES: number;
  createWindowsDirectoryDurability(
    dependencies?: Record<string, unknown>,
  ): (directoryPath: string) => Promise<Record<string, unknown>>;
  createNativeDocumentStore(dependencies?: Record<string, unknown>): {
    fingerprintFile(path: string, maximum?: number): Promise<{ sha256: string }>;
    beginTransactionalWrite(request: Record<string, unknown>): Promise<{
      write(bytes: Uint8Array, offset: number): Promise<number>;
      commit(sha256: string): Promise<{
        sha256: string;
        durabilityMechanism: string;
        durabilityAttempted: boolean;
        durabilityCompleted: boolean;
      }>;
      cancel(): Promise<void>;
    }>;
  };
};

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('transactional native document store', () => {
  it('preserves the destination on sequence failure and commits verified bytes atomically', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-native-store-'));
    roots.push(root);
    const destination = join(root, 'synthetic.ltwproj');
    await writeFile(destination, new Uint8Array([1, 2, 3]));
    const store = native.createNativeDocumentStore();
    const prior = await store.fingerprintFile(destination);
    const intended = new Uint8Array([4, 5, 6, 7]);
    const intendedSha = 'c6d44cf418f610e3fe9e1d9294ff43def81c6cdcad6cbb1820cff48d3aa4355d';
    const failed = await store.beginTransactionalWrite({
      canonicalPath: destination,
      extension: '.ltwproj',
      expectedFingerprint: prior.sha256,
      expectedSha256: intendedSha,
      totalBytes: intended.byteLength,
      maximumBytes: 1024,
      maximumChunkBytes: native.IO_CHUNK_BYTES,
      transferId: 'failed-sequence',
    });
    await expect(failed.write(intended, 1)).rejects.toMatchObject({ code: 'sequence' });
    await failed.cancel();
    expect(new Uint8Array(await readFile(destination))).toEqual(new Uint8Array([1, 2, 3]));

    const writer = await store.beginTransactionalWrite({
      canonicalPath: destination,
      extension: '.ltwproj',
      expectedFingerprint: prior.sha256,
      expectedSha256: intendedSha,
      totalBytes: intended.byteLength,
      maximumBytes: 1024,
      maximumChunkBytes: native.IO_CHUNK_BYTES,
      transferId: 'successful-write',
    });
    expect(await writer.write(intended, 0)).toBe(intended.byteLength);
    await expect(writer.commit(intendedSha)).resolves.toMatchObject({
      sha256: intendedSha,
      durabilityMechanism: 'windows-directory-handle-filehandle-sync',
      durabilityAttempted: true,
      durabilityCompleted: true,
    });
    expect(new Uint8Array(await readFile(destination))).toEqual(intended);
  });

  it('refuses a stale expected fingerprint and preserves the external writer bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-native-conflict-'));
    roots.push(root);
    const destination = join(root, 'conflict.ltwproj');
    await writeFile(destination, new Uint8Array([1, 1, 1]));
    const store = native.createNativeDocumentStore();
    const prior = await store.fingerprintFile(destination);
    const intended = new Uint8Array([2, 2, 2]);
    const intendedSha = '970bec7483984728e413a0ff65986310f4bbe8fff5f02c58e6064856262d8476';
    const writer = await store.beginTransactionalWrite({
      canonicalPath: destination,
      extension: '.ltwproj',
      expectedFingerprint: prior.sha256,
      expectedSha256: intendedSha,
      totalBytes: intended.byteLength,
      maximumBytes: 1024,
      maximumChunkBytes: native.IO_CHUNK_BYTES,
      transferId: 'external-conflict',
    });
    await writer.write(intended, 0);
    await writeFile(destination, new Uint8Array([9, 9, 9]));
    await expect(writer.commit(intendedSha)).rejects.toMatchObject({ code: 'conflict' });
    expect(new Uint8Array(await readFile(destination))).toEqual(new Uint8Array([9, 9, 9]));
  });

  it.each(['directory-sync', 'post-replacement-read', 'replacement', 'rollback-rename'] as const)(
    'restores exact original bytes and cleans owned files after injected %s failure',
    async (failure) => {
      const root = await mkdtemp(join(tmpdir(), `ltw-native-${failure}-`));
      roots.push(root);
      const destination = join(root, 'transaction.ltwproj');
      const unrelated = join(root, 'unrelated.txt');
      const original = new Uint8Array([11, 12, 13, 14]);
      const intended = new Uint8Array([21, 22, 23, 24, 25]);
      await writeFile(destination, original);
      await writeFile(unrelated, 'leave me alone');
      let canonicalReads = 0;
      let replacementFailed = false;
      let rollbackRenameFailed = false;
      const injectedFs = {
        ...fs,
        open: async (...args: Parameters<typeof fs.open>) => {
          if (args[0] === destination && args[1] === 'r') {
            canonicalReads += 1;
            if (failure === 'post-replacement-read' && canonicalReads === 4) {
              throw Object.assign(new Error('injected post-replacement read failure'), {
                code: 'EIO',
              });
            }
          }
          return fs.open(...args);
        },
        rename: async (from: string, to: string) => {
          if (
            failure === 'replacement' &&
            from.endsWith('.ltw-staging') &&
            to === destination &&
            !replacementFailed
          ) {
            replacementFailed = true;
            throw Object.assign(new Error('injected replacement failure'), { code: 'EIO' });
          }
          if (
            failure === 'rollback-rename' &&
            from.endsWith('.ltw-rollback') &&
            to === destination &&
            !rollbackRenameFailed
          ) {
            rollbackRenameFailed = true;
            throw Object.assign(new Error('injected rollback rename failure'), { code: 'EIO' });
          }
          return fs.rename(from, to);
        },
      };
      let syncCalls = 0;
      const store = native.createNativeDocumentStore({
        fs: injectedFs,
        syncDirectory: async () => {
          syncCalls += 1;
          if ((failure === 'directory-sync' || failure === 'rollback-rename') && syncCalls === 1) {
            throw Object.assign(new Error('injected directory sync failure'), { code: 'EIO' });
          }
        },
      });
      const prior = await store.fingerprintFile(destination);
      const intendedSha = '08059d58417fb3dfbc1736429210e6809cfaf85323563f910d11af76b96517f6';
      const writer = await store.beginTransactionalWrite({
        canonicalPath: destination,
        extension: '.ltwproj',
        expectedFingerprint: prior.sha256,
        expectedSha256: intendedSha,
        totalBytes: intended.byteLength,
        maximumBytes: 1024,
        maximumChunkBytes: native.IO_CHUNK_BYTES,
        transferId: failure,
      });
      await writer.write(intended, 0);
      const error = await writer.commit(intendedSha).catch((caught) => caught);
      expect(error).toMatchObject({ code: 'io' });
      expect(error).not.toHaveProperty('cleanupError');
      expect(error).not.toHaveProperty('rollbackError');
      expect(new Uint8Array(await readFile(destination))).toEqual(original);
      expect(await readFile(unrelated, 'utf8')).toBe('leave me alone');
      expect((await readdir(root)).sort()).toEqual(['transaction.ltwproj', 'unrelated.txt']);
      if (failure === 'directory-sync' || failure === 'rollback-rename') {
        expect(syncCalls).toBe(2);
      }
    },
  );

  it('opens and flushes only the exact verified Windows directory handle', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-directory-durability-'));
    roots.push(root);
    const handle = {
      stat: vi.fn().mockResolvedValue({ isDirectory: () => true }),
      sync: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const injectedFs = {
      lstat: vi.fn().mockResolvedValue({
        isDirectory: () => true,
        isSymbolicLink: () => false,
      }),
      realpath: vi.fn().mockResolvedValue(root),
      open: vi.fn().mockResolvedValue(handle),
    };
    const synchronize = native.createWindowsDirectoryDurability({
      fs: injectedFs,
      path: nodePath,
      platform: 'win32',
    });
    await expect(synchronize(root)).resolves.toEqual({
      mechanism: 'windows-directory-handle-filehandle-sync',
      attempted: true,
      completed: true,
    });
    expect(injectedFs.open).toHaveBeenCalledWith(root, 'a+');
    expect(handle.sync).toHaveBeenCalledOnce();
    expect(handle.close).toHaveBeenCalledOnce();
  });

  it('preserves the directory exactly when staging creation fails', async () => {
    const fixture = await createTransactionFixture('open-failure');
    const store = native.createNativeDocumentStore({
      fs: {
        ...fs,
        open: async (...args: Parameters<typeof fs.open>) => {
          if (String(args[0]).endsWith('.ltw-staging')) throw ioFailure('staging open');
          return fs.open(...args);
        },
      },
    });
    await expect(beginFixtureWrite(store, fixture)).rejects.toMatchObject({ code: 'io' });
    await expectPreservedFixture(fixture);
  });

  it.each(['chunk-write', 'short-write', 'file-flush'] as const)(
    'preserves exact original bytes after injected %s failure',
    async (failure) => {
      const fixture = await createTransactionFixture(failure);
      const store = native.createNativeDocumentStore({
        fs: {
          ...fs,
          open: async (...args: Parameters<typeof fs.open>) => {
            const handle = await fs.open(...args);
            if (!String(args[0]).endsWith('.ltw-staging')) return handle;
            if (failure === 'chunk-write') {
              Object.defineProperty(handle, 'write', {
                value: async () => {
                  throw ioFailure('chunk write');
                },
              });
            } else if (failure === 'short-write') {
              Object.defineProperty(handle, 'write', {
                value: async () => ({
                  bytesWritten: fixture.intended.byteLength - 1,
                  buffer: null,
                }),
              });
            } else {
              Object.defineProperty(handle, 'sync', {
                value: async () => {
                  throw ioFailure('file flush');
                },
              });
            }
            return handle;
          },
        },
      });
      const writer = await beginFixtureWrite(store, fixture);
      let error: unknown;
      if (failure === 'file-flush') {
        await writer.write(fixture.intended, 0);
        error = await writer.commit(fixture.intendedSha).catch((caught) => caught);
      } else {
        error = await writer.write(fixture.intended, 0).catch((caught) => caught);
      }
      expect(error).toMatchObject({ code: failure === 'short-write' ? 'short-write' : 'io' });
      expect(error).not.toHaveProperty('cleanupError');
      expect(error).not.toHaveProperty('rollbackError');
      await expectPreservedFixture(fixture);
    },
  );

  it('fails closed on target preflight inspection without creating transaction files', async () => {
    const fixture = await createTransactionFixture('target-preflight');
    const store = native.createNativeDocumentStore({
      fs: {
        ...fs,
        open: async (...args: Parameters<typeof fs.open>) => {
          if (args[0] === fixture.destination && args[1] === 'r') {
            throw Object.assign(new Error('injected target preflight denial'), { code: 'EACCES' });
          }
          return fs.open(...args);
        },
      },
    });
    await expect(beginFixtureWrite(store, fixture)).rejects.toMatchObject({
      code: 'access-denied',
    });
    await expectPreservedFixture(fixture);
  });

  it('rolls back exact original bytes after post-replacement fingerprint mismatch', async () => {
    const fixture = await createTransactionFixture('post-mismatch');
    let corrupted = false;
    const store = native.createNativeDocumentStore({
      fs: {
        ...fs,
        rename: async (from: string, to: string) => {
          await fs.rename(from, to);
          if (!corrupted && from.endsWith('.ltw-staging') && to === fixture.destination) {
            corrupted = true;
            await writeFile(to, new Uint8Array([99, 98, 97]));
          }
        },
      },
    });
    const writer = await beginFixtureWrite(store, fixture);
    await writer.write(fixture.intended, 0);
    const error = await writer.commit(fixture.intendedSha).catch((caught) => caught);
    expect(error).toMatchObject({ code: 'post-write-mismatch' });
    expect(error).not.toHaveProperty('cleanupError');
    expect(error).not.toHaveProperty('rollbackError');
    await expectPreservedFixture(fixture);
  });

  it('preserves the primary write failure and reports a staging-cleanup failure', async () => {
    const fixture = await createTransactionFixture('staging-cleanup');
    const store = native.createNativeDocumentStore({
      fs: {
        ...fs,
        open: async (...args: Parameters<typeof fs.open>) => {
          const handle = await fs.open(...args);
          if (String(args[0]).endsWith('.ltw-staging')) {
            Object.defineProperty(handle, 'write', {
              value: async () => {
                throw ioFailure('primary staging write');
              },
            });
          }
          return handle;
        },
        unlink: async (candidate: string) => {
          if (candidate.endsWith('.ltw-staging')) throw ioFailure('staging cleanup');
          return fs.unlink(candidate);
        },
      },
    });
    const writer = await beginFixtureWrite(store, fixture);
    const error = await writer.write(fixture.intended, 0).catch((caught) => caught);
    expect(error).toMatchObject({ code: 'io', cleanupError: expect.any(Error) });
    expect(new Uint8Array(await readFile(fixture.destination))).toEqual(fixture.original);
    expect(await readFile(fixture.unrelated, 'utf8')).toBe('leave me alone');
    expect((await readdir(fixture.root)).sort()).toEqual([
      '.transaction.ltwproj.staging-cleanup.ltw-staging',
      'transaction.ltwproj',
      'unrelated.txt',
    ]);
  });

  it('restores the original when rollback cleanup fails after verification', async () => {
    const fixture = await createTransactionFixture('rollback-cleanup');
    let injected = false;
    const store = native.createNativeDocumentStore({
      fs: {
        ...fs,
        unlink: async (candidate: string) => {
          if (!injected && candidate.endsWith('.ltw-rollback')) {
            injected = true;
            throw ioFailure('rollback cleanup');
          }
          return fs.unlink(candidate);
        },
      },
    });
    const writer = await beginFixtureWrite(store, fixture);
    await writer.write(fixture.intended, 0);
    const error = await writer.commit(fixture.intendedSha).catch((caught) => caught);
    expect(error).toMatchObject({ code: 'io' });
    expect(error).not.toHaveProperty('cleanupError');
    expect(error).not.toHaveProperty('rollbackError');
    await expectPreservedFixture(fixture);
  });

  it('cancels an in-progress transfer without changing destination or inventory', async () => {
    const fixture = await createTransactionFixture('cancel');
    const store = native.createNativeDocumentStore();
    const writer = await beginFixtureWrite(store, fixture);
    await writer.write(fixture.intended.subarray(0, 2), 0);
    await writer.cancel();
    await expectPreservedFixture(fixture);
    await expect(writer.write(fixture.intended, 2)).rejects.toMatchObject({ code: 'settled' });
  });
});

interface TransactionFixture {
  readonly root: string;
  readonly destination: string;
  readonly unrelated: string;
  readonly original: Uint8Array;
  readonly intended: Uint8Array;
  readonly intendedSha: string;
  readonly priorSha: string;
  readonly transferId: string;
}

async function createTransactionFixture(transferId: string): Promise<TransactionFixture> {
  const root = await mkdtemp(join(tmpdir(), `ltw-native-${transferId}-`));
  roots.push(root);
  const destination = join(root, 'transaction.ltwproj');
  const unrelated = join(root, 'unrelated.txt');
  const original = new Uint8Array([31, 32, 33, 34]);
  const intended = new Uint8Array([41, 42, 43, 44, 45]);
  await writeFile(destination, original);
  await writeFile(unrelated, 'leave me alone');
  return {
    root,
    destination,
    unrelated,
    original,
    intended,
    intendedSha: digest(intended),
    priorSha: digest(original),
    transferId,
  };
}

function beginFixtureWrite(
  store: ReturnType<(typeof native)['createNativeDocumentStore']>,
  fixture: TransactionFixture,
) {
  return store.beginTransactionalWrite({
    canonicalPath: fixture.destination,
    extension: '.ltwproj',
    expectedFingerprint: fixture.priorSha,
    expectedSha256: fixture.intendedSha,
    totalBytes: fixture.intended.byteLength,
    maximumBytes: 1024,
    maximumChunkBytes: native.IO_CHUNK_BYTES,
    transferId: fixture.transferId,
  });
}

async function expectPreservedFixture(fixture: TransactionFixture) {
  expect(new Uint8Array(await readFile(fixture.destination))).toEqual(fixture.original);
  expect(await readFile(fixture.unrelated, 'utf8')).toBe('leave me alone');
  expect((await readdir(fixture.root)).sort()).toEqual(['transaction.ltwproj', 'unrelated.txt']);
}

function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function ioFailure(label: string) {
  return Object.assign(new Error(`injected ${label} failure`), { code: 'EIO' });
}
