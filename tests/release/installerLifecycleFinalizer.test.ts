import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  finalizeInstallerLifecycle,
  runWithLifecycleFinalization,
} from '../../scripts/installer-lifecycle-finalizer.mjs';
import { assertAcceptanceIdentityAvailable } from '../../scripts/installer-protected-scope.mjs';
import { fingerprintProtectedDirectory } from '../../scripts/protected-directory-integrity.mjs';

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('failure-safe installer lifecycle finalization', () => {
  it('preserves a phase error and reports mutate-then-throw protected-profile drift', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const phaseError = new Error('Synthetic phase failed before its next snapshot.');
    const verifyBackup = vi.fn(async () => ({
      verified: true,
      manifestSha256: before.manifestSha256,
    }));

    const error = await rejected(
      runWithLifecycleFinalization({
        run: async () => {
          mkdirSync(path.join(profile, 'IndexedDB', 'nested'), { recursive: true });
          writeFileSync(path.join(profile, 'IndexedDB', 'nested', 'late.log'), 'changed');
          throw phaseError;
        },
        finalizer: finalizerFor(profile, before, {
          protectedProfile: {
            before,
            fingerprint: () => fingerprintProtectedDirectory(profile),
            verifyBackup,
          },
        }),
      }),
    );

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toBe(phaseError);
    expect(errorMessages(error)).toContainEqual(
      expect.stringMatching(/Protected profile changed during lifecycle finalization/),
    );
    expect(verifyBackup).toHaveBeenCalledOnce();
  });

  it('preserves the original phase error when finalization succeeds', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const phaseError = new Error('Original phase failure.');

    const error = await rejected(
      runWithLifecycleFinalization({
        run: async () => {
          throw phaseError;
        },
        finalizer: finalizerFor(profile, before),
      }),
    );

    expect(error).toBe(phaseError);
  });

  it('fails on protected-profile drift without a primary error', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);

    const error = await rejected(
      runWithLifecycleFinalization({
        run: async () => {
          writeFileSync(path.join(profile, 'Preferences'), 'changed-by-phase');
          return 'phase-result';
        },
        finalizer: finalizerFor(profile, before),
      }),
    );

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/Protected profile changed during lifecycle finalization/);
  });

  it('surfaces cleanup failure and protected-profile drift together', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);

    const error = await rejected(
      runWithLifecycleFinalization({
        run: async () => {
          writeFileSync(path.join(profile, 'Preferences'), 'changed-by-phase');
        },
        finalizer: finalizerFor(profile, before, {
          stopAcceptance: async () => {
            throw new Error('Underlying cleanup detail.');
          },
        }),
      }),
    );

    expect(error).toBeInstanceOf(AggregateError);
    expect(errorMessages(error)).toEqual(
      expect.arrayContaining([
        'acceptance-installation cleanup failed.',
        expect.stringMatching(/Protected profile changed during lifecycle finalization/),
      ]),
    );
  });

  it('removes a partially created acceptance profile after an owned run fails', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const acceptance = temporaryDirectory();
    writeFileSync(path.join(acceptance, 'partial-state'), 'synthetic');

    const phaseError = new Error('Packaged phase partially failed.');
    const error = await rejected(
      runWithLifecycleFinalization({
        run: async () => {
          throw phaseError;
        },
        finalizer: finalizerFor(profile, before, {
          acceptanceProfile: {
            isOwned: () => true,
            isPresent: () => true,
            remove: async () => rmSync(acceptance, { recursive: true, force: true }),
          },
        }),
      }),
    );

    expect(error).toBe(phaseError);
    expect(fingerprintProtectedDirectory(acceptance).present).toBe(false);
  });

  it('keeps a pre-existing acceptance profile as a hard blocker and never removes it', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const remove = vi.fn();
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
    await finalizeInstallerLifecycle({
      ...finalizerFor(profile, before),
      acceptanceProfile: {
        isOwned: () => false,
        isPresent: () => true,
        remove,
      },
    });
    expect(remove).not.toHaveBeenCalled();
  });

  it('never passes the protected profile to an acceptance deletion callback', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const acceptance = temporaryDirectory();
    writeFileSync(path.join(acceptance, 'partial-state'), 'synthetic');
    const remove = vi.fn((...arguments_: unknown[]) => {
      expect(arguments_).toHaveLength(0);
      rmSync(acceptance, { recursive: true, force: true });
    });

    await finalizeInstallerLifecycle({
      ...finalizerFor(profile, before),
      acceptanceProfile: {
        isOwned: () => true,
        isPresent: () => true,
        remove,
      },
    });

    expect(remove).toHaveBeenCalledOnce();
    expect(fingerprintProtectedDirectory(profile)).toEqual(before);
  });

  it('returns the successful result after confirming an unchanged profile', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const result = Object.freeze({ accepted: true });

    const outcome = await runWithLifecycleFinalization({
      run: async () => result,
      finalizer: finalizerFor(profile, before),
    });

    expect(outcome.result).toBe(result);
    expect(outcome.finalization.protectedProfile).toEqual({
      before,
      final: before,
      unchanged: true,
    });
  });

  it('reverifies the retained backup during finalization', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const verifyBackup = vi.fn(async () => ({ verified: true, manifestSha256: 'b'.repeat(64) }));

    const outcome = await finalizeInstallerLifecycle({
      ...finalizerFor(profile, before),
      protectedProfile: {
        before,
        fingerprint: () => fingerprintProtectedDirectory(profile),
        verifyBackup,
      },
    });

    expect(verifyBackup).toHaveBeenCalledOnce();
    expect(outcome.backup).toEqual({ verified: true, manifestSha256: 'b'.repeat(64) });
  });

  it('redacts underlying cleanup paths and contents from finalizer diagnostics', async () => {
    const profile = protectedProfileFixture();
    const before = fingerprintProtectedDirectory(profile);
    const privatePath = path.join(profile, 'IndexedDB', 'private-record');
    const privateContents = 'fixture-private-contents';

    const error = await rejected(
      finalizeInstallerLifecycle({
        ...finalizerFor(profile, before),
        stopAcceptance: async () => {
          throw new Error(`${privatePath}: ${privateContents}`);
        },
      }),
    );
    const diagnostics = [error.message, ...errorMessages(error)].join('\n');

    expect(diagnostics).not.toContain(profile);
    expect(diagnostics).not.toContain(privatePath);
    expect(diagnostics).not.toContain(privateContents);
    expect(diagnostics).toContain('acceptance-installation cleanup failed.');
  });
});

function finalizerFor(
  profile: string,
  before: ReturnType<typeof fingerprintProtectedDirectory>,
  overrides: Record<string, unknown> = {},
) {
  return {
    stopAcceptance: async () => undefined,
    acceptanceProfile: {
      isOwned: () => false,
      isPresent: () => false,
      remove: async () => undefined,
    },
    cleanupSteps: [],
    protectedProfile: {
      before,
      fingerprint: () => fingerprintProtectedDirectory(profile),
      verifyBackup: async () => ({ verified: true, manifestSha256: before.manifestSha256 }),
    },
    ...overrides,
  };
}

function protectedProfileFixture() {
  const profile = temporaryDirectory();
  mkdirSync(path.join(profile, 'IndexedDB'), { recursive: true });
  writeFileSync(path.join(profile, 'Preferences'), 'unchanged');
  writeFileSync(path.join(profile, 'IndexedDB', '000003.log'), 'unchanged-database');
  return profile;
}

function temporaryDirectory() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ltw-lifecycle-finalizer-'));
  temporaryRoots.push(root);
  return root;
}

async function rejected(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected promise to reject.');
}

function errorMessages(error: Error) {
  return error instanceof AggregateError
    ? error.errors.map((item) => (item instanceof Error ? item.message : String(item)))
    : [error.message];
}
