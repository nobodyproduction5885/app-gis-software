import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertEquivalentStoredEvidence,
  assertOfflineLaunchQuiet,
  buildStoredProjectEvidence,
  canonicalSerialize,
  deriveOfflineRequestEvidence,
  offlineGuardOrigins,
} from './usgs-smoke-evidence.mjs';
import {
  assertNoExistingExactExecutable,
  closeTrackedApplication,
  createIsolatedProfile,
  finalizeWithPrimary,
  guardSpawnedApplicationStartup,
  removeOwnedProfile,
} from './packaged-runner-safety.mjs';
import { exactExecutableProcessCount } from './application-process-census.mjs';
import { saveNativePdfDialog } from './native-pdf-dialog.mjs';
import {
  bindPointerSnapsToPersistedParcelRing,
  buildParcelGeometryLifecycleEvidence,
} from './parcel-pointer-evidence.mjs';
import {
  bindCommittedInterpolationPreviewEvidence,
  deriveInterpolationCancellationEvidence,
  sourceStateSha256FromProjectBundle,
} from './interpolation-cancellation-evidence.mjs';
import {
  buildReportOrientationCoverage,
  buildReportOrientationEvidence,
  reportOrientationContract,
} from './report-orientation-evidence.mjs';
import { buildUsgsCancellationFixture } from './usgs-cancellation-fixture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = 'fixture';
const executable = path.join(
  root,
  'release-artifacts',
  'win-unpacked',
  'Land Terrain Workspace.exe',
);
const fixtures = path.join(root, 'tests', 'fixtures', 'usgs');
if (process.platform !== 'win32') throw new Error('Packaged USGS smoke is Windows-only.');
if (!existsSync(executable)) throw new Error('Build the unpacked Windows package first.');

const profileLease = await createIsolatedProfile({
  temporaryRoot: tmpdir(),
  prefix: 'land-terrain-package-field-',
});
const profile = profileLease.path;
let outputs;
try {
  outputs = await mkdtemp(path.join(tmpdir(), 'land-terrain-field-outputs-'));
} catch (error) {
  await finalizeWithPrimary(
    error,
    [{ name: 'run-owned profile cleanup', run: () => removeOwnedProfile(profileLease) }],
    'Packaged field-workspace setup',
  );
}
const evidenceDirectory = path.join(root, '.release-evidence');
const expectedOrigin = new Set([
  'https://tnmaccess.nationalmap.gov',
  'https://elevation.nationalmap.gov',
  'https://epqs.nationalmap.gov',
]);
const evidence = {
  schemaVersion: 1,
  sourceSha: gitHead(),
  version: JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  requests: [],
  launches: [],
  project: null,
  fieldWorkspace: {},
  reports: [],
};
let initialStoredEvidence;
let initialFieldEvidence;
let offlineReopenGeometrySha256;
let bundleImportGeometrySha256;
let restoredReopenGeometrySha256;
let launch2OfflineRequests = [];
let launch3OfflineRequests = [];
const acceptanceAoi = { west: '-93.001', south: '44', east: '-93', north: '44.0005' };
const requiredReportOrientationStages = Object.freeze([
  Object.freeze({ stage: 'initial-project', orientation: 'perspective' }),
  Object.freeze({ stage: 'initial-project-grid-up', orientation: 'orthographic-grid-up' }),
  Object.freeze({ stage: 'initial-parcel', orientation: 'orthographic-north-up' }),
  Object.freeze({ stage: 'restored-project', orientation: 'perspective' }),
  Object.freeze({ stage: 'restored-project-grid-up', orientation: 'orthographic-grid-up' }),
  Object.freeze({ stage: 'restored-parcel', orientation: 'orthographic-north-up' }),
]);

let runError = null;
try {
  console.log('[package-field-workspace] launch 1: acquisition, editing, preview, and reports');
  const first = await launch(profile);
  let network;
  let firstError = null;
  try {
    await first.cdp.call('Network.enable');
    network = await installNetworkFixtureInterceptor(first.cdp);
    await waitFor(first.cdp, `document.body?.innerText.includes("No project open")`);
    await delay(250);
    if (network.requests.length) throw new Error('USGS request occurred on application launch.');
    await click(first.cdp, 'New Project');
    await setLabeledValue(first.cdp, 'Project name', 'Packaged field workspace acceptance');
    await click(first.cdp, 'Create Project');
    await click(first.cdp, 'Add USGS Terrain');
    await waitFor(first.cdp, `document.body.innerText.includes("Add official USGS 3DEP terrain")`);
    await setLabeledValue(first.cdp, 'West (WGS84 degrees)', acceptanceAoi.west);
    await setLabeledValue(first.cdp, 'South (WGS84 degrees)', acceptanceAoi.south);
    await setLabeledValue(first.cdp, 'East (WGS84 degrees)', acceptanceAoi.east);
    await setLabeledValue(first.cdp, 'North (WGS84 degrees)', acceptanceAoi.north);
    await click(first.cdp, 'Search official products');
    try {
      await waitFor(
        first.cdp,
        `document.body.innerText.includes("Published products (ranked, never auto-selected)")`,
      );
    } catch (error) {
      const body = await evaluate(first.cdp, 'document.body.innerText');
      throw new Error(
        `Packaged catalog search did not reach results. ${error.message} Requests=${JSON.stringify(network.requests)} UI=${body}`,
      );
    }
    await setLabeledValue(first.cdp, 'Requested output cell size (metres)', '0.2');
    await click(first.cdp, 'Create extract intent');
    if (network.requests.some((request) => request.stage === 'tiff'))
      throw new Error('TIFF download occurred before export preparation approval.');
    await click(first.cdp, 'Approve export preparation');
    await waitFor(
      first.cdp,
      `document.body.innerText.includes("Server-normalized extent") && document.body.innerText.includes("actual spacing")`,
    );
    if (network.requests.some((request) => request.stage === 'tiff'))
      throw new Error('TIFF download occurred before prepared-contract confirmation.');
    await click(first.cdp, 'Confirm prepared extract and download TIFF');
    try {
      await waitFor(
        first.cdp,
        `document.body.innerText.includes("project is now dirty and remains usable offline")`,
        30_000,
      );
    } catch (error) {
      const body = await evaluate(first.cdp, 'document.body.innerText');
      throw new Error(
        `Packaged extract did not import. ${error.message} Requests=${JSON.stringify(network.requests)} UI=${body}`,
      );
    }
    await click(first.cdp, 'Verify point with USGS');
    await waitFor(
      first.cdp,
      `document.body.innerText.includes("not a monumented survey elevation")`,
    );
    await click(first.cdp, 'Close');
    await first.cdp.call('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: outputs,
      eventsEnabled: true,
    });

    evidence.fieldWorkspace.parcel = await exerciseGraphicalParcel(first.cdp);
    evidence.fieldWorkspace.interpolation = await exerciseInterpolationPreview(first.cdp, outputs);
    evidence.reports.push(
      ...(await generateReportArtifacts(
        first,
        'project',
        outputs,
        'initial-project',
        'perspective',
      )),
      ...(await generateReportArtifacts(
        first,
        'project',
        outputs,
        'initial-project-grid-up',
        'orthographic-grid-up',
        false,
      )),
      ...(await generateReportArtifacts(
        first,
        'parcel',
        outputs,
        'initial-parcel',
        'orthographic-north-up',
      )),
    );
    await ensureProjectPersisted(first.cdp);
    initialStoredEvidence = await storedEvidence(first.cdp);
    initialFieldEvidence = await storedFieldEvidence(first.cdp);
    assertPersistedParcelGeometry(
      initialFieldEvidence,
      evidence.fieldWorkspace.parcel.geometrySha256,
      'Initial saved field workspace',
    );
    evidence.project = initialStoredEvidence.summary;
    evidence.launches.push({
      stage: 'initial-save',
      ...initialStoredEvidence.summary,
      fieldSha256: initialFieldEvidence.sha256,
    });
    if (evidence.project.acquisitionCount !== 1 || evidence.project.verificationCount !== 1)
      throw new Error(`USGS provenance was not stored: ${JSON.stringify(evidence.project)}`);
    evidence.requests = network.requests;
    assertRequests(network.requests, network.unexpectedRequests);
    assertConsole(first.consoleMessages);
  } catch (error) {
    firstError = error;
    throw error;
  } finally {
    await finalizeLaunch(first, network, firstError);
  }

  const second = await launch(profile);
  console.log('[package-field-workspace] launch 2: offline reopen and bundle restore');
  let secondOffline;
  let secondError = null;
  try {
    secondOffline = await installOfflineNetworkGuard(second.cdp, 2, mode);
    await waitFor(
      second.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Packaged field workspace acceptance")`,
    );
    await selectOption(second.cdp, 'Local projects', 'Packaged field workspace acceptance');
    await click(second.cdp, 'Open Local Project');
    await waitFor(
      second.cdp,
      `document.body.innerText.includes("Opened Packaged field workspace acceptance")`,
    );
    await waitFor(
      second.cdp,
      `document.querySelector('canvas[aria-label^="Interactive terrain surface"]') !== null`,
    );
    const reopened = await storedEvidence(second.cdp);
    assertEquivalentStoredEvidence(initialStoredEvidence, reopened, 'First offline reopen');
    const reopenedField = await storedFieldEvidence(second.cdp);
    assertEquivalentFieldEvidence(initialFieldEvidence, reopenedField, 'First offline reopen');
    offlineReopenGeometrySha256 = parcelGeometrySha256(reopenedField);
    evidence.launches.push({
      stage: 'offline-reopen',
      ...reopened.summary,
      fieldSha256: reopenedField.sha256,
    });

    await second.cdp.call('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: outputs,
      eventsEnabled: true,
    });
    await click(second.cdp, 'Export Project');
    await clickLink(second.cdp, 'Download prepared bundle');
    const bundle = await waitForBundle(outputs);
    await click(second.cdp, 'Delete Project');
    await waitFor(second.cdp, `document.body.innerText.includes("No project open")`);
    await setFileInput(second.cdp, 'Choose project bundle', bundle);
    await waitFor(
      second.cdp,
      `document.body.innerText.includes("Imported project bundle") || document.body.innerText.includes("Packaged field workspace acceptance")`,
    );
    const imported = await storedEvidence(second.cdp);
    assertEquivalentStoredEvidence(initialStoredEvidence, imported, 'Export/delete/import');
    const importedField = await storedFieldEvidence(second.cdp);
    assertEquivalentFieldEvidence(initialFieldEvidence, importedField, 'Export/delete/import');
    bundleImportGeometrySha256 = parcelGeometrySha256(importedField);
    evidence.launches.push({
      stage: 'bundle-import',
      ...imported.summary,
      fieldSha256: importedField.sha256,
    });
    evidence.fieldWorkspace.bundle = await artifactEvidence(bundle, 'project-bundle');
    launch2OfflineRequests = [...secondOffline.requests];
    assertOfflineLaunchQuiet(
      deriveOfflineRequestEvidence(launch2OfflineRequests, launch3OfflineRequests),
      2,
    );
    assertConsole(second.consoleMessages);
  } catch (error) {
    secondError = error;
    throw error;
  } finally {
    await finalizeLaunch(second, secondOffline, secondError);
  }

  const third = await launch(profile);
  console.log('[package-field-workspace] launch 3: offline restored-project reopen');
  let thirdOffline;
  let thirdError = null;
  try {
    thirdOffline = await installOfflineNetworkGuard(third.cdp, 3, mode);
    await waitFor(
      third.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Packaged field workspace acceptance")`,
    );
    await selectOption(third.cdp, 'Local projects', 'Packaged field workspace acceptance');
    await click(third.cdp, 'Open Local Project');
    await waitFor(
      third.cdp,
      `document.querySelector('canvas[aria-label^="Interactive terrain surface"]') !== null`,
    );
    const restored = await storedEvidence(third.cdp);
    assertEquivalentStoredEvidence(initialStoredEvidence, restored, 'Restored offline reopen');
    const restoredField = await storedFieldEvidence(third.cdp);
    assertEquivalentFieldEvidence(initialFieldEvidence, restoredField, 'Restored offline reopen');
    restoredReopenGeometrySha256 = parcelGeometrySha256(restoredField);
    evidence.launches.push({
      stage: 'restored-offline-reopen',
      ...restored.summary,
      fieldSha256: restoredField.sha256,
    });
    await third.cdp.call('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: outputs,
      eventsEnabled: true,
    });
    evidence.reports.push(
      ...(await generateReportArtifacts(
        third,
        'project',
        outputs,
        'restored-project',
        'perspective',
        false,
      )),
      ...(await generateReportArtifacts(
        third,
        'project',
        outputs,
        'restored-project-grid-up',
        'orthographic-grid-up',
        false,
      )),
      ...(await generateReportArtifacts(
        third,
        'parcel',
        outputs,
        'restored-parcel',
        'orthographic-north-up',
        false,
      )),
    );
    launch3OfflineRequests = [...thirdOffline.requests];
    assertOfflineLaunchQuiet(
      deriveOfflineRequestEvidence(launch2OfflineRequests, launch3OfflineRequests),
      3,
    );
    assertConsole(third.consoleMessages);
  } catch (error) {
    thirdError = error;
    throw error;
  } finally {
    await finalizeLaunch(third, thirdOffline, thirdError);
  }
  const offlineRequests = deriveOfflineRequestEvidence(
    launch2OfflineRequests,
    launch3OfflineRequests,
  );
  evidence.fieldWorkspace.offlineRequests = offlineRequests;
  evidence.fieldWorkspace.reportOrientations = buildReportOrientationCoverage(
    evidence.reports,
    requiredReportOrientationStages,
  );
  evidence.fieldWorkspace.parcel = Object.freeze({
    ...evidence.fieldWorkspace.parcel,
    ...buildParcelGeometryLifecycleEvidence({
      resultingGeometrySha256: evidence.fieldWorkspace.parcel.geometrySha256,
      offlineReopenGeometrySha256,
      bundleImportGeometrySha256,
      restoredReopenGeometrySha256,
    }),
  });
  evidence.fieldWorkspace.equivalentStateSha256 = initialFieldEvidence.sha256;
  evidence.fieldWorkspace.residualProcessCount = exactExecutableProcessCount(executable, {
    label: 'Packaged field-workspace residual-process census',
  });
  if (evidence.fieldWorkspace.residualProcessCount !== 0) {
    throw new Error('Packaged field-workspace smoke left residual application processes.');
  }
  await mkdir(evidenceDirectory, { recursive: true });
  await writeFile(
    path.join(evidenceDirectory, 'package-field-workspace.json'),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  console.log(
    JSON.stringify(
      {
        mode,
        ...evidence,
        offlineRequests,
        equivalent: true,
        cleanExit: true,
      },
      null,
      2,
    ),
  );
} catch (error) {
  runError = error;
}
await finalizeWithPrimary(
  runError,
  [
    { name: 'run-owned profile cleanup', run: () => removeOwnedProfile(profileLease) },
    {
      name: 'field-output cleanup',
      run: () => rm(outputs, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }),
    },
  ],
  'Packaged field-workspace smoke',
);

async function finalizeLaunch(application, network, primaryError) {
  await finalizeWithPrimary(
    primaryError,
    [
      { name: 'network interception disable', run: () => network?.disable?.() },
      { name: 'application close', run: () => application.close() },
      { name: 'fixture network close', run: () => network?.close?.() },
    ],
    'Packaged field-workspace phase',
  );
}

async function exerciseGraphicalParcel(cdp) {
  await click(cdp, 'Parcels');
  await click(cdp, 'Draw Parcel Graphically');
  await waitFor(cdp, `document.body.innerText.includes("Graphical parcel editor")`);
  await enterOrthographicParcelEdit(cdp);
  await addNumericVertex(cdp, 500005, 4499995);
  await click(cdp, 'Cancel');
  await waitFor(cdp, `document.body.innerText.includes("Land parcels")`);
  if (await evaluate(cdp, `document.body.innerText.includes("Parcel 1")`)) {
    throw new Error('Cancelling a graphical parcel draft persisted partial geometry.');
  }

  await click(cdp, 'Draw Parcel Graphically');
  await enterOrthographicParcelEdit(cdp);
  const firstSurface = await measureParcelDrawingSurface(cdp);
  const candidateAbsentBeforePointerMove = await noSnapCandidateVisible(cdp);
  if (!candidateAbsentBeforePointerMove) {
    throw new Error('A snap candidate was visible before the packaged pointer moved.');
  }
  await setCheckboxByText(cdp, 'Active display-grid intersections', true);
  const outsideToleranceObservation = await observeOutsideSnapTolerance(cdp, {
    expectedKind: 'display-grid',
    knownCandidateClientCoordinate: firstSurface.footprintClientPoints[0],
    surfaceCenter: firstSurface.center,
  });
  // Let the visible candidate announcement take its final responsive layout, then
  // remeasure the production SVG before committing any pointer geometry.
  await dispatchPointerMove(
    cdp,
    insetClientPoint(firstSurface.footprintClientPoints[0], firstSurface.center),
  );
  await waitFor(cdp, `document.querySelector('[data-snap-kind="display-grid"]') !== null`);
  const settledFirstSurface = await measureParcelDrawingSurface(cdp);
  const displayGridSnapObservations = [];
  for (let index = 0; index < settledFirstSurface.footprintClientPoints.length; index += 1) {
    displayGridSnapObservations.push(
      await appendSnappedPointerVertex(cdp, {
        expectedKind: 'display-grid',
        rawClientCoordinate: insetClientPoint(
          settledFirstSurface.footprintClientPoints[index],
          settledFirstSurface.center,
        ),
        vertexNumber: index + 1,
      }),
    );
    if (index === 1) {
      await click(cdp, 'Close polygon');
      await waitFor(cdp, `document.body.innerText.includes("Domain status: invalid")`);
      await click(cdp, 'Undo');
      await click(cdp, 'Draw');
    }
  }
  await click(cdp, 'Close polygon');
  await waitFor(cdp, `document.body.innerText.includes("Domain status: valid")`);
  await clickAria(cdp, 'Parcel vertex 1');
  await click(cdp, 'Insert after selected');
  await waitFor(cdp, `document.body.innerText.includes("Vertices (5)")`);
  await click(cdp, 'Delete selected');
  await waitFor(cdp, `document.body.innerText.includes("Vertices (4)")`);
  await setAriaValue(cdp, 'Polygon delta x', '1');
  await setAriaValue(cdp, 'Polygon delta y', '-1');
  await click(cdp, 'Apply polygon movement');
  await click(cdp, 'Undo');
  await click(cdp, 'Redo');
  await click(cdp, 'Undo');
  await waitFor(cdp, `document.body.innerText.includes("No geometry defects detected")`);
  await click(cdp, 'Save parcel changes');
  await waitFor(cdp, `document.body.innerText.includes("Parcel 1")`);

  await click(cdp, 'Draw Parcel Graphically');
  await enterOrthographicParcelEdit(cdp);
  const existingParcelClientPoints = await measureParcelPathClientPoints(cdp, 'Parcel 1');
  await setCheckboxByText(cdp, 'Existing parcel vertices', true);
  // The existing parcel vertices are also display-grid intersections. Enabling both
  // proves the production priority/tie-break chooses parcel-vertex deterministically.
  await setCheckboxByText(cdp, 'Active display-grid intersections', true);
  await dispatchPointerMove(cdp, existingParcelClientPoints[0]);
  await waitFor(cdp, `document.querySelector('[data-snap-kind="parcel-vertex"]') !== null`);
  const settledExistingParcelClientPoints = await measureParcelPathClientPoints(cdp, 'Parcel 1');
  const parcelVertexSnapObservations = [];
  for (let index = 0; index < settledExistingParcelClientPoints.length; index += 1) {
    parcelVertexSnapObservations.push(
      await appendSnappedPointerVertex(cdp, {
        expectedKind: 'parcel-vertex',
        rawClientCoordinate: settledExistingParcelClientPoints[index],
        vertexNumber: index + 1,
      }),
    );
  }
  if (!parcelVertexSnapObservations[0]?.observedCandidate.id.endsWith(':vertex:0')) {
    throw new Error('Existing-parcel snap tie-breaking did not select deterministic vertex 1.');
  }
  await click(cdp, 'Close polygon');
  await waitFor(cdp, `document.body.innerText.includes("Domain status: valid")`);
  await click(cdp, 'Save parcel changes');
  await waitFor(cdp, `document.body.innerText.includes("Parcel 2")`);
  await click(cdp, 'Save');
  await waitFor(cdp, `document.body.innerText.includes("Project saved locally")`);
  const savedParcelField = await storedFieldEvidence(cdp);
  const displayGridSnaps = bindPointerSnapsToPersistedParcelRing({
    parcelName: 'Parcel 1',
    persistedRing: persistedParcelRing(savedParcelField, 'Parcel 1'),
    snapObservations: displayGridSnapObservations,
  });
  const parcelVertexSnaps = bindPointerSnapsToPersistedParcelRing({
    parcelName: 'Parcel 2',
    persistedRing: persistedParcelRing(savedParcelField, 'Parcel 2'),
    snapObservations: parcelVertexSnapObservations,
  });

  await click(cdp, 'Edit Graphically');
  await enterOrthographicParcelEdit(cdp, 'Vertex 1 x');
  const beforeCancel = await parcelGeometryEvidence(cdp);
  const numericOriginalCoordinate = await readVertexCoordinate(cdp, 1);
  const requestedNumericCoordinate = Object.freeze([
    numericOriginalCoordinate[0] + 1,
    numericOriginalCoordinate[1],
  ]);
  await setAriaValue(cdp, 'Vertex 1 x', String(requestedNumericCoordinate[0]));
  await waitFor(
    cdp,
    `Number(document.querySelector('[aria-label="Vertex 1 x"]')?.value) === ${requestedNumericCoordinate[0]}`,
  );
  const observedNumericCoordinate = await readVertexCoordinate(cdp, 1);
  if (!sameCoordinate(requestedNumericCoordinate, observedNumericCoordinate)) {
    throw new Error('Numeric parcel fallback did not apply the requested coordinate edit.');
  }
  await click(cdp, 'Cancel');
  const afterCancel = await parcelGeometryEvidence(cdp);
  if (beforeCancel !== afterCancel) {
    throw new Error('Cancelling graphical edits changed persisted parcel geometry.');
  }
  const numericFallback = Object.freeze({
    inputObserved: 'Vertex 1 x',
    originalCoordinate: numericOriginalCoordinate,
    editedCoordinate: observedNumericCoordinate,
    persistedGeometryUnchangedAfterCancel: beforeCancel === afterCancel,
  });

  return Object.freeze({
    newDraftCancelledWithoutMutation: true,
    numericFallback,
    pointerVerticesCommitted: displayGridSnaps.length + parcelVertexSnaps.length,
    candidateAbsentBeforePointerMove,
    candidateAbsentOutsideTolerance: outsideToleranceObservation.candidateAbsent,
    outsideToleranceObservation,
    drawingSurfaceBounds: Object.freeze({
      width: settledFirstSurface.bounds.width,
      height: settledFirstSurface.bounds.height,
    }),
    displayGridSnap: displayGridSnaps[0],
    existingParcelVertexSnap: parcelVertexSnaps[0],
    snapObservations: Object.freeze([...displayGridSnaps, ...parcelVertexSnaps]),
    deterministicSnapTieBreakingObserved: true,
    invalidGeometryBlocked: true,
    insertedMovedDeleted: true,
    snappingExercised: Object.freeze([
      'Active display-grid intersections',
      'Existing parcel vertices',
    ]),
    undoRedoExercised: true,
    committedParcelNames: Object.freeze(['Parcel 1', 'Parcel 2']),
    editCancelPreservedGeometry: true,
    geometrySha256: beforeCancel,
  });
}

async function exerciseInterpolationPreview(cdp, outputDirectory) {
  await click(cdp, 'Terrain');
  await waitFor(
    cdp,
    `document.querySelector('canvas[aria-label^="Interactive terrain surface"]') !== null`,
  );
  await ensureProjectPersisted(cdp);
  await click(cdp, 'Fill Elevation Gaps');
  await waitFor(cdp, `document.body.innerText.includes("Elevation-gap interpolation preview")`);
  const beforeCancellation = await interpolationStateObservation(cdp);
  const workerStartedObservation = await evaluate(
    cdp,
    `(() => new Promise((resolve, reject) => {
      const dialog = document.querySelector('[data-interpolation-stage]');
      const preview = [...document.querySelectorAll('button')]
        .find(button => button.textContent?.trim() === 'Preview' && !button.disabled);
      if (!(dialog instanceof HTMLElement) || !(preview instanceof HTMLButtonElement)) {
        throw new Error('Interpolation preview action or lifecycle surface is unavailable.');
      }
      let timeoutId;
      const cancelAfterStart = () => {
        const stage = dialog.dataset.interpolationStage ?? '';
        if (
          !['worker-started', 'working'].includes(stage) ||
          dialog.dataset.interpolationWorkerStarted !== 'true' ||
          dialog.dataset.interpolationWorkerActive !== 'true'
        ) return false;
        const cancel = [...document.querySelectorAll('button')]
          .find(button => button.textContent?.trim() === 'Cancel preview' && !button.disabled);
        if (!(cancel instanceof HTMLButtonElement)) return false;
        const observation = {
          stage,
          workerStarted: dialog.dataset.interpolationWorkerStarted === 'true',
          workerActive: dialog.dataset.interpolationWorkerActive === 'true',
          operationId: dialog.dataset.interpolationOperationId ?? '',
          workerRequestId: dialog.dataset.interpolationWorkerRequestId ?? ''
        };
        observer.disconnect();
        if (timeoutId !== undefined) clearTimeout(timeoutId);
        cancel.click();
        resolve(observation);
        return true;
      };
      const observer = new MutationObserver(() => {
        cancelAfterStart();
      });
      observer.observe(dialog, {
        attributes: true,
        attributeFilter: [
          'data-interpolation-stage',
          'data-interpolation-worker-started',
          'data-interpolation-worker-active',
          'data-interpolation-operation-id',
          'data-interpolation-worker-request-id'
        ]
      });
      preview.click();
      queueMicrotask(cancelAfterStart);
      timeoutId = setTimeout(() => {
        observer.disconnect();
        reject(new Error('Timed out observing an active interpolation worker start.'));
      }, 5000);
    }))()`,
  );
  await waitFor(
    cdp,
    `document.querySelector('[data-interpolation-stage="cancelled"][data-interpolation-worker-outcome="cancelled"][data-interpolation-worker-active="false"][data-interpolation-worker-started="true"]') !== null && document.body.innerText.includes("Preview cancelled")`,
  );
  const afterCancellation = await interpolationStateObservation(cdp);
  const liveSourceStateSha256AfterCancellation = await liveExportedSourceStateSha256(
    cdp,
    outputDirectory,
    beforeCancellation.sourceLayerId,
  );
  if (liveSourceStateSha256AfterCancellation !== beforeCancellation.sourceStateSha256) {
    throw new Error('After-start cancellation changed the live in-memory source terrain.');
  }
  await waitFor(
    cdp,
    `[...document.querySelectorAll('button')].some(button => button.textContent?.trim() === "Preview" && !button.disabled)`,
  );
  await selectOption(cdp, 'Interpolation method', 'Nearest valid cell v1.0.0');
  await click(cdp, 'Preview');
  await waitFor(
    cdp,
    `document.querySelector('[data-interpolation-stage="preview-ready"][data-interpolation-worker-outcome="completed"][data-interpolation-worker-active="false"][data-interpolation-worker-started="true"]') !== null && document.body.innerText.includes("Preview ready:")`,
  );
  const afterRestart = await interpolationStateObservation(cdp);
  const liveSourceStateSha256AfterRestart = await liveExportedSourceStateSha256(
    cdp,
    outputDirectory,
    beforeCancellation.sourceLayerId,
  );
  if (liveSourceStateSha256AfterRestart !== beforeCancellation.sourceStateSha256) {
    throw new Error('Completed preview restart changed the live in-memory source terrain.');
  }
  const cancellation = deriveInterpolationCancellationEvidence({
    before: beforeCancellation,
    started: workerStartedObservation,
    cancelled: afterCancellation,
    restarted: afterRestart,
  });
  const preview = await previewEvidence(cdp, afterRestart);
  await click(cdp, 'Commit Derived Layer');
  await waitFor(
    cdp,
    `document.body.innerText.includes("Committed exact nearest-valid-cell preview")`,
  );
  const finalField = await ensureProjectPersisted(cdp);
  const persistedDerived = persistedDerivedObservation(finalField, preview.targetDerivedLayerId);
  const finalPersistedSourceStateSha256 = sourceStateSha256(finalField, preview.sourceLayerId);
  const committedPreview = bindCommittedInterpolationPreviewEvidence({
    preview,
    persistedDerived,
    preCancelSourceStateSha256: beforeCancellation.sourceStateSha256,
    finalPersistedSourceStateSha256,
    derivedLayerCountBefore: beforeCancellation.derivedLayerCount,
    finalDerivedLayerCount: finalField.value.terrainLayers.filter(
      (layer) => layer.provenance.classification === 'Derived',
    ).length,
  });
  return Object.freeze({
    ...cancellation,
    ...committedPreview,
    liveSourceStateSha256AfterCancellation,
    liveSourceStateSha256AfterRestart,
    liveSourceUnchangedThroughCancellationAndRestart: true,
    storageCrossCheckedAfterCancellation: true,
    storageCrossCheckedAfterRestart: true,
    committedExactPreview: true,
  });
}

async function establishOrdinaryReportOrientation(cdp, expectedOrientation) {
  const expected = reportOrientationContract(expectedOrientation);
  await click(cdp, 'Terrain');
  await waitFor(
    cdp,
    `document.querySelector('[aria-label="Interactive land inspection workspace"][data-terrain-session-view="none"] canvas[aria-label^="Interactive terrain surface"]') !== null`,
  );

  if (expected.viewMode === 'perspective-3d') {
    await click(cdp, 'Perspective 3D');
    await waitForOrdinaryReportViewer(cdp, 'perspective-3d', 'perspective');
    await click(cdp, 'Fit Terrain');
  } else {
    await click(cdp, 'Orthographic 2D');
    await waitForOrdinaryReportViewer(cdp, 'orthographic-2d', 'orthographic-grid-up');
    await click(cdp, 'Fit Terrain');
    await waitForOrdinaryReportViewer(cdp, 'orthographic-2d', 'orthographic-grid-up');
    if (expected.orientation === 'orthographic-north-up') {
      await click(cdp, 'North Up');
    }
  }
  await waitForOrdinaryReportViewer(cdp, expected.viewMode, expected.orientation);
  const observed = await observeOrdinaryReportViewer(cdp);
  if (
    observed.viewMode !== expected.viewMode ||
    observed.orientation !== expected.orientation ||
    observed.northUp !== expected.northUp
  ) {
    throw new Error('Ordinary packaged viewer did not establish the requested report orientation.');
  }
  return observed;
}

async function waitForOrdinaryReportViewer(cdp, viewMode, orientation) {
  await waitFor(
    cdp,
    `document.querySelector('[aria-label="Interactive land inspection workspace"][data-terrain-session-view="none"][data-terrain-view-mode="${viewMode}"][data-report-capture-orientation="${orientation}"] canvas[aria-label^="Interactive terrain surface"]') !== null`,
  );
}

async function observeOrdinaryReportViewer(cdp) {
  const observed = await evaluate(
    cdp,
    `(() => {
      const viewer = document.querySelector('[aria-label="Interactive land inspection workspace"]');
      if (!(viewer instanceof HTMLElement)) {
        throw new Error('Ordinary terrain viewer is unavailable for report evidence.');
      }
      const orientation = viewer.dataset.reportCaptureOrientation ?? '';
      return {
        viewMode: viewer.dataset.terrainViewMode ?? '',
        orientation,
        northUp: orientation === 'orthographic-north-up',
        sessionView: viewer.dataset.terrainSessionView ?? ''
      };
    })()`,
  );
  if (
    (observed.viewMode !== 'perspective-3d' && observed.viewMode !== 'orthographic-2d') ||
    (observed.orientation !== 'perspective' &&
      observed.orientation !== 'orthographic-grid-up' &&
      observed.orientation !== 'orthographic-north-up') ||
    typeof observed.northUp !== 'boolean' ||
    observed.sessionView !== 'none'
  ) {
    throw new Error('Ordinary terrain viewer reported invalid or transient orientation metadata.');
  }
  return Object.freeze(observed);
}

async function generateReportArtifacts(
  app,
  scope,
  directory,
  stage,
  expectedOrientation,
  includePdf = true,
) {
  const { cdp } = app;
  await establishOrdinaryReportOrientation(cdp, expectedOrientation);
  await click(cdp, 'Reports');
  try {
    await waitFor(cdp, `document.body.innerText.includes("Provenance-bearing report")`);
  } catch (error) {
    const body = await evaluate(cdp, 'document.body.innerText');
    throw new Error(
      `Packaged report workspace did not open for ${stage}. ${error.message} UI=${body}`,
    );
  }
  const observedViewer = await observeOrdinaryReportViewer(cdp);
  await selectOption(
    cdp,
    'Report scope',
    scope === 'project' ? 'Whole project' : 'Selected parcel',
  );
  if (scope === 'parcel') await selectOption(cdp, 'Report parcel', 'Parcel 1');
  await click(cdp, 'Capture and generate');
  await waitFor(cdp, `document.body.innerText.includes("Report contents")`);

  const beforeHtml = new Set(await readdir(directory));
  const beforeHtmlSnapshot = await directoryFileSnapshot(directory, beforeHtml);
  await click(cdp, 'Export HTML');
  // Chromium may either suffix a repeated filename or overwrite the earlier download.
  // Capture the complete directory snapshot so a regenerated artifact must be newly
  // present or have changed bytes/mtime; never accept an unchanged stale report.
  const html = await waitForNewOrChangedFile(directory, beforeHtmlSnapshot, /\.html$/i);
  const artifacts = [
    await validateReportArtifact(html, `${stage}-html`, scope, {
      stage,
      expectedOrientation,
      observedViewer,
    }),
  ];

  if (includePdf) {
    const pdf = path.join(directory, `${stage}.pdf`);
    await click(cdp, 'Export PDF');
    saveNativePdfDialog({
      destination: pdf,
      outputRoot: directory,
      expectedFilename: path.basename(pdf),
      expectedInitialFilename: `Packaged-field-workspace-acceptance-${scope}-report.pdf`,
      rootPid: app.rootPid,
      executable: app.executable,
    });
    await waitForPath(pdf, 30_000);
    await waitFor(
      cdp,
      `document.body.innerText.includes("Saved ") && document.body.innerText.includes(" bytes).")`,
    );
    artifacts.push(await validateReportArtifact(pdf, `${stage}-pdf`, scope));
  }
  await click(cdp, 'Close');
  return artifacts;
}

async function validateReportArtifact(filename, label, scope, orientationInput = null) {
  const bytes = await readFile(filename);
  let reportOrientation = null;
  if (filename.toLowerCase().endsWith('.html')) {
    const html = bytes.toString('utf8');
    if (
      !html.includes('data-land-terrain-report-schema="1"') ||
      !html.includes('Packaged field workspace acceptance') ||
      !html.includes('Required limitations') ||
      /<script\b|<(?:img|link|iframe)[^>]+(?:src|href)=["'](?:https?:|file:)/i.test(html)
    ) {
      throw new Error(`Generated ${scope} HTML report failed content/security validation.`);
    }
    if (!orientationInput) {
      throw new Error(`Generated ${scope} HTML report lacked expected orientation evidence.`);
    }
    reportOrientation = buildReportOrientationEvidence({
      ...orientationInput,
      html,
    });
  } else if (
    !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
    !bytes.subarray(Math.max(0, bytes.length - 1_024)).includes(Buffer.from('%%EOF'))
  ) {
    throw new Error(`Generated ${scope} PDF report failed signature validation.`);
  }
  return Object.freeze({
    ...(await artifactEvidence(filename, label)),
    ...(reportOrientation ? { reportOrientation } : {}),
  });
}

async function storedFieldEvidence(cdp) {
  const value = await evaluate(
    cdp,
    `(async () => {
      const db = await new Promise((resolve, reject) => { const request = indexedDB.open("land-terrain-workspace"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const projects = await new Promise((resolve, reject) => { const tx = db.transaction("projects", "readonly"); const request = tx.objectStore("projects").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      db.close();
      const project = projects.find(project => project.name === "Packaged field workspace acceptance");
      if (!project) throw new Error("Packaged field project missing.");
      return {
        id: project.id,
        schemaVersion: project.schemaVersion,
        activeTerrainLayerId: project.activeTerrainLayerId,
        settings: project.settings,
        terrainLayers: [...project.terrainLayers].sort((a, b) => a.id.localeCompare(b.id)).map(layer => ({
          id: layer.id,
          source: layer.source,
          provenance: layer.provenance,
          width: layer.width,
          height: layer.height,
          crs: layer.crs,
          horizontalUnits: layer.horizontalUnits,
          elevationUnits: layer.elevationUnits,
          elevations: Array.from(layer.elevations),
          noDataMask: Array.from(layer.noData.mask)
        })),
        parcels: [...project.parcels].sort((a, b) => a.id.localeCompare(b.id)),
        acquisitions: [...project.terrainAcquisitions].sort((a, b) => a.id.localeCompare(b.id)),
        verifications: [...project.terrainVerifications].sort((a, b) => a.id.localeCompare(b.id))
      };
    })()`,
  );
  const canonical = canonicalSerialize(value);
  return Object.freeze({ value, canonical, sha256: sha256(canonical) });
}

function assertEquivalentFieldEvidence(expected, actual, stage) {
  if (expected.canonical !== actual.canonical) {
    throw new Error(
      `${stage} changed parcel, Derived, settings, or terrain state (${expected.sha256} != ${actual.sha256}).`,
    );
  }
}

function assertPersistedParcelGeometry(fieldEvidence, expectedSha256, stage) {
  const actualSha256 = parcelGeometrySha256(fieldEvidence);
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `${stage} parcel geometry changed after graphical edit cancellation: expected ${expectedSha256}, received ${actualSha256}.`,
    );
  }
}

function parcelGeometrySha256(fieldEvidence) {
  return sha256(canonicalSerialize(fieldEvidence.value.parcels));
}

function persistedParcelRing(fieldEvidence, parcelName) {
  const matches = fieldEvidence.value.parcels.filter((parcel) => parcel.name === parcelName);
  if (matches.length !== 1 || !Array.isArray(matches[0].polygon)) {
    throw new Error(`Saved parcel ${parcelName} was not uniquely available in IndexedDB.`);
  }
  return matches[0].polygon;
}

async function parcelGeometryEvidence(cdp) {
  const field = await storedFieldEvidence(cdp);
  return parcelGeometrySha256(field);
}

async function previewEvidence(cdp, lifecycle) {
  const preview = await evaluate(
    cdp,
    `(() => {
      const summary = document.querySelector('[aria-label="Interpolation preview summary"]');
      const text = summary?.innerText ?? '';
      const valueAfter = label => {
        const terms = [...(summary?.querySelectorAll('dt') ?? [])];
        const term = terms.find(item => item.textContent?.trim() === label);
        return term?.nextElementSibling?.textContent?.trim() ?? '';
      };
      const pair = (label, separator) => valueAfter(label)
        .split(separator)
        .map(value => Number(value.replaceAll(',', '').trim()));
      const [beforeValidCellCount, afterValidCellCount] = pair('Valid cells', '→');
      const [beforeNoDataCellCount, afterNoDataCellCount] = pair('No-data cells', '→');
      const [changedCellCount, unresolvedCellCount] = pair('Changed / unresolved', '/');
      const method = document.querySelector('select[aria-label="Interpolation method"]');
      const distance = document.querySelector('input[aria-label="Maximum nearest-cell distance"]');
      if (!(method instanceof HTMLSelectElement) || !(distance instanceof HTMLInputElement)) {
        throw new Error('Interpolation preview method controls are unavailable.');
      }
      const optionText = method.selectedOptions[0]?.textContent?.trim() ?? '';
      const versionMatch = / v([^ ]+)$/u.exec(optionText);
      return {
        previewId: valueAfter('Preview ID'),
        targetDerivedLayerId: valueAfter('Derived target'),
        beforeValidCellCount,
        afterValidCellCount,
        beforeNoDataCellCount,
        afterNoDataCellCount,
        changedCellCount,
        unresolvedCellCount,
        resultIdentityFingerprint: valueAfter('Derived identity fingerprint'),
        resultContentFingerprint: valueAfter('Result content fingerprint'),
        methodId: method.value,
        methodVersion: versionMatch?.[1] ?? '',
        methodParameters: {
          maximumDistanceCells: distance.value.trim() ? Number(distance.value) : null
        },
        summaryVisible: text.includes('Before and after')
      };
    })()`,
  );
  return Object.freeze({
    ...preview,
    sourceLayerId: lifecycle.sourceLayerId,
    sourceFingerprint: lifecycle.sourceFingerprint,
  });
}

async function interpolationStateObservation(cdp) {
  const lifecycle = await evaluate(
    cdp,
    `(() => {
      const dialog = document.querySelector('[data-interpolation-stage]');
      if (!(dialog instanceof HTMLElement)) {
        throw new Error('Interpolation lifecycle surface is unavailable.');
      }
      return {
        stage: dialog.dataset.interpolationStage ?? '',
        operationId: dialog.dataset.interpolationOperationId ?? '',
        workerRequestId: dialog.dataset.interpolationWorkerRequestId ?? '',
        workerActive: dialog.dataset.interpolationWorkerActive === 'true',
        workerOutcome: dialog.dataset.interpolationWorkerOutcome ?? '',
        workerStarted: dialog.dataset.interpolationWorkerStarted === 'true',
        projectContentRevision: Number(dialog.dataset.interpolationProjectContentRevision),
        derivedLayerCount: Number(dialog.dataset.interpolationDerivedLayerCount),
        sourceLayerId: dialog.dataset.interpolationSourceLayerId ?? '',
        sourceFingerprint: dialog.dataset.interpolationSourceFingerprint ?? '',
        previewPresent: document.querySelector('[aria-label="Interpolation preview summary"]') !== null
      };
    })()`,
  );
  const field = await storedFieldEvidence(cdp);
  const source = field.value.terrainLayers.find((layer) => layer.id === lifecycle.sourceLayerId);
  if (!source) throw new Error('Interpolation lifecycle source is absent from stored state.');
  return Object.freeze({
    ...lifecycle,
    sourceStateSha256: sourceStateSha256(field, source.id),
  });
}

async function ensureProjectPersisted(cdp) {
  const saveEnabled = await evaluate(
    cdp,
    `[...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Save' && !button.disabled)`,
  );
  if (saveEnabled) {
    await click(cdp, 'Save');
    await waitFor(cdp, `document.body.innerText.includes("Project saved locally")`);
  }
  return storedFieldEvidence(cdp);
}

async function liveExportedSourceStateSha256(cdp, outputDirectory, sourceLayerId) {
  const before = await directoryFileSnapshot(outputDirectory, await readdir(outputDirectory));
  await click(cdp, 'Export Project');
  const bundle = await waitForNewOrChangedFile(outputDirectory, before, /\.ltwproj$/u);
  try {
    return sourceStateSha256FromProjectBundle(await readFile(bundle), sourceLayerId);
  } finally {
    await rm(bundle, { force: true, maxRetries: 20, retryDelay: 50 });
  }
}

function sourceStateSha256(fieldEvidence, sourceLayerId) {
  const matches = fieldEvidence.value.terrainLayers.filter((layer) => layer.id === sourceLayerId);
  if (matches.length !== 1) {
    throw new Error('Interpolation source is not uniquely present in persisted state.');
  }
  const source = matches[0];
  return sha256(
    canonicalSerialize({
      id: source.id,
      fingerprint: source.source.fingerprint,
      elevations: source.elevations,
      noDataMask: source.noDataMask,
    }),
  );
}

function persistedDerivedObservation(fieldEvidence, targetDerivedLayerId) {
  const matches = fieldEvidence.value.terrainLayers.filter(
    (layer) => layer.id === targetDerivedLayerId,
  );
  if (matches.length !== 1) {
    throw new Error('Committed Derived target is not uniquely present in IndexedDB.');
  }
  const layer = matches[0];
  const provenance = layer.provenance;
  if (provenance.classification !== 'Derived' || provenance.sourceLayerIds.length !== 1) {
    throw new Error('Committed interpolation result lacks one-source Derived provenance.');
  }
  const noDataCellCount = layer.noDataMask.filter(Boolean).length;
  return Object.freeze({
    id: layer.id,
    classification: provenance.classification,
    sourceLayerId: provenance.sourceLayerIds[0],
    sourceFingerprint: provenance.sourceFingerprint,
    derivedIdentityFingerprint: layer.source.fingerprint,
    resultContentFingerprint: provenance.resultContentFingerprint,
    methodId: provenance.method.name,
    methodVersion: provenance.method.version,
    methodParameters: provenance.method.parameters,
    changedCellCount: provenance.changedCellCount,
    unresolvedCellCount: provenance.unresolvedCellCount,
    validCellCount: layer.noDataMask.length - noDataCellCount,
    noDataCellCount,
  });
}

async function addNumericVertex(cdp, x, y) {
  await setAriaValue(cdp, 'New vertex x', String(x));
  await setAriaValue(cdp, 'New vertex y', String(y));
  await click(cdp, 'Add numeric vertex');
}

async function measureParcelDrawingSurface(cdp) {
  const measurement = await evaluate(
    cdp,
    `(() => {
      const surface = document.querySelector('svg[aria-label="North-up parcel drawing surface"]');
      const footprint = document.querySelector('path[aria-label="Active terrain footprint"]');
      if (!(surface instanceof SVGSVGElement) || !(footprint instanceof SVGPathElement)) {
        throw new Error('Production parcel drawing SVG or terrain footprint is unavailable.');
      }
      const bounds = surface.getBoundingClientRect();
      if (!(bounds.width > 0) || !(bounds.height > 0)) {
        throw new Error('Production parcel drawing SVG has no measurable bounds.');
      }
      const values = (footprint.getAttribute('d')?.match(/[-+]?(?:\\d*\\.?\\d+)(?:[eE][-+]?\\d+)?/g) ?? []).map(Number);
      if (values.length < 8 || values.slice(0, 8).some(value => !Number.isFinite(value))) {
        throw new Error('Production terrain footprint did not expose four finite SVG corners.');
      }
      const matrix = surface.getScreenCTM();
      if (!matrix) throw new Error('Production parcel drawing SVG has no screen transform.');
      const footprintClientPoints = [];
      for (let index = 0; index < 8; index += 2) {
        const client = new DOMPoint(values[index], values[index + 1]).matrixTransform(matrix);
        footprintClientPoints.push({ x: client.x, y: client.y });
      }
      return {
        bounds: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height },
        center: { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 },
        footprintClientPoints
      };
    })()`,
  );
  if (
    !measurement ||
    !(measurement.bounds?.width > 0) ||
    !(measurement.bounds?.height > 0) ||
    measurement.footprintClientPoints?.length !== 4
  ) {
    throw new Error('Packaged parcel drawing surface measurement was invalid.');
  }
  return measurement;
}

async function measureParcelPathClientPoints(cdp, parcelName) {
  const label = `Existing parcel ${parcelName}`;
  const points = await evaluate(
    cdp,
    `(() => {
      const surface = document.querySelector('svg[aria-label="North-up parcel drawing surface"]');
      const path = [...document.querySelectorAll('path')].find(item => item.getAttribute('aria-label') === ${JSON.stringify(label)});
      if (!(surface instanceof SVGSVGElement) || !(path instanceof SVGPathElement)) {
        throw new Error('Persisted parcel SVG path is unavailable.');
      }
      const values = (path.getAttribute('d')?.match(/[-+]?(?:\\d*\\.?\\d+)(?:[eE][-+]?\\d+)?/g) ?? []).map(Number);
      if (values.length < 8 || values.length % 2 !== 0 || values.some(value => !Number.isFinite(value))) {
        throw new Error('Persisted parcel path did not contain finite SVG vertices.');
      }
      const bounds = surface.getBoundingClientRect();
      const viewBox = surface.viewBox.baseVal;
      if (!(bounds.width > 0) || !(bounds.height > 0) || !(viewBox.width > 0) || !(viewBox.height > 0)) {
        throw new Error('Production parcel drawing SVG has no measurable handler bounds.');
      }
      const result = [];
      for (let index = 0; index < values.length; index += 2) {
        result.push({
          x: bounds.left + ((values[index] - viewBox.x) / viewBox.width) * bounds.width,
          y: bounds.top + ((values[index + 1] - viewBox.y) / viewBox.height) * bounds.height
        });
      }
      return result;
    })()`,
  );
  if (!Array.isArray(points) || points.length < 3 || points.length > 4) {
    throw new Error('Persisted parcel pointer target count was outside the bounded polygon shape.');
  }
  return points;
}

function insetClientPoint(target, center, distancePixels = 6) {
  const deltaX = center.x - target.x;
  const deltaY = center.y - target.y;
  const length = Math.hypot(deltaX, deltaY);
  if (!(length > 0)) throw new Error('Pointer snap target cannot equal the surface center.');
  return Object.freeze({
    x: target.x + (deltaX / length) * distancePixels,
    y: target.y + (deltaY / length) * distancePixels,
  });
}

async function noSnapCandidateVisible(cdp) {
  return evaluate(
    cdp,
    `document.querySelector('[data-snap-kind]') === null && [...document.querySelectorAll('p[aria-live="polite"]')].some(item => item.textContent?.includes('No snap candidate highlighted.'))`,
  );
}

async function observeOutsideSnapTolerance(
  cdp,
  { expectedKind, knownCandidateClientCoordinate, surfaceCenter },
) {
  const configuredTolerancePixels = await evaluate(
    cdp,
    `Number(document.querySelector('input[aria-label="Snap tolerance pixels"]')?.value)`,
  );
  if (!Number.isFinite(configuredTolerancePixels) || configuredTolerancePixels < 0) {
    throw new Error('Packaged parcel snap tolerance was unavailable.');
  }
  // The official cancellation fixture has a dense sampled display grid. A zero-pixel
  // tolerance gives this negative control an exact boundary: a deliberately offset
  // pointer cannot select any nearby grid intersection. Restore the user's configured
  // tolerance immediately afterward before exercising the positive snap workflow.
  const tolerancePixels = 0;
  await setAriaValue(cdp, 'Snap tolerance pixels', String(tolerancePixels));
  await waitFor(
    cdp,
    `document.querySelector('input[aria-label="Snap tolerance pixels"]')?.value === "0"`,
  );
  const rawPointerClientCoordinate = insetClientPoint(
    knownCandidateClientCoordinate,
    surfaceCenter,
    tolerancePixels + 6,
  );
  await dispatchPointerMove(cdp, rawPointerClientCoordinate);
  await waitFor(
    cdp,
    `(() => {
      const surface = document.querySelector('svg[aria-label="North-up parcel drawing surface"]');
      return surface?.dataset.pointerProjectX !== '' && surface?.dataset.pointerProjectY !== '' && document.querySelector('[data-snap-kind]') === null;
    })()`,
  );
  const candidateAbsent = await noSnapCandidateVisible(cdp);
  if (!candidateAbsent) {
    throw new Error(`${expectedKind} candidate remained visible outside its snap tolerance.`);
  }
  const pointerDistancePixels = Math.hypot(
    rawPointerClientCoordinate.x - knownCandidateClientCoordinate.x,
    rawPointerClientCoordinate.y - knownCandidateClientCoordinate.y,
  );
  if (!(pointerDistancePixels > tolerancePixels)) {
    throw new Error('Outside-tolerance pointer evidence did not exceed the observed tolerance.');
  }
  await setAriaValue(cdp, 'Snap tolerance pixels', String(configuredTolerancePixels));
  await waitFor(
    cdp,
    `Number(document.querySelector('input[aria-label="Snap tolerance pixels"]')?.value) === ${configuredTolerancePixels}`,
  );
  return Object.freeze({
    expectedCandidateType: expectedKind,
    knownCandidateClientCoordinate: Object.freeze([
      knownCandidateClientCoordinate.x,
      knownCandidateClientCoordinate.y,
    ]),
    rawPointerClientCoordinate: Object.freeze([
      rawPointerClientCoordinate.x,
      rawPointerClientCoordinate.y,
    ]),
    tolerancePixels,
    pointerDistancePixels,
    candidateAbsent,
  });
}

async function appendSnappedPointerVertex(
  cdp,
  { expectedKind, rawClientCoordinate, vertexNumber },
) {
  await dispatchPointerMove(cdp, rawClientCoordinate);
  await waitFor(
    cdp,
    `document.querySelector('[data-snap-kind="${expectedKind}"]') !== null && [...document.querySelectorAll('p[aria-live="polite"]')].some(item => item.textContent?.startsWith('Snap candidate:'))`,
  );
  let observed = await observedPointerSnap(cdp, expectedKind, rawClientCoordinate);
  const commitClientCoordinate = Object.freeze({
    x: Math.round(rawClientCoordinate.x),
    y: Math.round(rawClientCoordinate.y),
  });
  let stabilized = false;
  const candidateSequence = [
    `${observed.candidate.id}@${observed.candidate.clientCoordinate.join(',')}`,
  ];
  // Real mouse hardware and Chromium click events use device-pixel coordinates. Probe
  // the exact integer point that will be pressed and require two consecutive production
  // observations to agree before committing it.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await dispatchPointerMove(cdp, commitClientCoordinate);
    const next = await observedPointerSnap(cdp, expectedKind, commitClientCoordinate);
    candidateSequence.push(`${next.candidate.id}@${next.candidate.clientCoordinate.join(',')}`);
    if (
      next.candidate.id === observed.candidate.id &&
      sameCoordinate(next.candidate.projectCoordinate, observed.candidate.projectCoordinate)
    ) {
      observed = next;
      stabilized = true;
      break;
    }
    observed = next;
  }
  if (!stabilized) {
    throw new Error(
      `The observed ${expectedKind} snap candidate did not stabilize before click: ${candidateSequence.join(' -> ')}.`,
    );
  }
  await dispatchPointerClick(cdp, commitClientCoordinate);
  const xLabel = `Vertex ${vertexNumber} x`;
  const yLabel = `Vertex ${vertexNumber} y`;
  await waitFor(
    cdp,
    `(() => {
      const x = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(xLabel)}) + '"]');
      const y = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(yLabel)}) + '"]');
      return x instanceof HTMLInputElement && y instanceof HTMLInputElement && [...document.querySelectorAll('input[aria-label^="Vertex "][aria-label$=" x"]')].length === ${vertexNumber};
    })()`,
  );
  const snappedPersistedCoordinate = await evaluate(
    cdp,
    `(() => {
      const x = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(xLabel)}) + '"]');
      const y = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(yLabel)}) + '"]');
      return [Number(x.value), Number(y.value)];
    })()`,
  );
  if (!sameCoordinate(snappedPersistedCoordinate, observed.candidate.projectCoordinate)) {
    throw new Error(
      `Pointer click did not place the observed ${expectedKind} snap target into vertex ${vertexNumber}: expected ${JSON.stringify(observed.candidate.projectCoordinate)}, received ${JSON.stringify(snappedPersistedCoordinate)}, requested raw client ${JSON.stringify(rawClientCoordinate)}, committed client ${JSON.stringify(commitClientCoordinate)}, handler target ${JSON.stringify(observed.candidate.handlerClientCoordinate)}, visible marker ${JSON.stringify(observed.candidate.clientCoordinate)}.`,
    );
  }
  return Object.freeze({
    expectedKind,
    observedCandidate: observed.candidate,
    visibleCandidateText: observed.visibleCandidateText,
    rawPointerCoordinate: observed.rawPointerCoordinate,
    rawPointerClientCoordinate: [commitClientCoordinate.x, commitClientCoordinate.y],
    tolerancePixels: observed.tolerancePixels,
  });
}

async function readVertexCoordinate(cdp, vertexNumber) {
  const coordinate = await evaluate(
    cdp,
    `(() => {
      const x = document.querySelector('[aria-label="Vertex ${vertexNumber} x"]');
      const y = document.querySelector('[aria-label="Vertex ${vertexNumber} y"]');
      if (!(x instanceof HTMLInputElement) || !(y instanceof HTMLInputElement)) {
        throw new Error('Numeric parcel vertex fields are unavailable.');
      }
      return [Number(x.value), Number(y.value)];
    })()`,
  );
  if (
    !Array.isArray(coordinate) ||
    coordinate.length !== 2 ||
    coordinate.some((value) => !Number.isFinite(value))
  ) {
    throw new Error('Numeric parcel vertex fields did not contain finite coordinates.');
  }
  return Object.freeze([coordinate[0], coordinate[1]]);
}

function sameCoordinate(first, second) {
  return first[0] === second[0] && first[1] === second[1];
}

async function observedPointerSnap(cdp, expectedKind, rawClientCoordinate) {
  return evaluate(
    cdp,
    `(() => {
      const marker = document.querySelector('[data-snap-kind="${expectedKind}"]');
      const surface = document.querySelector('svg[aria-label="North-up parcel drawing surface"]');
      const tolerance = document.querySelector('input[aria-label="Snap tolerance pixels"]');
      if (!(marker instanceof SVGCircleElement) || !(surface instanceof SVGSVGElement) || !(tolerance instanceof HTMLInputElement)) {
        throw new Error('Observed snap marker, production surface, or tolerance control is unavailable.');
      }
      const matrix = marker.getScreenCTM();
      if (!matrix) throw new Error('Observed snap marker has no screen transform.');
      const client = new DOMPoint(marker.cx.baseVal.value, marker.cy.baseVal.value).matrixTransform(matrix);
      const bounds = surface.getBoundingClientRect();
      const viewBox = surface.viewBox.baseVal;
      const handlerClient = {
        x: bounds.left + ((marker.cx.baseVal.value - viewBox.x) / viewBox.width) * bounds.width,
        y: bounds.top + ((marker.cy.baseVal.value - viewBox.y) / viewBox.height) * bounds.height
      };
      const pointerX = surface.dataset.pointerProjectX;
      const pointerY = surface.dataset.pointerProjectY;
      if (pointerX === '' || pointerY === '') throw new Error('Raw production pointer coordinate was not observed.');
      const visibleCandidateText = [...document.querySelectorAll('p[aria-live="polite"]')]
        .map(item => item.textContent?.trim() ?? '')
        .find(text => text.startsWith('Snap candidate:')) ?? '';
      return {
        candidate: {
          id: marker.dataset.candidateId ?? '',
          kind: marker.dataset.snapKind ?? '',
          projectCoordinate: [Number(marker.dataset.projectX), Number(marker.dataset.projectY)],
          clientCoordinate: [client.x, client.y],
          handlerClientCoordinate: [handlerClient.x, handlerClient.y]
        },
        visibleCandidateText,
        rawPointerCoordinate: [Number(pointerX), Number(pointerY)],
        rawPointerClientCoordinate: [${rawClientCoordinate.x}, ${rawClientCoordinate.y}],
        tolerancePixels: Number(tolerance.value)
      };
    })()`,
  );
}

async function dispatchPointerMove(cdp, coordinate) {
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: coordinate.x,
    y: coordinate.y,
    button: 'none',
    buttons: 0,
    pointerType: 'mouse',
  });
  await delay(40);
}

async function dispatchPointerClick(cdp, coordinate) {
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: coordinate.x,
    y: coordinate.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
    pointerType: 'mouse',
  });
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: coordinate.x,
    y: coordinate.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
    pointerType: 'mouse',
  });
}

async function enterOrthographicParcelEdit(cdp, coordinateLabel = 'New vertex x') {
  await click(cdp, 'Enter orthographic 2D north up');
  await waitFor(
    cdp,
    `(() => {
      const input = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(coordinateLabel)}) + '"]');
      const surface = document.querySelector('svg[aria-label="North-up parcel drawing surface"]');
      const terrain = document.querySelector('[aria-label="Rendered terrain beneath parcel edit overlay"] canvas[aria-label^="Interactive terrain surface"]');
      return input instanceof HTMLInputElement && !input.disabled && surface instanceof SVGSVGElement && surface.getBoundingClientRect().width > 0 && terrain instanceof HTMLCanvasElement;
    })()`,
  );
}

async function artifactEvidence(filename, label) {
  const bytes = await readFile(filename);
  return Object.freeze({
    label,
    filename: path.basename(filename),
    bytes: (await stat(filename)).size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}

async function directoryFileSnapshot(directory, names) {
  const snapshot = new Map();
  for (const name of names) {
    const details = await stat(path.join(directory, name));
    snapshot.set(name, `${details.size}:${details.mtimeMs}`);
  }
  return snapshot;
}

async function waitForNewOrChangedFile(directory, before, pattern, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const entry of await readdir(directory)) {
      if (!pattern.test(entry) || entry.endsWith('.crdownload')) continue;
      const details = await stat(path.join(directory, entry));
      if (before.get(entry) !== `${details.size}:${details.mtimeMs}`) {
        return path.join(directory, entry);
      }
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for regenerated ${pattern} output.`);
}

async function waitForPath(filename, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filename)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${path.basename(filename)}.`);
}

function gitHead() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error('Could not bind field-workspace evidence to Git HEAD.');
  return result.stdout.trim();
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

async function installNetworkFixtureInterceptor(cdp) {
  const cancellationFixture = buildUsgsCancellationFixture({
    width: 401,
    height: 279,
    cellSizeMetres: 0.2,
  });
  const requests = [];
  const unexpectedRequests = [];
  cdp.on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url);
    if (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !expectedOrigin.has(url.origin) &&
      url.hostname !== '127.0.0.1'
    )
      unexpectedRequests.push(url.href);
  });
  const pending = new Map();
  const fixtureServer = createHttpServer((request, response) => {
    const fixture = pending.get(request.url ?? '');
    if (!fixture) {
      response.writeHead(404).end();
      return;
    }
    pending.delete(request.url);
    response.writeHead(200, {
      'Content-Type': fixture.contentType,
      'Content-Length': fixture.body.byteLength,
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'no-store',
    });
    response.end(fixture.body);
  });
  await new Promise((resolve, reject) => {
    fixtureServer.once('error', reject);
    fixtureServer.listen(0, '127.0.0.1', resolve);
  });
  const address = fixtureServer.address();
  if (!address || typeof address === 'string') throw new Error('Fixture server did not bind.');
  await cdp.call('Fetch.enable', {
    patterns: [...expectedOrigin].map((origin) => ({
      urlPattern: `${origin}/*`,
      requestStage: 'Request',
    })),
  });
  let sequence = 0;
  cdp.on('Fetch.requestPaused', async (event) => {
    try {
      const url = new URL(event.request.url);
      if (!expectedOrigin.has(url.origin)) throw new Error(`Unexpected origin ${url.origin}`);
      const headers = Object.fromEntries(
        Object.entries(event.request.headers).map(([k, v]) => [k.toLowerCase(), v]),
      );
      if (headers.cookie || headers.authorization)
        throw new Error('USGS request included credentials or cookies.');
      let body, contentType, stage;
      if (url.origin === 'https://tnmaccess.nationalmap.gov') {
        body = readFileSync(
          path.join(
            fixtures,
            url.searchParams.get('offset') === '0'
              ? 'products-page-1.json'
              : 'products-page-2.json',
          ),
        );
        contentType = 'application/json';
        stage = 'catalog';
      } else if (url.origin === 'https://epqs.nationalmap.gov') {
        body = readFileSync(path.join(fixtures, 'epqs-success.json'));
        contentType = 'application/json';
        stage = 'epqs';
      } else if (url.pathname.endsWith('/exportImage')) {
        body = cancellationFixture.exportResponseBytes;
        contentType = 'application/json';
        stage = 'prepare';
      } else if (url.searchParams.has('f') && !url.pathname.endsWith('.tif')) {
        body = readFileSync(path.join(fixtures, 'image-service-metadata.json'));
        contentType = 'application/json';
        stage = 'metadata';
      } else {
        body = cancellationFixture.tiff;
        contentType = 'image/tiff';
        stage = 'tiff';
      }
      requests.push({
        stage,
        url: url.href,
        method: event.request.method,
        credentials: false,
      });
      const route = `/fixture-${sequence++}`;
      pending.set(route, { body, contentType });
      await cdp.call('Fetch.continueRequest', {
        requestId: event.requestId,
        url: `http://127.0.0.1:${address.port}${route}`,
      });
    } catch (error) {
      await cdp
        .call('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' })
        .catch(() => undefined);
      console.error(error);
    }
  });
  return {
    requests,
    unexpectedRequests,
    async disable() {
      await cdp.call('Fetch.disable').catch(() => undefined);
      fixtureServer.closeIdleConnections?.();
      fixtureServer.closeAllConnections?.();
    },
    async close() {
      fixtureServer.closeIdleConnections?.();
      fixtureServer.closeAllConnections?.();
      await withTimeout(
        new Promise((resolve, reject) =>
          fixtureServer.close((error) => (error ? reject(error) : resolve())),
        ),
        5_000,
        'fixture server close',
      );
    },
  };
}

async function installOfflineNetworkGuard(cdp, launchNumber, smokeMode) {
  const guardedOrigins = offlineGuardOrigins(smokeMode);
  const approved = new Set(guardedOrigins);
  const requests = [];
  await cdp.call('Network.enable');
  cdp.on('Network.requestWillBeSent', ({ request }) => {
    if (approved.has(new URL(request.url).origin)) requests.push(request.url);
  });
  await cdp.call('Fetch.enable', {
    patterns: guardedOrigins.map((origin) => ({
      urlPattern: `${origin}/*`,
      requestStage: 'Request',
    })),
  });
  cdp.on('Fetch.requestPaused', async (event) => {
    await cdp
      .call('Fetch.failRequest', {
        requestId: event.requestId,
        errorReason: 'BlockedByClient',
      })
      .catch(() => undefined);
  });
  return {
    launchNumber,
    requests,
    async close() {
      await cdp.call('Fetch.disable').catch(() => undefined);
    },
  };
}

function assertRequests(requests, unexpectedRequests) {
  if (unexpectedRequests.length)
    throw new Error(`Unexpected packaged network requests: ${JSON.stringify(unexpectedRequests)}`);
  const stages = requests.map(({ stage }) => stage).sort();
  const expected = ['catalog', 'catalog', 'epqs', 'metadata', 'prepare', 'tiff'].sort();
  if (JSON.stringify(stages) !== JSON.stringify(expected))
    throw new Error(`Unexpected packaged USGS request sequence: ${JSON.stringify(requests)}`);
  if (
    requests.some(
      (request) =>
        request.method !== 'GET' ||
        request.credentials ||
        !expectedOrigin.has(new URL(request.url).origin),
    )
  )
    throw new Error(
      `Packaged USGS request escaped the approved contract: ${JSON.stringify(requests)}`,
    );
  const byStage = Object.groupBy(requests, (request) => request.stage);
  if (
    byStage.catalog?.some((request) => new URL(request.url).pathname !== '/api/v1/products') ||
    byStage.metadata?.[0]?.url !==
      'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer?f=pjson' ||
    new URL(byStage.prepare?.[0]?.url ?? 'https://invalid').pathname !==
      '/arcgis/rest/services/3DEPElevation/ImageServer/exportImage' ||
    byStage.tiff?.[0]?.url !==
      'https://elevation.nationalmap.gov/arcgis/rest/directories/arcgisoutput/fixture.tif' ||
    new URL(byStage.epqs?.[0]?.url ?? 'https://invalid').pathname !== '/v1/json'
  )
    throw new Error(`Packaged USGS request URL contract changed: ${JSON.stringify(requests)}`);
}

function assertConsole(messages) {
  const bad = messages.filter(({ type }) => type === 'error' || type === 'warning');
  if (bad.length) throw new Error(`Packaged console warnings/errors: ${JSON.stringify(bad)}`);
}

async function storedEvidence(cdp) {
  const project = await evaluate(
    cdp,
    `(async () => {
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open("land-terrain-workspace"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const projects = await new Promise((resolve, reject) => { const tx = db.transaction("projects", "readonly"); const request = tx.objectStore("projects").getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    db.close();
    const project = projects.find(project => project.name === "Packaged field workspace acceptance");
    if (!project) throw new Error("Packaged USGS project missing.");
    return project;
  })()`,
  );
  return buildStoredProjectEvidence(project);
}

async function launch(profile) {
  assertNoExistingExactExecutable(executable);
  const port = await availablePort();
  const child = spawn(
    executable,
    [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--user-data-dir=${profile}`],
    { cwd: outputs, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  const cdp = await guardSpawnedApplicationStartup({
    child,
    executable,
    label: 'Packaged field-workspace application',
    start: async () => {
      const targets = await waitForTargets(port, child, () => stderr);
      const target = targets.find((item) => item.type === 'page');
      if (!target) throw new Error(`No packaged renderer target. ${stderr}`);
      return connectCdp(target.webSocketDebuggerUrl);
    },
  });
  const consoleMessages = [];
  cdp.on('Runtime.consoleAPICalled', (event) =>
    consoleMessages.push({
      type: event.type,
      text: event.args.map((arg) => arg.value ?? arg.description ?? '').join(' '),
    }),
  );
  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  cdp.on('Page.javascriptDialogOpening', () => {
    void cdp.call('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
  });
  return {
    cdp,
    rootPid: child.pid,
    executable,
    consoleMessages,
    async close() {
      await cdp.call('Network.setRequestInterception', { patterns: [] }).catch(() => undefined);
      await cdp.call('Fetch.disable').catch(() => undefined);
      await cdp.call('Network.disable').catch(() => undefined);
      await cdp.call('Page.close', {}, 5_000).catch(() => undefined);
      await closeTrackedApplication({
        child,
        executable,
        closeTransport: () => cdp.close(),
        requestWindowClose: false,
        timeoutMs: 30_000,
        label: 'Packaged field-workspace application',
      });
    },
  };
}

async function click(cdp, text) {
  await waitFor(
    cdp,
    `[...document.querySelectorAll('button')].some(button => (button.textContent?.trim() === ${JSON.stringify(text)} || button.getAttribute('aria-label') === ${JSON.stringify(text)}) && !button.disabled)`,
  );
  await evaluate(
    cdp,
    `(() => { const button=[...document.querySelectorAll('button')].find(button => button.textContent?.trim() === ${JSON.stringify(text)} || button.getAttribute('aria-label') === ${JSON.stringify(text)}); if(!button||button.disabled) throw new Error("Button unavailable"); button.click(); })()`,
  );
}
async function clickLink(cdp, text) {
  await waitFor(
    cdp,
    `[...document.querySelectorAll('a')].some(link => link.textContent?.trim() === ${JSON.stringify(text)})`,
  );
  await evaluate(
    cdp,
    `[...document.querySelectorAll('a')].find(link => link.textContent?.trim() === ${JSON.stringify(text)}).click()`,
  );
}
async function setLabeledValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => { const label=[...document.querySelectorAll('label')].find(item=>item.textContent?.trim()===${JSON.stringify(label)}); const input=label?.htmlFor?document.getElementById(label.htmlFor):label?.querySelector('input,textarea'); if(!input) throw new Error("Input not found"); const proto=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,'value').set.call(input,${JSON.stringify(value)}); input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); })()`,
  );
}
async function setAriaValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => {
      const input = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
        throw new Error("Input not found: " + ${JSON.stringify(label)});
      }
      const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      setter?.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return input.value;
    })()`,
  );
}
async function setCheckboxByText(cdp, label, checked) {
  await evaluate(
    cdp,
    `(() => {
      const text = ${JSON.stringify(label)};
      const target = [...document.querySelectorAll('label')].find(item => item.textContent?.trim() === text);
      const input = target?.querySelector('input[type="checkbox"]');
      if (!(input instanceof HTMLInputElement)) throw new Error("Checkbox not found: " + text);
      if (input.checked !== ${JSON.stringify(checked)}) input.click();
      return input.checked;
    })()`,
  );
}
async function clickAria(cdp, label) {
  await evaluate(
    cdp,
    `(() => {
      const element = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(element instanceof HTMLElement || element instanceof SVGElement)) {
        throw new Error("Aria-labeled element not found: " + ${JSON.stringify(label)});
      }
      element.focus();
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return true;
    })()`,
  );
}
async function selectOption(cdp, label, text) {
  await evaluate(
    cdp,
    `(() => { const select=document.querySelector('select[aria-label="'+CSS.escape(${JSON.stringify(label)})+'"]'); const option=[...select.options].find(option=>option.textContent?.trim()===${JSON.stringify(text)}); if(!option) throw new Error("Option missing"); select.value=option.value; select.dispatchEvent(new Event('change',{bubbles:true})); })()`,
  );
}
async function setFileInput(cdp, label, filename) {
  const doc = await cdp.call('DOM.getDocument', { depth: -1, pierce: true });
  const match = await cdp.call('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: `input[aria-label="${label}"]`,
  });
  await cdp.call('DOM.setFileInputFiles', { nodeId: match.nodeId, files: [filename] });
}
async function waitForBundle(directory) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const files = (await readdir(directory)).filter((name) => name.endsWith('.ltwproj'));
    if (files.length === 1) return path.join(directory, files[0]);
    await delay(100);
  }
  throw new Error('Bundle download did not complete.');
}
async function waitFor(cdp, predicate, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(cdp, `Boolean(${predicate})`)) return;
    } catch {
      // The renderer may be between document states while it initializes.
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${predicate}`);
}
async function evaluate(cdp, expression) {
  const result = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails)
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function waitForTargets(port, child, stderr) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Packaged app exited. ${stderr()}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = await response.json();
        if (targets.length) return targets;
      }
    } catch {
      // The debugging endpoint is not listening yet.
    }
    await delay(100);
  }
  throw new Error('Timed out waiting for packaged application.');
}
async function availablePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('No debugging port.'));
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

async function connectCdp(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 1;
  const pending = new Map(),
    listeners = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method) {
      for (const listener of listeners.get(message.method) ?? []) listener(message.params);
      return;
    }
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
    on(method, listener) {
      const values = listeners.get(method) ?? [];
      values.push(listener);
      listeners.set(method, values);
    },
    call(method, params = {}, timeoutMs = 15_000) {
      const requestId = id++;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(`CDP call timed out: ${method}`));
        }, timeoutMs);
        pending.set(requestId, { resolve, reject, timeout });
        socket.send(JSON.stringify({ id: requestId, method, params }));
      });
    },
    async close() {
      if (socket.readyState === WebSocket.CLOSED) return;
      socket.close();
      await new Promise((resolve) => {
        socket.addEventListener('close', resolve, { once: true });
        setTimeout(resolve, 1000);
      });
    },
  };
}
