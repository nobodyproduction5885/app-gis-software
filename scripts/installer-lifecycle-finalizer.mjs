import { compareProtectedScope } from './installer-protected-scope.mjs';

export async function runWithLifecycleFinalization({ run, finalizer }) {
  let result;
  let primaryError = null;
  try {
    result = await run();
  } catch (error) {
    primaryError = error instanceof Error ? error : new Error('Installer lifecycle failed.');
  }

  const finalization = await finalizeInstallerLifecycle({
    ...finalizer,
    primaryError,
  });
  return { result, finalization };
}

export async function finalizeInstallerLifecycle({
  primaryError = null,
  stopAcceptance,
  acceptanceProfile,
  cleanupSteps = [],
  protectedProfile,
}) {
  const finalizationErrors = [];
  const cleanup = [];

  await captureFinalizationStep(
    'acceptance-installation',
    stopAcceptance,
    cleanup,
    finalizationErrors,
  );

  let acceptanceProfileOwned = false;
  let acceptanceProfilePresent = false;
  let acceptanceProfileRemoved = false;
  try {
    acceptanceProfileOwned = Boolean(await acceptanceProfile.isOwned());
    acceptanceProfilePresent = Boolean(await acceptanceProfile.isPresent());
    if (acceptanceProfileOwned && acceptanceProfilePresent) {
      await acceptanceProfile.remove();
      acceptanceProfileRemoved = true;
    }
    cleanup.push({ name: 'acceptance-profile', status: 'passed' });
  } catch {
    cleanup.push({ name: 'acceptance-profile', status: 'failed' });
    finalizationErrors.push(new Error('Acceptance profile cleanup failed.'));
  }

  for (const step of cleanupSteps) {
    await captureFinalizationStep(step.name, step.run, cleanup, finalizationErrors);
  }

  let finalFingerprint = null;
  let protectedProfileUnchanged = false;
  try {
    finalFingerprint = await protectedProfile.fingerprint();
    const comparison = compareProtectedScope(
      { userData: finalFingerprint },
      { userData: protectedProfile.before },
    );
    if (!comparison.protectedScopeUnchanged) {
      throw new Error(
        `Protected profile changed during lifecycle finalization: ${comparison.unexpectedProtectedScopeChanges.join('; ')}`,
      );
    }
    protectedProfileUnchanged = true;
  } catch (error) {
    finalizationErrors.push(
      error instanceof Error && error.message.startsWith('Protected profile changed')
        ? error
        : new Error('Protected profile final integrity verification failed.'),
    );
  }

  let backup = null;
  try {
    backup = await protectedProfile.verifyBackup();
  } catch {
    finalizationErrors.push(new Error('Retained protected-profile backup verification failed.'));
  }

  throwFinalizationErrors(primaryError, finalizationErrors);
  return {
    cleanup,
    acceptanceProfile: {
      ownedByRun: acceptanceProfileOwned,
      presentBeforeCleanup: acceptanceProfilePresent,
      removedByFinalizer: acceptanceProfileRemoved,
    },
    protectedProfile: {
      before: protectedProfile.before,
      final: finalFingerprint,
      unchanged: protectedProfileUnchanged,
    },
    backup,
  };
}

async function captureFinalizationStep(name, operation, cleanup, errors) {
  try {
    await operation();
    cleanup.push({ name, status: 'passed' });
  } catch {
    cleanup.push({ name, status: 'failed' });
    errors.push(new Error(`${name} cleanup failed.`));
  }
}

function throwFinalizationErrors(primaryError, finalizationErrors) {
  if (primaryError && finalizationErrors.length === 0) throw primaryError;
  if (!primaryError && finalizationErrors.length === 1) throw finalizationErrors[0];
  if (primaryError || finalizationErrors.length > 1) {
    const errors = primaryError ? [primaryError, ...finalizationErrors] : finalizationErrors;
    throw new AggregateError(
      errors,
      primaryError
        ? 'Installer lifecycle failed and finalization detected additional failures.'
        : 'Installer lifecycle finalization detected multiple failures.',
    );
  }
}
