import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import nodePath, { join, win32 as path } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const native = require('../../electron/native-document-policy.js') as {
  MAX_OPERATIONAL_GEOJSON_BYTES: number;
  createNativeDocumentPolicy(
    dependencies: Record<string, unknown>,
  ): Record<string, (event: unknown, request: unknown) => Promise<unknown>>;
};
const nativeStore = require('../../electron/native-document-store.js') as {
  createNativeDocumentStore(dependencies?: Record<string, unknown>): Record<string, unknown>;
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('session-bound native document policy', () => {
  it('rejects extra fields and cross-window use while keeping selected paths opaque', async () => {
    const sender = fakeSender(41);
    const other = fakeSender(42);
    const syntheticPath = String.raw`C:\synthetic\project.ltwproj`;
    const store = {
      canonicalizeExisting: vi.fn().mockResolvedValue(syntheticPath),
      fingerprintFile: vi.fn().mockResolvedValue({
        sha256: 'a'.repeat(64),
        byteLength: 3,
        identity: { device: 1, inode: 2 },
      }),
      observe: vi.fn(),
    };
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: {
        fromWebContents: (candidate: unknown) => ({ sender: candidate, isDestroyed: () => false }),
      },
      showOpenDialog: vi.fn().mockResolvedValue({
        canceled: false,
        filePaths: [syntheticPath],
      }),
      store,
      path,
      fs: {},
      recoveryRoot: String.raw`C:\synthetic\recovery`,
      catalogRoot: String.raw`C:\synthetic\catalog`,
      randomUUID: (() => {
        let value = 0;
        return () => `opaque-${++value}`;
      })(),
    });
    const session = { sessionId: 'session-1', generation: 2 };
    await policy.bindSession({ sender }, session);
    await expect(
      policy.chooseOpen({ sender }, { ...session, canonicalPath: String.raw`C:\forbidden` }),
    ).rejects.toMatchObject({ code: 'validation' });
    const selected = (await policy.chooseOpen({ sender }, session)) as Record<string, unknown>;
    expect(selected).toMatchObject({
      status: 'selected',
      sourceId: 'opaque-1',
      displayFilename: 'project.ltwproj',
    });
    expect(JSON.stringify(selected)).not.toContain('synthetic');
    await expect(
      policy.beginRead(
        { sender: other },
        { ...session, sourceId: selected.sourceId, purpose: 'document-candidate' },
      ),
    ).rejects.toMatchObject({ code: 'stale-session' });
  });

  it('normalizes metadata churn separately from an external content conflict', async () => {
    const sender = fakeSender(51);
    const syntheticPath = String.raw`C:\synthetic\project.ltwproj`;
    let opaqueId = 0;
    let watcherNotification: (() => void) | undefined;
    const watcherClose = vi.fn();
    const candidateBytes = Buffer.from([1, 2, 3, 4]);
    const candidateSha = sha256(candidateBytes);
    const store = {
      canonicalizeExisting: vi.fn().mockResolvedValue(syntheticPath),
      fingerprintFile: vi.fn().mockResolvedValue({
        sha256: candidateSha,
        byteLength: 4,
        identity: { device: 1, inode: 2 },
      }),
      observe: vi
        .fn()
        .mockResolvedValueOnce({
          status: 'file-replaced',
          contentChanged: false,
          sha256: 'b'.repeat(64),
        })
        .mockResolvedValueOnce({
          status: 'content-changed',
          contentChanged: true,
          sha256: 'c'.repeat(64),
        }),
    };
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showOpenDialog: vi.fn().mockResolvedValue({
        canceled: false,
        filePaths: [syntheticPath],
      }),
      store,
      path,
      fs: {
        open: vi.fn().mockResolvedValue({
          stat: vi.fn().mockResolvedValue({ isFile: () => true, size: 4 }),
          read: vi.fn(async (buffer: Buffer, offset: number, length: number) => {
            candidateBytes.copy(buffer, offset, 0, length);
            return { bytesRead: length };
          }),
          close: vi.fn().mockResolvedValue(undefined),
        }),
      },
      recoveryRoot: String.raw`C:\synthetic\recovery`,
      catalogRoot: String.raw`C:\synthetic\catalog`,
      randomUUID: () => `opaque-${++opaqueId}`,
      watch: vi.fn((_candidate: string, _options: Record<string, unknown>, notify: () => void) => {
        watcherNotification = notify;
        return { close: watcherClose, on: vi.fn() };
      }),
    });
    const session = { sessionId: 'session-2', generation: 3 };
    await policy.bindSession({ sender }, session);
    const selected = (await policy.chooseOpen({ sender }, session)) as Record<string, unknown>;
    const transferredSha = await completeCandidateRead(policy, sender, session, selected);
    const adopted = { sessionId: 'session-2-adopted', generation: 4 };
    await policy.adoptDocumentCandidate(
      { sender },
      {
        ...session,
        nextSessionId: adopted.sessionId,
        nextGeneration: adopted.generation,
        candidateToken: selected.candidateToken,
        sha256: transferredSha,
        documentId: 'document-2',
        projectId: 'project-2',
      },
    );
    watcherNotification?.();
    await expect(policy.queryBoundDocument({ sender }, adopted)).resolves.toMatchObject({
      status: 'unchanged',
      observationKind: 'file-replaced',
      watcherNotified: true,
    });
    await expect(policy.queryBoundDocument({ sender }, adopted)).resolves.toMatchObject({
      status: 'changed',
      observationKind: 'content-changed',
      watcherNotified: false,
    });
    await policy.teardown(51, undefined);
    expect(watcherClose).toHaveBeenCalledOnce();
  });

  it('discovers stable document recovery after teardown and a fresh policy instance', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-recovery-policy-'));
    roots.push(root);
    const recoveryRoot = join(root, 'recovery');
    const catalogRoot = join(root, 'catalog');
    const destination = join(root, 'project.ltwproj');
    const sender = fakeSender(61);
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: destination }),
      recoveryRoot,
      catalogRoot,
      path: nodePath,
      randomUUID: sequenceIds(),
    });
    const session = { sessionId: 'renderer-session-one', generation: 1 };
    const documentId = 'stable-document-id';
    const projectId = 'stable-project-id';
    await policy.bindSession({ sender }, session);
    await policy.bindDocumentIdentity({ sender }, { ...session, documentId, projectId });
    const documentBytes = Buffer.from('synthetic canonical bytes');
    const selected = (await policy.chooseSaveAs(
      { sender },
      { ...session, suggestedFilename: 'project.ltwproj' },
    )) as Record<string, unknown>;
    await completeWrite(policy, sender, session, {
      purpose: 'document-save-as',
      destinationId: selected.destinationId as string,
      bytes: documentBytes,
      recoveryMetadata: null,
    });
    const recoveryBytes = Buffer.from('newer unsaved project document bytes');
    await completeWrite(policy, sender, session, {
      purpose: 'recovery',
      destinationId: null,
      bytes: recoveryBytes,
      recoveryMetadata: {
        documentId,
        projectId,
        openedContentFingerprint: sha256(documentBytes),
        documentRevision: 9,
        projectSchemaVersion: 6,
        bundleFormatVersion: 2,
        applicationVersion: '0.7.0-rc.1',
        createdAt: '2026-08-26T12:00:00.000Z',
      },
    });
    await policy.endSession({ sender }, session);

    const freshSender = fakeSender(62);
    let denyRecoveryCleanup = false;
    const fresh = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      recoveryRoot,
      catalogRoot,
      path: nodePath,
      randomUUID: sequenceIds(),
      fs: {
        ...fs,
        unlink: async (candidate: string) => {
          if (denyRecoveryCleanup && candidate.endsWith('.recovery')) {
            throw Object.assign(new Error('injected recovery cleanup denial'), { code: 'EACCES' });
          }
          return fs.unlink(candidate);
        },
      },
    });
    const catalog = (await fresh.queryRecoveryCatalog({ sender: freshSender }, {})) as Record<
      string,
      unknown
    >[];
    expect(catalog).toEqual([
      expect.objectContaining({
        status: 'available',
        documentId,
        projectId,
        documentRevision: 9,
      }),
    ]);
    expect(JSON.stringify(catalog)).not.toContain(root);
    const recent = (await fresh.queryRecentDocuments({ sender: freshSender }, {})) as Record<
      string,
      unknown
    >[];
    expect(recent).toEqual([
      expect.objectContaining({
        documentId,
        availability: 'corrupt',
      }),
    ]);
    expect(JSON.stringify(recent)).not.toContain(root);
    const nextSession = { sessionId: 'renderer-session-two', generation: 2 };
    await fresh.bindSession({ sender: freshSender }, nextSession);
    const recovery = (await fresh.queryRecovery(
      { sender: freshSender },
      { ...nextSession, recoveryId: catalog[0].recoveryId },
    )) as Record<string, unknown>;
    expect(recovery).toMatchObject({ status: 'available', canonicalBound: true });
    expect(recovery).not.toHaveProperty('path');

    denyRecoveryCleanup = true;
    const saved = (await completeWrite(fresh, freshSender, nextSession, {
      purpose: 'document-save',
      destinationId: null,
      bytes: documentBytes,
      recoveryMetadata: null,
    })) as Record<string, unknown>;
    expect(saved).toMatchObject({ status: 'saved', recoveryDiscarded: false });
    expect(await fresh.queryRecoveryCatalog({ sender: freshSender }, {})).toEqual([
      expect.objectContaining({ status: 'available', recoveryId: catalog[0].recoveryId }),
    ]);
  });

  it('classifies malformed stable recovery metadata as corrupt rather than missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-corrupt-recovery-policy-'));
    roots.push(root);
    const recoveryRoot = join(root, 'recovery');
    const catalogRoot = join(root, 'catalog');
    await mkdir(recoveryRoot, { recursive: true });
    const recoveryId = sha256(Buffer.from('stable-document-id'));
    await writeFile(
      join(recoveryRoot, `${recoveryId}.recovery.json`),
      `${JSON.stringify({ schemaVersion: 2, documentId: 'stable-document-id' })}\n`,
    );
    const sender = fakeSender(63);
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      recoveryRoot,
      catalogRoot,
      path: nodePath,
    });

    expect(await policy.queryRecoveryCatalog({ sender }, {})).toEqual([
      { status: 'corrupt', recoveryId },
    ]);
  });

  it('classifies startup recents without a session and removes metadata without deleting documents', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-recent-policy-'));
    roots.push(root);
    const recoveryRoot = join(root, 'recovery');
    const catalogRoot = join(root, 'catalog');
    await mkdir(catalogRoot, { recursive: true });
    const availablePath = join(root, 'available.ltwproj');
    const unsupportedPath = join(root, 'unsupported.ltwproj');
    const corruptPath = join(root, 'corrupt.ltwproj');
    const availableBytes = minimalProjectBundle(1, 4);
    const unsupportedBytes = minimalProjectBundle(2, 7);
    const corruptBytes = Buffer.from('not a project document');
    await writeFile(availablePath, availableBytes);
    await writeFile(unsupportedPath, unsupportedBytes);
    await writeFile(corruptPath, corruptBytes);
    const entries = [
      recentEntry('available-id', 'available-document', availablePath, availableBytes),
      recentEntry('unsupported-id', 'unsupported-document', unsupportedPath, unsupportedBytes),
      recentEntry('corrupt-id', 'corrupt-document', corruptPath, corruptBytes),
    ];
    await writeFile(
      join(catalogRoot, 'recent-documents.json'),
      `${JSON.stringify({ schemaVersion: 1, entries })}\n`,
    );
    const sender = fakeSender(64);
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      recoveryRoot,
      catalogRoot,
      path: nodePath,
    });

    expect(await policy.queryRecentDocuments({ sender }, {})).toEqual([
      expect.objectContaining({ documentId: 'available-document', availability: 'available' }),
      expect.objectContaining({ documentId: 'unsupported-document', availability: 'unsupported' }),
      expect.objectContaining({ documentId: 'corrupt-document', availability: 'corrupt' }),
    ]);
    await expect(
      policy.updateRecentDocuments({ sender }, { removeRecentId: 'available-id' }),
    ).resolves.toMatchObject({ status: 'removed' });
    expect(await readFile(availablePath)).toEqual(availableBytes);
  });

  it('tears down sessions and permits conflict Save As without changing the external canonical', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-conflict-save-as-'));
    roots.push(root);
    const canonical = join(root, 'canonical.ltwproj');
    const saveAs = join(root, 'preserved-edits.ltwproj');
    const original = Buffer.from('original canonical');
    const external = Buffer.from('external canonical');
    const local = Buffer.from('local preserved edits');
    await writeFile(canonical, original);
    const sender = fakeSender(71);
    const saveDialogs: Array<string | null> = [null, saveAs];
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: [canonical] }),
      showSaveDialog: vi.fn().mockImplementation(async () => {
        const filePath = saveDialogs.shift() ?? null;
        return filePath ? { canceled: false, filePath } : { canceled: true };
      }),
      recoveryRoot: join(root, 'recovery'),
      catalogRoot: join(root, 'catalog'),
      path: nodePath,
      randomUUID: sequenceIds(),
    });
    const staging = { sessionId: 'conflict-session', generation: 4 };
    const session = { sessionId: 'conflict-session-adopted', generation: 5 };
    await policy.bindSession({ sender }, staging);
    const opened = (await policy.chooseOpen({ sender }, staging)) as Record<string, unknown>;
    const openedSha = await completeCandidateRead(policy, sender, staging, opened);
    await policy.adoptDocumentCandidate(
      { sender },
      {
        ...staging,
        nextSessionId: session.sessionId,
        nextGeneration: session.generation,
        candidateToken: opened.candidateToken,
        sha256: openedSha,
        documentId: 'document-conflict',
        projectId: 'project-conflict',
      },
    );
    await expect(
      policy.chooseSaveAs({ sender }, { ...session, suggestedFilename: 'preserved-edits.ltwproj' }),
    ).resolves.toEqual({ status: 'cancelled' });
    expect(await readFile(canonical)).toEqual(original);
    const selected = (await policy.chooseSaveAs(
      { sender },
      { ...session, suggestedFilename: 'preserved-edits.ltwproj' },
    )) as Record<string, unknown>;
    await writeFile(canonical, external);
    await expect(
      policy.beginWrite(
        { sender },
        {
          ...session,
          purpose: 'document-save',
          destinationId: null,
          totalBytes: local.byteLength,
          sha256: sha256(local),
          recoveryMetadata: null,
        },
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await completeWrite(policy, sender, session, {
      purpose: 'document-save-as',
      destinationId: selected.destinationId as string,
      bytes: local,
      recoveryMetadata: null,
    });
    expect(await readFile(canonical)).toEqual(external);
    expect(await readFile(saveAs)).toEqual(local);
    await policy.endSession({ sender }, session);
    await expect(policy.queryBoundDocument({ sender }, session)).rejects.toMatchObject({
      code: 'stale-session',
    });
  });

  it('rotation cancels transfers and selections, closes the prior watcher, and rejects stale operations', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-session-rotation-'));
    roots.push(root);
    const canonical = join(root, 'canonical.ltwproj');
    const destination = join(root, 'destination.ltwproj');
    await writeFile(canonical, Buffer.from('canonical bytes'));
    const sender = fakeSender(81);
    const watcherClose = vi.fn();
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: [canonical] }),
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: destination }),
      recoveryRoot: join(root, 'recovery'),
      catalogRoot: join(root, 'catalog'),
      path: nodePath,
      randomUUID: sequenceIds(),
      watch: vi.fn(() => ({ close: watcherClose, on: vi.fn() })),
    });
    const prior = { sessionId: 'prior-session', generation: 8 };
    const adopted = { sessionId: 'adopted-session', generation: 9 };
    const next = { sessionId: 'next-session', generation: 10 };
    await policy.bindSession({ sender }, prior);
    const opened = (await policy.chooseOpen({ sender }, prior)) as Record<string, unknown>;
    const openedSha = await completeCandidateRead(policy, sender, prior, opened);
    await policy.adoptDocumentCandidate(
      { sender },
      {
        ...prior,
        nextSessionId: adopted.sessionId,
        nextGeneration: adopted.generation,
        candidateToken: opened.candidateToken,
        sha256: openedSha,
        documentId: 'rotation-document',
        projectId: 'rotation-project',
      },
    );
    const bound = (await policy.queryBoundDocument(
      { sender },
      { ...adopted, prepareCandidate: true },
    )) as Record<string, unknown>;
    const read = (await policy.beginRead(
      { sender },
      { ...adopted, sourceId: bound.sourceId, purpose: 'document-candidate' },
    )) as Record<string, unknown>;
    const selected = (await policy.chooseSaveAs(
      { sender },
      { ...adopted, suggestedFilename: 'destination.ltwproj' },
    )) as Record<string, unknown>;

    await policy.rotateSession(
      { sender },
      {
        ...adopted,
        nextSessionId: next.sessionId,
        nextGeneration: next.generation,
      },
    );
    expect(watcherClose).toHaveBeenCalledOnce();
    await expect(
      policy.readChunk({ sender }, { ...adopted, transferId: read.transferId, offset: 0 }),
    ).rejects.toMatchObject({ code: 'stale-session' });
    await expect(
      policy.beginRead(
        { sender },
        { ...next, sourceId: bound.sourceId, purpose: 'canonical-document' },
      ),
    ).rejects.toMatchObject({ code: 'stale-selection' });
    await expect(
      policy.beginWrite(
        { sender },
        {
          ...next,
          purpose: 'document-save-as',
          destinationId: selected.destinationId,
          totalBytes: 1,
          sha256: sha256(new Uint8Array([1])),
          recoveryMetadata: null,
        },
      ),
    ).rejects.toMatchObject({ code: 'stale-selection' });
    await policy.endSession({ sender }, next);
    await expect(policy.queryBoundDocument({ sender }, next)).rejects.toMatchObject({
      code: 'stale-session',
    });
  });

  it('keeps an active canonical and watcher unchanged until a single-use candidate is adopted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-provisional-adoption-'));
    roots.push(root);
    const oldCanonical = join(root, 'old.ltwproj');
    const candidatePath = join(root, 'candidate.ltwproj');
    const oldBytes = Buffer.from('old canonical bytes');
    const candidateBytes = Buffer.from('candidate document bytes');
    await writeFile(oldCanonical, oldBytes);
    await writeFile(candidatePath, candidateBytes);
    const sender = fakeSender(91);
    const other = fakeSender(92);
    const openPaths = [oldCanonical, candidatePath, candidatePath];
    const watcherCloses: Array<ReturnType<typeof vi.fn>> = [];
    const watch = vi.fn(() => {
      const close = vi.fn();
      watcherCloses.push(close);
      return { close, on: vi.fn() };
    });
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [openPaths.shift()] })),
      recoveryRoot: join(root, 'recovery'),
      catalogRoot: join(root, 'catalog'),
      path: nodePath,
      randomUUID: sequenceIds(),
      watch,
    });
    const staging = { sessionId: 'provisional-staging', generation: 1 };
    const active = { sessionId: 'provisional-active', generation: 2 };
    const next = { sessionId: 'provisional-next', generation: 3 };
    await policy.bindSession({ sender }, staging);
    const first = (await policy.chooseOpen({ sender }, staging)) as Record<string, unknown>;
    expect(await policy.queryBoundDocument({ sender }, staging)).toEqual({ status: 'unbound' });
    const firstSha = await completeCandidateRead(policy, sender, staging, first);
    await policy.adoptDocumentCandidate(
      { sender },
      adoptionRequest(staging, active, first, firstSha, 'old-document', 'old-project'),
    );
    expect(watch).toHaveBeenCalledTimes(1);

    const provisional = (await policy.chooseOpen({ sender }, active)) as Record<string, unknown>;
    expect(await policy.queryBoundDocument({ sender }, active)).toMatchObject({
      status: 'unchanged',
      sha256: sha256(oldBytes),
    });
    expect(watcherCloses[0]).not.toHaveBeenCalled();
    await policy.bindSession({ sender: other }, active);
    await expect(
      policy.beginRead(
        { sender: other },
        { ...active, sourceId: provisional.sourceId, purpose: 'document-candidate' },
      ),
    ).rejects.toMatchObject({ code: 'stale-candidate' });
    const provisionalSha = await completeCandidateRead(policy, sender, active, provisional);
    await writeFile(candidatePath, Buffer.from('candidate changed before adoption'));
    await expect(
      policy.adoptDocumentCandidate(
        { sender },
        adoptionRequest(
          active,
          next,
          provisional,
          provisionalSha,
          'candidate-document',
          'candidate-project',
        ),
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(watcherCloses[0]).not.toHaveBeenCalled();
    expect(await policy.queryBoundDocument({ sender }, active)).toMatchObject({
      status: 'unchanged',
      sha256: sha256(oldBytes),
    });
    await expect(
      policy.adoptDocumentCandidate(
        { sender },
        adoptionRequest(
          active,
          next,
          provisional,
          provisionalSha,
          'candidate-document',
          'candidate-project',
        ),
      ),
    ).rejects.toMatchObject({ code: 'stale-candidate' });

    await writeFile(candidatePath, candidateBytes);
    const successful = (await policy.chooseOpen({ sender }, active)) as Record<string, unknown>;
    const successfulSha = await completeCandidateRead(policy, sender, active, successful);
    await policy.adoptDocumentCandidate(
      { sender },
      adoptionRequest(
        active,
        next,
        successful,
        successfulSha,
        'candidate-document',
        'candidate-project',
      ),
    );
    expect(watcherCloses[0]).toHaveBeenCalledOnce();
    expect(watch).toHaveBeenCalledTimes(2);
    await expect(
      policy.adoptDocumentCandidate(
        { sender },
        adoptionRequest(
          active,
          next,
          successful,
          successfulSha,
          'candidate-document',
          'candidate-project',
        ),
      ),
    ).rejects.toMatchObject({ code: 'stale-session' });
    await expect(policy.queryBoundDocument({ sender }, active)).rejects.toMatchObject({
      code: 'stale-session',
    });
    expect(await policy.queryBoundDocument({ sender }, next)).toMatchObject({
      status: 'unchanged',
      sha256: successfulSha,
    });
  });

  it('rejects path and same-file-identity Save As aliases before writer creation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-same-canonical-'));
    roots.push(root);
    const canonical = join(root, 'Canonical.ltwproj');
    const hardLink = join(root, 'canonical-hard-link.ltwproj');
    const distinct = join(root, 'distinct.ltwproj');
    await mkdir(join(root, 'nested'));
    await writeFile(canonical, Buffer.from('canonical bytes'));
    await fs.link(canonical, hardLink);
    const destinations = [
      canonical,
      canonical.toUpperCase(),
      join(root, 'nested', '..', 'Canonical.ltwproj'),
      hardLink,
      distinct,
    ];
    const baseStore = nativeStore.createNativeDocumentStore();
    const beginTransactionalWrite = vi.fn(
      (baseStore.beginTransactionalWrite as (value: unknown) => Promise<unknown>).bind(baseStore),
    );
    const store = { ...baseStore, beginTransactionalWrite };
    const sender = fakeSender(101);
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: [canonical] }),
      showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: destinations.shift() })),
      recoveryRoot: join(root, 'recovery'),
      catalogRoot: join(root, 'catalog'),
      path: nodePath,
      store,
      randomUUID: sequenceIds(),
    });
    const staging = { sessionId: 'same-path-staging', generation: 1 };
    const active = { sessionId: 'same-path-active', generation: 2 };
    await policy.bindSession({ sender }, staging);
    const opened = (await policy.chooseOpen({ sender }, staging)) as Record<string, unknown>;
    const openedSha = await completeCandidateRead(policy, sender, staging, opened);
    await policy.adoptDocumentCandidate(
      { sender },
      adoptionRequest(staging, active, opened, openedSha, 'same-document', 'same-project'),
    );
    for (let index = 0; index < 4; index += 1) {
      await expect(
        policy.chooseSaveAs({ sender }, { ...active, suggestedFilename: 'distinct.ltwproj' }),
      ).rejects.toMatchObject({ code: 'same-canonical' });
    }
    expect(beginTransactionalWrite).not.toHaveBeenCalled();
    const selected = (await policy.chooseSaveAs(
      { sender },
      { ...active, suggestedFilename: 'distinct.ltwproj' },
    )) as Record<string, unknown>;
    expect(selected).toMatchObject({ status: 'selected', expectedFingerprint: null });
    expect(await readFile(canonical)).toEqual(Buffer.from('canonical bytes'));
    expect((await fs.readdir(root)).sort()).toEqual([
      'Canonical.ltwproj',
      'canonical-hard-link.ltwproj',
      'catalog',
      'nested',
    ]);
  });

  it('passes the production durability adapter through the default policy and store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-policy-durability-'));
    roots.push(root);
    const destination = join(root, 'durable.ltwproj');
    const syncDirectory = vi.fn().mockResolvedValue({
      mechanism: 'windows-directory-handle-filehandle-sync',
      attempted: true,
      completed: true,
    });
    const sender = fakeSender(111);
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: destination }),
      recoveryRoot: join(root, 'recovery'),
      catalogRoot: join(root, 'catalog'),
      path: nodePath,
      randomUUID: sequenceIds(),
      syncDirectory,
    });
    const session = { sessionId: 'durability-session', generation: 1 };
    await policy.bindSession({ sender }, session);
    await policy.bindDocumentIdentity(
      { sender },
      { ...session, documentId: 'durable-document', projectId: 'durable-project' },
    );
    const selected = (await policy.chooseSaveAs(
      { sender },
      { ...session, suggestedFilename: 'durable.ltwproj' },
    )) as Record<string, unknown>;
    const saved = (await completeWrite(policy, sender, session, {
      purpose: 'document-save-as',
      destinationId: selected.destinationId as string,
      bytes: Buffer.from('durable production bytes'),
      recoveryMetadata: null,
    })) as Record<string, unknown>;
    expect(syncDirectory).toHaveBeenCalledWith(root);
    expect(saved).toMatchObject({
      durabilityMechanism: 'windows-directory-handle-filehandle-sync',
      durabilityAttempted: true,
      durabilityCompleted: true,
      rollbackDurabilityAttempted: false,
    });
  });

  it('uses parsed recent identity authoritatively and reports a nonfatal catalog update failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-recent-adoption-'));
    roots.push(root);
    const candidatePath = join(root, 'recent.ltwproj');
    const candidateBytes = minimalProjectBundle(2, 5);
    await writeFile(candidatePath, candidateBytes);
    const catalogRoot = join(root, 'catalog');
    await mkdir(catalogRoot, { recursive: true });
    const entry = recentEntry('recent-mismatch', 'catalog-document', candidatePath, candidateBytes);
    await writeFile(
      join(catalogRoot, 'recent-documents.json'),
      `${JSON.stringify({ schemaVersion: 1, entries: [entry] })}\n`,
    );
    const sender = fakeSender(121);
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      recoveryRoot: join(root, 'recovery'),
      catalogRoot,
      path: nodePath,
      randomUUID: sequenceIds(),
      fs: {
        ...fs,
        rename: async (from: string, to: string) => {
          if (to === join(catalogRoot, 'recent-documents.json')) {
            throw Object.assign(new Error('injected recent catalog update failure'), {
              code: 'EACCES',
            });
          }
          return fs.rename(from, to);
        },
      },
    });
    const staging = { sessionId: 'recent-staging', generation: 1 };
    const active = { sessionId: 'recent-active', generation: 2 };
    await policy.bindSession({ sender }, staging);
    const selected = (await policy.openRecent(
      { sender },
      { ...staging, recentId: entry.recentId },
    )) as Record<string, unknown>;
    const transferredSha = await completeCandidateRead(policy, sender, staging, selected);
    const result = await policy.adoptDocumentCandidate(
      { sender },
      adoptionRequest(
        staging,
        active,
        selected,
        transferredSha,
        'parsed-document',
        'parsed-project',
      ),
    );
    expect(result).toMatchObject({
      status: 'adopted',
      recentCatalogIdentityMatched: false,
      recentCatalogUpdated: false,
    });
    expect(await policy.queryBoundDocument({ sender }, active)).toMatchObject({
      status: 'unchanged',
      sha256: transferredSha,
    });
  });

  it('expires provisional candidate tokens without binding their paths', async () => {
    const sender = fakeSender(131);
    let clock = 0;
    const syntheticPath = String.raw`C:\synthetic\expired.ltwproj`;
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: [syntheticPath] }),
      store: {
        canonicalizeExisting: vi.fn().mockResolvedValue(syntheticPath),
        fingerprintFile: vi.fn().mockResolvedValue({
          sha256: 'e'.repeat(64),
          byteLength: 1,
          identity: { device: 1, inode: 1 },
        }),
      },
      path,
      fs: {},
      recoveryRoot: String.raw`C:\synthetic\recovery`,
      catalogRoot: String.raw`C:\synthetic\catalog`,
      now: () => clock,
      randomUUID: sequenceIds(),
    });
    const session = { sessionId: 'expired-session', generation: 1 };
    await policy.bindSession({ sender }, session);
    const selected = (await policy.chooseOpen({ sender }, session)) as Record<string, unknown>;
    clock = 5 * 60_000 + 1;
    await expect(
      policy.beginRead(
        { sender },
        { ...session, sourceId: selected.sourceId, purpose: 'document-candidate' },
      ),
    ).rejects.toMatchObject({ code: 'timeout' });
    expect(await policy.queryBoundDocument({ sender }, session)).toEqual({ status: 'unbound' });
  });

  it('keeps operational GeoJSON import/export named, bounded, path-opaque, and session-scoped', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ltw-operational-geojson-'));
    roots.push(root);
    const sourcePath = join(root, 'synthetic.geojson');
    const destinationPath = join(root, 'exported.geojson');
    const sourceBytes = Buffer.from(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { name: 'Synthetic gate' },
            geometry: { type: 'Point', coordinates: [-93, 45] },
          },
        ],
      }),
    );
    await writeFile(sourcePath, sourceBytes);
    const sender = fakeSender(141);
    const policy = native.createNativeDocumentPolicy({
      BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
      showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: [sourcePath] }),
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: destinationPath }),
      recoveryRoot: join(root, 'recovery'),
      catalogRoot: join(root, 'catalog'),
      path: nodePath,
      randomUUID: sequenceIds(),
      watch: null,
    });
    const session = { sessionId: 'operational-session', generation: 1 };
    await policy.bindSession({ sender }, session);
    const selected = (await policy.chooseOperationalImport({ sender }, session)) as Record<
      string,
      unknown
    >;
    expect(selected).toMatchObject({
      status: 'selected',
      displayFilename: 'synthetic.geojson',
      byteLength: sourceBytes.byteLength,
      sha256: sha256(sourceBytes),
    });
    expect(JSON.stringify(selected)).not.toContain(root);
    await expect(
      policy.beginRead(
        { sender },
        { ...session, sourceId: selected.sourceId, purpose: 'attachment-import' },
      ),
    ).rejects.toMatchObject({ code: 'stale-selection' });
    const begun = (await policy.beginRead(
      { sender },
      { ...session, sourceId: selected.sourceId, purpose: 'operational-geojson-import' },
    )) as Record<string, unknown>;
    const chunk = (await policy.readChunk(
      { sender },
      { ...session, transferId: begun.transferId, offset: 0 },
    )) as { bytes: Uint8Array };
    expect(chunk.bytes).toEqual(new Uint8Array(sourceBytes));
    await expect(
      policy.finishRead({ sender }, { ...session, transferId: begun.transferId }),
    ).resolves.toMatchObject({ totalBytes: sourceBytes.byteLength, sha256: sha256(sourceBytes) });

    const destination = (await policy.chooseOperationalExport(
      { sender },
      { ...session, suggestedFilename: 'synthetic-export.geojson' },
    )) as Record<string, unknown>;
    expect(JSON.stringify(destination)).not.toContain(root);
    await completeWrite(policy, sender, session, {
      purpose: 'operational-geojson-export',
      destinationId: destination.destinationId as string,
      bytes: sourceBytes,
      recoveryMetadata: null,
    });
    expect(await readFile(destinationPath)).toEqual(sourceBytes);
    expect(native.MAX_OPERATIONAL_GEOJSON_BYTES).toBe(16 * 1024 * 1024);
  });
});

function fakeSender(id: number) {
  return { id, once: vi.fn(), on: vi.fn() };
}

function sequenceIds() {
  let value = 0;
  return () => `opaque-${++value}`;
}

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function adoptionRequest(
  current: { sessionId: string; generation: number },
  next: { sessionId: string; generation: number },
  selected: Record<string, unknown>,
  transferredSha: string,
  documentId: string,
  projectId: string,
) {
  return {
    ...current,
    nextSessionId: next.sessionId,
    nextGeneration: next.generation,
    candidateToken: selected.candidateToken,
    sha256: transferredSha,
    documentId,
    projectId,
  };
}

function minimalProjectBundle(formatVersion: number, projectSchemaVersion: number) {
  const manifest = Buffer.from(
    JSON.stringify({
      format: 'land-terrain-workspace-project',
      formatVersion,
      project: { schemaVersion: projectSchemaVersion },
    }),
    'utf8',
  );
  const bytes = Buffer.alloc(20 + manifest.byteLength);
  bytes.write('LTWPROJ', 0, 'ascii');
  bytes.writeUInt16LE(formatVersion, 8);
  bytes.writeUInt16LE(0, 10);
  bytes.writeUInt32LE(manifest.byteLength, 12);
  bytes.writeUInt32LE(0, 16);
  manifest.copy(bytes, 20);
  return bytes;
}

function recentEntry(recentId: string, documentId: string, filename: string, bytes: Uint8Array) {
  return {
    recentId,
    path: filename,
    displayFilename: nodePath.basename(filename),
    documentId,
    projectId: `${documentId}-project`,
    lastKnownFingerprint: sha256(bytes),
    lastOpenedAt: '2026-08-26T12:00:00.000Z',
  };
}

async function completeWrite(
  policy: Record<string, (event: unknown, request: unknown) => Promise<unknown>>,
  sender: unknown,
  session: { sessionId: string; generation: number },
  request: {
    purpose: string;
    destinationId: string | null;
    bytes: Uint8Array;
    recoveryMetadata: Record<string, unknown> | null;
  },
) {
  const digest = sha256(request.bytes);
  const begun = (await policy.beginWrite(
    { sender },
    {
      ...session,
      purpose: request.purpose,
      destinationId: request.destinationId,
      totalBytes: request.bytes.byteLength,
      sha256: digest,
      recoveryMetadata: request.recoveryMetadata,
    },
  )) as Record<string, unknown>;
  await policy.writeChunk(
    { sender },
    {
      ...session,
      transferId: begun.transferId,
      offset: 0,
      bytes: new Uint8Array(request.bytes),
    },
  );
  return policy.commitWrite(
    { sender },
    { ...session, transferId: begun.transferId, sha256: digest },
  );
}

async function completeCandidateRead(
  policy: Record<string, (event: unknown, request: unknown) => Promise<unknown>>,
  sender: unknown,
  session: { sessionId: string; generation: number },
  selected: Record<string, unknown>,
) {
  const begun = (await policy.beginRead(
    { sender },
    {
      ...session,
      sourceId: selected.sourceId,
      purpose: 'document-candidate',
    },
  )) as Record<string, unknown>;
  let offset = 0;
  const totalBytes = begun.totalBytes as number;
  while (offset < totalBytes) {
    const chunk = (await policy.readChunk(
      { sender },
      { ...session, transferId: begun.transferId, offset },
    )) as { bytes: Uint8Array };
    offset += chunk.bytes.byteLength;
  }
  const finished = (await policy.finishRead(
    { sender },
    { ...session, transferId: begun.transferId },
  )) as Record<string, unknown>;
  return finished.sha256 as string;
}
