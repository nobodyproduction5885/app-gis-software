import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeVitestJson } from './release-evidence-core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidenceDirectory = path.join(root, '.release-evidence');
const runId = process.env.LAND_TERRAIN_RELEASE_RUN_ID ?? randomUUID();
const runStartedAt = process.env.LAND_TERRAIN_RELEASE_STARTED_AT ?? new Date().toISOString();
const sourceSha = await gitHead();
const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'land-terrain-vitest-'));
const rawFile = path.join(temporaryDirectory, 'vitest.json');
const reportFile = path.join(evidenceDirectory, 'vitest-results.json');
const metadataFile = path.join(evidenceDirectory, 'vitest-results-metadata.json');

try {
  await mkdir(evidenceDirectory, { recursive: true });
  const exitCode = await runVitest(rawFile);
  const raw = JSON.parse(await readFile(rawFile, 'utf8'));
  const report = normalizeVitestJson(raw, root);
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  const generatedAt = new Date().toISOString();
  const metadata = {
    schemaVersion: 1,
    runId,
    runStartedAt,
    sourceSha,
    generatedAt,
    sha256: createHash('sha256').update(serialized).digest('hex'),
  };
  await writeFile(reportFile, serialized);
  await writeFile(metadataFile, `${JSON.stringify(metadata, null, 2)}\n`);
  if (exitCode !== 0) throw new Error(`Vitest failed with exit code ${exitCode}.`);
  console.log(
    `Machine-readable Vitest report: ${report.testResults.length} files, ${report.numPassedTests}/${report.numTotalTests} passed, SHA-256 ${metadata.sha256}.`,
  );
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

async function runVitest(outputFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        path.join(root, 'node_modules', 'vitest', 'vitest.mjs'),
        'run',
        '--reporter=json',
        `--outputFile=${outputFile}`,
      ],
      { cwd: root, stdio: 'inherit', windowsHide: true },
    );
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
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
