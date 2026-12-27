import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gitleaks = locateGitleaks();
if (!gitleaks) {
  throw new Error(
    'gitleaks is required. Install the official gitleaks binary, make it available on PATH, and rerun npm run security:secrets.',
  );
}

const version = execute(gitleaks, ['version']).stdout.trim();
const evidenceDirectory = path.join(root, '.release-evidence');
await mkdir(evidenceDirectory, { recursive: true });
const historyReport = path.join(evidenceDirectory, 'gitleaks-history.json');
const worktreeReport = path.join(evidenceDirectory, 'gitleaks-worktree.json');
const snapshot = await mkdtemp(path.join(os.tmpdir(), 'land-terrain-gitleaks-'));

try {
  const listed = execute('git', [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
  ]).stdout;
  const files = listed.split('\0').filter(Boolean);
  for (const relative of files) {
    const source = path.join(root, relative);
    if (!existsSync(source)) continue;
    const target = path.join(snapshot, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(source, target, { force: true });
  }

  runScan('tracked history', [
    'git',
    root,
    '--redact',
    '--no-banner',
    '--report-format',
    'json',
    '--report-path',
    historyReport,
  ]);
  runScan('current tracked/unignored worktree', [
    'dir',
    snapshot,
    '--redact',
    '--no-banner',
    '--report-format',
    'json',
    '--report-path',
    worktreeReport,
  ]);
  const history = JSON.parse(await readFile(historyReport, 'utf8').catch(() => '[]'));
  const worktree = JSON.parse(await readFile(worktreeReport, 'utf8').catch(() => '[]'));
  await writeFile(
    path.join(evidenceDirectory, 'gitleaks-summary.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        version,
        historyFindings: history.length,
        worktreeFindings: worktree.length,
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `gitleaks ${version}: tracked history and current worktree passed with redacted output.`,
  );
} finally {
  await rm(snapshot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function runScan(label, args) {
  const result = spawnSync(gitleaks, args, { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(
      `${label} secret scan failed (${result.status}).\n${result.stdout}\n${result.stderr}`,
    );
  }
}

function execute(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr}`);
  return result;
}

function locateGitleaks() {
  const executable = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';
  const pathResult = spawnSync(executable, ['version'], { encoding: 'utf8', windowsHide: true });
  if (pathResult.status === 0) return executable;
  if (process.platform !== 'win32') return null;
  const local = process.env.LOCALAPPDATA;
  if (!local) return null;
  const packages = path.join(local, 'Microsoft', 'WinGet', 'Packages');
  if (!existsSync(packages)) return null;
  const search = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Get-ChildItem -LiteralPath '${packages.replaceAll("'", "''")}' -Filter gitleaks.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName`,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  const candidate = search.stdout?.trim();
  return candidate && existsSync(candidate) ? candidate : null;
}
