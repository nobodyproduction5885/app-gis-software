import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import path from 'node:path';

const READ_BUFFER_BYTES = 64 * 1024;

export function fingerprintProtectedDirectory(root, options = {}) {
  const excluded = new Set((options.excludeRelativePaths ?? []).map(normalizeRelativePath));
  const first = scanDirectory(root, excluded);
  const second = scanDirectory(root, excluded);
  if (JSON.stringify(first) !== JSON.stringify(second)) {
    throw new Error('Protected directory changed while its read-only fingerprint was calculated.');
  }
  return second.summary;
}

export function verifyProtectedDirectoryBackup({
  profileFingerprint,
  backupDirectory,
  expectedControlManifestSha256,
}) {
  const controlManifestSha256 = hashStableRegularFile(
    path.join(backupDirectory, 'PROFILE-CONTENT.sha256'),
    'PROFILE-CONTENT.sha256',
  );
  if (controlManifestSha256 !== expectedControlManifestSha256.toLowerCase()) {
    throw new Error('Protected profile backup control manifest failed its integrity check.');
  }
  const backupFingerprint = fingerprintProtectedDirectory(backupDirectory, {
    excludeRelativePaths: ['PROFILE-CONTENT.sha256', 'BACKUP-SUMMARY.json'],
  });
  if (JSON.stringify(profileFingerprint) !== JSON.stringify(backupFingerprint)) {
    throw new Error('Protected profile fingerprint does not match the retained verified backup.');
  }
  return {
    verified: true,
    files: backupFingerprint.files,
    directories: backupFingerprint.directories,
    bytes: backupFingerprint.bytes,
    manifestSha256: backupFingerprint.manifestSha256,
    controlManifestSha256,
  };
}

function scanDirectory(root, excluded) {
  let rootStat;
  try {
    rootStat = lstatSync(root, { bigint: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return absentScan();
    throw new Error('Protected directory could not be read consistently.');
  }
  rejectUnsupported(rootStat, '.');
  if (!rootStat.isDirectory()) throw new Error('Protected directory root is not a directory.');

  const entries = [];
  walk(root, root, excluded, entries);
  entries.sort(compareEntries);
  const normalizedManifest = entries.map(normalizeEntry).join('');
  const files = entries.filter((entry) => entry.type === 'file');
  return {
    normalizedManifest,
    summary: {
      present: true,
      files: files.length,
      directories: entries.length - files.length,
      bytes: files.reduce((total, entry) => total + entry.bytes, 0),
      manifestSha256: createHash('sha256').update(normalizedManifest, 'utf8').digest('hex'),
    },
  };
}

function walk(root, directory, excluded, entries) {
  let children;
  try {
    children = readdirSync(directory, { withFileTypes: true });
  } catch {
    throw new Error('Protected directory entry list could not be read consistently.');
  }
  children.sort((left, right) => compareText(left.name, right.name));
  for (const child of children) {
    const absolute = path.join(directory, child.name);
    const relative = normalizeRelativePath(path.relative(root, absolute));
    if (excluded.has(relative)) continue;
    let entryStat;
    try {
      entryStat = lstatSync(absolute, { bigint: true });
    } catch {
      throw new Error(`Protected entry became unreadable: ${JSON.stringify(relative)}.`);
    }
    rejectUnsupported(entryStat, relative);
    if (entryStat.isDirectory()) {
      entries.push({ type: 'directory', path: relative, bytes: 0, sha256: null });
      walk(root, absolute, excluded, entries);
      continue;
    }
    if (!entryStat.isFile()) {
      throw new Error(`Unsupported protected entry type: ${JSON.stringify(relative)}.`);
    }
    entries.push({
      type: 'file',
      path: relative,
      bytes: Number(entryStat.size),
      sha256: hashStableRegularFile(absolute, relative, entryStat),
    });
  }
}

function hashStableRegularFile(file, relative, initialStat = null) {
  const before = initialStat ?? lstatSync(file, { bigint: true });
  rejectUnsupported(before, relative);
  if (!before.isFile()) throw new Error(`Protected entry is not a file: ${relative}.`);
  const digest = hashRegularFile(file);
  let after;
  try {
    after = lstatSync(file, { bigint: true });
  } catch {
    throw new Error(`Protected file disappeared while being read: ${JSON.stringify(relative)}.`);
  }
  rejectUnsupported(after, relative);
  if (
    !after.isFile() ||
    before.size !== after.size ||
    before.dev !== after.dev ||
    before.ino !== after.ino
  ) {
    throw new Error(`Protected file changed while being read: ${JSON.stringify(relative)}.`);
  }
  return digest;
}

function hashRegularFile(file) {
  const descriptor = openSync(file, 'r');
  const digest = createHash('sha256');
  const buffer = Buffer.allocUnsafe(READ_BUFFER_BYTES);
  try {
    for (;;) {
      const bytesRead = readSync(descriptor, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      digest.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(descriptor);
  }
  return digest.digest('hex');
}

function rejectUnsupported(stat, relative) {
  if (stat.isSymbolicLink()) {
    throw new Error(
      `Symbolic links or reparse points are not allowed: ${JSON.stringify(relative)}.`,
    );
  }
}

function normalizeEntry(entry) {
  return entry.type === 'directory'
    ? `directory\t${JSON.stringify(entry.path)}\n`
    : `file\t${JSON.stringify(entry.path)}\t${entry.bytes}\t${entry.sha256}\n`;
}

function normalizeRelativePath(value) {
  const normalized = value.replaceAll('\\', '/');
  if (!normalized || normalized === '.' || path.isAbsolute(value) || normalized.startsWith('../')) {
    throw new Error('Protected manifest contains an invalid relative path.');
  }
  return normalized;
}

function compareEntries(left, right) {
  return compareText(left.path, right.path) || compareText(left.type, right.type);
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function absentScan() {
  return {
    normalizedManifest: '',
    summary: {
      present: false,
      files: 0,
      directories: 0,
      bytes: 0,
      manifestSha256: createHash('sha256').update('', 'utf8').digest('hex'),
    },
  };
}
