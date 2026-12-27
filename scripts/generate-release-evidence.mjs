import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readdir, readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  artifactDirectoriesForMode,
  deriveHostileDerivedProvenanceEvidence,
  requiredInstallerPaths,
  resolvePowerShell,
  validateVitestReleaseReport,
} from './release-evidence-core.mjs';
import { assertExactCleanReleaseSource } from './release-validation-policy.mjs';
import { validateInterpolationWorkBudgetEvidence } from './interpolation-work-budget-evidence.mjs';
import { validateNativePdfDialogEvidence } from './native-pdf-dialog-evidence.mjs';
import { validateNativeDocumentEvidence } from './native-document-evidence.mjs';
import {
  validateOperationalPackageEvidence,
  validateOperationalPerformanceEvidence,
} from './operational-mapping-evidence.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidenceDirectory = path.join(root, '.release-evidence');
await mkdir(evidenceDirectory, { recursive: true });
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const sourceSha = command('git', ['rev-parse', 'HEAD']);
const status = command('git', ['status', '--porcelain', '--untracked-files=all']);
assertExactCleanReleaseSource({
  expectedSha: sourceSha,
  actualSha: sourceSha,
  status,
  stage: 'release evidence generation',
});
const releaseMode = process.env.LAND_TERRAIN_RELEASE_MODE ?? 'portable';
const runId = process.env.LAND_TERRAIN_RELEASE_RUN_ID;
const runStartedAt = process.env.LAND_TERRAIN_RELEASE_STARTED_AT;
if (!runId || !runStartedAt) {
  throw new Error('Release evidence requires the current release-validation run identity.');
}
const artifacts = [];
const artifactDirectories = artifactDirectoriesForMode(releaseMode);

for (const directory of artifactDirectories) {
  const absolute = path.join(root, directory);
  if (!existsSync(absolute)) continue;
  for (const file of await readdir(absolute)) {
    if (!/\.(exe|yml|yaml|blockmap)$/i.test(file)) continue;
    const fullPath = path.join(absolute, file);
    const fileStat = await stat(fullPath);
    if (!fileStat.isFile()) continue;
    if (fileStat.mtimeMs + 2_000 < Date.parse(runStartedAt)) {
      throw new Error(`Release artifact predates the current validation run: ${file}`);
    }
    artifacts.push({
      path: path.relative(root, fullPath).replaceAll('\\', '/'),
      bytes: fileStat.size,
      sha256: await sha256File(fullPath),
    });
  }
}
artifacts.sort((a, b) => a.path.localeCompare(b.path));
if (releaseMode === 'windows' || releaseMode === 'all') {
  for (const required of requiredInstallerPaths(releaseMode, packageJson.version)) {
    if (!artifacts.some((artifact) => artifact.path === required)) {
      throw new Error(
        `Current-run candidate installer is missing from the artifact manifest: ${required}`,
      );
    }
  }
}

const optionalJson = async (name) => {
  const file = path.join(evidenceDirectory, name);
  return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null;
};
const requiredJson = async (name) => {
  const value = await optionalJson(name);
  if (value === null) throw new Error(`Required release evidence is missing: ${name}`);
  return value;
};
const commandResults = await requiredJson('command-results.json');
if (
  commandResults.runId !== runId ||
  commandResults.runStartedAt !== runStartedAt ||
  commandResults.sourceSha !== sourceSha ||
  commandResults.mode !== releaseMode
) {
  throw new Error('Command results are stale or belong to a different source SHA.');
}
const nativePdfDialog =
  releaseMode === 'windows' || releaseMode === 'all'
    ? validateNativePdfDialogEvidence(await requiredJson('package-native-pdf-dialog.json'), {
        sourceSha,
        version: packageJson.version,
        releaseMode,
        runId,
        runStartedAt,
      })
    : null;
const nativeDocument =
  releaseMode === 'windows' || releaseMode === 'all'
    ? validateNativeDocumentEvidence(await requiredJson('package-native-document.json'), {
        sourceSha,
        version: packageJson.version,
        releaseMode,
        runId,
        runStartedAt,
      })
    : null;
const vitestReport = await requiredJson('vitest-results.json');
const vitestMetadata = await requiredJson('vitest-results-metadata.json');
const vitestSummary = validateVitestReleaseReport(vitestReport, vitestMetadata, {
  runId,
  runStartedAt,
  sourceSha,
});
const hostileDerivedProvenance = deriveHostileDerivedProvenanceEvidence(vitestReport);
const interpolationWorkBudget = validateInterpolationWorkBudgetEvidence(
  await requiredJson('interpolation-work-budget.json'),
  { runId, runStartedAt, sourceSha },
);
const operationalPerformance = validateOperationalPerformanceEvidence(
  await requiredJson('operational-mapping-performance.json'),
  { runId, runStartedAt, sourceSha, releaseMode },
);
const operationalPackage =
  releaseMode === 'windows' || releaseMode === 'all'
    ? validateOperationalPackageEvidence(await requiredJson('package-operational-mapping.json'), {
        sourceSha,
        version: packageJson.version,
        releaseMode,
        runId,
        runStartedAt,
      })
    : null;
const coverageSummary = existsSync(path.join(root, 'coverage', 'coverage-summary.json'))
  ? JSON.parse(await readFile(path.join(root, 'coverage', 'coverage-summary.json'), 'utf8')).total
  : null;
const audit = JSON.parse(run('npm.cmd', ['audit', '--json']).stdout || '{}');
const productionAudit = JSON.parse(
  run('npm.cmd', ['audit', '--omit=dev', '--json']).stdout || '{}',
);
const outdatedResult = run('npm.cmd', ['outdated', '--json'], [0, 1]);
const outdated = Object.entries(JSON.parse(outdatedResult.stdout || '{}'))
  .map(([packageName, details]) => ({
    package: packageName,
    current: details.current,
    wanted: details.wanted,
    latest: details.latest,
  }))
  .sort((left, right) => left.package.localeCompare(right.package));
const powershell = resolvePowerShell(process.platform, (candidate) => {
  const result = spawnSync(
    candidate,
    ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  );
  return result.status === 0
    ? { available: true, version: result.stdout.trim() }
    : { available: false };
});
const evidence = {
  schemaVersion: 1,
  sourceSha,
  sourceStatus: status || 'clean',
  version: packageJson.version,
  generatedAt: new Date().toISOString(),
  platform: {
    os: `${os.type()} ${os.release()} ${os.arch()}`,
    git: command('git', ['--version']),
    node: process.version,
    npm: command('npm.cmd', ['--version']),
    powershell,
    gitleaks: (await optionalJson('gitleaks-summary.json'))?.version ?? 'not recorded',
  },
  commandResults,
  tests: {
    unitAndComponent: vitestSummary,
    coverage: coverageSummary,
  },
  hostileDerivedProvenance,
  interpolationWorkBudget,
  operationalPerformance,
  operationalPackage,
  audit: audit.metadata?.vulnerabilities ?? null,
  productionAudit: productionAudit.metadata?.vulnerabilities ?? null,
  outdated,
  gitleaks: await optionalJson('gitleaks-summary.json'),
  bundleSizes: await optionalJson('bundle-sizes.json'),
  fieldWorkspace: await optionalJson('package-field-workspace.json'),
  nativeDocument,
  nativePdfDialog,
  installerLifecycle: await optionalJson('installer-lifecycle.json'),
  artifacts,
  sbom: existsSync(path.join(evidenceDirectory, 'production-sbom.cdx.json'))
    ? {
        path: 'production-sbom.cdx.json',
        sha256: await sha256File(path.join(evidenceDirectory, 'production-sbom.cdx.json')),
      }
    : null,
  knownLimitations: [
    'Private unsigned Windows release candidate; no public stable release.',
    'macOS and Linux remain unverified.',
    'Not suitable for survey, engineering, legal-boundary, drainage-design, or environmental decisions.',
    'Operational reprojection is limited to deterministic WGS84 identity, Web Mercator, and WGS84 UTM conversions; broader CRS definitions, datum grids, and dynamic downloads are unavailable.',
    'No hydrology, contours, viewshed, cloud, or mobile support.',
    'Graphical parcel coordinates remain project-coordinate planning geometry, not surveyed or legal boundaries.',
    'Interpolation previews are deterministic estimates, not observations or measured elevations.',
  ],
};
await writeFile(
  path.join(evidenceDirectory, 'release-candidate-evidence.json'),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
await writeFile(
  path.join(evidenceDirectory, 'artifacts.sha256'),
  `${artifacts.map((item) => `${item.sha256}  ${item.path}`).join('\n')}\n`,
);
console.log(
  `Release evidence generated for ${sourceSha} (${packageJson.version}); ${artifacts.length} artifact record(s).`,
);

function command(executable, args) {
  return run(executable, args).stdout.trim();
}

function run(executable, args, accepted = [0]) {
  const actual = process.platform === 'win32' ? executable : executable.replace(/\.cmd$/, '');
  const useWindowsCommandShell = process.platform === 'win32' && actual.endsWith('.cmd');
  const result = spawnSync(
    useWindowsCommandShell ? (process.env.ComSpec ?? 'cmd.exe') : actual,
    useWindowsCommandShell ? ['/d', '/s', '/c', `${actual} ${args.join(' ')}`] : args,
    {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (!accepted.includes(result.status))
    throw new Error(`${actual} ${args.join(' ')} failed (${result.status}):\n${result.stderr}`);
  return result;
}

async function sha256File(file) {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}
