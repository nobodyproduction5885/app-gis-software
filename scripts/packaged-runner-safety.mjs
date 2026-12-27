import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

export function assertExpectedDefaultProfile({ useDefault, expectedPath }) {
  if (useDefault && !expectedPath) {
    throw new Error(
      'Default-profile packaged acceptance requires LAND_TERRAIN_EXPECTED_DEFAULT_PROFILE before launch.',
    );
  }
}

export async function createIsolatedProfile({
  suppliedPath,
  useDefault = false,
  temporaryRoot,
  prefix,
  preserve = false,
}) {
  if (suppliedPath && useDefault) {
    throw new Error(
      'Choose either a supplied profile or the packaged application default profile.',
    );
  }
  if (useDefault) {
    return Object.freeze({ path: null, owned: false, preserve: true });
  }
  if (suppliedPath) {
    const resolved = path.resolve(suppliedPath);
    if (existsSync(resolved)) {
      throw new Error(
        'The supplied packaged acceptance profile already exists; refusing to launch or delete it.',
      );
    }
    await mkdir(resolved, { recursive: false });
    return Object.freeze({ path: resolved, owned: true, preserve });
  }
  const created = await mkdtemp(path.join(temporaryRoot, prefix));
  return Object.freeze({ path: created, owned: true, preserve });
}

export async function removeOwnedProfile(profile) {
  if (!profile?.owned || profile.preserve || !profile.path) return;
  await rm(profile.path, {
    recursive: true,
    force: true,
    maxRetries: 50,
    retryDelay: 100,
  });
}

export async function finalizeWithPrimary(primaryError, cleanupSteps, label) {
  const cleanupErrors = [];
  for (const step of cleanupSteps) {
    try {
      await step.run();
    } catch (error) {
      cleanupErrors.push(new Error(`${step.name} failed: ${safeMessage(error)}`, { cause: error }));
    }
  }
  if (primaryError && cleanupErrors.length) {
    throw new AggregateError(
      [primaryError, ...cleanupErrors],
      `${label} failed and finalization also reported ${cleanupErrors.length} failure(s).`,
    );
  }
  if (primaryError) throw primaryError;
  if (cleanupErrors.length === 1) throw cleanupErrors[0];
  if (cleanupErrors.length) {
    throw new AggregateError(cleanupErrors, `${label} finalization reported multiple failures.`);
  }
}

export async function guardSpawnedApplicationStartup({ child, executable, start, label }) {
  try {
    return await start();
  } catch (primaryError) {
    await finalizeWithPrimary(
      primaryError,
      [
        {
          name: 'owned application process-tree cleanup',
          run: () => terminateOwnedProcessTree(child.pid, executable),
        },
      ],
      `${label} startup`,
    );
    throw primaryError;
  }
}

export function assertNoExistingExactExecutable(
  executable,
  processCount = exactExecutableProcessCount(executable),
) {
  if (!Number.isSafeInteger(processCount) || processCount < 0) {
    throw new Error('Exact executable process count was invalid.');
  }
  if (processCount !== 0) {
    throw new Error(
      `A process for the packaged executable is already running; refusing an ambiguous launch: ${path.resolve(executable)}`,
    );
  }
}

export function exactExecutableProcessCount(executable) {
  const script = buildExactExecutableProcessCountScript(executable);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error('Could not inspect existing packaged application processes.');
  }
  const count = Number.parseInt(result.stdout.trim() || '0', 10);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('Exact executable process count was invalid.');
  }
  return count;
}

export function buildExactExecutableProcessCountScript(executable) {
  const escaped = escapePowerShellLiteral(path.resolve(executable));
  return `@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ExecutablePath -eq '${escaped}' }).Count`;
}

export async function closeTrackedApplication({
  child,
  executable,
  closeTransport = async () => undefined,
  requestWindowClose = true,
  timeoutMs = 30_000,
  label = 'Packaged application',
}) {
  const failures = [];
  if (requestWindowClose && child.exitCode === null) {
    try {
      requestOwnedMainWindowClose(child.pid, executable);
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    await closeTransport();
  } catch (error) {
    failures.push(error);
  }
  try {
    await waitForOwnedProcessTreeExit(child.pid, executable, timeoutMs);
  } catch (error) {
    failures.push(error);
    try {
      await terminateOwnedProcessTree(child.pid, executable);
    } catch (terminationError) {
      failures.push(terminationError);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) {
    throw new AggregateError(failures, `${label} did not close cleanly.`);
  }
}

export function requestOwnedMainWindowClose(rootPid, executable) {
  assertTrackedPid(rootPid);
  const escaped = escapePowerShellLiteral(path.resolve(executable));
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', buildOwnedWindowCloseScript(rootPid, escaped)],
    { encoding: 'utf8', windowsHide: true },
  );
  if (result.status !== 0) {
    if (result.status === 3) {
      throw new Error('Tracked packaged application PID no longer matches its executable.');
    }
    throw new Error('Could not close the tracked packaged application window.');
  }
}

export async function waitForOwnedProcessTreeExit(rootPid, executable, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ownedProcessTreeCount(rootPid, executable) === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('The tracked packaged application process tree did not exit cleanly.');
}

export async function terminateOwnedProcessTree(rootPid, executable) {
  assertTrackedPid(rootPid);
  if (ownedProcessTreeCount(rootPid, executable) === 0) return;
  const escaped = escapePowerShellLiteral(path.resolve(executable));
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', buildTerminateOwnedProcessTreeScript(rootPid, escaped)],
    {
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  if (result.status !== 0) {
    throw new Error('Could not terminate the tracked packaged application process tree.');
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (ownedProcessTreeCount(rootPid, executable) === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Could not terminate the tracked packaged application process tree.');
}

export function ownedProcessTreeCount(rootPid, executable) {
  assertTrackedPid(rootPid);
  const escaped = escapePowerShellLiteral(path.resolve(executable));
  const script = buildOwnedProcessTreeScript(rootPid, escaped);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error('Could not inspect the tracked packaged application process tree.');
  }
  const count = Number.parseInt(result.stdout.trim() || '0', 10);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('Tracked packaged application process count was invalid.');
  }
  return count;
}

export function buildOwnedProcessTreeScript(rootPid, escapedExecutable) {
  assertTrackedPid(rootPid);
  return `$all = @(Get-CimInstance Win32_Process -ErrorAction Stop); $ids = [System.Collections.Generic.HashSet[uint32]]::new(); [void]$ids.Add([uint32]${rootPid}); do { $added = $false; foreach ($item in $all) { if ($ids.Contains([uint32]$item.ParentProcessId) -and $ids.Add([uint32]$item.ProcessId)) { $added = $true } } } while ($added); @($all | Where-Object { $ids.Contains([uint32]$_.ProcessId) -and $_.ExecutablePath -eq '${escapedExecutable}' }).Count`;
}

export function buildTerminateOwnedProcessTreeScript(rootPid, escapedExecutable) {
  return `${buildProcessTreePrelude(rootPid)} $ownedIds = @($all | Where-Object { $ids.Contains([uint32]$_.ProcessId) -and $_.ExecutablePath -eq '${escapedExecutable}' } | Select-Object -ExpandProperty ProcessId); if ($ownedIds.Count -eq 0) { exit 0 }; for ($attempt = 0; $attempt -lt 50; $attempt += 1) { Stop-Process -Id $ownedIds -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 100; $remaining = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $ownedIds -contains $_.ProcessId -and $_.ExecutablePath -eq '${escapedExecutable}' }); if ($remaining.Count -eq 0) { exit 0 } }; exit 4`;
}

export function buildOwnedWindowCloseScript(rootPid, escapedExecutable) {
  return `${buildProcessTreePrelude(rootPid)} $root = $all | Where-Object { $_.ProcessId -eq ${rootPid} } | Select-Object -First 1; if ($root -and $root.ExecutablePath -ne '${escapedExecutable}') { exit 3 }; $owned = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $ids.Contains([uint32]$_.Id) -and $_.Path -eq '${escapedExecutable}' }); if ($owned.Count -eq 0) { exit 0 }; $window = $owned | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if (-not $window) { exit 0 }; if (-not $window.CloseMainWindow()) { exit 2 }; exit 0`;
}

function buildProcessTreePrelude(rootPid) {
  assertTrackedPid(rootPid);
  return `$all = @(Get-CimInstance Win32_Process -ErrorAction Stop); $ids = [System.Collections.Generic.HashSet[uint32]]::new(); [void]$ids.Add([uint32]${rootPid}); do { $added = $false; foreach ($item in $all) { if ($ids.Contains([uint32]$item.ParentProcessId) -and $ids.Add([uint32]$item.ProcessId)) { $added = $true } } } while ($added);`;
}

function assertTrackedPid(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0)
    throw new Error('Tracked application PID is invalid.');
}

function escapePowerShellLiteral(value) {
  return value.replaceAll("'", "''");
}

function safeMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
