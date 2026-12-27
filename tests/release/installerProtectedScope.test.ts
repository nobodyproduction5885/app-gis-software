import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertAcceptanceIdentityAvailable,
  assertDistinctProfileNames,
  compareProtectedScope,
  expectedProtectedSnapshot,
} from '../../scripts/installer-protected-scope.mjs';
import {
  fingerprintProtectedDirectory,
  verifyProtectedDirectoryBackup,
} from '../../scripts/protected-directory-integrity.mjs';

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('protected directory fingerprint', () => {
  it('is deterministic across file creation orders and nested paths', () => {
    const first = temporaryDirectory();
    const second = temporaryDirectory();
    createTree(first, ['nested/z.txt', 'a.txt']);
    createTree(second, ['a.txt', 'nested/z.txt']);
    mkdirSync(path.join(first, 'empty'), { recursive: true });
    mkdirSync(path.join(second, 'empty'), { recursive: true });

    expect(fingerprintProtectedDirectory(first)).toEqual(fingerprintProtectedDirectory(second));
  });

  it('changes when bytes change without relying on timestamps', () => {
    const root = temporaryDirectory();
    writeFileSync(path.join(root, 'record.bin'), 'before');
    const before = fingerprintProtectedDirectory(root);
    writeFileSync(path.join(root, 'record.bin'), 'after!');
    const after = fingerprintProtectedDirectory(root);

    expect(after.files).toBe(before.files);
    expect(after.bytes).toBe(before.bytes);
    expect(after.manifestSha256).not.toBe(before.manifestSha256);
  });

  it('detects nested additions and removals', () => {
    const root = temporaryDirectory();
    mkdirSync(path.join(root, 'IndexedDB'), { recursive: true });
    const empty = fingerprintProtectedDirectory(root);
    writeFileSync(path.join(root, 'IndexedDB', '000003.log'), 'synthetic');
    const added = fingerprintProtectedDirectory(root);
    unlinkSync(path.join(root, 'IndexedDB', '000003.log'));
    const removed = fingerprintProtectedDirectory(root);

    expect(added.files).toBe(empty.files + 1);
    expect(added.bytes).toBeGreaterThan(empty.bytes);
    expect(added.manifestSha256).not.toBe(empty.manifestSha256);
    expect(removed).toEqual(empty);
  });

  it('accounts for empty directories without leaking paths or contents', () => {
    const root = temporaryDirectory();
    const empty = fingerprintProtectedDirectory(root);
    mkdirSync(path.join(root, 'empty-nested', 'child'), { recursive: true });
    writeFileSync(path.join(root, 'private.txt'), 'private fixture contents');
    const populated = fingerprintProtectedDirectory(root);
    const serialized = JSON.stringify(populated);

    expect(empty).toMatchObject({ present: true, files: 0, directories: 0, bytes: 0 });
    expect(populated).toMatchObject({ present: true, files: 1, directories: 2 });
    expect(serialized).not.toContain(root);
    expect(serialized).not.toContain('private.txt');
    expect(serialized).not.toContain('private fixture contents');
    expect(Object.keys(populated).sort()).toEqual([
      'bytes',
      'directories',
      'files',
      'manifestSha256',
      'present',
    ]);
  });

  it('classifies a missing directory without creating it', () => {
    const root = path.join(temporaryDirectory(), 'does-not-exist');
    expect(fingerprintProtectedDirectory(root)).toMatchObject({
      present: false,
      files: 0,
      directories: 0,
      bytes: 0,
    });
  });

  it('rejects symbolic links or reparse points rather than following them', () => {
    const root = temporaryDirectory();
    const outside = temporaryDirectory();
    mkdirSync(path.join(outside, 'target'), { recursive: true });
    writeFileSync(path.join(outside, 'target', 'outside.txt'), 'outside');
    symlinkSync(
      path.join(outside, 'target'),
      path.join(root, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    expect(() => fingerprintProtectedDirectory(root)).toThrow(/links or reparse points/);
  });

  it('verifies a retained backup without including its control files', () => {
    const profile = temporaryDirectory();
    const backup = temporaryDirectory();
    createTree(profile, ['IndexedDB/data.bin']);
    createTree(backup, ['IndexedDB/data.bin']);
    const controlManifest = path.join(backup, 'PROFILE-CONTENT.sha256');
    writeFileSync(controlManifest, 'controlled manifest fixture\n');
    writeFileSync(path.join(backup, 'BACKUP-SUMMARY.json'), '{}\n');
    const expectedControlManifestSha256 = createHash('sha256')
      .update(readFileSync(controlManifest))
      .digest('hex');

    expect(
      verifyProtectedDirectoryBackup({
        profileFingerprint: fingerprintProtectedDirectory(profile),
        backupDirectory: backup,
        expectedControlManifestSha256,
      }),
    ).toMatchObject({
      verified: true,
      files: 1,
      bytes: Buffer.byteLength('IndexedDB/data.bin'),
      controlManifestSha256: expectedControlManifestSha256,
    });
    expect(() =>
      verifyProtectedDirectoryBackup({
        profileFingerprint: fingerprintProtectedDirectory(profile),
        backupDirectory: backup,
        expectedControlManifestSha256: '0'.repeat(64),
      }),
    ).toThrow(/control manifest/);
  });
});

describe('installer protected-scope evidence', () => {
  const realFingerprint = {
    present: true,
    files: 52,
    directories: 14,
    bytes: 7_500_483,
    manifestSha256: 'a'.repeat(64),
  };

  it('accepts identical real-profile fingerprints and acceptance transitions', () => {
    const before = {
      real: { installDirectory: true, userData: realFingerprint, processCount: 0 },
      acceptance: {},
    };
    const expected = expectedProtectedSnapshot(before, {
      installDirectory: false,
      userDataDirectory: true,
      backupCount: 1,
    });
    expect(
      compareProtectedScope(
        {
          real: before.real,
          acceptance: { installDirectory: false, userDataDirectory: true, backupCount: 1 },
        },
        expected,
      ),
    ).toEqual({ protectedScopeUnchanged: true, unexpectedProtectedScopeChanges: [] });
  });

  it('fails when existence stays true but the real manifest changes', () => {
    const result = compareProtectedScope(
      { real: { userData: { ...realFingerprint, manifestSha256: 'b'.repeat(64) } } },
      { real: { userData: realFingerprint } },
    );
    expect(result.protectedScopeUnchanged).toBe(false);
    expect(result.unexpectedProtectedScopeChanges).toEqual([
      `real.userData.manifestSha256: expected ${'a'.repeat(64)}, got ${'b'.repeat(64)}`,
    ]);
  });

  it('fails on added or removed nested files through count and digest drift', () => {
    const added = compareProtectedScope(
      {
        real: {
          userData: {
            ...realFingerprint,
            files: realFingerprint.files + 1,
            bytes: realFingerprint.bytes + 8,
            manifestSha256: 'c'.repeat(64),
          },
        },
      },
      { real: { userData: realFingerprint } },
    );
    const removed = compareProtectedScope(
      {
        real: {
          userData: {
            ...realFingerprint,
            files: realFingerprint.files - 1,
            bytes: realFingerprint.bytes - 8,
            manifestSha256: 'd'.repeat(64),
          },
        },
      },
      { real: { userData: realFingerprint } },
    );
    expect(added.protectedScopeUnchanged).toBe(false);
    expect(added.unexpectedProtectedScopeChanges).toEqual(
      expect.arrayContaining([
        'real.userData.files: expected 52, got 53',
        'real.userData.bytes: expected 7500483, got 7500491',
      ]),
    );
    expect(removed.protectedScopeUnchanged).toBe(false);
    expect(removed.unexpectedProtectedScopeChanges).toEqual(
      expect.arrayContaining([
        'real.userData.files: expected 52, got 51',
        'real.userData.bytes: expected 7500483, got 7500475',
      ]),
    );
  });

  it('reports an unexpected real or acceptance scope change', () => {
    const result = compareProtectedScope(
      {
        real: { installDirectory: false },
        acceptance: { userDataDirectory: false },
      },
      {
        real: { installDirectory: true },
        acceptance: { userDataDirectory: true },
      },
    );
    expect(result.protectedScopeUnchanged).toBe(false);
    expect(result.unexpectedProtectedScopeChanges).toEqual([
      'real.installDirectory: expected true, got false',
      'acceptance.userDataDirectory: expected true, got false',
    ]);
  });

  it('keeps packaged-profile identity distinct and blocks an existing acceptance profile', () => {
    expect(() =>
      assertDistinctProfileNames('app-gis-software', 'app-gis-software'),
    ).toThrow(/distinct default profile/);
    expect(() =>
      assertDistinctProfileNames('app-gis-software', 'land-terrain-workspace-acceptance'),
    ).not.toThrow();
    expect(() =>
      assertAcceptanceIdentityAvailable({
        installDirectory: false,
        userDataDirectory: true,
        startMenuShortcut: false,
        desktopShortcut: false,
        uninstallEntry: false,
        processCount: 0,
      }),
    ).toThrow(/userDataDirectory/);
  });
});

function temporaryDirectory() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ltw-protected-integrity-'));
  temporaryRoots.push(root);
  return root;
}

function createTree(root: string, files: string[]) {
  for (const relative of files) {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, relative === 'a.txt' ? 'alpha' : relative);
  }
}
