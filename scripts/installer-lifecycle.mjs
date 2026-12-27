import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertAcceptanceIdentityAvailable,
  assertDistinctProfileNames,
  compareProtectedScope,
  expectedProtectedSnapshot,
} from './installer-protected-scope.mjs';
import {
  fingerprintProtectedDirectory,
  verifyProtectedDirectoryBackup,
} from './protected-directory-integrity.mjs';
import { exactExecutableProcessCount } from './application-process-census.mjs';
import { runWithLifecycleFinalization } from './installer-lifecycle-finalizer.mjs';
import {
  assertNoExistingExactExecutable,
  closeTrackedApplication,
  finalizeWithPrimary,
  guardSpawnedApplicationStartup,
} from './packaged-runner-safety.mjs';
import { saveNativePdfDialog } from './native-pdf-dialog.mjs';
import { waitForStablePath } from './package-native-pdf-dialog.mjs';
import { selectOptionExpression } from './package-smoke-dom.mjs';
import { canonicalSerialize } from './usgs-smoke-evidence.mjs';

if (process.platform !== 'win32')
  throw new Error('Installer lifecycle acceptance is Windows-only.');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exactBaseSha = process.env.GIS_BASELINE_REVISION ?? '';
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
if (packageJson.version !== '0.7.0-rc.1')
  throw new Error(`Unexpected candidate version: ${packageJson.version}`);

const evidenceDirectory = path.join(root, '.release-evidence');
const baseOutput = path.join(evidenceDirectory, 'base-acceptance-artifacts');
const candidateOutput = path.join(root, 'release-artifacts-acceptance');
const backups = path.join(evidenceDirectory, 'installer-acceptance-backups');
let worktree = null;
const localPrograms = path.join(process.env.LOCALAPPDATA, 'Programs');
const installDirectory = path.join(localPrograms, 'Land Terrain Workspace Acceptance');
const realInstallDirectory = path.join(localPrograms, 'Land Terrain Workspace');
const realInstalledExecutable = path.join(realInstallDirectory, 'Land Terrain Workspace.exe');
const acceptanceUserData = path.join(process.env.APPDATA, 'land-terrain-workspace-acceptance');
const realUserData = path.join(process.env.APPDATA, 'app-gis-software');
assertDistinctProfileNames('app-gis-software', 'land-terrain-workspace-acceptance');
const installedExecutable = path.join(installDirectory, 'Land Terrain Workspace Acceptance.exe');
const lifecycleProjectName = 'Packaged USGS acceptance';
const startMenuShortcut = path.join(
  process.env.APPDATA,
  'Microsoft',
  'Windows',
  'Start Menu',
  'Programs',
  'Land Terrain Workspace Acceptance.lnk',
);
const desktopShortcut = path.join(
  process.env.USERPROFILE,
  'Desktop',
  'Land Terrain Workspace Acceptance.lnk',
);
const realStartMenuShortcut = path.join(
  process.env.APPDATA,
  'Microsoft',
  'Windows',
  'Start Menu',
  'Programs',
  'Land Terrain Workspace.lnk',
);
const realDesktopShortcut = path.join(
  process.env.USERPROFILE,
  'Desktop',
  'Land Terrain Workspace.lnk',
);
let acceptanceProfileOwned = false;
const beforeProtectedScope = protectedInventory();
if (beforeProtectedScope.real.processCount !== 0) {
  throw new Error(
    'A real Land Terrain Workspace process is running; lifecycle acceptance aborted.',
  );
}
const realProfileBackup = verifyRealProfileBackup(beforeProtectedScope.real.userData);
const evidence = {
  schemaVersion: 1,
  baseSha: exactBaseSha,
  candidateSha: run('git', ['rev-parse', 'HEAD']).stdout.trim(),
  baseVersion: '0.6.0-rc.1',
  candidateVersion: packageJson.version,
  defaultAcceptanceUserData: 'APPDATA/land-terrain-workspace-acceptance',
  protectedScope: {
    definition:
      'Real install/profile-fingerprint/shortcut/uninstall/process identity plus phase-specific acceptance state, artifacts, and exported backups.',
    before: beforeProtectedScope,
    realProfileBackup,
    snapshots: {},
  },
  base: {},
  candidate: {},
  uninstall: {},
};

assertAcceptanceIdentityAvailable(beforeProtectedScope.acceptance);

async function executeLifecycle() {
  worktree = await mkdtemp(path.join(os.tmpdir(), 'land-terrain-base-'));
  await mkdir(evidenceDirectory, { recursive: true });
  await rm(path.join(evidenceDirectory, 'installer-lifecycle.json'), { force: true });
  await rm(baseOutput, { recursive: true, force: true });
  await rm(candidateOutput, { recursive: true, force: true });
  await rm(backups, { recursive: true, force: true });
  await mkdir(backups, { recursive: true });
  let baseInstaller = await findInstaller(baseOutput, '0.6.0-rc.1').catch(() => null);
  if (!baseInstaller || process.env.LAND_TERRAIN_REUSE_ACCEPTANCE_ARTIFACTS !== '1') {
    if (!/^[a-f0-9]{40}$/.test(exactBaseSha)) throw new Error('Set GIS_BASELINE_REVISION to the approved full baseline commit.');
    run('git', ['worktree', 'add', '--detach', worktree, exactBaseSha]);
    runNpm(['ci'], { cwd: worktree, timeoutMs: 300_000 });
    runNpm(['run', 'build'], { cwd: worktree, timeoutMs: 300_000 });
    await mkdir(path.join(worktree, 'build', 'icons'), { recursive: true });
    await cp(
      path.join(root, 'build', 'icons', 'icon.png'),
      path.join(worktree, 'build', 'icons', 'icon.png'),
    );
    await rm(baseOutput, { recursive: true, force: true });
    run(
      process.execPath,
      [
        path.join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
        '--projectDir',
        worktree,
        '--config',
        path.join(root, 'electron-builder.acceptance.cjs'),
        '--win',
        'nsis',
        '--x64',
      ],
      {
        cwd: root,
        timeoutMs: 600_000,
        env: { LAND_TERRAIN_ACCEPTANCE_OUTPUT: baseOutput },
      },
    );
    baseInstaller = await findInstaller(baseOutput, '0.6.0-rc.1');
  }
  evidence.base.installer = await fileEvidence(baseInstaller);

  let candidateInstaller = await findInstaller(candidateOutput, '0.7.0-rc.1').catch(() => null);
  if (!candidateInstaller || process.env.LAND_TERRAIN_REUSE_ACCEPTANCE_ARTIFACTS !== '1') {
    await rm(candidateOutput, { recursive: true, force: true });
    runNpm(['run', 'package:win:acceptance'], { cwd: root, timeoutMs: 600_000 });
    candidateInstaller = await findInstaller(candidateOutput, '0.7.0-rc.1');
  }
  evidence.candidate.installer = await fileEvidence(candidateInstaller);

  acceptanceProfileOwned = true;
  run(baseInstaller, ['/S'], { timeoutMs: 180_000 });
  await waitForInstalledExecutableVersion(
    installedExecutable,
    '0.6.0-rc.1',
    30_000,
    'base installation',
  );
  evidence.base.installed = protectedInventory().acceptance;
  if (!evidence.base.installed.uninstallEntry || !evidence.base.installed.startMenuShortcut)
    throw new Error(
      `Base installer did not register expected scoped state: ${JSON.stringify(evidence.base.installed)}`,
    );
  if (evidence.base.installed.desktopShortcut)
    throw new Error('Acceptance installer created an unexpected desktop shortcut.');
  recordProtectedSnapshot('afterBaseInstall', {
    installDirectory: true,
    userDataDirectory: false,
    startMenuShortcut: true,
    desktopShortcut: false,
    uninstallEntry: true,
    processCount: 0,
    baseArtifacts: true,
    candidateArtifacts: true,
    backupDirectory: true,
    backupCount: 0,
  });

  run(process.execPath, [path.join(root, 'scripts', 'package-usgs-smoke.mjs')], {
    cwd: root,
    timeoutMs: 420_000,
    env: {
      LAND_TERRAIN_PACKAGED_EXECUTABLE: installedExecutable,
      LAND_TERRAIN_USE_DEFAULT_PROFILE: '1',
      LAND_TERRAIN_EXPECTED_DEFAULT_PROFILE: acceptanceUserData,
      LAND_TERRAIN_PRESERVE_PROFILE: '1',
      LAND_TERRAIN_SEED_COMPLETE_PROJECT: '1',
    },
  });
  const beforeUpgrade = await inspectInstalledProject(
    installedExecutable,
    null,
    null,
    'base pre-upgrade inspection',
  );
  evidence.base.project = beforeUpgrade.project;
  assertCompleteUpgradeFixture(beforeUpgrade.project, 'Base candidate');
  evidence.base.residualProcesses = exactExecutableProcessCount(installedExecutable, {
    label: 'Installer lifecycle base residual-process census',
  });
  if (evidence.base.residualProcesses !== 0)
    throw new Error('Base application left residual processes.');
  recordProtectedSnapshot('afterBaseProject', {
    installDirectory: true,
    userDataDirectory: true,
    startMenuShortcut: true,
    desktopShortcut: false,
    uninstallEntry: true,
    processCount: 0,
    baseArtifacts: true,
    candidateArtifacts: true,
    backupDirectory: true,
    backupCount: 0,
  });

  run(candidateInstaller, ['/S'], { timeoutMs: 180_000 });
  await waitForInstalledExecutableVersion(
    installedExecutable,
    packageJson.version,
    30_000,
    'candidate upgrade installation',
  );
  const afterUpgrade = await inspectInstalledProject(
    installedExecutable,
    null,
    null,
    'candidate post-upgrade inspection',
  );
  assertCompleteUpgradeFixture(afterUpgrade.project, 'Upgraded candidate');
  evidence.candidate.residualProcesses = exactExecutableProcessCount(installedExecutable, {
    label: 'Installer lifecycle candidate residual-process census',
  });
  if (
    beforeUpgrade.project.schemaVersion !== 5 ||
    afterUpgrade.project.schemaVersion !== 6 ||
    afterUpgrade.project.sourceSchemaVersion !==
      (beforeUpgrade.project.sourceSchemaVersion ?? beforeUpgrade.project.schemaVersion) ||
    afterUpgrade.project.migrationHistory !==
      [beforeUpgrade.project.migrationHistory, '5->6'].filter(Boolean).join('|') ||
    !equivalentProjectStateAcrossSchemaUpgrade(beforeUpgrade.project, afterUpgrade.project)
  )
    throw new Error(
      'Candidate 0.6 to 0.7 upgrade did not preserve the complete schema-5 to schema-6 synthetic project state.',
    );
  if (evidence.candidate.residualProcesses !== 0)
    throw new Error('Candidate application left residual processes.');
  const exercised = await exerciseCandidateFieldWorkspace(installedExecutable, backups);
  evidence.candidate.project = exercised.project;
  evidence.candidate.fieldWorkspace = exercised.fieldWorkspace;
  evidence.candidate.backup = await fileEvidence(exercised.backup);
  const backupHeader = (await readFile(exercised.backup)).subarray(0, 7).toString('ascii');
  if (backupHeader !== 'LTWPROJ')
    throw new Error('Exported backup is not a readable LTWPROJ bundle.');

  recordProtectedSnapshot('afterUpgrade', {
    installDirectory: true,
    userDataDirectory: true,
    startMenuShortcut: true,
    desktopShortcut: false,
    uninstallEntry: true,
    processCount: 0,
    baseArtifacts: true,
    candidateArtifacts: true,
    backupDirectory: true,
    backupCount: 1,
  });

  const uninstaller = await findFile(installDirectory, /^Uninstall .*\.exe$/i);
  run(uninstaller, ['/S'], { timeoutMs: 180_000 });
  await waitForScopedUninstall(30_000);
  evidence.uninstall.after = protectedInventory().acceptance;
  evidence.uninstall.defaultUserDataRetained = existsSync(acceptanceUserData);
  evidence.uninstall.backupRetained = existsSync(exercised.backup);
  evidence.uninstall.residualProcesses = exactExecutableProcessCount(installedExecutable, {
    label: 'Installer lifecycle post-uninstall residual-process census',
  });
  if (
    evidence.uninstall.after.installDirectory ||
    evidence.uninstall.after.startMenuShortcut ||
    evidence.uninstall.after.desktopShortcut ||
    evidence.uninstall.after.uninstallEntry ||
    !evidence.uninstall.defaultUserDataRetained ||
    !evidence.uninstall.backupRetained ||
    evidence.uninstall.residualProcesses
  ) {
    throw new Error(
      `Uninstall retention/cleanup invariant failed: ${JSON.stringify(evidence.uninstall)}`,
    );
  }

  recordProtectedSnapshot('afterUninstall', {
    installDirectory: false,
    userDataDirectory: true,
    startMenuShortcut: false,
    desktopShortcut: false,
    uninstallEntry: false,
    processCount: 0,
    baseArtifacts: true,
    candidateArtifacts: true,
    backupDirectory: true,
    backupCount: 1,
  });

  run(candidateInstaller, ['/S'], { timeoutMs: 180_000 });
  await waitForInstalledExecutableVersion(
    installedExecutable,
    packageJson.version,
    30_000,
    'candidate reinstall installation',
  );
  const afterReinstall = await inspectInstalledProject(
    installedExecutable,
    null,
    null,
    'candidate post-reinstall inspection',
  );
  if (JSON.stringify(exercised.project) !== JSON.stringify(afterReinstall.project)) {
    throw new Error('Reinstall did not recover the project retained in default application data.');
  }
  evidence.uninstall.reinstallRestoredEquivalentProject = true;
  recordProtectedSnapshot('afterReinstall', {
    installDirectory: true,
    userDataDirectory: true,
    startMenuShortcut: true,
    desktopShortcut: false,
    uninstallEntry: true,
    processCount: 0,
    baseArtifacts: true,
    candidateArtifacts: true,
    backupDirectory: true,
    backupCount: 1,
  });
  const secondUninstaller = await findFile(installDirectory, /^Uninstall .*\.exe$/i);
  run(secondUninstaller, ['/S'], { timeoutMs: 180_000 });
  await waitForScopedUninstall(30_000);
  evidence.uninstall.defaultUserDataRetainedAfterReinstall = existsSync(acceptanceUserData);
  if (!evidence.uninstall.defaultUserDataRetainedAfterReinstall) {
    throw new Error('Second ordinary uninstall removed default acceptance application data.');
  }
  recordProtectedSnapshot('afterReinstallUninstall', {
    installDirectory: false,
    userDataDirectory: true,
    startMenuShortcut: false,
    desktopShortcut: false,
    uninstallEntry: false,
    processCount: 0,
    baseArtifacts: true,
    candidateArtifacts: true,
    backupDirectory: true,
    backupCount: 1,
  });

  await rm(acceptanceUserData, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  evidence.uninstall.syntheticDefaultUserDataRemovedExplicitly = !existsSync(acceptanceUserData);
  evidence.uninstall.exportedBackupStillPresent = existsSync(exercised.backup);
  recordProtectedSnapshot('finalCleanup', {
    installDirectory: false,
    userDataDirectory: false,
    startMenuShortcut: false,
    desktopShortcut: false,
    uninstallEntry: false,
    processCount: 0,
    baseArtifacts: true,
    candidateArtifacts: true,
    backupDirectory: true,
    backupCount: 1,
  });
  evidence.uninstall.protectedScopeUnchanged = Object.values(
    evidence.protectedScope.snapshots,
  ).every((snapshot) => snapshot.comparison.protectedScopeUnchanged);
  evidence.uninstall.unexpectedProtectedScopeChanges = Object.values(
    evidence.protectedScope.snapshots,
  ).flatMap((snapshot) => snapshot.comparison.unexpectedProtectedScopeChanges);
  return evidence;
}

const outcome = await runWithLifecycleFinalization({
  run: executeLifecycle,
  finalizer: {
    stopAcceptance: cleanupAcceptanceInstallation,
    acceptanceProfile: {
      isOwned: () => acceptanceProfileOwned,
      isPresent: () => existsSync(acceptanceUserData),
      remove: () =>
        rm(acceptanceUserData, {
          recursive: true,
          force: true,
          maxRetries: 30,
          retryDelay: 100,
        }),
    },
    cleanupSteps: [
      { name: 'temporary-worktree-registration', run: cleanupWorktreeRegistration },
      { name: 'temporary-worktree-directory', run: cleanupWorktreeDirectory },
    ],
    protectedProfile: {
      before: beforeProtectedScope.real.userData,
      fingerprint: () => fingerprintProtectedDirectory(realUserData),
      verifyBackup: () => verifyRealProfileBackup(beforeProtectedScope.real.userData),
    },
  },
});

evidence.protectedScope.finalization = outcome.finalization;
await writeFile(
  path.join(evidenceDirectory, 'installer-lifecycle.json'),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(JSON.stringify(evidence, null, 2));

async function cleanupAcceptanceInstallation() {
  if (!acceptanceProfileOwned) return;
  const current = scopedInventory();
  if (
    !current.installDirectory &&
    !current.startMenuShortcut &&
    !current.desktopShortcut &&
    !current.uninstallEntry &&
    current.processCount === 0
  ) {
    return;
  }
  const registeredUninstaller = uninstallEntryDetails(
    'Land Terrain Workspace Acceptance',
  ).uninstallExecutable;
  const cleanupUninstaller = existsSync(installDirectory)
    ? await findFile(installDirectory, /^Uninstall .*\.exe$/i).catch(() => null)
    : registeredUninstaller && existsSync(registeredUninstaller)
      ? registeredUninstaller
      : null;
  if (!cleanupUninstaller) {
    throw new Error(
      'Acceptance installer left scoped state but no acceptance uninstaller is available.',
    );
  }
  run(cleanupUninstaller, ['/currentuser', '/S'], {
    timeoutMs: 180_000,
    accepted: [0],
  });
  await waitForScopedUninstall(30_000);
}

async function cleanupWorktreeRegistration() {
  if (worktree && existsSync(path.join(worktree, '.git'))) {
    run('git', ['worktree', 'remove', '--force', worktree]);
  }
}

async function cleanupWorktreeDirectory() {
  if (worktree && existsSync(worktree)) {
    await rm(worktree, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
}

async function inspectInstalledProject(executable, userDataDirectory, downloadDirectory, stage) {
  const app = await launch(executable, userDataDirectory);
  let phaseError = null;
  try {
    await waitFor(
      app.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === ${JSON.stringify(lifecycleProjectName)})`,
    );
    await evaluate(
      app.cdp,
      `(() => {
        const select = document.querySelector('select[aria-label="Local projects"]');
        const option = [...select.options].find(item => item.textContent === ${JSON.stringify(lifecycleProjectName)});
        select.value = option.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      })()`,
    );
    await click(app.cdp, 'Open Local Project');
    await waitFor(
      app.cdp,
      `document.body.innerText.includes(${JSON.stringify(`Opened ${lifecycleProjectName}.`)})`,
    );
    const project = await storedProjectSnapshot(app.cdp);
    let backup = null;
    if (downloadDirectory) {
      await mkdir(downloadDirectory, { recursive: true });
      await app.cdp.call('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: downloadDirectory,
        eventsEnabled: true,
      });
      await click(app.cdp, 'Export Project');
      backup = await waitForFile(downloadDirectory, /\.ltwproj$/i, 30_000);
    }
    return { project, backup };
  } catch (error) {
    const diagnostics = await installedProjectFailureDiagnostics(app.cdp);
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 1_000);
    phaseError = new Error(
      `Installed project inspection failed during ${stage}: ${reason} Diagnostics: ${JSON.stringify(diagnostics)}`,
      { cause: error },
    );
    throw phaseError;
  } finally {
    await finalizeWithPrimary(
      phaseError,
      [{ name: 'installed application close', run: () => app.close() }],
      `Installed project inspection (${stage})`,
    );
  }
}

async function installedProjectFailureDiagnostics(cdp) {
  try {
    return await evaluate(
      cdp,
      `(async () => {
        const clip = (value, length = 160) =>
          typeof value === "string" ? value.slice(0, length) : null;
        const select = document.querySelector('select[aria-label="Local projects"]');
        const diagnostics = {
          origin: clip(location.origin, 80),
          localProjects: {
            selectPresent: select instanceof HTMLSelectElement,
            optionTexts:
              select instanceof HTMLSelectElement
                ? [...select.options]
                    .slice(0, 25)
                    .map((option) => clip(option.textContent?.trim() ?? ""))
                : [],
          },
          indexedDb: {
            status: "unavailable",
            databases: [],
            projectStore: null,
          },
        };

        if (typeof indexedDB.databases !== "function") return diagnostics;

        let databaseEntries;
        try {
          databaseEntries = await indexedDB.databases();
          diagnostics.indexedDb.databases = databaseEntries.slice(0, 10).map((entry) => ({
            name: clip(entry.name, 120),
            version: Number.isSafeInteger(entry.version) ? entry.version : null,
          }));
        } catch (error) {
          diagnostics.indexedDb.status = clip(error?.name, 80) ?? "enumeration-failed";
          return diagnostics;
        }

        const projectDatabaseEntry = databaseEntries.find(
          (entry) => entry.name === "land-terrain-workspace",
        );
        if (!projectDatabaseEntry) {
          diagnostics.indexedDb.status = "project-database-not-listed";
          return diagnostics;
        }

        let database;
        try {
          database = await new Promise((resolve, reject) => {
            const request = indexedDB.open("land-terrain-workspace");
            request.onupgradeneeded = () => {
              request.transaction?.abort();
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new DOMException("blocked", "InvalidStateError"));
          });
        } catch (error) {
          diagnostics.indexedDb.status = clip(error?.name, 80) ?? "open-failed";
          return diagnostics;
        }

        try {
          const storePresent = database.objectStoreNames.contains("projects");
          diagnostics.indexedDb.status = "opened";
          diagnostics.indexedDb.projectStore = {
            present: storePresent,
            count: null,
            records: [],
          };
          if (!storePresent) return diagnostics;

          await new Promise((resolve, reject) => {
            const transaction = database.transaction("projects", "readonly");
            const store = transaction.objectStore("projects");
            const countRequest = store.count();
            const cursorRequest = store.openCursor();

            countRequest.onsuccess = () => {
              diagnostics.indexedDb.projectStore.count = Number.isSafeInteger(countRequest.result)
                ? countRequest.result
                : null;
            };
            cursorRequest.onsuccess = () => {
              const cursor = cursorRequest.result;
              if (!cursor || diagnostics.indexedDb.projectStore.records.length >= 25) return;
              const project = cursor.value;
              diagnostics.indexedDb.projectStore.records.push({
                id: clip(project?.id),
                name: clip(project?.name),
                schemaVersion: Number.isSafeInteger(project?.schemaVersion)
                  ? project.schemaVersion
                  : null,
              });
              cursor.continue();
            };
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
          });
          return diagnostics;
        } catch (error) {
          diagnostics.indexedDb.status = clip(error?.name, 80) ?? "read-failed";
          return diagnostics;
        } finally {
          database.close();
        }
      })()`,
    );
  } catch {
    return {
      origin: null,
      localProjects: { selectPresent: false, optionTexts: [] },
      indexedDb: { status: 'diagnostics-unavailable', databases: [], projectStore: null },
    };
  }
}

function assertCompleteUpgradeFixture(project, stage) {
  const imported = project.layers.find(
    (layer) =>
      layer.provenance?.classification === 'Imported' && layer.source?.format === 'geotiff',
  );
  const derived = project.layers.find((layer) => layer.provenance?.classification === 'Derived');
  if (
    !imported ||
    !derived ||
    project.terrainAcquisitions.length !== 1 ||
    project.terrainVerifications.length !== 1 ||
    project.parcels.length !== 1 ||
    project.observations.length !== 1 ||
    project.notes.length !== 1 ||
    project.workItems.length !== 1 ||
    project.attachments.length !== 1 ||
    project.terrainAcquisitions[0].terrainLayerId !== imported.id
  ) {
    throw new Error(`${stage} is not the complete provenance-bearing upgrade fixture.`);
  }
}

async function exerciseCandidateFieldWorkspace(executable, downloadDirectory) {
  const app = await launch(executable, null, downloadDirectory);
  let phaseError = null;
  try {
    await openLifecycleProject(app.cdp);
    await click(app.cdp, 'Parcels');
    await click(app.cdp, 'Edit Graphically');
    await enterOrthographicParcelEdit(app.cdp);
    await setAriaValue(app.cdp, 'Vertex 1 x', '500006');
    await click(app.cdp, 'Save parcel changes');
    await waitFor(app.cdp, `document.body.innerText.includes("USGS acceptance parcel")`);

    await click(app.cdp, 'Terrain');
    await selectFirstOption(app.cdp, 'Active terrain layer', 'Imported:');
    await click(app.cdp, 'Fill Elevation Gaps');
    await waitFor(
      app.cdp,
      `document.body.innerText.includes("Elevation-gap interpolation preview")`,
    );
    await selectOption(app.cdp, 'Interpolation method', 'Nearest valid cell v1.0.0');
    await click(app.cdp, 'Preview');
    await waitFor(app.cdp, `document.body.innerText.includes("Preview ready:")`);
    const previewFingerprints = await evaluate(
      app.cdp,
      `(() => { const terms=[...document.querySelectorAll('[aria-label="Interpolation preview summary"] dt')]; const valueAfter=(label)=>terms.find(item=>item.textContent?.trim()===label)?.nextElementSibling?.textContent?.trim() ?? null; return { resultIdentityFingerprint:valueAfter("Derived identity fingerprint"), resultContentFingerprint:valueAfter("Result content fingerprint") }; })()`,
    );
    if (
      !previewFingerprints.resultIdentityFingerprint ||
      !previewFingerprints.resultContentFingerprint
    ) {
      throw new Error('Candidate interpolation preview lacked identity or content evidence.');
    }
    await click(app.cdp, 'Commit Derived Layer');
    await waitFor(
      app.cdp,
      `document.body.innerText.includes("Committed exact nearest-valid-cell preview")`,
    );

    await mkdir(downloadDirectory, { recursive: true });
    await app.cdp.call('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: downloadDirectory,
      eventsEnabled: true,
    });
    const reports = [
      ...(await generateInstalledReports(app, downloadDirectory, 'project')),
      ...(await generateInstalledReports(app, downloadDirectory, 'parcel')),
    ];
    await click(app.cdp, 'Save');
    await waitFor(app.cdp, `document.body.innerText.includes("Project saved locally")`);
    const project = await storedProjectSnapshot(app.cdp);
    assertCompleteUpgradeFixture(project, 'Candidate field-workspace result');
    if (!project.layers.some((layer) => layer.provenance?.method?.name === 'nearest-valid-cell')) {
      throw new Error('Candidate field-workspace exercise did not persist the committed preview.');
    }
    const existingBackups = new Set(await readdir(downloadDirectory));
    await click(app.cdp, 'Export Project');
    await clickLink(app.cdp, 'Download prepared bundle');
    const backup = await waitForNewFile(downloadDirectory, existingBackups, /\.ltwproj$/i, 30_000);
    await waitForStablePath(backup, 30_000);
    return {
      project,
      backup,
      fieldWorkspace: {
        graphicalParcelSaved: true,
        interpolationPreviewIdentityFingerprint: previewFingerprints.resultIdentityFingerprint,
        interpolationPreviewContentFingerprint: previewFingerprints.resultContentFingerprint,
        exactPreviewCommitted: true,
        reports: await Promise.all(reports.map((report) => fileEvidence(report))),
      },
    };
  } catch (error) {
    phaseError = error;
    throw error;
  } finally {
    await finalizeWithPrimary(
      phaseError,
      [{ name: 'candidate application close', run: () => app.close() }],
      'Candidate field-workspace exercise',
    );
  }
}

async function openLifecycleProject(cdp) {
  await waitFor(
    cdp,
    `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === ${JSON.stringify(lifecycleProjectName)})`,
  );
  await selectOption(cdp, 'Local projects', lifecycleProjectName);
  await click(cdp, 'Open Local Project');
  await waitFor(
    cdp,
    `document.body.innerText.includes(${JSON.stringify(`Opened ${lifecycleProjectName}.`)})`,
  );
}

async function generateInstalledReports(app, directory, scope) {
  const { cdp } = app;
  await click(cdp, 'Terrain');
  await click(cdp, 'Reports');
  await waitFor(cdp, `document.body.innerText.includes("Provenance-bearing report")`);
  await selectOption(
    cdp,
    'Report scope',
    scope === 'project' ? 'Whole project' : 'Selected parcel',
  );
  if (scope === 'parcel') {
    await selectOption(cdp, 'Report parcel', 'USGS acceptance parcel');
  }
  await click(cdp, 'Capture and generate');
  await waitFor(cdp, `document.body.innerText.includes("Report contents")`);
  const existing = new Set(await readdir(directory));
  await click(cdp, 'Export HTML');
  const html = await waitForNewFile(directory, existing, /-report\.html$/i, 30_000);
  const pdf = path.join(directory, `installer-${scope}-report.pdf`);
  await click(cdp, 'Export PDF');
  saveNativePdfDialog({
    destination: pdf,
    outputRoot: directory,
    expectedFilename: path.basename(pdf),
    expectedInitialFilename: `Packaged-USGS-acceptance-${scope}-report.pdf`,
    rootPid: app.rootPid,
    executable: app.executable,
  });
  await waitForPath(pdf, true, 30_000);
  await waitFor(
    cdp,
    `document.body.innerText.includes("Saved ") && document.body.innerText.includes(" bytes).")`,
  );
  await click(cdp, 'Close');
  return [html, pdf];
}

async function storedProjectSnapshot(cdp) {
  return evaluate(
    cdp,
    `(async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open("land-terrain-workspace");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const projects = await new Promise((resolve, reject) => {
        const transaction = database.transaction("projects", "readonly");
        const request = transaction.objectStore("projects").getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      const project = projects.find(item => item.name === ${JSON.stringify(lifecycleProjectName)});
      if (!project) throw new Error("Synthetic installed project not found.");
      return {
        id: project.id,
        schemaVersion: project.schemaVersion,
        sourceSchemaVersion: project.sourceSchemaVersion,
        migrationHistory: (project.migrationHistory ?? [])
          .map(entry => entry.fromVersion + "->" + entry.toVersion)
          .join("|"),
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        activeTerrainLayerId: project.activeTerrainLayerId,
        spatialReference: project.spatialReference,
        settings: project.settings,
        layers: project.terrainLayers.map(layer => ({
          id: layer.id,
          name: layer.name,
          provenance: layer.provenance,
          source: layer.source,
          elevations: Array.from(layer.elevations),
          noDataMask: Array.from(layer.noData.mask),
          noDataSourceValue: layer.noData.sourceValue,
          transform: layer.transform,
          bounds: layer.bounds,
          crs: layer.crs,
          horizontalUnits: layer.horizontalUnits,
          elevationUnits: layer.elevationUnits
        })),
        parcels: project.parcels,
        operationalFeatureLayers: project.operationalFeatureLayers ?? [],
        operationalFeatures: project.operationalFeatures ?? [],
        observations: project.observations,
        notes: project.notes,
        workItems: project.workItems,
        attachments: project.attachments
        ,terrainAcquisitions: project.terrainAcquisitions ?? []
        ,terrainVerifications: project.terrainVerifications ?? []
      };
    })()`,
  );
}

function equivalentProjectStateAcrossSchemaUpgrade(before, after) {
  const normalize = (project) => {
    const state = { ...project };
    delete state.schemaVersion;
    delete state.sourceSchemaVersion;
    delete state.migrationHistory;
    state.operationalFeatureLayers ??= [];
    state.operationalFeatures ??= [];
    state.settings = {
      ...state.settings,
      selectedOperationalLayerId: state.settings?.selectedOperationalLayerId ?? null,
      selectedOperationalFeatureId: state.settings?.selectedOperationalFeatureId ?? null,
    };
    state.attachments = state.attachments.map((attachment) => {
      const normalized = { ...attachment };
      delete normalized.storageKind;
      return normalized;
    });
    return state;
  };
  return canonicalSerialize(normalize(before)) === canonicalSerialize(normalize(after));
}

async function launch(executable, profileDirectory, workingDirectory = root) {
  assertNoExistingExactExecutable(executable);
  const port = await availablePort();
  const profileArguments = profileDirectory ? [`--user-data-dir=${profileDirectory}`] : [];
  const child = spawn(
    executable,
    [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...profileArguments],
    { cwd: workingDirectory, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  const cdp = await guardSpawnedApplicationStartup({
    child,
    executable,
    label: 'Installed acceptance application',
    start: async () => {
      const target = (await waitForTargets(port, child, () => stderr)).find(
        (item) => item.type === 'page',
      );
      if (!target) throw new Error(`No installed renderer target. ${stderr}`);
      return connectCdp(target.webSocketDebuggerUrl);
    },
  });
  return {
    cdp,
    rootPid: child.pid,
    executable,
    async close() {
      await cdp.call('Page.close', {}, 5_000).catch(() => undefined);
      await closeTrackedApplication({
        child,
        executable,
        closeTransport: () => cdp.close(),
        requestWindowClose: false,
        timeoutMs: 30_000,
        label: 'Installed acceptance application',
      });
      const code = child.exitCode;
      if (code !== 0 && code !== null) throw new Error(`Installed app exited ${code}: ${stderr}`);
    },
  };
}

function scopedInventory() {
  return acceptanceInventory();
}

function protectedInventory() {
  return {
    real: {
      installDirectory: existsSync(realInstallDirectory),
      userData: fingerprintProtectedDirectory(realUserData),
      startMenuShortcut: existsSync(realStartMenuShortcut),
      desktopShortcut: existsSync(realDesktopShortcut),
      uninstallEntry: uninstallEntryDetails('Land Terrain Workspace').present,
      processCount: exactExecutableProcessCount(realInstalledExecutable, {
        label: 'Installer lifecycle real-application process census',
      }),
    },
    acceptance: acceptanceInventory(),
  };
}

function acceptanceInventory() {
  return {
    installDirectory: existsSync(installDirectory),
    userDataDirectory: existsSync(acceptanceUserData),
    startMenuShortcut: existsSync(startMenuShortcut),
    desktopShortcut: existsSync(desktopShortcut),
    uninstallEntry: uninstallEntryDetails('Land Terrain Workspace Acceptance').present,
    processCount: exactExecutableProcessCount(installedExecutable, {
      label: 'Installer lifecycle acceptance-application process census',
    }),
    baseArtifacts: existsSync(baseOutput),
    candidateArtifacts: existsSync(candidateOutput),
    backupDirectory: existsSync(backups),
    backupCount: existsSync(backups)
      ? readdirSync(backups).filter((entry) => entry.endsWith('.ltwproj')).length
      : 0,
  };
}

function verifyRealProfileBackup(profileFingerprint) {
  if (!profileFingerprint.present) return { required: false, verified: true };
  const backupDirectory = process.env.LAND_TERRAIN_REAL_PROFILE_BACKUP;
  const expectedControlManifestSha256 =
    process.env.LAND_TERRAIN_REAL_PROFILE_BACKUP_MANIFEST_SHA256;
  if (!backupDirectory || !expectedControlManifestSha256) {
    throw new Error(
      'An existing real profile requires an explicitly verified retained backup before lifecycle acceptance.',
    );
  }
  return {
    required: true,
    ...verifyProtectedDirectoryBackup({
      profileFingerprint,
      backupDirectory,
      expectedControlManifestSha256,
    }),
  };
}

function uninstallEntryDetails(productName) {
  const result = spawnSync(
    'reg.exe',
    [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      '/s',
      '/f',
      productName,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  const escapedName = productName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const displayNames = [...result.stdout.matchAll(/DisplayName\s+REG_SZ\s+([^\r\n]+)/gi)].map(
    (match) => match[1].trim(),
  );
  const present = displayNames.some(
    (displayName) =>
      displayName === productName || new RegExp(`^${escapedName}\\s+\\d`).test(displayName),
  );
  const version = /DisplayVersion\s+REG_SZ\s+([^\r\n]+)/i.exec(result.stdout)?.[1]?.trim() ?? null;
  const uninstallCommand =
    /UninstallString\s+REG_SZ\s+([^\r\n]+)/i.exec(result.stdout)?.[1]?.trim() ?? null;
  const uninstallExecutable = uninstallCommand
    ? (/^"([^"]+)"/.exec(uninstallCommand)?.[1] ?? uninstallCommand.split(/\s+/u)[0])
    : null;
  return { present, version, uninstallExecutable };
}

function recordProtectedSnapshot(name, expectedAcceptance) {
  const actual = protectedInventory();
  const expected = expectedProtectedSnapshot(beforeProtectedScope, expectedAcceptance);
  const comparison = compareProtectedScope(actual, expected);
  evidence.protectedScope.snapshots[name] = { actual, expected, comparison };
  if (!comparison.protectedScopeUnchanged) {
    throw new Error(
      `Unexpected protected-scope change at ${name}: ${comparison.unexpectedProtectedScopeChanges.join('; ')}`,
    );
  }
}

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeoutMs ?? 60_000,
    maxBuffer: 128 * 1024 * 1024,
  });
  const accepted = options.accepted ?? [0];
  if (!accepted.includes(result.status))
    throw new Error(
      `${executable} ${args.join(' ')} failed (${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  if (result.stdout.trim()) console.log(result.stdout.trim());
  if (result.stderr.trim()) console.error(result.stderr.trim());
  return result;
}

function runNpm(args, options) {
  return run(
    process.env.ComSpec ?? 'cmd.exe',
    ['/d', '/s', '/c', `npm.cmd ${args.join(' ')}`],
    options,
  );
}

async function findInstaller(directory, version) {
  const files = await readdir(directory);
  const name = files.find((file) => file.endsWith('.exe') && file.includes(version));
  if (!name) throw new Error(`Installer ${version} not found in ${directory}.`);
  return path.join(directory, name);
}

async function findFile(directory, pattern) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await findFile(target, pattern).catch(() => null);
      if (nested) return nested;
    } else if (pattern.test(entry.name)) return target;
  }
  throw new Error(`No matching file found in ${directory}.`);
}

async function fileEvidence(file) {
  const data = await readFile(file);
  return {
    path: path.relative(root, file).replaceAll('\\', '/'),
    bytes: (await stat(file)).size,
    sha256: createHash('sha256').update(data).digest('hex'),
  };
}

async function waitForPath(target, shouldExist, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(target) === shouldExist) return;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${target} existence=${shouldExist}.`);
}

async function waitForInstalledExecutableVersion(target, expectedVersion, timeoutMs, stage) {
  const deadline = Date.now() + timeoutMs;
  let previousIdentity = null;
  let stableReadCount = 0;
  let lastObservation = { status: 'not-observed' };

  while (Date.now() < deadline) {
    lastObservation = readInstalledExecutableIdentity(target);
    if (lastObservation.fileVersion === expectedVersion) {
      const identity = JSON.stringify({
        fileVersion: lastObservation.fileVersion,
        bytes: lastObservation.bytes,
        lastWriteTimeUtc: lastObservation.lastWriteTimeUtc,
      });
      stableReadCount = identity === previousIdentity ? stableReadCount + 1 : 1;
      previousIdentity = identity;
      if (stableReadCount >= 2) return lastObservation;
    } else {
      previousIdentity = null;
      stableReadCount = 0;
    }
    await delay(250);
  }

  throw new Error(
    `Installed executable did not stabilize at FileVersion ${expectedVersion} during ${stage}. Last observation: ${JSON.stringify(lastObservation)}.`,
  );
}

function readInstalledExecutableIdentity(target) {
  const escapedTarget = target.replaceAll("'", "''");
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$item = Get-Item -LiteralPath '${escapedTarget}' -ErrorAction Stop
[ordered]@{
  fileVersion = [string]$item.VersionInfo.FileVersion
  bytes = [long]$item.Length
  lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('O')
} | ConvertTo-Json -Compress`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 5_000 },
  );

  if (result.status !== 0) {
    return { status: existsSync(target) ? 'unreadable' : 'missing' };
  }

  try {
    const parsed = JSON.parse(result.stdout.trim());
    if (
      typeof parsed.fileVersion !== 'string' ||
      !Number.isSafeInteger(parsed.bytes) ||
      typeof parsed.lastWriteTimeUtc !== 'string'
    ) {
      return { status: 'unreadable' };
    }
    return {
      status: 'observed',
      fileVersion: parsed.fileVersion.trim(),
      bytes: parsed.bytes,
      lastWriteTimeUtc: parsed.lastWriteTimeUtc,
    };
  } catch {
    return { status: 'unreadable' };
  }
}

async function waitForScopedUninstall(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = scopedInventory();
    if (
      !current.installDirectory &&
      !current.startMenuShortcut &&
      !current.desktopShortcut &&
      !current.uninstallEntry &&
      current.processCount === 0
    ) {
      return;
    }
    await delay(250);
  }
  throw new Error(
    `Acceptance uninstall did not finish scoped cleanup: ${JSON.stringify(scopedInventory())}`,
  );
}

async function waitForFile(directory, pattern, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const file = (await readdir(directory)).find((entry) => pattern.test(entry));
    if (file && !file.endsWith('.crdownload')) return path.join(directory, file);
    await delay(200);
  }
  throw new Error(`Timed out waiting for exported backup in ${directory}.`);
}

async function waitForNewFile(directory, before, pattern, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const file = (await readdir(directory)).find(
      (entry) => !before.has(entry) && pattern.test(entry) && !entry.endsWith('.crdownload'),
    );
    if (file) return path.join(directory, file);
    await delay(200);
  }
  throw new Error(`Timed out waiting for a newly exported ${pattern} artifact.`);
}

async function click(cdp, label) {
  const value = JSON.stringify(label);
  await waitFor(
    cdp,
    `[...document.querySelectorAll("button")].some(button => (button.textContent?.trim() === ${value} || button.getAttribute("aria-label") === ${value}) && !button.disabled)`,
  );
  await evaluate(
    cdp,
    `(() => {
      const button = [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === ${value} || item.getAttribute("aria-label") === ${value});
      if (!button || button.disabled) throw new Error("Button unavailable: " + ${value});
      button.click();
    })()`,
  );
}

async function clickLink(cdp, label) {
  const value = JSON.stringify(label);
  await waitFor(
    cdp,
    `[...document.querySelectorAll("a")].some(link => link.textContent?.trim() === ${value})`,
  );
  await evaluate(
    cdp,
    `(() => {
      const link = [...document.querySelectorAll("a")].find(item => item.textContent?.trim() === ${value});
      if (!link) throw new Error("Link unavailable: " + ${value});
      link.click();
    })()`,
  );
}

async function setAriaValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => {
      const input=document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) throw new Error("Input unavailable");
      const prototype=input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`,
  );
}

async function selectOption(cdp, label, text) {
  await evaluate(cdp, selectOptionExpression(label, text));
}

async function enterOrthographicParcelEdit(cdp) {
  await click(cdp, 'Enter orthographic 2D north up');
  await waitFor(
    cdp,
    `(() => {
      const input = document.querySelector('[aria-label="Vertex 1 x"]');
      return input instanceof HTMLInputElement && !input.disabled;
    })()`,
  );
}

async function selectFirstOption(cdp, label, prefix) {
  await evaluate(
    cdp,
    `(() => {
      const select=document.querySelector('select[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      const option=[...select.options].find(item => item.textContent?.trim().startsWith(${JSON.stringify(prefix)}));
      if (!option) throw new Error("Prefixed option unavailable");
      select.value=option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`,
  );
}

async function waitFor(cdp, predicate, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(cdp, `Boolean(${predicate})`)) return;
    } catch {
      // Renderer may still be starting.
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${predicate}.`);
}

async function evaluate(cdp, expression) {
  const response = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails)
    throw new Error(
      response.exceptionDetails.exception?.description ?? response.exceptionDetails.text,
    );
  return response.result.value;
}

async function waitForTargets(port, child, stderr) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Application exited before startup. ${stderr()}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = await response.json();
        if (targets.length) return targets;
      }
    } catch {
      // Debug endpoint is not listening yet.
    }
    await delay(100);
  }
  throw new Error(`Application startup timed out. ${stderr()}`);
}

async function availablePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('No debug port.'));
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function connectCdp(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('CDP connection timed out.')), 10_000);
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timeout);
        resolve();
      },
      { once: true },
    );
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timeout);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  return {
    call(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP call timed out: ${method}`));
        }, 20_000);
        pending.set(id, { resolve, reject, timeout });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    async close() {
      if (socket.readyState === WebSocket.CLOSED) return;
      socket.close();
      await new Promise((resolve) => {
        socket.addEventListener('close', resolve, { once: true });
        setTimeout(resolve, 1_000);
      });
    },
  };
}
