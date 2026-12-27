const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const PROJECT_EXTENSION = '.ltwproj';
const MAX_DOCUMENT_BYTES = 512 * 1024 * 1024;
const IO_CHUNK_BYTES = 1024 * 1024;

class NativeDocumentError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = 'NativeDocumentError';
    this.code = code;
  }
}

function createNativeDocumentStore(dependencies = {}) {
  const io = dependencies.fs ?? fs;
  const paths = dependencies.path ?? path;
  const uuid = dependencies.randomUUID ?? randomUUID;
  const syncDirectory =
    dependencies.syncDirectory ??
    createWindowsDirectoryDurability({ fs: io, path: paths, platform: process.platform });

  async function canonicalizeExisting(candidate, extension = PROJECT_EXTENSION) {
    assertAbsolutePath(candidate, paths);
    assertExtension(candidate, extension, paths);
    const linkStatus = await io.lstat(candidate);
    if (linkStatus.isSymbolicLink()) {
      throw new NativeDocumentError('unsafe-path', 'Selected file cannot be a symbolic link.');
    }
    const canonicalPath = await io.realpath(candidate);
    if (!equivalentNativePath(canonicalPath, paths.resolve(candidate), paths)) {
      throw new NativeDocumentError(
        'unsafe-path',
        'Selected file has an ambiguous canonical or reparse path.',
      );
    }
    return canonicalPath;
  }

  async function canonicalizeDestination(candidate, extension = PROJECT_EXTENSION) {
    assertAbsolutePath(candidate, paths);
    assertExtension(candidate, extension, paths);
    const parent = await io.realpath(paths.dirname(candidate));
    const canonicalPath = paths.join(parent, paths.basename(candidate));
    try {
      const status = await io.lstat(canonicalPath);
      if (status.isSymbolicLink()) {
        throw new NativeDocumentError('unsafe-path', 'Destination cannot be a symbolic link.');
      }
      const existingCanonical = await io.realpath(canonicalPath);
      if (!equivalentNativePath(existingCanonical, canonicalPath, paths)) {
        throw new NativeDocumentError(
          'unsafe-path',
          'Destination has an ambiguous canonical or reparse path.',
        );
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    return canonicalPath;
  }

  async function fingerprintFile(canonicalPath, maximumBytes = MAX_DOCUMENT_BYTES) {
    let handle;
    try {
      handle = await io.open(canonicalPath, 'r');
      const status = await handle.stat();
      if (!status.isFile())
        throw new NativeDocumentError('invalid-file', 'Bound path is not a file.');
      if (!Number.isSafeInteger(status.size) || status.size > maximumBytes) {
        throw new NativeDocumentError('too-large', 'Bound file exceeds its byte limit.');
      }
      const digest = createHash('sha256');
      const buffer = Buffer.allocUnsafe(Math.min(IO_CHUNK_BYTES, Math.max(1, status.size)));
      let offset = 0;
      while (offset < status.size) {
        const length = Math.min(buffer.byteLength, status.size - offset);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        if (bytesRead <= 0) throw new NativeDocumentError('short-read', 'Bound file ended early.');
        digest.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
      }
      return Object.freeze({
        sha256: digest.digest('hex'),
        byteLength: status.size,
        identity: fileIdentity(status),
      });
    } catch (error) {
      throw classifyIoError(error, 'Could not fingerprint the bound file.');
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async function observe(canonicalPath, expectedFingerprint, observedIdentity) {
    try {
      const current = await fingerprintFile(canonicalPath);
      if (current.sha256 === expectedFingerprint) {
        return Object.freeze({
          status: sameIdentity(current.identity, observedIdentity) ? 'same-bytes' : 'file-replaced',
          contentChanged: false,
          ...current,
        });
      }
      return Object.freeze({
        status: sameIdentity(current.identity, observedIdentity)
          ? 'content-changed'
          : 'file-replaced',
        contentChanged: true,
        ...current,
      });
    } catch (error) {
      const classified = classifyIoError(error, 'Could not observe the bound file.');
      if (classified.code === 'missing')
        return Object.freeze({ status: 'deleted', contentChanged: true });
      if (classified.code === 'access-denied')
        return Object.freeze({ status: 'inaccessible', contentChanged: true });
      throw classified;
    }
  }

  async function beginTransactionalWrite(request) {
    validateWriteRequest(request);
    const canonicalPath = await canonicalizeDestination(request.canonicalPath, request.extension);
    await requireExpectedTarget(canonicalPath, request.expectedFingerprint);
    const stagingName = `.${paths.basename(canonicalPath)}.${request.transferId ?? uuid()}.ltw-staging`;
    const stagingPath = paths.join(paths.dirname(canonicalPath), stagingName);
    const rollbackName = `.${paths.basename(canonicalPath)}.${request.transferId ?? uuid()}.ltw-rollback`;
    const rollbackPath = paths.join(paths.dirname(canonicalPath), rollbackName);
    let handle;
    try {
      handle = await io.open(stagingPath, 'wx');
    } catch (error) {
      throw classifyIoError(error, 'Could not create the owned document staging file.');
    }
    const digest = createHash('sha256');
    let offset = 0;
    let closed = false;
    let settled = false;
    let rollbackCreated = false;
    let replacementInstalled = false;

    const cleanup = async (primaryError) => {
      let cleanupError;
      if (!closed) {
        try {
          await handle.close();
          closed = true;
        } catch (error) {
          cleanupError ??= error;
        }
      }
      try {
        await io.unlink(stagingPath);
      } catch (error) {
        if (!isMissing(error)) cleanupError ??= error;
      }
      if (primaryError && cleanupError) primaryError.cleanupError = cleanupError;
      if (primaryError) throw primaryError;
      if (cleanupError) throw classifyIoError(cleanupError, 'Could not clean the staging file.');
    };

    const restoreOriginal = async (primaryError) => {
      let rollbackError;
      try {
        if (rollbackCreated) {
          if (replacementInstalled) {
            await io.unlink(canonicalPath).catch((error) => {
              if (!isMissing(error)) throw error;
            });
          }
          try {
            await io.rename(rollbackPath, canonicalPath);
          } catch (error) {
            rollbackError = error;
            try {
              await io.copyFile(rollbackPath, canonicalPath);
              await io.unlink(rollbackPath);
              rollbackError = undefined;
            } catch (fallbackError) {
              rollbackError = fallbackError;
            }
          }
          const restored = await fingerprintFile(canonicalPath, request.maximumBytes);
          if (restored.sha256 !== request.expectedFingerprint) {
            throw new NativeDocumentError(
              'rollback-mismatch',
              'Original document rollback verification failed.',
            );
          }
          rollbackCreated = false;
          replacementInstalled = false;
          await syncDirectory(paths.dirname(canonicalPath));
        } else if (replacementInstalled) {
          await io.unlink(canonicalPath).catch((error) => {
            if (!isMissing(error)) throw error;
          });
          replacementInstalled = false;
          await syncDirectory(paths.dirname(canonicalPath));
        }
      } catch (error) {
        rollbackError ??= error;
      }
      if (rollbackError) primaryError.rollbackError = rollbackError;
      return cleanup(primaryError);
    };

    return Object.freeze({
      canonicalPath,
      stagingPath,
      rollbackPath,
      async write(chunk, declaredOffset) {
        if (settled)
          throw new NativeDocumentError('settled', 'Document transfer is already settled.');
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (declaredOffset !== offset)
          throw new NativeDocumentError(
            'sequence',
            'Document chunk offset is not the exact next offset.',
          );
        if (bytes.byteLength === 0 || bytes.byteLength > request.maximumChunkBytes)
          throw new NativeDocumentError(
            'chunk-size',
            'Document chunk size is outside the allowed bound.',
          );
        if (offset + bytes.byteLength > request.totalBytes)
          throw new NativeDocumentError(
            'excess-bytes',
            'Document transfer exceeds its declared byte total.',
          );
        try {
          const result = await handle.write(bytes, 0, bytes.byteLength, offset);
          if (result.bytesWritten !== bytes.byteLength)
            throw new NativeDocumentError('short-write', 'Document staging write was short.');
          digest.update(bytes);
          offset += bytes.byteLength;
          return offset;
        } catch (error) {
          settled = true;
          return cleanup(classifyIoError(error, 'Could not write the document staging file.'));
        }
      },
      async commit(finishSha256) {
        if (settled)
          throw new NativeDocumentError('settled', 'Document transfer is already settled.');
        settled = true;
        try {
          if (offset !== request.totalBytes)
            throw new NativeDocumentError(
              'short-write',
              'Document transfer ended before its declared byte total.',
            );
          const actualSha256 = digest.digest('hex');
          if (finishSha256 !== request.expectedSha256 || actualSha256 !== request.expectedSha256)
            throw new NativeDocumentError(
              'checksum',
              'Document transfer checksum does not match the declared SHA-256.',
            );
          await handle.sync();
          await handle.close();
          closed = true;
          await requireExpectedTarget(canonicalPath, request.expectedFingerprint);
          if (request.expectedFingerprint !== null) {
            await io.rename(canonicalPath, rollbackPath);
            rollbackCreated = true;
          }
          await io.rename(stagingPath, canonicalPath);
          replacementInstalled = true;
          const durability = await syncDirectory(paths.dirname(canonicalPath));
          const verified = await fingerprintFile(canonicalPath, request.maximumBytes);
          if (
            verified.sha256 !== request.expectedSha256 ||
            verified.byteLength !== request.totalBytes
          )
            throw new NativeDocumentError(
              'post-write-mismatch',
              'Canonical document verification did not match intended bytes.',
            );
          if (rollbackCreated) {
            await io.unlink(rollbackPath);
            rollbackCreated = false;
          }
          return Object.freeze({
            ...verified,
            durabilityMechanism:
              durability?.mechanism ?? 'windows-directory-handle-filehandle-sync',
            durabilityAttempted: true,
            durabilityCompleted: true,
            rollbackDurabilityAttempted: false,
          });
        } catch (error) {
          return restoreOriginal(
            classifyIoError(error, 'Transactional document replacement failed.'),
          );
        }
      },
      async cancel() {
        if (settled) return;
        settled = true;
        await cleanup();
      },
    });
  }

  async function requireExpectedTarget(canonicalPath, expectedFingerprint) {
    if (expectedFingerprint === null) {
      try {
        await io.lstat(canonicalPath);
      } catch (error) {
        if (isMissing(error)) return;
        throw classifyIoError(error, 'Could not inspect the selected destination.');
      }
      throw new NativeDocumentError(
        'conflict',
        'Selected destination now exists; no write was performed.',
      );
    }
    let current;
    try {
      current = await fingerprintFile(canonicalPath);
    } catch (error) {
      throw classifyIoError(error, 'Could not verify the expected canonical document.');
    }
    if (current.sha256 !== expectedFingerprint) {
      throw new NativeDocumentError(
        'conflict',
        'Canonical document content changed; no write was performed.',
      );
    }
  }

  return Object.freeze({
    beginTransactionalWrite,
    canonicalizeDestination,
    canonicalizeExisting,
    fingerprintFile,
    observe,
  });
}

function createWindowsDirectoryDurability(dependencies = {}) {
  const io = dependencies.fs ?? fs;
  const paths = dependencies.path ?? path;
  const platform = dependencies.platform ?? process.platform;
  return async function syncWindowsDirectory(directoryPath) {
    if (platform !== 'win32') {
      throw new NativeDocumentError(
        'unsupported-platform',
        'Native document directory durability requires Windows.',
      );
    }
    assertAbsolutePath(directoryPath, paths);
    let handle;
    try {
      const linkStatus = await io.lstat(directoryPath);
      if (linkStatus.isSymbolicLink() || !linkStatus.isDirectory()) {
        throw new NativeDocumentError(
          'unsafe-path',
          'Transaction durability target must be an exact non-link directory.',
        );
      }
      const canonicalPath = await io.realpath(directoryPath);
      if (paths.normalize(canonicalPath) !== paths.normalize(paths.resolve(directoryPath))) {
        throw new NativeDocumentError(
          'unsafe-path',
          'Transaction durability target has an ambiguous canonical path.',
        );
      }
      handle = await io.open(canonicalPath, 'a+');
      const status = await handle.stat();
      if (!status.isDirectory()) {
        throw new NativeDocumentError(
          'unsafe-path',
          'Transaction durability handle does not identify a directory.',
        );
      }
      await handle.sync();
      return Object.freeze({
        mechanism: 'windows-directory-handle-filehandle-sync',
        attempted: true,
        completed: true,
      });
    } catch (error) {
      throw classifyIoError(error, 'Could not synchronize the transaction directory.');
    } finally {
      await handle?.close().catch(() => undefined);
    }
  };
}

function validateWriteRequest(request) {
  if (!request || typeof request !== 'object')
    throw new NativeDocumentError('validation', 'Document write request is invalid.');
  if (
    !Number.isSafeInteger(request.totalBytes) ||
    request.totalBytes < 0 ||
    request.totalBytes > request.maximumBytes ||
    request.maximumBytes > MAX_DOCUMENT_BYTES
  )
    throw new NativeDocumentError(
      'too-large',
      'Document write byte total is outside the allowed bound.',
    );
  if (
    !Number.isSafeInteger(request.maximumChunkBytes) ||
    request.maximumChunkBytes <= 0 ||
    request.maximumChunkBytes > IO_CHUNK_BYTES
  )
    throw new NativeDocumentError('chunk-size', 'Document write chunk bound is invalid.');
  assertSha256(request.expectedSha256, 'Expected document SHA-256');
  if (request.expectedFingerprint !== null)
    assertSha256(request.expectedFingerprint, 'Expected prior document SHA-256');
}

function assertSha256(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value))
    throw new NativeDocumentError('validation', `${label} is invalid.`);
}

function assertAbsolutePath(value, paths) {
  if (typeof value !== 'string' || !paths.isAbsolute(value) || value.includes('\0'))
    throw new NativeDocumentError('unsafe-path', 'Native path must be an exact absolute path.');
}

function assertExtension(value, extension, paths) {
  if (
    typeof extension !== 'string' ||
    paths.extname(value).toLowerCase() !== extension.toLowerCase()
  )
    throw new NativeDocumentError(
      'extension',
      `Selected file must use the ${extension} extension.`,
    );
}

function equivalentNativePath(left, right, paths) {
  const normalizedLeft = paths.normalize(left);
  const normalizedRight = paths.normalize(right);
  return paths.sep === '\\'
    ? normalizedLeft.toLocaleLowerCase('en-US') === normalizedRight.toLocaleLowerCase('en-US')
    : normalizedLeft === normalizedRight;
}

function fileIdentity(status) {
  return Object.freeze({
    device: Number(status.dev),
    inode: Number(status.ino),
    size: Number(status.size),
    modifiedMilliseconds: Number(status.mtimeMs),
  });
}

function sameIdentity(left, right) {
  return Boolean(right) && left.device === right.device && left.inode === right.inode;
}

function isMissing(error) {
  return error?.code === 'ENOENT';
}

function classifyIoError(error, fallback) {
  if (error instanceof NativeDocumentError) return error;
  const code =
    error?.code === 'ENOENT'
      ? 'missing'
      : error?.code === 'EACCES' || error?.code === 'EPERM'
        ? 'access-denied'
        : 'io';
  return new NativeDocumentError(code, fallback, error);
}

module.exports = {
  IO_CHUNK_BYTES,
  MAX_DOCUMENT_BYTES,
  NativeDocumentError,
  PROJECT_EXTENSION,
  createNativeDocumentStore,
  createWindowsDirectoryDurability,
};
