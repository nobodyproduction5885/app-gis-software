import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertExpectedDefaultProfile,
  closeTrackedApplication,
  createIsolatedProfile,
  finalizeWithPrimary,
  guardSpawnedApplicationStartup,
  removeOwnedProfile,
} from './packaged-runner-safety.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable =
  process.env.LAND_TERRAIN_PACKAGED_EXECUTABLE ??
  path.join(repositoryRoot, 'release-artifacts', 'win-unpacked', 'Land Terrain Workspace.exe');
const terrainFixture = path.join(
  repositoryRoot,
  'tests',
  'fixtures',
  'geotiff',
  'projected-real.tif',
);

if (process.platform !== 'win32') {
  throw new Error('The packaged persistence smoke is Windows-only.');
}
if (!existsSync(executable)) {
  throw new Error(`Packaged executable not found: ${executable}`);
}
if (!existsSync(terrainFixture)) {
  throw new Error(`GeoTIFF fixture not found: ${terrainFixture}`);
}

const suppliedProfile = process.env.LAND_TERRAIN_PACKAGED_PROFILE;
const useDefaultProfile = process.env.LAND_TERRAIN_USE_DEFAULT_PROFILE === '1';
const expectedDefaultProfile = process.env.LAND_TERRAIN_EXPECTED_DEFAULT_PROFILE;
const expectedProjectSchema = Number(process.env.LAND_TERRAIN_EXPECTED_PROJECT_SCHEMA ?? '6');
const expectedMigrationHistory =
  process.env.LAND_TERRAIN_EXPECTED_MIGRATION_HISTORY ?? '2->3|3->4|4->5|5->6';
if (![3, 4, 5, 6].includes(expectedProjectSchema)) {
  throw new Error('Packaged smoke expected project schema must be 3, 4, 5, or 6.');
}
if (suppliedProfile && useDefaultProfile) {
  throw new Error('Choose either a supplied profile or the packaged application default profile.');
}
assertExpectedDefaultProfile({
  useDefault: useDefaultProfile,
  expectedPath: expectedDefaultProfile,
});
const profileLease = await createIsolatedProfile({
  suppliedPath: suppliedProfile,
  useDefault: useDefaultProfile,
  temporaryRoot: tmpdir(),
  prefix: 'land-terrain-package-smoke-',
  preserve: process.env.LAND_TERRAIN_PRESERVE_PROFILE === '1',
});
const profile = profileLease.path;
const evidence = {
  profile: useDefaultProfile ? 'default-application-identity' : 'run-owned-isolated-profile',
  schemaUpgrade: {},
  classifiedEntries: {},
  firstLaunch: {},
  secondLaunch: {},
};

let runError = null;
try {
  logStep('schema-2 seed launch');
  const seed = await launchPackaged(profile);
  let seedError = null;
  try {
    await waitFor(seed.cdp, `document.body?.innerText.includes("No project open")`);
    await click(seed.cdp, 'New Project');
    await setLabeledValue(seed.cdp, 'Project name', 'Packaged schema 2 upgrade project');
    await click(seed.cdp, 'Create Project');
    await click(seed.cdp, 'Load sample');
    await setAriaValue(seed.cdp, 'Vertical exaggeration', '2');
    await click(seed.cdp, 'Save');
    await waitFor(seed.cdp, `document.body.innerText.includes("Project saved locally.")`);
    evidence.schemaUpgrade.seed = await downgradeProjectToSchema2(
      seed.cdp,
      'Packaged schema 2 upgrade project',
    );
    logStep('exact schema-2 project representation seeded');
  } catch (error) {
    seedError = error;
    throw error;
  } finally {
    await finalizeLaunch(seed, seedError, 'schema-2 seed launch');
    logStep('schema-2 seed launch closed');
  }
  if (useDefaultProfile && expectedDefaultProfile && !existsSync(expectedDefaultProfile)) {
    throw new Error(
      'Packaged application did not use the expected default application-data identity.',
    );
  }

  logStep('launch 1');
  const first = await launchPackaged(profile);
  let firstError = null;
  try {
    logStep('launch 1 renderer connected');
    const minimumDesktopLayout = await verifyMinimumDesktopLayout(first.cdp);
    await waitFor(
      first.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Requires newer app version: Packaged future project")`,
    );
    await waitFor(
      first.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Corrupt: Packaged malformed project")`,
    );
    await selectLabeledOption(
      first.cdp,
      'Local projects',
      'Requires newer app version: Packaged future project',
    );
    await waitFor(
      first.cdp,
      `document.body.innerText.includes("Requires newer app version: Packaged future project")`,
    );
    const futureDeleteAvailable = await evaluate(
      first.cdp,
      `[...document.querySelectorAll("button")].some(button => button.textContent?.trim() === "Delete Corrupt Entry")`,
    );
    if (futureDeleteAvailable) {
      throw new Error('Unsupported future project exposed the corrupt-entry deletion action.');
    }
    await click(first.cdp, 'Open Local Project');
    await waitFor(first.cdp, `document.body.innerText.includes("is not supported")`);
    const futureAfterOpen = await storedRawRecordEvidence(
      first.cdp,
      evidence.schemaUpgrade.seed.futureProjectId,
    );
    if (futureAfterOpen.serialized !== evidence.schemaUpgrade.seed.futureSerialized) {
      throw new Error('Opening an unsupported future project modified its IndexedDB record.');
    }
    await selectLabeledOption(first.cdp, 'Local projects', 'Corrupt: Packaged malformed project');
    await waitFor(
      first.cdp,
      `[...document.querySelectorAll("button")].some(button => button.textContent?.trim() === "Delete Corrupt Entry")`,
    );
    evidence.classifiedEntries.firstLaunch = {
      futureLabel: 'Requires newer app version: Packaged future project',
      corruptLabel: 'Corrupt: Packaged malformed project',
      futureDeleteAvailable,
      futurePreserved: true,
      corruptDeleteAvailable: true,
    };
    await waitFor(
      first.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Packaged schema 2 upgrade project")`,
    );
    await selectLabeledOption(first.cdp, 'Local projects', 'Packaged schema 2 upgrade project');
    await click(first.cdp, 'Open Local Project');
    await waitFor(
      first.cdp,
      `document.body.innerText.includes("Opened Packaged schema 2 upgrade project.")`,
    );
    evidence.schemaUpgrade.opened = await storedProjectEvidence(
      first.cdp,
      evidence.schemaUpgrade.seed.projectId,
    );
    if (
      evidence.schemaUpgrade.opened.schemaVersion !== expectedProjectSchema ||
      evidence.schemaUpgrade.opened.sourceSchemaVersion !== 2 ||
      evidence.schemaUpgrade.opened.migrationHistory !== expectedMigrationHistory ||
      evidence.schemaUpgrade.opened.layerIds !== evidence.schemaUpgrade.seed.layerIds ||
      evidence.schemaUpgrade.opened.verticalExaggeration !== 2 ||
      evidence.schemaUpgrade.opened.projectCountForId !== 1
    ) {
      throw new Error(
        `Packaged schema-2 migration was not equivalent: ${JSON.stringify(evidence.schemaUpgrade)}`,
      );
    }
    logStep(
      `schema-2 project listed, opened, and atomically stored as schema ${expectedProjectSchema}`,
    );

    await click(first.cdp, 'New Project');
    await setLabeledValue(first.cdp, 'Project name', 'Packaged persistence project');
    await setLabeledValue(
      first.cdp,
      'Description',
      'Two-launch packaged application persistence acceptance',
    );
    await click(first.cdp, 'Create Project');
    await waitFor(first.cdp, `document.body.innerText.includes("Packaged persistence project")`);

    await setFileInput(first.cdp, 'Choose terrain file', terrainFixture);
    await waitFor(first.cdp, `document.body.innerText.includes("Imported projected-real")`);
    logStep('launch 1 projected GeoTIFF imported');
    await click(first.cdp, 'Fill Elevation Gaps');
    await waitFor(
      first.cdp,
      `document.body.innerText.includes("Elevation-gap interpolation preview")`,
    );
    await click(first.cdp, 'Preview');
    await waitFor(first.cdp, `document.body.innerText.includes("Preview ready:")`);
    await click(first.cdp, 'Commit Derived Layer');
    await waitFor(
      first.cdp,
      `document.body.innerText.includes("Committed exact iterative-four-neighbor-mean preview")`,
    );
    logStep('launch 1 derived terrain created');
    await click(first.cdp, 'Orthographic 2D');
    await setAriaValue(first.cdp, 'Vertical exaggeration', '2');
    await selectLabeledOption(first.cdp, 'Terrain color ramp', 'High contrast');
    await setCheckbox(first.cdp, 'Wireframe', true);
    await setCheckbox(first.cdp, 'Grid visibility', false);
    await setAriaValue(first.cdp, 'Terrain opacity', '0.8');
    await setAriaValue(first.cdp, 'Parcel overlay opacity', '0.7');
    await click(first.cdp, 'Fit Terrain');
    await click(first.cdp, 'Reset View');
    await click(first.cdp, 'North Up');
    await probeCanvasCenter(first.cdp);
    await waitFor(first.cdp, `document.body.innerText.includes("Source cell:")`);
    logStep('launch 1 viewer preferences and probe exercised');

    await click(first.cdp, 'Parcels');
    await click(first.cdp, 'Add Parcel');
    await setLabeledValue(first.cdp, 'Name', 'Packaged North Field');
    await setLabeledValue(
      first.cdp,
      'Closed polygon coordinate rows (x, y)',
      '500005, 4499995\n500055, 4499995\n500055, 4499975\n500005, 4499975\n500005, 4499995',
    );
    await click(first.cdp, 'Save Parcel');
    await waitFor(first.cdp, `document.body.innerText.includes("Packaged North Field")`);
    await click(first.cdp, 'Select');
    const selectedOnFirstLaunch = await evaluate(
      first.cdp,
      `document.body.innerText.includes("Deselect")`,
    );
    logStep('launch 1 parcel created');

    await click(first.cdp, 'Land records');
    await click(first.cdp, 'Add Observation');
    await setLabeledValue(first.cdp, 'Title', 'Packaged observation');
    await setLabeledValue(first.cdp, 'Content', 'Observed during packaged acceptance.');
    await selectLabeledOption(first.cdp, 'Linked parcel (optional)', 'Packaged North Field');
    await click(first.cdp, 'Save observation');
    await waitFor(first.cdp, `document.body.innerText.includes("Packaged observation")`);

    await click(first.cdp, 'Add Note');
    await setLabeledValue(first.cdp, 'Title', 'Packaged note');
    await setLabeledValue(first.cdp, 'Content', 'Saved across application launches.');
    await selectLabeledOption(first.cdp, 'Linked parcel (optional)', 'Packaged North Field');
    await click(first.cdp, 'Save note');

    await click(first.cdp, 'Add Work Item');
    await setLabeledValue(first.cdp, 'Title', 'Packaged work item');
    await setLabeledValue(first.cdp, 'Description', 'Verify local persistence.');
    await selectLabeledOption(first.cdp, 'Linked parcel (optional)', 'Packaged North Field');
    await click(first.cdp, 'Save work item');
    await waitFor(first.cdp, `document.body.innerText.includes("Packaged work item")`);
    logStep('launch 1 linked records created');

    await click(first.cdp, 'Add Legacy Reference');
    await setLabeledValue(first.cdp, 'Filename', 'north-field-photo.jpg');
    await setLabeledValue(first.cdp, 'Media type', 'image/jpeg');
    await setLabeledValue(first.cdp, 'Declared byte size', '2048');
    await selectLabeledOption(first.cdp, 'Linked record type', 'observation');
    await selectLabeledOption(first.cdp, 'Linked record', 'Packaged observation');
    await setLabeledValue(first.cdp, 'Description', 'Metadata-only field photo reference.');
    await setLabeledValue(first.cdp, 'Reference location (optional)', 'camera-roll://north-field');
    await click(first.cdp, 'Save Attachment Metadata');
    await waitFor(first.cdp, `document.body.innerText.includes("north-field-photo.jpg")`);
    logStep('launch 1 linked attachment metadata created');

    await click(first.cdp, 'Save');
    await waitFor(first.cdp, `document.body.innerText.includes("Project saved locally.")`);
    const recordEvidence = await projectEvidence(first.cdp);
    await click(first.cdp, 'Terrain');
    await waitFor(first.cdp, `document.body.innerText.includes("Terrain workspace")`);
    await probeCanvasCenter(first.cdp);
    await waitFor(first.cdp, `document.body.innerText.includes("Source cell:")`);
    evidence.firstLaunch = {
      ...recordEvidence,
      ...(await viewerEvidence(first.cdp)),
      minimumDesktopLayout,
      selectedParcelRestored: selectedOnFirstLaunch,
    };
    logStep('launch 1 state saved and verified');
  } catch (error) {
    firstError = error;
    throw error;
  } finally {
    await finalizeLaunch(first, firstError, 'launch 1');
    logStep('launch 1 closed');
  }

  logStep('launch 2');
  const second = await launchPackaged(profile);
  let secondError = null;
  try {
    logStep('launch 2 renderer connected');
    const minimumDesktopLayout = await verifyMinimumDesktopLayout(second.cdp);
    evidence.schemaUpgrade.reopened = await storedProjectEvidence(
      second.cdp,
      evidence.schemaUpgrade.seed.projectId,
    );
    await waitFor(
      second.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Requires newer app version: Packaged future project")`,
    );
    await waitFor(
      second.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Corrupt: Packaged malformed project")`,
    );
    const futureAfterRelaunch = await storedRawRecordEvidence(
      second.cdp,
      evidence.schemaUpgrade.seed.futureProjectId,
    );
    if (futureAfterRelaunch.serialized !== evidence.schemaUpgrade.seed.futureSerialized) {
      throw new Error('Unsupported future project changed across packaged relaunches.');
    }
    evidence.classifiedEntries.secondLaunch = {
      futureLabel: 'Requires newer app version: Packaged future project',
      corruptLabel: 'Corrupt: Packaged malformed project',
      futurePreserved: true,
    };
    if (
      evidence.schemaUpgrade.reopened.schemaVersion !== expectedProjectSchema ||
      evidence.schemaUpgrade.reopened.migrationHistory !== expectedMigrationHistory ||
      evidence.schemaUpgrade.reopened.projectCountForId !== 1
    ) {
      throw new Error(
        `Migrated schema-${expectedProjectSchema} project did not persist across relaunch: ${JSON.stringify(evidence.schemaUpgrade)}`,
      );
    }
    await waitFor(
      second.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Packaged persistence project")`,
    );
    await selectLabeledOption(second.cdp, 'Local projects', 'Packaged persistence project');
    await click(second.cdp, 'Open Local Project');
    await waitFor(
      second.cdp,
      `document.body.innerText.includes("Opened Packaged persistence project.")`,
    );
    await click(second.cdp, 'Parcels');
    await waitFor(second.cdp, `document.body.innerText.includes("Packaged North Field")`);
    const selectedOnSecondLaunch = await evaluate(
      second.cdp,
      `document.body.innerText.includes("Deselect")`,
    );
    await click(second.cdp, 'Land records');
    await waitFor(second.cdp, `document.body.innerText.includes("Packaged work item")`);
    const recordEvidence = await projectEvidence(second.cdp);
    await click(second.cdp, 'Terrain');
    await waitFor(second.cdp, `document.body.innerText.includes("Terrain workspace")`);
    await click(second.cdp, 'Perspective 3D');
    await click(second.cdp, 'Orthographic 2D');
    // A visible parcel overlay intentionally owns its hit before the terrain probe.
    // Hide it for the probe, then restore it so this smoke validates both paths
    // without depending on a camera pixel that happens not to cross the parcel.
    await setCheckbox(second.cdp, 'Parcel overlay visibility', false);
    await probeCanvasCenter(second.cdp);
    await waitFor(second.cdp, `document.body.innerText.includes("Source cell:")`);
    await setCheckbox(second.cdp, 'Parcel overlay visibility', true);
    await click(second.cdp, 'Save');
    await waitFor(second.cdp, `document.body.innerText.includes("Project saved locally.")`);
    evidence.secondLaunch = {
      ...recordEvidence,
      ...(await viewerEvidence(second.cdp)),
      minimumDesktopLayout,
      selectedParcelRestored: selectedOnSecondLaunch,
    };
    logStep('launch 2 state restored and verified');
  } catch (error) {
    secondError = error;
    throw error;
  } finally {
    await finalizeLaunch(second, secondError, 'launch 2');
    logStep('launch 2 closed');
  }

  const equivalent =
    evidence.firstLaunch.projectName === evidence.secondLaunch.projectName &&
    evidence.firstLaunch.layerOptions === evidence.secondLaunch.layerOptions &&
    evidence.firstLaunch.activeLayer === evidence.secondLaunch.activeLayer &&
    evidence.firstLaunch.viewMode === evidence.secondLaunch.viewMode &&
    evidence.firstLaunch.verticalExaggeration === evidence.secondLaunch.verticalExaggeration &&
    evidence.firstLaunch.colorRamp === evidence.secondLaunch.colorRamp &&
    evidence.firstLaunch.wireframe === evidence.secondLaunch.wireframe &&
    evidence.firstLaunch.gridVisible === evidence.secondLaunch.gridVisible &&
    evidence.firstLaunch.minimumDesktopLayout.noHorizontalOverflow &&
    evidence.secondLaunch.minimumDesktopLayout.noHorizontalOverflow &&
    evidence.secondLaunch.selectedParcelRestored &&
    evidence.secondLaunch.parcelOverlayRendered &&
    evidence.secondLaunch.inspectorLocked &&
    evidence.secondLaunch.parcelRestored &&
    evidence.secondLaunch.recordsRestored &&
    evidence.secondLaunch.attachmentRestored;
  if (!equivalent) {
    throw new Error(`Packaged project state was not equivalent: ${JSON.stringify(evidence)}`);
  }

  const printable = structuredClone(evidence);
  if (printable.schemaUpgrade?.seed) delete printable.schemaUpgrade.seed.futureSerialized;
  console.log(JSON.stringify({ ...printable, equivalent, cleanExit: true }, null, 2));
} catch (error) {
  runError = error;
}
await finalizeWithPrimary(
  runError,
  [{ name: 'run-owned profile cleanup', run: () => removeOwnedProfile(profileLease) }],
  'Packaged persistence smoke',
);

async function finalizeLaunch(application, primaryError, label) {
  await finalizeWithPrimary(
    primaryError,
    [{ name: 'application close', run: () => application.close() }],
    `Packaged persistence ${label}`,
  );
}

async function launchPackaged(userDataDirectory) {
  const port = await availablePort();
  const profileArguments = userDataDirectory ? [`--user-data-dir=${userDataDirectory}`] : [];
  const child = spawn(
    executable,
    [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...profileArguments],
    {
      cwd: repositoryRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false,
    },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const cdp = await guardSpawnedApplicationStartup({
    child,
    executable,
    label: 'Packaged persistence application',
    start: async () => {
      const targets = await waitForTargets(port, child, () => stderr);
      const pageTarget = targets.find((target) => target.type === 'page');
      if (!pageTarget) throw new Error(`No packaged renderer target became available. ${stderr}`);
      return connectCdp(pageTarget.webSocketDebuggerUrl);
    },
  });

  return {
    cdp,
    async close() {
      await cdp.call('Page.close', {}, 5_000).catch(() => undefined);
      await closeTrackedApplication({
        child,
        executable,
        closeTransport: () => cdp.close(),
        requestWindowClose: false,
        timeoutMs: 30_000,
        label: 'Packaged persistence application',
      });
      const exitCode = child.exitCode;
      if (exitCode !== 0 && exitCode !== null) {
        throw new Error(`Packaged application exited with code ${exitCode}. ${stderr}`);
      }
    },
  };
}

async function projectEvidence(cdp) {
  return evaluate(
    cdp,
    `(() => {
      const projectName = document.querySelector('[aria-label="Project workspace"] strong')?.textContent ?? "";
      const layerSelect = document.querySelector('select[aria-label="Active terrain layer"]');
      const layerOptions = layerSelect ? [...layerSelect.options].map(option => option.textContent).join("|") : "";
      const activeLayer = layerSelect?.selectedOptions[0]?.textContent ?? "";
      const body = document.body.innerText;
      return {
        projectName,
        layerOptions,
        activeLayer,
        parcelRestored: body.includes("Packaged North Field"),
        recordsRestored: ["Packaged observation", "Packaged note", "Packaged work item"].every(value => body.includes(value)),
        attachmentRestored: ["north-field-photo.jpg", "Linked observation: Packaged observation", "camera-roll://north-field"].every(value => body.includes(value)),
      };
    })()`,
  );
}

async function viewerEvidence(cdp) {
  return evaluate(
    cdp,
    `(() => {
      const value = label => document.querySelector('[aria-label="' + CSS.escape(label) + '"]');
      const pressedMode = [...document.querySelectorAll('button[aria-pressed="true"]')]
        .find(button => ["Perspective 3D", "Orthographic 2D"].includes(button.textContent?.trim() ?? ""));
      const body = document.body.innerText;
      return {
        viewMode: pressedMode?.textContent?.trim() ?? "",
        verticalExaggeration: value("Vertical exaggeration")?.value ?? "",
        colorRamp: value("Terrain color ramp")?.value ?? "",
        wireframe: Boolean(value("Wireframe")?.checked),
        gridVisible: Boolean(value("Grid visibility")?.checked),
        terrainOpacity: value("Terrain opacity")?.value ?? "",
        parcelOverlayOpacity: value("Parcel overlay opacity")?.value ?? "",
        parcelOverlayRendered: /including [1-9][0-9,]* parcel and [0-9][0-9,]* operational overlay vertices/.test(body),
        inspectorLocked: body.includes("Locked terrain cell") && body.includes("Source cell:"),
      };
    })()`,
  );
}

async function verifyMinimumDesktopLayout(cdp) {
  await waitFor(cdp, `document.documentElement !== null && document.body !== null`);
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: 1024,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(100);
  const result = await evaluate(
    cdp,
    `(() => ({
      viewport: window.innerWidth + "x" + window.innerHeight,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      noHorizontalOverflow:
        document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
    }))()`,
  );
  if (!result.noHorizontalOverflow) {
    throw new Error(
      `Horizontal overflow at the supported minimum desktop viewport: ${JSON.stringify(result)}`,
    );
  }
  return result;
}

async function downgradeProjectToSchema2(cdp, projectName) {
  return evaluate(
    cdp,
    `(async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open("land-terrain-workspace");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const current = await new Promise((resolve, reject) => {
        const transaction = database.transaction("projects", "readonly");
        const request = transaction.objectStore("projects").getAll();
        request.onsuccess = () => resolve(request.result.find(project => project.name === ${JSON.stringify(projectName)}));
        request.onerror = () => reject(request.error);
      });
      if (!current) throw new Error("Could not find the packaged schema-2 seed project.");
      const legacy = {
        ...current,
        schemaVersion: 2,
        sourceSchemaVersion: 2,
        settings: {
          verticalExaggeration: current.settings.verticalExaggeration,
          selectedParcelId: current.settings.selectedParcelId
        },
        migrationHistory: []
      };
      const future = {
        ...current,
        id: "packaged-future-project",
        name: "Packaged future project",
        schemaVersion: 7
      };
      const malformed = {
        ...legacy,
        id: "packaged-malformed-project",
        name: "Packaged malformed project",
        terrainLayers: [],
        activeTerrainLayerId: legacy.activeTerrainLayerId
      };
      await new Promise((resolve, reject) => {
        const transaction = database.transaction("projects", "readwrite");
        transaction.objectStore("projects").put(legacy);
        transaction.objectStore("projects").put(future);
        transaction.objectStore("projects").put(malformed);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      database.close();
      return {
        projectId: legacy.id,
        schemaVersion: legacy.schemaVersion,
        layerIds: legacy.terrainLayers.map(layer => layer.id).join("|"),
        terrainFingerprints: legacy.terrainLayers.map(layer => layer.source.fingerprint).join("|"),
        activeTerrainLayerId: legacy.activeTerrainLayerId,
        verticalExaggeration: legacy.settings.verticalExaggeration,
        futureProjectId: future.id,
        futureSerialized: JSON.stringify(future),
        malformedProjectId: malformed.id
      };
    })()`,
  );
}

async function storedRawRecordEvidence(cdp, projectId) {
  return evaluate(
    cdp,
    `(async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open("land-terrain-workspace");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const project = await new Promise((resolve, reject) => {
        const transaction = database.transaction("projects", "readonly");
        const request = transaction.objectStore("projects").get(${JSON.stringify(projectId)});
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      if (!project) throw new Error("Stored classified project was not found.");
      return { schemaVersion: project.schemaVersion, serialized: JSON.stringify(project) };
    })()`,
  );
}

async function storedProjectEvidence(cdp, projectId) {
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
      const matches = projects.filter(project => project.id === ${JSON.stringify(projectId)});
      const project = matches[0];
      if (!project) throw new Error("Migrated packaged project was not found.");
      return {
        schemaVersion: project.schemaVersion,
        sourceSchemaVersion: project.sourceSchemaVersion,
        migrationHistory: project.migrationHistory.map(entry => entry.fromVersion + "->" + entry.toVersion).join("|"),
        layerIds: project.terrainLayers.map(layer => layer.id).join("|"),
        terrainFingerprints: project.terrainLayers.map(layer => layer.source.fingerprint).join("|"),
        activeTerrainLayerId: project.activeTerrainLayerId,
        verticalExaggeration: project.settings.verticalExaggeration,
        viewMode: project.settings.viewMode,
        gridVisible: project.settings.gridVisible,
        projectCountForId: matches.length
      };
    })()`,
  );
}

async function click(cdp, text) {
  const expected = JSON.stringify(text);
  await waitFor(
    cdp,
    `[...document.querySelectorAll('button')].some(candidate => (candidate.textContent?.trim() ?? "") === ${expected} || candidate.getAttribute('aria-label') === ${expected})`,
  );
  await evaluate(
    cdp,
    `(() => {
      const expected = ${expected};
      const candidates = [...document.querySelectorAll('button')];
      const button = candidates.find(candidate => {
        const value = candidate.textContent?.trim() ?? "";
        return value === expected || candidate.getAttribute('aria-label') === expected;
      });
      if (!button) throw new Error("Button not found: " + expected);
      if (button.disabled) throw new Error("Button is disabled: " + expected);
      button.click();
      return true;
    })()`,
  );
}

async function setLabeledValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => {
      const labelText = ${JSON.stringify(label)};
      const value = ${JSON.stringify(value)};
      const labels = [...document.querySelectorAll('label')];
      const targetLabel = labels.find(item => item.textContent?.trim() === labelText);
      const input = targetLabel?.htmlFor ? document.getElementById(targetLabel.htmlFor) : null;
      if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
        throw new Error("Labeled input not found: " + labelText);
      }
      const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return input.value;
    })()`,
  );
}

async function setAriaValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => {
      const input = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(input instanceof HTMLInputElement)) throw new Error("Input not found: " + ${JSON.stringify(label)});
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return input.value;
    })()`,
  );
}

async function setCheckbox(cdp, label, checked) {
  await evaluate(
    cdp,
    `(() => {
      const input = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(input instanceof HTMLInputElement) || input.type !== "checkbox") {
        throw new Error("Checkbox not found: " + ${JSON.stringify(label)});
      }
      if (input.checked !== ${JSON.stringify(checked)}) input.click();
      return input.checked;
    })()`,
  );
}

async function probeCanvasCenter(cdp) {
  for (const [xRatio, yRatio] of [
    [0.5, 0.5],
    [0.35, 0.5],
    [0.65, 0.5],
    [0.5, 0.35],
    [0.5, 0.65],
    [0.4, 0.4],
    [0.6, 0.6],
  ]) {
    await evaluate(
      cdp,
      `(() => {
        const canvas = document.querySelector('canvas[aria-label^="Interactive terrain surface"]');
        if (!(canvas instanceof HTMLCanvasElement)) throw new Error("Terrain canvas not found.");
        const rect = canvas.getBoundingClientRect();
        const init = {
          bubbles: true,
          clientX: rect.left + rect.width * ${xRatio},
          clientY: rect.top + rect.height * ${yRatio}
        };
        canvas.dispatchEvent(new PointerEvent("pointermove", init));
        canvas.dispatchEvent(new PointerEvent("click", init));
        return true;
      })()`,
    );
    await delay(100);
    if (await evaluate(cdp, `document.body.innerText.includes("Locked terrain cell")`)) return;
  }
  throw new Error('Could not lock a terrain cell through the packaged viewer canvas.');
}

async function selectLabeledOption(cdp, label, optionText) {
  await evaluate(
    cdp,
    `(() => {
      const labelText = ${JSON.stringify(label)};
      const optionText = ${JSON.stringify(optionText)};
      let select = document.querySelector('select[aria-label="' + CSS.escape(labelText) + '"]');
      if (!select) {
        const targetLabel = [...document.querySelectorAll('label')].find(item => item.textContent?.trim() === labelText);
        select = targetLabel?.htmlFor ? document.getElementById(targetLabel.htmlFor) : null;
      }
      if (!(select instanceof HTMLSelectElement)) throw new Error("Select not found: " + labelText);
      const option = [...select.options].find(item => item.textContent?.trim() === optionText);
      if (!option) throw new Error("Option not found: " + optionText);
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    })()`,
  );
}

async function setFileInput(cdp, ariaLabel, filename) {
  const documentNode = await cdp.call('DOM.getDocument', { depth: -1, pierce: true });
  const match = await cdp.call('DOM.querySelector', {
    nodeId: documentNode.root.nodeId,
    selector: `input[aria-label="${ariaLabel}"]`,
  });
  if (!match.nodeId) throw new Error(`File input not found: ${ariaLabel}`);
  await cdp.call('DOM.setFileInputFiles', {
    nodeId: match.nodeId,
    files: [filename],
  });
}

async function waitFor(cdp, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(cdp, `Boolean(${predicate})`)) return;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${predicate}. ${lastError ?? ''}`);
}

async function evaluate(cdp, expression) {
  const response = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        'Renderer evaluation failed.',
    );
  }
  return response.result.value;
}

async function waitForTargets(port, child, readStderr) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Packaged application exited before startup. ${readStderr()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = await response.json();
        if (targets.length > 0) return targets;
      }
    } catch {
      // The debugging endpoint is not listening yet.
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for packaged application startup. ${readStderr()}`);
}

async function availablePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a debugging port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function logStep(message) {
  console.log(`[package-persistence-smoke] ${message}`);
}

async function connectCdp(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('CDP WebSocket connection timed out.')),
      10_000,
    );
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timeout);
        resolve();
      },
      { once: true },
    );
    socket.addEventListener(
      'error',
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
      { once: true },
    );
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
  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error('CDP connection closed.'));
    }
    pending.clear();
  });

  return {
    call(method, params = {}, timeoutMs = 15_000) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP call timed out: ${method}`));
        }, timeoutMs);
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
