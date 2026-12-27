import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReleaseModeSupported, finalizeReleaseEvidence } from './release-evidence-core.mjs';
import {
  assertExactCleanReleaseSource,
  assertSafeReleaseInvocationEnvironment,
  buildReleaseChildEnvironment,
} from './release-validation-policy.mjs';

const mode = process.argv[2] ?? 'all';
assertReleaseModeSupported(mode, process.platform);
assertSafeReleaseInvocationEnvironment(process.env);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidenceDirectory = path.join(root, '.release-evidence');
const runId = randomUUID();
const runStartedAt = new Date().toISOString();
const sourceSha = await gitHead();
await assertReleaseSource('before release validation');
await rm(evidenceDirectory, { recursive: true, force: true });
if (mode === 'windows' || mode === 'all') {
  await rm(path.join(root, 'release-artifacts'), { recursive: true, force: true });
  await rm(path.join(root, 'release-artifacts-acceptance'), { recursive: true, force: true });
}
await mkdir(evidenceDirectory, { recursive: true });
const results = [];

const portable = [
  ['Frozen install', ['ci']],
  ['Format check', ['run', 'format:check']],
  ['Lint', ['run', 'lint']],
  ['Typecheck', ['run', 'typecheck']],
  ['Machine-readable unit and component tests', ['run', 'test:release-report']],
  ['Focused coverage', ['run', 'test:coverage']],
  ['Production build and bundle budgets', ['run', 'build']],
  ['Production dependency audit', ['audit', '--omit=dev']],
  ['Full dependency audit', ['audit']],
  ['Tracked-history and worktree secret scan', ['run', 'security:secrets']],
  ['Electron security policy tests', ['run', 'test:electron-security']],
  ['Deterministic offline USGS acquisition smoke', ['run', 'test:usgs-smoke']],
  ['Deterministic provenance report smoke', ['run', 'test:report-smoke']],
  ['Deterministic parcel editor smoke', ['run', 'test:parcel-editor-smoke']],
  ['Deterministic interpolation preview smoke', ['run', 'test:interpolation-preview-smoke']],
  ['Deterministic interpolation work-budget evidence', ['run', 'test:interpolation-work-budget']],
  ['Bounded project-document attachment smoke', ['run', 'test:project-document-smoke']],
  ['Focused operational mapping smoke', ['run', 'test:operational-smoke']],
  ['Near-budget operational mapping evidence', ['run', 'test:operational-performance']],
  ['Workflow syntax and action pins', ['run', 'workflow:validate']],
  ['Production SBOM', ['run', 'security:sbom']],
];
const windows = [
  [
    'Large-grid render smoke',
    ['run', 'test:render-smoke', '--', '--disableConsoleIntercept', '--reporter=verbose'],
  ],
  [
    'Interactive viewer smoke',
    ['run', 'test:viewer-smoke', '--', '--disableConsoleIntercept', '--reporter=verbose'],
  ],
  ['Unpacked Windows package', ['run', 'package:win:dir']],
  ['Packaged Electron security smoke', ['run', 'test:electron-security:packaged']],
  ['Packaged mocked-USGS UI and offline round trip', ['run', 'test:package-usgs-smoke']],
  ['NSIS Windows installer', ['run', 'package:win']],
  ['Packaged persistence smoke', ['run', 'test:package-persistence-smoke']],
  ['Integrated packaged field-workspace smoke', ['run', 'test:package-field-workspace-smoke']],
  [
    'Twenty-stage packaged operational mapping acceptance',
    ['run', 'test:package-operational-mapping'],
  ],
  ['Complete packaged native-document acceptance', ['run', 'test:package-native-document']],
  ['Seven-cycle packaged native PDF dialog smoke', ['run', 'test:package-native-pdf-dialog']],
  ['Installer upgrade/uninstall lifecycle', ['run', 'test:installer-lifecycle']],
  ['Draft release evidence', ['run', 'release:evidence']],
  ['Generated release-input scan', ['run', 'security:release-inputs']],
];

try {
  if (mode === 'portable' || mode === 'all') for (const entry of portable) await execute(...entry);
  if (mode === 'windows' || mode === 'all') {
    if (mode === 'windows') {
      await execute('Machine-readable unit and component tests', ['run', 'test:release-report']);
    }
    for (const entry of windows) {
      if (entry[0] === 'Draft release evidence') await writeCommandResults();
      await execute(...entry);
    }
  }
} finally {
  await writeCommandResults();
}
await assertReleaseSource('after recorded release gates');
await execute('Release evidence', ['run', 'release:evidence']);
await finalizeReleaseEvidence({
  writeResults: writeCommandResults,
  generateEvidence: () =>
    execute('Exact result-bound release evidence', ['run', 'release:evidence'], { record: false }),
  scanEvidence: () =>
    execute('Final exact-evidence release-input scan', ['run', 'security:release-inputs'], {
      record: false,
    }),
});
await assertReleaseSource('after final release evidence scan');
console.log(`Release validation (${mode}) passed ${results.length} explicit gates.`);

async function execute(label, args, { record = true } = {}) {
  const started = Date.now();
  console.log(`\n[release:validate] ${label}`);
  const exitCode = await new Promise((resolve, reject) => {
    const command = process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'npm';
    const commandArgs =
      process.platform === 'win32' ? ['/d', '/s', '/c', `npm.cmd ${args.join(' ')}`] : args;
    const child = spawn(command, commandArgs, {
      cwd: root,
      env: buildReleaseChildEnvironment(process.env, {
        LAND_TERRAIN_RELEASE_MODE: mode,
        LAND_TERRAIN_RELEASE_RUN_ID: runId,
        LAND_TERRAIN_RELEASE_STARTED_AT: runStartedAt,
      }),
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
  if (record) {
    results.push({
      label,
      command: `npm ${args.join(' ')}`,
      exitCode,
      elapsedMs: Date.now() - started,
    });
  }
  if (exitCode !== 0) throw new Error(`${label} failed with exit code ${exitCode}.`);
}

async function writeCommandResults() {
  await writeFile(
    path.join(evidenceDirectory, 'command-results.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        sourceSha,
        runId,
        runStartedAt,
        mode,
        completedAt: new Date().toISOString(),
        results,
      },
      null,
      2,
    )}\n`,
  );
}

async function assertReleaseSource(stage) {
  assertExactCleanReleaseSource({
    expectedSha: sourceSha,
    actualSha: await gitHead(),
    status: await gitStatus(),
    stage,
  });
}

async function gitHead() {
  return new Promise((resolve, reject) => {
    let output = '';
    const child = spawn('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true });
    child.stdout.on('data', (chunk) => (output += chunk));
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve(output.trim()) : reject(new Error('Could not record release SHA.')),
    );
  });
}

async function gitStatus() {
  return new Promise((resolve, reject) => {
    let output = '';
    const child = spawn('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: root,
      windowsHide: true,
    });
    child.stdout.on('data', (chunk) => (output += chunk));
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0
        ? resolve(output)
        : reject(new Error('Could not verify that the release source is clean.')),
    );
  });
}
