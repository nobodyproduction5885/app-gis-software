import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertExpectedDefaultProfile,
  assertNoExistingExactExecutable,
  buildExactExecutableProcessCountScript,
  buildTerminateOwnedProcessTreeScript,
  buildOwnedWindowCloseScript,
  buildOwnedProcessTreeScript,
  createIsolatedProfile,
  finalizeWithPrimary,
  removeOwnedProfile,
} from '../../scripts/packaged-runner-safety.mjs';

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 5 })),
  );
});

describe('packaged runner safety', () => {
  it('requires an explicit expected path before default-profile acceptance', () => {
    expect(() =>
      assertExpectedDefaultProfile({ useDefault: true, expectedPath: undefined }),
    ).toThrow(/EXPECTED_DEFAULT_PROFILE/);
    expect(() =>
      assertExpectedDefaultProfile({
        useDefault: true,
        expectedPath: 'C:\\Synthetic\\Default Profile',
      }),
    ).not.toThrow();
    expect(() =>
      assertExpectedDefaultProfile({ useDefault: false, expectedPath: undefined }),
    ).not.toThrow();
  });

  it('owns and removes only a profile proven absent before creation', async () => {
    const root = await temporaryRoot();
    const profilePath = path.join(root, 'new-profile');
    const profile = await createIsolatedProfile({
      suppliedPath: profilePath,
      temporaryRoot: root,
      prefix: 'unused-',
    });
    expect(profile).toMatchObject({ path: profilePath, owned: true, preserve: false });
    writeFileSync(path.join(profilePath, 'synthetic'), 'owned');
    await removeOwnedProfile(profile);
    expect(existsSync(profilePath)).toBe(false);
  });

  it('rejects an already-existing supplied profile and never removes it', async () => {
    const root = await temporaryRoot();
    const profilePath = path.join(root, 'existing-profile');
    mkdirSync(profilePath);
    writeFileSync(path.join(profilePath, 'keep'), 'user-owned');
    await expect(
      createIsolatedProfile({
        suppliedPath: profilePath,
        temporaryRoot: root,
        prefix: 'unused-',
      }),
    ).rejects.toThrow(/already exists/);
    expect(existsSync(path.join(profilePath, 'keep'))).toBe(true);
  });

  it('does not remove default, preserved, or unowned profiles', async () => {
    const root = await temporaryRoot();
    const existing = path.join(root, 'keep');
    mkdirSync(existing);
    await removeOwnedProfile({ path: existing, owned: false, preserve: false });
    await removeOwnedProfile({ path: existing, owned: true, preserve: true });
    await removeOwnedProfile({ path: null, owned: false, preserve: true });
    expect(existsSync(existing)).toBe(true);
  });

  it('runs every cleanup and preserves the primary error with cleanup failures', async () => {
    const primary = new Error('primary phase failed');
    const calls: string[] = [];
    const error = await finalizeWithPrimary(
      primary,
      [
        {
          name: 'first cleanup',
          run: async () => {
            calls.push('first');
            throw new Error('first cleanup failed');
          },
        },
        {
          name: 'second cleanup',
          run: async () => {
            calls.push('second');
            throw new Error('second cleanup failed');
          },
        },
      ],
      'acceptance run',
    ).catch((caught) => caught);
    expect(calls).toEqual(['first', 'second']);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toBe(primary);
    expect(String(error)).toContain('acceptance run failed');
  });

  it('preserves the primary failure exactly when cleanup succeeds', async () => {
    const primary = new Error('phase failure');
    await expect(
      finalizeWithPrimary(primary, [{ name: 'cleanup', run: async () => undefined }], 'run'),
    ).rejects.toBe(primary);
  });

  it('builds a PID-rooted exact-executable process-tree query', () => {
    const script = buildOwnedProcessTreeScript(4321, "C:\\Candidate\\Land Terrain Workspace.exe");
    expect(script).toContain('Add([uint32]4321)');
    expect(script).toContain('ParentProcessId');
    expect(script).toContain("ExecutablePath -eq 'C:\\Candidate\\Land Terrain Workspace.exe'");
    expect(script).not.toContain('Select-Object -First 1');
  });

  it('rejects launch when the exact packaged executable already has an instance', () => {
    expect(() =>
      assertNoExistingExactExecutable('C:\\Candidate\\Land Terrain Workspace.exe', 1),
    ).toThrow(/already running/);
    expect(() =>
      assertNoExistingExactExecutable('C:\\Candidate\\Land Terrain Workspace.exe', 0),
    ).not.toThrow();
  });

  it('preflights by exact executable path instead of process name', () => {
    const script = buildExactExecutableProcessCountScript(
      'C:\\Candidate\\Land Terrain Workspace.exe',
    );
    expect(script).toContain("$_.ExecutablePath -eq 'C:\\Candidate\\Land Terrain Workspace.exe'");
    expect(script).not.toContain('Name -eq');
  });

  it('treats a Page.close no-window transition as a no-op before tree waiting', () => {
    const script = buildOwnedWindowCloseScript(
      4321,
      "C:\\Candidate\\Land Terrain Workspace.exe",
    );
    expect(script).toContain("$root.ExecutablePath -ne 'C:\\Candidate\\Land Terrain Workspace.exe'");
    expect(script).toContain('if ($owned.Count -eq 0) { exit 0 }');
    expect(script).toContain('if (-not $window) { exit 0 }');
    expect(script).toContain('if (-not $window.CloseMainWindow()) { exit 2 }');
  });

  it('terminates only the captured PID-rooted executable set and tolerates exited children', () => {
    const script = buildTerminateOwnedProcessTreeScript(
      4321,
      "C:\\Candidate\\Land Terrain Workspace.exe",
    );
    expect(script).toContain('Add([uint32]4321)');
    expect(script).toContain('Select-Object -ExpandProperty ProcessId');
    expect(script).toContain('for ($attempt = 0; $attempt -lt 50; $attempt += 1)');
    expect(script).toContain('Stop-Process -Id $ownedIds -Force -ErrorAction SilentlyContinue');
    expect(script).toContain('$ownedIds -contains $_.ProcessId');
    expect(script).toContain("$_.ExecutablePath -eq 'C:\\Candidate\\Land Terrain Workspace.exe'");
  });

  it('does not request a second window close after CDP Page.close', () => {
    for (const relativePath of [
      'scripts/electron-security-smoke.mjs',
      'scripts/installer-lifecycle.mjs',
      'scripts/package-field-workspace-smoke.mjs',
      'scripts/package-persistence-smoke.mjs',
      'scripts/package-usgs-smoke.mjs',
    ]) {
      const source = readFileSync(path.resolve(relativePath), 'utf8');
      expect(source).toContain("cdp.call('Page.close'");
      expect(source).toContain('requestWindowClose: false');
    }
  });
});

async function temporaryRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ltw-runner-safety-'));
  roots.push(root);
  return root;
}
