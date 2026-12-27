const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  IO_CHUNK_BYTES,
  MAX_DOCUMENT_BYTES,
  PROJECT_EXTENSION,
  NativeDocumentError,
  createNativeDocumentStore,
} = require('./native-document-store');

const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const MAX_OPERATIONAL_GEOJSON_BYTES = 16 * 1024 * 1024;
const TRANSFER_INACTIVITY_MS = 30_000;
const TRANSFER_TOTAL_MS = 5 * 60_000;
const RECENT_DOCUMENT_LIMIT = 20;
const MAX_CATALOG_BYTES = 128 * 1024;
const PROJECT_HEADER_BYTES = 20;
const MAX_PROJECT_MANIFEST_BYTES = 8 * 1024 * 1024;
const CURRENT_PROJECT_SCHEMA_VERSION = 6;

const DOCUMENT_CHANNELS = Object.freeze({
  bindSession: 'land-terrain:documents:bind-session',
  rotateSession: 'land-terrain:documents:rotate-session',
  endSession: 'land-terrain:documents:end-session',
  bindDocumentIdentity: 'land-terrain:documents:bind-document-identity',
  chooseOpen: 'land-terrain:documents:choose-open',
  openRecent: 'land-terrain:documents:open-recent',
  adoptDocumentCandidate: 'land-terrain:documents:adopt-document-candidate',
  discardDocumentCandidate: 'land-terrain:documents:discard-document-candidate',
  chooseSaveAs: 'land-terrain:documents:choose-save-as',
  chooseAttachment: 'land-terrain:documents:choose-attachment',
  chooseAttachmentExport: 'land-terrain:documents:choose-attachment-export',
  chooseOperationalImport: 'land-terrain:documents:choose-operational-import',
  chooseOperationalExport: 'land-terrain:documents:choose-operational-export',
  beginRead: 'land-terrain:documents:begin-read',
  readChunk: 'land-terrain:documents:read-chunk',
  finishRead: 'land-terrain:documents:finish-read',
  beginWrite: 'land-terrain:documents:begin-write',
  writeChunk: 'land-terrain:documents:write-chunk',
  commitWrite: 'land-terrain:documents:commit-write',
  cancelTransfer: 'land-terrain:documents:cancel-transfer',
  queryBoundDocument: 'land-terrain:documents:query-bound',
  queryRecovery: 'land-terrain:documents:query-recovery',
  queryRecoveryCatalog: 'land-terrain:documents:query-recovery-catalog',
  discardRecovery: 'land-terrain:documents:discard-recovery',
  queryRecentDocuments: 'land-terrain:documents:query-recent',
  updateRecentDocuments: 'land-terrain:documents:update-recent',
});

function createNativeDocumentPolicy(dependencies = {}) {
  const io = dependencies.fs ?? fs;
  const paths = dependencies.path ?? path;
  const uuid = dependencies.randomUUID ?? randomUUID;
  const now = dependencies.now ?? (() => Date.now());
  const watchPath = dependencies.watch ?? (dependencies.fs ? null : require('node:fs').watch);
  const store =
    dependencies.store ??
    createNativeDocumentStore({
      fs: io,
      path: paths,
      randomUUID: uuid,
      syncDirectory: dependencies.syncDirectory,
    });
  const sessions = new Map();
  const transfers = new Map();
  const selections = new Map();
  const candidates = new Map();
  const teardownOwners = new Set();

  function senderContext(event) {
    const sender = event?.sender;
    const senderId = sender?.id;
    const window = dependencies.BrowserWindow?.fromWebContents(sender);
    if (!Number.isSafeInteger(senderId) || !window || window.isDestroyed?.()) {
      throw new NativeDocumentError(
        'unauthorized',
        'Native document request has no live owning window.',
      );
    }
    return { sender, senderId, window };
  }

  function requireSession(event, request) {
    const context = senderContext(event);
    const session = sessions.get(context.senderId);
    if (
      !session ||
      request?.sessionId !== session.sessionId ||
      request?.generation !== session.generation
    ) {
      throw new NativeDocumentError(
        'stale-session',
        'Native document session is stale or unauthorized.',
      );
    }
    return { ...context, session };
  }

  async function bindSession(event, request) {
    assertExactObject(request, ['sessionId', 'generation'], 'Session binding');
    const { sender, senderId } = senderContext(event);
    const sessionId = identifier(request.sessionId, 'Session ID');
    if (!Number.isSafeInteger(request.generation) || request.generation < 0) {
      throw new NativeDocumentError('validation', 'Session generation is invalid.');
    }
    await cancelOwned(senderId);
    stopWatcher(sessions.get(senderId));
    sessions.set(senderId, {
      sessionId,
      generation: request.generation,
      ownerId: senderId,
      canonical: null,
      documentIdentity: null,
      watcher: null,
      watcherNotified: false,
      watcherError: false,
    });
    if (!teardownOwners.has(senderId)) {
      teardownOwners.add(senderId);
      const cleanup = () => void teardown(senderId);
      sender.once?.('destroyed', cleanup);
      sender.on?.('did-start-navigation', cleanup);
    }
    return Object.freeze({ status: 'bound', sessionId, generation: request.generation });
  }

  async function endSession(event, request) {
    assertExactObject(request, ['sessionId', 'generation'], 'Session teardown');
    const { senderId } = requireSession(event, request);
    await teardown(senderId);
    return Object.freeze({ status: 'ended' });
  }

  async function rotateSession(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'nextSessionId', 'nextGeneration'],
      'Session rotation',
    );
    const { senderId, session } = requireSession(event, request);
    const nextSessionId = identifier(request.nextSessionId, 'Next session ID');
    if (
      !Number.isSafeInteger(request.nextGeneration) ||
      request.nextGeneration <= session.generation
    )
      throw new NativeDocumentError('validation', 'Next session generation is invalid.');
    await cancelOwned(senderId);
    stopWatcher(session);
    session.sessionId = nextSessionId;
    session.generation = request.nextGeneration;
    if (session.canonical) startWatcher(senderId, session);
    return Object.freeze({
      status: 'rotated',
      sessionId: nextSessionId,
      generation: request.nextGeneration,
    });
  }

  async function bindDocumentIdentity(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'documentId', 'projectId'],
      'Document identity binding',
    );
    const { session } = requireSession(event, request);
    session.documentIdentity = Object.freeze({
      documentId: identifier(request.documentId, 'Document ID'),
      projectId: identifier(request.projectId, 'Project ID'),
    });
    if (session.canonical) await upsertRecent(session, session.canonical);
    return Object.freeze({ status: 'bound' });
  }

  async function chooseOpen(event, request) {
    assertExactObject(request, ['sessionId', 'generation'], 'Open-document request');
    const { window, session } = requireSession(event, request);
    const result = await dependencies.showOpenDialog(window, {
      title: 'Open Land Terrain Workspace document',
      properties: ['openFile'],
      filters: [{ name: 'Land Terrain Workspace project', extensions: ['ltwproj'] }],
    });
    if (result.canceled || result.filePaths?.length !== 1)
      return Object.freeze({ status: 'cancelled' });
    const canonicalPath = await store.canonicalizeExisting(result.filePaths[0], PROJECT_EXTENSION);
    const fingerprint = await store.fingerprintFile(canonicalPath, MAX_DOCUMENT_BYTES);
    const candidateToken = candidate('open-document', canonicalPath, session, fingerprint, null);
    return Object.freeze({
      status: 'selected',
      sourceId: candidateToken,
      candidateToken,
      displayFilename: paths.basename(canonicalPath),
      byteLength: fingerprint.byteLength,
      sha256: fingerprint.sha256,
    });
  }

  async function openRecent(event, request) {
    assertExactObject(request, ['sessionId', 'generation', 'recentId'], 'Recent-document open');
    const { session } = requireSession(event, request);
    const recentId = identifier(request.recentId, 'Recent document ID');
    const entry = (await readCatalog()).find((candidate) => candidate.recentId === recentId);
    if (!entry) throw new NativeDocumentError('not-found', 'Recent document entry was not found.');
    const canonicalPath = await store.canonicalizeExisting(entry.path, PROJECT_EXTENSION);
    const fingerprint = await store.fingerprintFile(canonicalPath, MAX_DOCUMENT_BYTES);
    const candidateToken = candidate(
      'open-recent',
      canonicalPath,
      session,
      fingerprint,
      Object.freeze({
        recentId,
        documentId: identifier(entry.documentId, 'Recent document ID'),
        projectId: identifier(entry.projectId ?? entry.documentId, 'Recent project ID'),
      }),
    );
    return Object.freeze({
      status: 'selected',
      sourceId: candidateToken,
      candidateToken,
      displayFilename: paths.basename(canonicalPath),
      byteLength: fingerprint.byteLength,
      sha256: fingerprint.sha256,
    });
  }

  async function chooseSaveAs(event, request) {
    assertExactObject(request, ['sessionId', 'generation', 'suggestedFilename'], 'Save-As request');
    const { window, session } = requireSession(event, request);
    const suggestedFilename = safeFilename(request.suggestedFilename, PROJECT_EXTENSION);
    const result = await dependencies.showSaveDialog(window, {
      title: 'Save Land Terrain Workspace document',
      defaultPath: suggestedFilename,
      filters: [{ name: 'Land Terrain Workspace project', extensions: ['ltwproj'] }],
      properties: ['showOverwriteConfirmation'],
    });
    if (result.canceled || !result.filePath) return Object.freeze({ status: 'cancelled' });
    const canonicalPath = await store.canonicalizeDestination(result.filePath, PROJECT_EXTENSION);
    if (
      session.canonical &&
      sameCanonicalPath(canonicalPath, session.canonical.canonicalPath, paths)
    ) {
      throw new NativeDocumentError(
        'same-canonical',
        'Ordinary Save owns the current canonical document; Save As requires a different destination.',
      );
    }
    let expectedFingerprint = null;
    try {
      const destinationFingerprint = await store.fingerprintFile(canonicalPath, MAX_DOCUMENT_BYTES);
      if (
        session.canonical &&
        sameFileIdentity(destinationFingerprint.identity, session.canonical.identity)
      ) {
        throw new NativeDocumentError(
          'same-canonical',
          'Ordinary Save owns the current canonical document; Save As requires a different destination.',
        );
      }
      expectedFingerprint = destinationFingerprint.sha256;
    } catch (error) {
      if (error.code !== 'missing') throw error;
    }
    return Object.freeze({
      status: 'selected',
      destinationId: selection('document-save-as', canonicalPath, session, expectedFingerprint),
      displayFilename: paths.basename(canonicalPath),
      expectedFingerprint,
    });
  }

  async function chooseAttachment(event, request) {
    assertExactObject(request, ['sessionId', 'generation'], 'Attachment request');
    const { window, session } = requireSession(event, request);
    const result = await dependencies.showOpenDialog(window, {
      title: 'Add one attachment',
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths?.length !== 1)
      return Object.freeze({ status: 'cancelled' });
    const selected = result.filePaths[0];
    const extension = paths.extname(selected);
    const canonicalPath = await store.canonicalizeExisting(selected, extension);
    const fingerprint = await store.fingerprintFile(canonicalPath, MAX_ATTACHMENT_BYTES);
    return Object.freeze({
      status: 'selected',
      sourceId: selection('attachment-import', canonicalPath, session, fingerprint.sha256),
      displayFilename: paths.basename(canonicalPath),
      mediaType: mediaTypeForFilename(canonicalPath),
      byteLength: fingerprint.byteLength,
      sha256: fingerprint.sha256,
    });
  }

  async function chooseAttachmentExport(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'suggestedFilename'],
      'Attachment export request',
    );
    const { window, session } = requireSession(event, request);
    const suggestedFilename = safeFilename(
      request.suggestedFilename,
      paths.extname(request.suggestedFilename),
    );
    const result = await dependencies.showSaveDialog(window, {
      title: 'Export one attachment',
      defaultPath: suggestedFilename,
      properties: ['showOverwriteConfirmation'],
    });
    if (result.canceled || !result.filePath) return Object.freeze({ status: 'cancelled' });
    const extension = paths.extname(result.filePath);
    const canonicalPath = await store.canonicalizeDestination(result.filePath, extension);
    let expectedFingerprint = null;
    try {
      expectedFingerprint = (await store.fingerprintFile(canonicalPath, MAX_ATTACHMENT_BYTES))
        .sha256;
    } catch (error) {
      if (error.code !== 'missing') throw error;
    }
    return Object.freeze({
      status: 'selected',
      destinationId: selection('attachment-export', canonicalPath, session, expectedFingerprint),
      displayFilename: paths.basename(canonicalPath),
      expectedFingerprint,
    });
  }

  async function chooseOperationalImport(event, request) {
    assertExactObject(request, ['sessionId', 'generation'], 'Operational GeoJSON import request');
    const { window, session } = requireSession(event, request);
    const result = await dependencies.showOpenDialog(window, {
      title: 'Import one operational GeoJSON file',
      properties: ['openFile'],
      filters: [{ name: 'GeoJSON', extensions: ['geojson', 'json'] }],
    });
    if (result.canceled || result.filePaths?.length !== 1)
      return Object.freeze({ status: 'cancelled' });
    const selected = result.filePaths[0];
    const extension = paths.extname(selected).toLowerCase();
    if (extension !== '.geojson' && extension !== '.json') {
      throw new NativeDocumentError(
        'validation',
        'Operational import accepts only .geojson or .json files.',
      );
    }
    const canonicalPath = await store.canonicalizeExisting(selected, extension);
    const fingerprint = await store.fingerprintFile(canonicalPath, MAX_OPERATIONAL_GEOJSON_BYTES);
    return Object.freeze({
      status: 'selected',
      sourceId: selection('operational-geojson-import', canonicalPath, session, fingerprint.sha256),
      displayFilename: paths.basename(canonicalPath),
      byteLength: fingerprint.byteLength,
      sha256: fingerprint.sha256,
    });
  }

  async function chooseOperationalExport(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'suggestedFilename'],
      'Operational GeoJSON export request',
    );
    const { window, session } = requireSession(event, request);
    const suggestedFilename = safeFilename(request.suggestedFilename, '.geojson');
    const result = await dependencies.showSaveDialog(window, {
      title: 'Export operational GeoJSON',
      defaultPath: suggestedFilename,
      filters: [{ name: 'GeoJSON', extensions: ['geojson'] }],
      properties: ['showOverwriteConfirmation'],
    });
    if (result.canceled || !result.filePath) return Object.freeze({ status: 'cancelled' });
    const canonicalPath = await store.canonicalizeDestination(result.filePath, '.geojson');
    let expectedFingerprint = null;
    try {
      expectedFingerprint = (
        await store.fingerprintFile(canonicalPath, MAX_OPERATIONAL_GEOJSON_BYTES)
      ).sha256;
    } catch (error) {
      if (error.code !== 'missing') throw error;
    }
    return Object.freeze({
      status: 'selected',
      destinationId: selection(
        'operational-geojson-export',
        canonicalPath,
        session,
        expectedFingerprint,
      ),
      displayFilename: paths.basename(canonicalPath),
      expectedFingerprint,
    });
  }

  async function beginRead(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'sourceId', 'purpose'],
      'Read-transfer request',
    );
    const { senderId, session } = requireSession(event, request);
    const selected =
      request.purpose === 'document-candidate'
        ? requireCandidateForRead(request.sourceId, session)
        : requireSelection(request.sourceId, request.purpose, session);
    if (
      ![
        'document-candidate',
        'canonical-document',
        'attachment-import',
        'operational-geojson-import',
        'recovery',
      ].includes(selected.purpose)
    )
      throw new NativeDocumentError('purpose', 'Selected source purpose is invalid.');
    const maximum =
      selected.purpose === 'attachment-import'
        ? MAX_ATTACHMENT_BYTES
        : selected.purpose === 'operational-geojson-import'
          ? MAX_OPERATIONAL_GEOJSON_BYTES
          : MAX_DOCUMENT_BYTES;
    const handle = await io.open(selected.path, 'r');
    const status = await handle.stat();
    if (!status.isFile() || status.size > maximum) {
      await handle.close();
      throw new NativeDocumentError('too-large', 'Selected source exceeds its transfer bound.');
    }
    const transferId = uuid();
    transfers.set(transferId, {
      kind: 'read',
      transferId,
      senderId,
      sessionId: session.sessionId,
      generation: session.generation,
      purpose: selected.purpose,
      source: selected,
      handle,
      totalBytes: status.size,
      nextOffset: 0,
      digest: createHash('sha256'),
      createdAt: now(),
      touchedAt: now(),
      maximum,
      candidateToken: selected.candidateToken ?? null,
    });
    return Object.freeze({
      transferId,
      totalBytes: status.size,
      maximumChunkBytes: IO_CHUNK_BYTES,
    });
  }

  async function readChunk(event, request) {
    assertExactObject(request, ['sessionId', 'generation', 'transferId', 'offset'], 'Read chunk');
    const transfer = requireTransfer(event, request, 'read');
    if (request.offset !== transfer.nextOffset)
      throw new NativeDocumentError('sequence', 'Read chunk offset is not exact.');
    const length = Math.min(IO_CHUNK_BYTES, transfer.totalBytes - transfer.nextOffset);
    if (length <= 0)
      throw new NativeDocumentError('sequence', 'Read transfer has no remaining bytes.');
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await transfer.handle.read(buffer, 0, length, transfer.nextOffset);
    if (bytesRead !== length)
      throw new NativeDocumentError('short-read', 'Read transfer ended early.');
    transfer.digest.update(buffer);
    transfer.nextOffset += bytesRead;
    transfer.touchedAt = now();
    return Object.freeze({
      offset: request.offset,
      bytes: new Uint8Array(buffer),
      done: transfer.nextOffset === transfer.totalBytes,
    });
  }

  async function finishRead(event, request) {
    assertExactObject(request, ['sessionId', 'generation', 'transferId'], 'Finish read');
    const transfer = requireTransfer(event, request, 'read');
    if (transfer.nextOffset !== transfer.totalBytes)
      throw new NativeDocumentError('sequence', 'Read transfer is incomplete.');
    transfers.delete(transfer.transferId);
    await transfer.handle.close();
    const sha256 = transfer.digest.digest('hex');
    if (transfer.purpose === 'document-candidate') {
      const current = await store.fingerprintFile(transfer.source.path, MAX_DOCUMENT_BYTES);
      const currentCandidate = candidates.get(transfer.candidateToken);
      if (
        !currentCandidate ||
        current.sha256 !== transfer.source.expectedFingerprint ||
        current.sha256 !== sha256 ||
        current.byteLength !== transfer.source.byteLength ||
        current.byteLength !== transfer.totalBytes ||
        !sameFileIdentity(current.identity, transfer.source.identity)
      ) {
        candidates.delete(transfer.candidateToken);
        throw new NativeDocumentError(
          'conflict',
          'Document candidate changed while the read was completing.',
        );
      }
      currentCandidate.readCompleted = true;
      currentCandidate.transferredSha256 = sha256;
      currentCandidate.transferredIdentity = current.identity;
    }
    return Object.freeze({
      totalBytes: transfer.totalBytes,
      sha256,
    });
  }

  async function adoptDocumentCandidate(event, request) {
    assertExactObject(
      request,
      [
        'sessionId',
        'generation',
        'nextSessionId',
        'nextGeneration',
        'candidateToken',
        'sha256',
        'documentId',
        'projectId',
      ],
      'Document candidate adoption',
    );
    const { senderId, session } = requireSession(event, request);
    const nextSessionId = identifier(request.nextSessionId, 'Next session ID');
    if (
      !Number.isSafeInteger(request.nextGeneration) ||
      request.nextGeneration <= session.generation
    ) {
      throw new NativeDocumentError('validation', 'Next session generation is invalid.');
    }
    const documentId = identifier(request.documentId, 'Document ID');
    const projectId = identifier(request.projectId, 'Project ID');
    const sha256 = shaIdentifier(request.sha256, 'Transferred document SHA-256');
    const adopted = requireCandidate(request.candidateToken, session);
    candidates.delete(adopted.candidateToken);
    if (!adopted.readCompleted || adopted.transferredSha256 !== sha256) {
      throw new NativeDocumentError(
        'stale-candidate',
        'Document candidate was not completely transferred for this adoption.',
      );
    }
    const canonicalPath = await store.canonicalizeExisting(adopted.path, PROJECT_EXTENSION);
    const current = await store.fingerprintFile(canonicalPath, MAX_DOCUMENT_BYTES);
    if (
      canonicalPath !== adopted.path ||
      current.sha256 !== sha256 ||
      current.byteLength !== adopted.byteLength ||
      !sameFileIdentity(current.identity, adopted.identity) ||
      !sameFileIdentity(current.identity, adopted.transferredIdentity)
    ) {
      throw new NativeDocumentError(
        'conflict',
        'Document candidate changed before atomic adoption.',
      );
    }
    await cancelOwned(senderId);
    stopWatcher(session);
    session.sessionId = nextSessionId;
    session.generation = request.nextGeneration;
    session.canonical = {
      canonicalPath,
      displayFilename: paths.basename(canonicalPath),
      fingerprint: current.sha256,
      identity: current.identity,
    };
    session.documentIdentity = Object.freeze({ documentId, projectId });
    startWatcher(senderId, session);
    let recentCatalogUpdated = true;
    try {
      await upsertRecent(session, session.canonical);
    } catch {
      recentCatalogUpdated = false;
    }
    const recentCatalogIdentityMatched =
      !adopted.recent ||
      (adopted.recent.documentId === documentId && adopted.recent.projectId === projectId);
    return Object.freeze({
      status: 'adopted',
      sessionId: nextSessionId,
      generation: request.nextGeneration,
      displayFilename: session.canonical.displayFilename,
      sha256: current.sha256,
      recentCatalogUpdated,
      recentCatalogIdentityMatched,
    });
  }

  async function discardDocumentCandidate(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'candidateToken'],
      'Document candidate discard',
    );
    const { session } = requireSession(event, request);
    const discarded = requireCandidate(request.candidateToken, session);
    candidates.delete(discarded.candidateToken);
    for (const transfer of [...transfers.values()]) {
      if (transfer.candidateToken !== discarded.candidateToken) continue;
      transfers.delete(transfer.transferId);
      await settleTransfer(transfer);
    }
    return Object.freeze({ status: 'discarded' });
  }

  async function beginWrite(event, request) {
    assertExactObject(
      request,
      [
        'sessionId',
        'generation',
        'purpose',
        'destinationId',
        'totalBytes',
        'sha256',
        'recoveryMetadata',
      ],
      'Write-transfer request',
    );
    const { senderId, session } = requireSession(event, request);
    let selected;
    if (request.purpose === 'document-save') {
      if (!session.documentIdentity) {
        throw new NativeDocumentError('unbound', 'Project document identity is not bound.');
      }
      if (!session.canonical)
        throw new NativeDocumentError('unbound', 'No canonical document is bound.');
      selected = {
        purpose: 'document-save',
        path: session.canonical.canonicalPath,
        expectedFingerprint: session.canonical.fingerprint,
      };
    } else if (request.purpose === 'recovery') {
      const recoveryMetadata = validateRecoveryWriteMetadata(request.recoveryMetadata, session);
      selected = await recoverySelection(recoveryMetadata.documentId);
    } else {
      selected = requireSelection(request.destinationId, request.purpose, session);
      if (request.purpose === 'document-save-as' && !session.documentIdentity) {
        throw new NativeDocumentError('unbound', 'Project document identity is not bound.');
      }
    }
    const maximum =
      request.purpose === 'attachment-export'
        ? MAX_ATTACHMENT_BYTES
        : request.purpose === 'operational-geojson-export'
          ? MAX_OPERATIONAL_GEOJSON_BYTES
          : MAX_DOCUMENT_BYTES;
    const transferId = uuid();
    const writer = await store.beginTransactionalWrite({
      canonicalPath: selected.path,
      extension:
        request.purpose === 'attachment-export' || request.purpose === 'operational-geojson-export'
          ? paths.extname(selected.path)
          : request.purpose === 'recovery'
            ? '.recovery'
            : PROJECT_EXTENSION,
      expectedFingerprint: selected.expectedFingerprint,
      expectedSha256: request.sha256,
      totalBytes: request.totalBytes,
      maximumBytes: maximum,
      maximumChunkBytes: IO_CHUNK_BYTES,
      transferId,
    });
    transfers.set(transferId, {
      kind: 'write',
      transferId,
      senderId,
      sessionId: session.sessionId,
      generation: session.generation,
      purpose: request.purpose,
      writer,
      destination: selected,
      totalBytes: request.totalBytes,
      nextOffset: 0,
      expectedSha256: request.sha256,
      createdAt: now(),
      touchedAt: now(),
      recoveryMetadata:
        request.purpose === 'recovery'
          ? validateRecoveryWriteMetadata(request.recoveryMetadata, session)
          : null,
    });
    return Object.freeze({ transferId, maximumChunkBytes: IO_CHUNK_BYTES });
  }

  async function writeChunk(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'transferId', 'offset', 'bytes'],
      'Write chunk',
    );
    const transfer = requireTransfer(event, request, 'write');
    if (!(request.bytes instanceof Uint8Array))
      throw new NativeDocumentError('validation', 'Write chunk bytes are invalid.');
    transfer.nextOffset = await transfer.writer.write(request.bytes, request.offset);
    transfer.touchedAt = now();
    return Object.freeze({ nextOffset: transfer.nextOffset });
  }

  async function commitWrite(event, request) {
    assertExactObject(request, ['sessionId', 'generation', 'transferId', 'sha256'], 'Commit write');
    const { senderId, session } = requireSession(event, request);
    const transfer = requireTransfer(event, request, 'write');
    transfers.delete(transfer.transferId);
    const verified = await transfer.writer.commit(request.sha256);
    if (transfer.purpose === 'document-save' || transfer.purpose === 'document-save-as') {
      session.canonical = {
        canonicalPath: transfer.destination.path,
        displayFilename: paths.basename(transfer.destination.path),
        fingerprint: verified.sha256,
        identity: verified.identity,
      };
      startWatcher(senderId, session);
      let recentCatalogUpdated = true;
      try {
        await upsertRecent(session, session.canonical);
      } catch {
        recentCatalogUpdated = false;
      }
      let recoveryDiscarded = true;
      for (const ownedPath of recoveryPaths(session.documentIdentity.documentId)) {
        try {
          await io.unlink(ownedPath);
        } catch (error) {
          if (error.code !== 'ENOENT') {
            recoveryDiscarded = false;
            break;
          }
        }
      }
      transfer.recoveryDiscarded = recoveryDiscarded;
      transfer.recentCatalogUpdated = recentCatalogUpdated;
    } else if (transfer.purpose === 'recovery') {
      const recovery = {
        ...transfer.recoveryMetadata,
        recoveryId: recoveryKey(transfer.recoveryMetadata.documentId),
        sha256: verified.sha256,
        byteLength: verified.byteLength,
      };
      await writeRecoveryMetadata(recovery);
    }
    return Object.freeze({
      status: 'saved',
      byteLength: verified.byteLength,
      sha256: verified.sha256,
      displayFilename: paths.basename(transfer.destination.path),
      recoveryDiscarded:
        transfer.purpose === 'document-save' || transfer.purpose === 'document-save-as'
          ? transfer.recoveryDiscarded
          : false,
      recentCatalogUpdated:
        transfer.purpose === 'document-save' || transfer.purpose === 'document-save-as'
          ? transfer.recentCatalogUpdated
          : false,
      durabilityMechanism: verified.durabilityMechanism,
      durabilityAttempted: verified.durabilityAttempted === true,
      durabilityCompleted: verified.durabilityCompleted === true,
      rollbackDurabilityAttempted: verified.rollbackDurabilityAttempted === true,
    });
  }

  async function cancelTransfer(event, request) {
    assertExactObject(request, ['sessionId', 'generation', 'transferId'], 'Cancel transfer');
    const transfer = requireTransfer(event, request);
    transfers.delete(transfer.transferId);
    await settleTransfer(transfer);
    return Object.freeze({ status: 'cancelled' });
  }

  async function queryBoundDocument(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'prepareCandidate'],
      'Bound-document query',
    );
    if (request.prepareCandidate !== undefined && request.prepareCandidate !== true) {
      throw new NativeDocumentError(
        'validation',
        'Bound-document candidate preparation must be true when supplied.',
      );
    }
    const { session } = requireSession(event, request);
    if (!session.canonical) return Object.freeze({ status: 'unbound' });
    const observation = await store.observe(
      session.canonical.canonicalPath,
      session.canonical.fingerprint,
      session.canonical.identity,
    );
    const status =
      observation.status === 'deleted'
        ? 'deleted'
        : observation.status === 'inaccessible'
          ? 'inaccessible'
          : observation.contentChanged
            ? 'changed'
            : 'unchanged';
    const watcherNotified = session.watcherNotified;
    const watcherError = session.watcherError;
    session.watcherNotified = false;
    session.watcherError = false;
    const candidateToken =
      request.prepareCandidate === true && (status === 'unchanged' || status === 'changed')
        ? candidate('reload-external', session.canonical.canonicalPath, session, observation, null)
        : null;
    return Object.freeze({
      ...observation,
      status,
      observationKind: observation.status,
      watcherNotified,
      watcherError,
      displayFilename: session.canonical.displayFilename,
      ...(candidateToken ? { sourceId: candidateToken, candidateToken } : {}),
    });
  }

  async function queryRecoveryCatalog(event, request) {
    assertExactObject(request, [], 'Recovery catalog query');
    senderContext(event);
    return Object.freeze(await readRecoveryCatalog());
  }

  async function queryRecovery(event, request) {
    assertExactObject(request, ['sessionId', 'generation', 'recoveryId'], 'Recovery query');
    const { session } = requireSession(event, request);
    const recoveryId = shaIdentifier(request.recoveryId, 'Recovery ID');
    const inspected = await inspectRecovery(recoveryId);
    if (inspected.status !== 'available') return Object.freeze(inspected);
    const metadata = inspected.metadata;
    const recoveryPath = recoveryPaths(metadata.documentId)[0];
    session.documentIdentity = Object.freeze({
      documentId: metadata.documentId,
      projectId: metadata.projectId,
    });
    const recent = (await readCatalog()).find((entry) => entry.documentId === metadata.documentId);
    if (recent) {
      try {
        const canonicalPath = await store.canonicalizeExisting(recent.path, PROJECT_EXTENSION);
        const canonical = await store.fingerprintFile(canonicalPath, MAX_DOCUMENT_BYTES);
        if (canonical.sha256 === metadata.openedContentFingerprint) {
          session.canonical = {
            canonicalPath,
            displayFilename: paths.basename(canonicalPath),
            fingerprint: canonical.sha256,
            identity: canonical.identity,
          };
        }
      } catch {
        // Recovery remains available even when its prior canonical is unavailable.
      }
    }
    return Object.freeze({
      status: 'available',
      sourceId: selection('recovery', recoveryPath, session, metadata.sha256),
      sha256: metadata.sha256,
      byteLength: metadata.byteLength,
      createdAt: metadata.createdAt,
      documentId: metadata.documentId,
      projectId: metadata.projectId,
      openedContentFingerprint: metadata.openedContentFingerprint,
      canonicalBound: Boolean(session.canonical),
      displayFilename: session.canonical?.displayFilename ?? 'Recovered project.ltwproj',
    });
  }

  async function discardRecovery(event, request) {
    assertExactObject(request, ['recoveryId'], 'Discard recovery');
    senderContext(event);
    const recoveryId = shaIdentifier(request.recoveryId, 'Recovery ID');
    const metadata = await readRecoveryMetadataById(recoveryId);
    if (!metadata) return Object.freeze({ status: 'missing' });
    const pathsToDelete = recoveryPaths(metadata.documentId);
    for (const ownedPath of pathsToDelete)
      await io.unlink(ownedPath).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    return Object.freeze({ status: 'discarded' });
  }

  async function queryRecentDocuments(event, request) {
    assertExactObject(request, [], 'Recent-document query');
    senderContext(event);
    const entries = await readCatalog();
    const results = [];
    for (const entry of entries) {
      let availability = 'available';
      try {
        const fingerprint = await store.fingerprintFile(entry.path, MAX_DOCUMENT_BYTES);
        if (fingerprint.sha256 !== entry.lastKnownFingerprint) availability = 'changed';
        else availability = await inspectProjectDocumentCompatibility(entry.path);
      } catch (error) {
        availability =
          error.code === 'missing'
            ? 'missing'
            : error.code === 'access-denied'
              ? 'inaccessible'
              : 'corrupt';
      }
      results.push({
        recentId: entry.recentId,
        displayFilename: entry.displayFilename,
        documentId: entry.documentId,
        lastOpenedAt: entry.lastOpenedAt,
        availability,
      });
    }
    return Object.freeze(results);
  }

  async function updateRecentDocuments(event, request) {
    assertExactObject(
      request,
      ['sessionId', 'generation', 'removeRecentId'],
      'Recent-document update',
    );
    senderContext(event);
    const entries = await readCatalog();
    const next = entries.filter((entry) => entry.recentId !== request.removeRecentId);
    await writeCatalog(next);
    return Object.freeze({ status: next.length === entries.length ? 'not-found' : 'removed' });
  }

  async function inspectProjectDocumentCompatibility(candidate) {
    let handle;
    try {
      handle = await io.open(candidate, 'r');
      const header = Buffer.alloc(PROJECT_HEADER_BYTES);
      const { bytesRead } = await handle.read(header, 0, header.byteLength, 0);
      if (
        bytesRead !== header.byteLength ||
        header.subarray(0, 7).toString('ascii') !== 'LTWPROJ'
      ) {
        return 'corrupt';
      }
      const bundleVersion = header.readUInt16LE(8);
      if (bundleVersion > 2) return 'unsupported';
      if (bundleVersion < 1 || header.readUInt16LE(10) !== 0) return 'corrupt';
      const manifestLength = header.readUInt32LE(12);
      if (manifestLength > MAX_PROJECT_MANIFEST_BYTES) return 'corrupt';
      const status = await handle.stat();
      if (PROJECT_HEADER_BYTES + manifestLength > status.size) return 'corrupt';
      const manifestBytes = Buffer.alloc(manifestLength);
      const manifestRead = await handle.read(
        manifestBytes,
        0,
        manifestLength,
        PROJECT_HEADER_BYTES,
      );
      if (manifestRead.bytesRead !== manifestLength) return 'corrupt';
      const manifest = JSON.parse(manifestBytes.toString('utf8'));
      if (
        manifest?.format !== 'land-terrain-workspace-project' ||
        manifest.formatVersion !== bundleVersion ||
        !Number.isSafeInteger(manifest.project?.schemaVersion)
      ) {
        return 'corrupt';
      }
      return manifest.project.schemaVersion > CURRENT_PROJECT_SCHEMA_VERSION
        ? 'unsupported'
        : manifest.project.schemaVersion >= 1
          ? 'available'
          : 'corrupt';
    } catch (error) {
      return error.code === 'EACCES' || error.code === 'EPERM' ? 'inaccessible' : 'corrupt';
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  function selection(purpose, selectedPath, session, expectedFingerprint) {
    const id = uuid();
    selections.set(id, {
      id,
      purpose,
      path: selectedPath,
      expectedFingerprint,
      senderId: session.ownerId,
      sessionId: session.sessionId,
      generation: session.generation,
      createdAt: now(),
    });
    return id;
  }

  function candidate(candidatePurpose, selectedPath, session, fingerprint, recent) {
    const candidateToken = uuid();
    candidates.set(candidateToken, {
      candidateToken,
      purpose: 'document-candidate',
      candidatePurpose,
      path: selectedPath,
      expectedFingerprint: fingerprint.sha256,
      byteLength: fingerprint.byteLength,
      identity: fingerprint.identity,
      recent,
      senderId: session.ownerId,
      sessionId: session.sessionId,
      generation: session.generation,
      createdAt: now(),
      readStarted: false,
      readCompleted: false,
      transferredSha256: null,
      transferredIdentity: null,
    });
    return candidateToken;
  }

  function requireCandidate(id, session) {
    const selected = candidates.get(id);
    if (
      !selected ||
      selected.senderId !== session.ownerId ||
      selected.sessionId !== session.sessionId ||
      selected.generation !== session.generation
    ) {
      throw new NativeDocumentError(
        'stale-candidate',
        'Document candidate is stale, cross-session, reused, or unauthorized.',
      );
    }
    if (now() - selected.createdAt > TRANSFER_TOTAL_MS) {
      candidates.delete(id);
      throw new NativeDocumentError('timeout', 'Document candidate expired.');
    }
    return selected;
  }

  function requireCandidateForRead(id, session) {
    const selected = requireCandidate(id, session);
    if (selected.readStarted) {
      candidates.delete(id);
      throw new NativeDocumentError('stale-candidate', 'Document candidate is single-use.');
    }
    selected.readStarted = true;
    return selected;
  }

  function requireSelection(id, purpose, session) {
    const selected = selections.get(id);
    if (
      !selected ||
      selected.purpose !== purpose ||
      selected.sessionId !== session.sessionId ||
      selected.generation !== session.generation
    )
      throw new NativeDocumentError(
        'stale-selection',
        'Native file selection is stale or has the wrong purpose.',
      );
    if (now() - selected.createdAt > TRANSFER_TOTAL_MS) {
      selections.delete(id);
      throw new NativeDocumentError('timeout', 'Native file selection expired.');
    }
    selections.delete(id);
    return selected;
  }

  function requireTransfer(event, request, kind) {
    const { senderId, session } = requireSession(event, request);
    cleanupExpired();
    const transfer = transfers.get(request.transferId);
    if (
      !transfer ||
      transfer.senderId !== senderId ||
      transfer.sessionId !== session.sessionId ||
      transfer.generation !== session.generation ||
      (kind && transfer.kind !== kind)
    )
      throw new NativeDocumentError(
        'stale-transfer',
        'Transfer is stale, cross-session, or unauthorized.',
      );
    if (
      now() - transfer.touchedAt > TRANSFER_INACTIVITY_MS ||
      now() - transfer.createdAt > TRANSFER_TOTAL_MS
    ) {
      transfers.delete(transfer.transferId);
      void settleTransfer(transfer);
      throw new NativeDocumentError('timeout', 'Transfer deadline expired.');
    }
    return transfer;
  }

  async function settleTransfer(transfer) {
    if (transfer.kind === 'read') await transfer.handle.close().catch(() => undefined);
    else await transfer.writer.cancel().catch(() => undefined);
  }

  function cleanupExpired() {
    for (const transfer of transfers.values()) {
      if (
        now() - transfer.touchedAt <= TRANSFER_INACTIVITY_MS &&
        now() - transfer.createdAt <= TRANSFER_TOTAL_MS
      )
        continue;
      transfers.delete(transfer.transferId);
      void settleTransfer(transfer);
    }
    for (const [id, selected] of selections) {
      if (now() - selected.createdAt > TRANSFER_TOTAL_MS) selections.delete(id);
    }
    for (const [id, selected] of candidates) {
      if (now() - selected.createdAt > TRANSFER_TOTAL_MS) candidates.delete(id);
    }
  }

  async function cancelOwned(senderId) {
    const owned = [...transfers.values()].filter((transfer) => transfer.senderId === senderId);
    for (const transfer of owned) {
      transfers.delete(transfer.transferId);
      await settleTransfer(transfer);
    }
    for (const [id, selected] of selections)
      if (selected.senderId === senderId) selections.delete(id);
    for (const [id, selected] of candidates)
      if (selected.senderId === senderId) candidates.delete(id);
  }

  async function teardown(senderId) {
    await cancelOwned(senderId);
    stopWatcher(sessions.get(senderId));
    sessions.delete(senderId);
    teardownOwners.delete(senderId);
  }

  function stopWatcher(session) {
    try {
      session?.watcher?.close?.();
    } catch {
      // Mandatory pre-save fingerprint verification remains authoritative.
    }
    if (session) session.watcher = null;
  }

  function startWatcher(senderId, session) {
    stopWatcher(session);
    session.watcherNotified = false;
    session.watcherError = false;
    if (!watchPath || !session.canonical) return;
    const watchedCanonicalPath = session.canonical.canonicalPath;
    const notify = () => {
      if (
        sessions.get(senderId) === session &&
        session.canonical?.canonicalPath === watchedCanonicalPath
      ) {
        session.watcherNotified = true;
      }
    };
    try {
      const watcher = watchPath(watchedCanonicalPath, { persistent: false }, notify);
      watcher.on?.('error', () => {
        if (
          sessions.get(senderId) === session &&
          session.canonical?.canonicalPath === watchedCanonicalPath
        ) {
          session.watcherError = true;
        }
      });
      session.watcher = watcher;
    } catch {
      session.watcherError = true;
    }
  }

  function recoveryRoot() {
    return dependencies.recoveryRoot;
  }
  function recoveryKey(documentId) {
    return createHash('sha256').update(documentId).digest('hex');
  }
  function recoveryPaths(documentId) {
    const root = recoveryRoot();
    const key = recoveryKey(documentId);
    return [paths.join(root, `${key}.recovery`), paths.join(root, `${key}.recovery.json`)];
  }
  async function recoverySelection(documentId) {
    await io.mkdir(recoveryRoot(), { recursive: true });
    const [recoveryPath] = recoveryPaths(documentId);
    let expectedFingerprint = null;
    try {
      expectedFingerprint = (await store.fingerprintFile(recoveryPath, MAX_DOCUMENT_BYTES)).sha256;
    } catch (error) {
      if (error.code !== 'missing') throw error;
    }
    return { purpose: 'recovery', path: recoveryPath, expectedFingerprint };
  }
  async function writeRecoveryMetadata(recovery) {
    const [, metadataPath] = recoveryPaths(recovery.documentId);
    const metadata = {
      schemaVersion: 2,
      ...recovery,
    };
    await writeBoundedJson(metadataPath, metadata);
  }
  async function readRecoveryMetadataById(recoveryId) {
    const metadataPath = paths.join(recoveryRoot(), `${recoveryId}.recovery.json`);
    try {
      const bytes = await io.readFile(metadataPath);
      if (bytes.byteLength > MAX_CATALOG_BYTES) {
        throw new NativeDocumentError('corrupt', 'Recovery metadata exceeds its byte limit.');
      }
      const value = JSON.parse(bytes.toString('utf8'));
      if (
        value?.schemaVersion !== 2 ||
        typeof value.documentId !== 'string' ||
        !value.documentId.trim() ||
        value.documentId.length > 200 ||
        recoveryKey(value.documentId) !== recoveryId ||
        typeof value.projectId !== 'string' ||
        !value.projectId.trim() ||
        value.projectId.length > 200 ||
        (value.openedContentFingerprint !== null &&
          !/^[0-9a-f]{64}$/u.test(value.openedContentFingerprint)) ||
        !Number.isSafeInteger(value.documentRevision) ||
        value.documentRevision < 0 ||
        !Number.isSafeInteger(value.projectSchemaVersion) ||
        value.projectSchemaVersion < 0 ||
        !Number.isSafeInteger(value.bundleFormatVersion) ||
        value.bundleFormatVersion < 0 ||
        typeof value.applicationVersion !== 'string' ||
        !value.applicationVersion.trim() ||
        value.applicationVersion.length > 200 ||
        typeof value.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(value.createdAt)) ||
        !/^[0-9a-f]{64}$/u.test(value.sha256) ||
        !Number.isSafeInteger(value.byteLength) ||
        value.byteLength < 0 ||
        value.byteLength > MAX_DOCUMENT_BYTES
      ) {
        throw new NativeDocumentError('corrupt', 'Recovery metadata is malformed.');
      }
      return value;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function inspectRecovery(recoveryId) {
    let metadata;
    try {
      metadata = await readRecoveryMetadataById(recoveryId);
    } catch (error) {
      return { status: error.code === 'EACCES' ? 'inaccessible' : 'corrupt', recoveryId };
    }
    if (!metadata) return { status: 'missing', recoveryId };
    if (
      metadata.bundleFormatVersion !== 2 ||
      metadata.projectSchemaVersion !== CURRENT_PROJECT_SCHEMA_VERSION ||
      typeof metadata.applicationVersion !== 'string' ||
      (dependencies.applicationVersion &&
        metadata.applicationVersion !== dependencies.applicationVersion)
    ) {
      return { status: 'incompatible', recoveryId };
    }
    try {
      const fingerprint = await store.fingerprintFile(
        recoveryPaths(metadata.documentId)[0],
        MAX_DOCUMENT_BYTES,
      );
      if (
        fingerprint.sha256 !== metadata.sha256 ||
        fingerprint.byteLength !== metadata.byteLength
      ) {
        return { status: 'corrupt', recoveryId };
      }
    } catch (error) {
      return {
        status:
          error.code === 'missing'
            ? 'missing'
            : error.code === 'access-denied'
              ? 'inaccessible'
              : 'corrupt',
        recoveryId,
      };
    }
    if (metadata.openedContentFingerprint) {
      const recent = (await readCatalog()).find(
        (entry) => entry.documentId === metadata.documentId,
      );
      if (recent) {
        try {
          const canonical = await store.fingerprintFile(recent.path, MAX_DOCUMENT_BYTES);
          if (canonical.sha256 !== metadata.openedContentFingerprint) {
            return { status: 'stale', recoveryId };
          }
        } catch {
          // A valid recovery remains available when the canonical cannot be safely observed.
        }
      }
    }
    return { status: 'available', recoveryId, metadata };
  }

  async function readRecoveryCatalog() {
    try {
      await io.mkdir(recoveryRoot(), { recursive: true });
      const names = await io.readdir(recoveryRoot());
      const results = [];
      for (const name of names.filter((value) => /^[0-9a-f]{64}\.recovery\.json$/u.test(value))) {
        const recoveryId = name.slice(0, 64);
        const inspected = await inspectRecovery(recoveryId);
        results.push(
          inspected.status === 'available'
            ? {
                status: 'available',
                recoveryId,
                documentId: inspected.metadata.documentId,
                projectId: inspected.metadata.projectId,
                documentRevision: inspected.metadata.documentRevision,
                createdAt: inspected.metadata.createdAt,
              }
            : { status: inspected.status, recoveryId },
        );
      }
      return results.slice(0, RECENT_DOCUMENT_LIMIT);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function catalogPath() {
    return paths.join(dependencies.catalogRoot, 'recent-documents.json');
  }
  async function readCatalog() {
    try {
      const bytes = await io.readFile(catalogPath());
      if (bytes.byteLength > MAX_CATALOG_BYTES) return [];
      const value = JSON.parse(bytes.toString('utf8'));
      return Array.isArray(value?.entries) ? value.entries.slice(0, RECENT_DOCUMENT_LIMIT) : [];
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  async function writeCatalog(entries) {
    await io.mkdir(dependencies.catalogRoot, { recursive: true });
    await writeBoundedJson(catalogPath(), {
      schemaVersion: 1,
      entries: entries.slice(0, RECENT_DOCUMENT_LIMIT),
    });
  }
  async function upsertRecent(session, canonical) {
    if (!session.documentIdentity) {
      throw new NativeDocumentError('unbound', 'Project document identity is not bound.');
    }
    const entries = await readCatalog();
    const recentId = createHash('sha256').update(canonical.canonicalPath).digest('hex');
    const next = [
      {
        recentId,
        path: canonical.canonicalPath,
        displayFilename: canonical.displayFilename,
        documentId: session.documentIdentity.documentId,
        projectId: session.documentIdentity.projectId,
        lastKnownFingerprint: canonical.fingerprint,
        lastOpenedAt: new Date(now()).toISOString(),
      },
      ...entries.filter((entry) => entry.recentId !== recentId),
    ];
    await writeCatalog(next);
  }
  async function writeBoundedJson(target, value) {
    const serialized = `${JSON.stringify(value)}\n`;
    if (Buffer.byteLength(serialized) > MAX_CATALOG_BYTES)
      throw new NativeDocumentError('too-large', 'App-owned metadata exceeds its byte limit.');
    const staging = `${target}.${uuid()}.tmp`;
    await io.writeFile(staging, serialized, { flag: 'wx' });
    try {
      await io.rename(staging, target);
    } catch (error) {
      await io.unlink(staging).catch(() => undefined);
      throw error;
    }
  }

  return Object.freeze({
    bindSession,
    rotateSession,
    endSession,
    bindDocumentIdentity,
    chooseOpen,
    openRecent,
    adoptDocumentCandidate,
    discardDocumentCandidate,
    chooseSaveAs,
    chooseAttachment,
    chooseAttachmentExport,
    chooseOperationalImport,
    chooseOperationalExport,
    beginRead,
    readChunk,
    finishRead,
    beginWrite,
    writeChunk,
    commitWrite,
    cancelTransfer,
    queryBoundDocument,
    queryRecovery,
    queryRecoveryCatalog,
    discardRecovery,
    queryRecentDocuments,
    updateRecentDocuments,
    teardown,
  });
}

function sameCanonicalPath(left, right, paths) {
  const normalizedLeft = paths.normalize(paths.resolve(left)).replace(/[\\/]+$/u, '');
  const normalizedRight = paths.normalize(paths.resolve(right)).replace(/[\\/]+$/u, '');
  return paths.sep === '\\'
    ? normalizedLeft.toLocaleLowerCase('en-US') === normalizedRight.toLocaleLowerCase('en-US')
    : normalizedLeft === normalizedRight;
}

function sameFileIdentity(left, right) {
  return Boolean(left && right && left.device === right.device && left.inode === right.inode);
}

function registerNativeDocumentIpc(dependencies) {
  const policy = createNativeDocumentPolicy(dependencies);
  for (const [name, channel] of Object.entries(DOCUMENT_CHANNELS)) {
    dependencies.ipcMain.handle(channel, (event, request) => policy[name](event, request));
  }
  return policy;
}

function assertExactObject(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NativeDocumentError('validation', `${label} must be an object.`);
  const allowed = new Set(keys);
  for (const key of Object.keys(value))
    if (!allowed.has(key))
      throw new NativeDocumentError('validation', `${label} contains unsupported fields.`);
}
function identifier(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200)
    throw new NativeDocumentError('validation', `${label} is invalid.`);
  return value;
}
function shaIdentifier(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value))
    throw new NativeDocumentError('validation', `${label} is invalid.`);
  return value;
}
function validateRecoveryWriteMetadata(value, session) {
  assertExactObject(
    value,
    [
      'documentId',
      'projectId',
      'openedContentFingerprint',
      'documentRevision',
      'projectSchemaVersion',
      'bundleFormatVersion',
      'applicationVersion',
      'createdAt',
    ],
    'Recovery metadata',
  );
  const documentId = identifier(value.documentId, 'Recovery document ID');
  const projectId = identifier(value.projectId, 'Recovery project ID');
  if (
    !session.documentIdentity ||
    session.documentIdentity.documentId !== documentId ||
    session.documentIdentity.projectId !== projectId
  ) {
    throw new NativeDocumentError(
      'stale-session',
      'Recovery metadata does not match the bound project document.',
    );
  }
  if (value.openedContentFingerprint !== null)
    shaIdentifier(value.openedContentFingerprint, 'Recovery source fingerprint');
  for (const [field, candidate] of [
    ['document revision', value.documentRevision],
    ['project schema version', value.projectSchemaVersion],
    ['bundle format version', value.bundleFormatVersion],
  ]) {
    if (!Number.isSafeInteger(candidate) || candidate < 0)
      throw new NativeDocumentError('validation', `Recovery ${field} is invalid.`);
  }
  const createdAt = identifier(value.createdAt, 'Recovery creation timestamp');
  if (!Number.isFinite(Date.parse(createdAt)))
    throw new NativeDocumentError('validation', 'Recovery creation timestamp is invalid.');
  return Object.freeze({
    documentId,
    projectId,
    openedContentFingerprint: value.openedContentFingerprint,
    documentRevision: value.documentRevision,
    projectSchemaVersion: value.projectSchemaVersion,
    bundleFormatVersion: value.bundleFormatVersion,
    applicationVersion: identifier(value.applicationVersion, 'Recovery application version'),
    createdAt,
  });
}
function safeFilename(value, extension) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== path.basename(value) ||
    hasControlCharacter(value)
  )
    throw new NativeDocumentError('validation', 'Suggested filename is invalid.');
  const normalized =
    extension && path.extname(value).toLowerCase() !== extension.toLowerCase()
      ? `${value}${extension}`
      : value;
  if (normalized.length > 240 || /[. ]$/u.test(normalized))
    throw new NativeDocumentError('validation', 'Suggested filename is invalid.');
  return normalized;
}
function hasControlCharacter(value) {
  return [...value].some((character) => character.charCodeAt(0) < 0x20);
}
function mediaTypeForFilename(value) {
  const extension = path.extname(value).toLowerCase();
  return (
    Object.freeze({
      '.pdf': 'application/pdf',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.txt': 'text/plain',
      '.csv': 'text/csv',
      '.json': 'application/json',
    })[extension] ?? 'application/octet-stream'
  );
}

module.exports = {
  DOCUMENT_CHANNELS,
  MAX_ATTACHMENT_BYTES,
  MAX_OPERATIONAL_GEOJSON_BYTES,
  RECENT_DOCUMENT_LIMIT,
  TRANSFER_INACTIVITY_MS,
  TRANSFER_TOTAL_MS,
  createNativeDocumentPolicy,
  registerNativeDocumentIpc,
};
