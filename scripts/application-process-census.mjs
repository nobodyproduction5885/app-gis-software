import { spawnSync } from 'node:child_process';
import path from 'node:path';

const INCOMPLETE_PROCESS_CENSUS_EXIT_CODE = 7;
const INCOMPLETE_PROCESS_CENSUS_ERROR_CODE = 'ERR_INCOMPLETE_PROCESS_CENSUS';

export function exactExecutableProcessCount(
  executable,
  { label = 'Application process census', spawnProcess = spawnSync } = {},
) {
  const script = buildExactExecutableProcessCensusScript(executable);
  const result = spawnProcess(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    },
  );
  return parseExactExecutableProcessCount(result, label);
}

export function buildExactExecutableProcessCensusScript(executable) {
  const resolved = path.resolve(executable);
  const escapedPath = escapePowerShellLiteral(resolved);
  const escapedName = escapePowerShellLiteral(path.basename(resolved));
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $targetPath = '${escapedPath}'`,
    `  $targetName = '${escapedName}'`,
    '  $all = @(Get-CimInstance Win32_Process -ErrorAction Stop)',
    '  $candidates = @($all | Where-Object { $_.Name -eq $targetName })',
    '  $incomplete = @($candidates | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.ExecutablePath) })',
    '  if ($incomplete.Count -ne 0) {',
    "    [Console]::Error.WriteLine('Application process census was incomplete.')",
    `    exit ${INCOMPLETE_PROCESS_CENSUS_EXIT_CODE}`,
    '  }',
    '  @($candidates | Where-Object { [System.StringComparer]::OrdinalIgnoreCase.Equals([string]$_.ExecutablePath, $targetPath) }).Count',
    '} catch {',
    "  [Console]::Error.WriteLine('Application process census query failed.')",
    '  exit 1',
    '}',
  ].join('; ');
}

export function parseExactExecutableProcessCount(result, label = 'Application process census') {
  if (!result || typeof result !== 'object') {
    throw new Error(`${label} did not return a child-process result.`);
  }
  if (result.error) {
    throw new Error(`${label} could not start PowerShell.`, { cause: result.error });
  }
  if (result.status === INCOMPLETE_PROCESS_CENSUS_EXIT_CODE) {
    const error = new Error(
      `${label} was incomplete; at least one candidate process path was unreadable.`,
    );
    error.code = INCOMPLETE_PROCESS_CENSUS_ERROR_CODE;
    throw error;
  }
  if (result.status !== 0 || result.signal) {
    throw new Error(`${label} PowerShell query failed.`);
  }
  if (typeof result.stderr !== 'string' || result.stderr.trim() !== '') {
    throw new Error(`${label} reported diagnostics and cannot be trusted.`);
  }
  if (typeof result.stdout !== 'string') {
    throw new Error(`${label} returned no textual process count.`);
  }
  const text = result.stdout.trim();
  if (!/^(?:0|[1-9]\d*)$/u.test(text)) {
    throw new Error(`${label} returned an empty or malformed process count.`);
  }
  const count = Number(text);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`${label} returned an invalid process count.`);
  }
  return count;
}

export function isIncompleteExecutableProcessCensusError(error) {
  return error?.code === INCOMPLETE_PROCESS_CENSUS_ERROR_CODE;
}

function escapePowerShellLiteral(value) {
  return value.replaceAll("'", "''");
}
