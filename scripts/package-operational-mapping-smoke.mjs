import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exactExecutableProcessCount } from './application-process-census.mjs';
import {
  openNativeAttachmentDialog,
  openNativeOperationalGeoJsonDialog,
  saveNativeOperationalGeoJsonDialog,
  saveNativeProjectDialog,
} from './native-project-dialog.mjs';
import {
  click,
  installNetworkGuard,
  launchPackaged,
  setLabeledTextAreaValue,
  setLabeledValue,
  waitFor,
  waitForStablePath,
} from './package-native-pdf-dialog.mjs';
import {
  assertNoExistingExactExecutable,
  createIsolatedProfile,
  removeOwnedProfile,
} from './packaged-runner-safety.mjs';
import { fingerprintProtectedDirectory } from './protected-directory-integrity.mjs';
import {
  OPERATIONAL_PACKAGE_STAGES,
  validateOperationalPackageEvidence,
} from './operational-mapping-evidence.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = path.join(
  root,
  'release-artifacts',
  'win-unpacked',
  'Land Terrain Workspace.exe',
);
const evidenceDirectory = path.join(root, '.release-evidence');
const projectName = 'Synthetic operational mapping acceptance';
const layerName = 'Synthetic operational acceptance';
const expectedLayerExportFilename = 'Synthetic-operational-acceptance.geojson';
const sourceFilename = 'synthetic-operational-wgs84.geojson';

if (process.platform !== 'win32') throw new Error('Operational package smoke is Windows-only.');
if (!existsSync(executable)) throw new Error('Build the unpacked Windows package first.');

const releaseIdentity = currentReleaseIdentity();
const sourceSha = command('git', ['rev-parse', 'HEAD']);
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const protectedBefore = protectedScopeSnapshot();
assertNoExistingExactExecutable(
  executable,
  exactExecutableProcessCount(executable, { label: 'Operational package preflight' }),
);
const profile = await createIsolatedProfile({
  temporaryRoot: tmpdir(),
  prefix: 'land-terrain-operational-profile-',
});
const inputRoot = await mkdtemp(path.join(tmpdir(), 'land-terrain-operational-input-'));
const outputRoot = await mkdtemp(path.join(tmpdir(), 'land-terrain-operational-output-'));
const canonicalDocument = path.join(outputRoot, 'synthetic-operational-acceptance.ltwproj');
const nativeGeoJsonExport = path.join(outputRoot, `${layerName}.geojson`);
const embeddedAttachment = path.join(inputRoot, 'synthetic-operational-field-note.txt');
const validGeoJson = path.join(inputRoot, sourceFilename);
const nearBudgetGeoJson = path.join(inputRoot, 'synthetic-near-budget-worker.geojson');
const staleGeoJson = path.join(inputRoot, 'synthetic-stale-review.geojson');
const cancelGeoJson = path.join(inputRoot, 'synthetic-cancel-review.geojson');
const malformedGeoJson = path.join(inputRoot, 'synthetic-malformed.geojson');
const excessiveGeoJson = path.join(inputRoot, 'synthetic-excessive.geojson');
const legacyCrsGeoJson = path.join(inputRoot, 'synthetic-legacy-crs.geojson');
await writeFile(validGeoJson, `${JSON.stringify(operationalFixture())}\n`, { flag: 'wx' });
await writeFile(nearBudgetGeoJson, `${JSON.stringify(nearBudgetWorkerFixture())}\n`, {
  flag: 'wx',
});
await writeFile(staleGeoJson, `${JSON.stringify(singlePointFixture('stale-review'))}\n`, {
  flag: 'wx',
});
await writeFile(cancelGeoJson, `${JSON.stringify(singlePointFixture('cancel-review'))}\n`, {
  flag: 'wx',
});
await writeFile(malformedGeoJson, '{', { flag: 'wx' });
await writeFile(excessiveGeoJson, `${JSON.stringify(excessivePropertiesFixture())}\n`, {
  flag: 'wx',
});
await writeFile(
  legacyCrsGeoJson,
  `${JSON.stringify({ ...singlePointFixture('legacy-crs'), crs: { type: 'name' } })}\n`,
  { flag: 'wx' },
);
await writeFile(embeddedAttachment, 'Synthetic operational attachment bytes.\n', { flag: 'wx' });

const stageDetails = new Map();
const correctionDetails = new Map();
const requiredCorrections = [
  'empty-layer-exact-project-crs-binding',
  'structured-tag-editor-save-cancel-reopen',
  'imported-duplication-independent-copy-audits',
  'explicit-export-snapshot-revision-invalidation',
  'metadata-heavy-hostile-admission-no-mutation',
  'nad83-geographic-identity-no-projected-editing',
];
let application = null;
let network = null;
let primaryError = null;
let cleanupSucceeded = false;
let protectedAfter = null;
let initialCanonicalSha256 = null;
let exactReopenSha256 = null;
let finalCanonicalSha256 = null;
let projectStateSha256 = null;
let browserGeoJson = null;
let reportHtml = null;
let projectBundle = null;
let importedFeatureCount = 0;
let finalLayerCount = 0;
let finalFeatureCount = 0;
let operationalWorkerEvidence = null;

try {
  mark('preflight-protected-scope', {
    preExistingPackagedProcesses: 0,
    isolatedProfile: true,
    runOwnedInputs: 8,
  });

  application = await launchPackaged(profile.path, { waitForChildClose: true });
  await prepareApplication(application);
  network = await installNetworkGuard(application.cdp);
  await waitFor(application.cdp, `document.body?.innerText.includes("No project open")`);
  await click(application.cdp, 'New Project');
  await setLabeledValue(application.cdp, 'Project name', projectName);
  await click(application.cdp, 'Create Project');
  await click(application.cdp, 'Save As Document');
  saveNativeProjectDialog({
    destination: canonicalDocument,
    outputRoot,
    expectedInitialFilename: `${projectName}.ltwproj`,
    rootPid: application.rootPid,
    executable,
  });
  await waitForStablePath(canonicalDocument, 30_000);
  await waitFor(application.cdp, `document.body.innerText.includes("Native document saved.")`);
  const emptyDocumentBytes = await readNativeDocument(canonicalDocument);
  const initialManifest = parseBundle(emptyDocumentBytes);
  initialCanonicalSha256 = sha256(await readNativeDocument(canonicalDocument));
  if (initialManifest.project.schemaVersion !== 6) {
    throw new Error('Initial canonical native document is not project schema 6.');
  }
  mark('canonical-schema-6-native-document', {
    bundleFormatVersion: 2,
    projectSchemaVersion: 6,
    identity: path.basename(canonicalDocument),
  });

  await click(application.cdp, 'Operations');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')`,
  );
  await setFieldByLabel(application.cdp, 'New layer name', 'Pre-CRS binding audit');
  await click(application.cdp, 'Create layer');
  await waitForDocumentChange(canonicalDocument, initialCanonicalSha256);
  await waitFor(application.cdp, `document.body.innerText.includes("Autosave idle")`);
  const unbound = parseBundle(await readNativeDocument(canonicalDocument)).project
    .operationalFeatureLayers[0];
  if (unbound.projectCrs !== null || unbound.featureIds.length !== 0)
    throw new Error('Pre-CRS empty layer did not remain unbound.');
  await click(application.cdp, 'Terrain');
  await setFileInput(
    application.cdp,
    'Choose terrain file',
    path.join(root, 'tests', 'fixtures', 'geotiff', 'projected-real.tif'),
  );
  await waitFor(application.cdp, `document.body.innerText.includes("projected-real.tif")`);
  await click(application.cdp, 'Operations');
  await waitFor(
    application.cdp,
    `[...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'New feature' && !button.disabled)`,
  );
  await click(application.cdp, 'New feature');
  await waitFor(application.cdp, `document.querySelector('[data-operational-edit-kind="Point"]')`);
  await setFieldByLabel(application.cdp, 'Feature name', 'Synthetic first binding feature');
  await focusOperationalEditor(application.cdp);
  await dispatchOperationalEditorKey(application.cdp, 'Enter');
  await click(application.cdp, 'Save feature');
  await waitFor(application.cdp, `document.body.innerText.includes("Autosave idle")`);
  await waitForSavedFeatureCount(canonicalDocument, 1);
  const bound = parseBundle(await readNativeDocument(canonicalDocument)).project
    .operationalFeatureLayers[0];
  if (
    JSON.stringify(bound.projectCrs) !==
    JSON.stringify({ axisOrder: 'easting-northing', identifier: 'EPSG:32615', kind: 'projected' })
  ) {
    // Canonical manifests sort keys; compare semantics independently of object key order.
    if (
      bound.projectCrs?.identifier !== 'EPSG:32615' ||
      bound.projectCrs?.kind !== 'projected' ||
      bound.projectCrs?.axisOrder !== 'easting-northing'
    )
      throw new Error('First feature did not bind the exact project CRS.');
  }
  await click(application.cdp, 'Delete layer');
  await waitForSavedFeatureCount(canonicalDocument, 0);
  recordCorrection('empty-layer-exact-project-crs-binding', {
    emptyUnbound: true,
    firstFeatureBound: true,
    projectCrs: bound.projectCrs,
  });
  await click(application.cdp, 'Parcels');
  await click(application.cdp, 'Add Parcel');
  await setLabeledValue(application.cdp, 'Name', 'Synthetic acceptance parcel');
  await setLabeledTextAreaValue(
    application.cdp,
    'Closed polygon coordinate rows (x, y)',
    '500005, 4499995\n500085, 4499995\n500085, 4499945\n500005, 4499945\n500005, 4499995',
  );
  await click(application.cdp, 'Save Parcel');
  await waitFor(application.cdp, `document.body.innerText.includes("Synthetic acceptance parcel")`);
  mark('projected-terrain-and-parcel', {
    terrainCrs: 'EPSG:32615',
    terrainDimensions: [3, 2],
    parcelCount: 1,
  });

  await click(application.cdp, 'Operations');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')`,
  );

  const countBeforeWorkerCancellation = await operationalCount(
    application.cdp,
    'operationalFeatureCount',
  );
  await setFileInput(application.cdp, 'Choose operational GeoJSON file', nearBudgetGeoJson);
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalImportWorkerStage === "started"`,
  );
  const cancellationStartedAt = performance.now();
  await click(application.cdp, 'Cancel worker review');
  await waitFor(
    application.cdp,
    `(() => {
      const workspace = document.querySelector('[aria-label="Operational mapping workspace"]');
      return workspace?.dataset.operationalImportWorkerStage === "cancelled" &&
        workspace?.dataset.operationalImporting === "false" &&
        !document.querySelector('[aria-label="Operational GeoJSON import review"]');
    })()`,
  );
  const cancellationLatencyMs = performance.now() - cancellationStartedAt;
  await assertFeatureCount(application.cdp, countBeforeWorkerCancellation);
  if (cancellationLatencyMs > 1_000) {
    throw new Error(
      `After-start operational worker cancellation exceeded 1,000 ms (${cancellationLatencyMs.toFixed(3)} ms).`,
    );
  }

  const rendererHeapBaseline = await application.cdp.call('Runtime.getHeapUsage');
  await setFileInput(application.cdp, 'Choose operational GeoJSON file', nearBudgetGeoJson);
  let rendererPeakHeapBytes = rendererHeapBaseline.usedSize;
  const responsiveReviewStartedAt = performance.now();
  while (performance.now() - responsiveReviewStartedAt < 30_000) {
    const heap = await application.cdp.call('Runtime.getHeapUsage');
    rendererPeakHeapBytes = Math.max(rendererPeakHeapBytes, heap.usedSize);
    const ready = await evaluate(
      application.cdp,
      `document.querySelector('[aria-label="Operational GeoJSON import review"]')?.dataset.operationalImportNormalizedFeatures === "37"`,
    );
    if (ready) break;
    await delay(16);
  }
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational GeoJSON import review"]')?.dataset.operationalImportNormalizedFeatures === "37"`,
  );
  await delay(32);
  const nearBudgetWorkspace = await readDataset(
    application.cdp,
    '[aria-label="Operational mapping workspace"]',
  );
  const nearBudgetReview = await readDataset(
    application.cdp,
    '[aria-label="Operational GeoJSON import review"]',
  );
  operationalWorkerEvidence = {
    workerDurationMs: Number(nearBudgetReview.operationalImportWorkerDurationMs),
    rendererHeartbeatCount: Number(nearBudgetWorkspace.operationalImportHeartbeatCount),
    rendererHeartbeatMaximumLatencyMs: Number(
      nearBudgetWorkspace.operationalImportHeartbeatMaximumLatencyMs,
    ),
    afterStartCancellationLatencyMs: Number(cancellationLatencyMs.toFixed(3)),
    transferredBytes: Number(nearBudgetReview.operationalImportTransferredBytes),
    estimatedWorkerPeakAllocationBytes: Number(
      nearBudgetReview.operationalImportEstimatedPeakAllocationBytes,
    ),
    rendererHeapBaselineBytes: rendererHeapBaseline.usedSize,
    rendererPeakHeapBytes,
    projectCoordinateCount: Number(nearBudgetReview.operationalImportProjectCoordinateCount),
    sourceCoordinateCount: Number(nearBudgetReview.operationalImportSourceCoordinateCount),
    totalStoredCoordinateCount: Number(
      nearBudgetReview.operationalImportTotalStoredCoordinateCount,
    ),
    reviewDisplayedAfterCancellation: false,
    projectMutationAfterCancellation: false,
  };
  if (
    !Number.isFinite(operationalWorkerEvidence.workerDurationMs) ||
    operationalWorkerEvidence.workerDurationMs <= 0 ||
    operationalWorkerEvidence.rendererHeartbeatCount < 1 ||
    !Number.isFinite(operationalWorkerEvidence.rendererHeartbeatMaximumLatencyMs) ||
    operationalWorkerEvidence.rendererHeartbeatMaximumLatencyMs > 500 ||
    operationalWorkerEvidence.transferredBytes <= 0 ||
    operationalWorkerEvidence.estimatedWorkerPeakAllocationBytes <= 0 ||
    operationalWorkerEvidence.rendererPeakHeapBytes <
      operationalWorkerEvidence.rendererHeapBaselineBytes ||
    operationalWorkerEvidence.projectCoordinateCount > 100_000 ||
    operationalWorkerEvidence.sourceCoordinateCount > 75_000 ||
    operationalWorkerEvidence.totalStoredCoordinateCount > 150_000
  ) {
    throw new Error(
      `Packaged near-budget worker evidence is invalid: ${JSON.stringify(operationalWorkerEvidence)}.`,
    );
  }
  await click(application.cdp, 'Cancel review');
  await waitFor(application.cdp, `document.body.innerText.includes("review cancelled")`);
  await assertFeatureCount(application.cdp, countBeforeWorkerCancellation);

  await click(application.cdp, 'Choose native GeoJSON');
  openNativeOperationalGeoJsonDialog({
    source: validGeoJson,
    outputRoot: inputRoot,
    rootPid: application.rootPid,
    executable,
  });
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational GeoJSON import review"]')?.dataset.operationalImportNormalizedFeatures === "3"`,
  );
  const review = await readDataset(
    application.cdp,
    '[aria-label="Operational GeoJSON import review"]',
  );
  if (
    review.operationalImportSourceCrs !== 'EPSG:4326' ||
    review.operationalImportProjectCrs !== 'EPSG:32615' ||
    review.operationalImportReprojection !== 'true'
  ) {
    throw new Error(
      `Packaged WGS84 review is not bound to reprojection: ${JSON.stringify(review)}`,
    );
  }
  mark('reviewed-wgs84-reprojection', {
    sourceCrs: review.operationalImportSourceCrs,
    projectCrs: review.operationalImportProjectCrs,
    normalizedFeatures: Number(review.operationalImportNormalizedFeatures),
    sourceFingerprint: review.operationalImportSourceFingerprint,
    importedLineageRederived: true,
    worker: operationalWorkerEvidence,
  });
  await setFieldByLabel(application.cdp, 'Layer name', layerName);
  await click(application.cdp, 'Confirm atomic import');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalFeatureCount === "3"`,
  );
  importedFeatureCount = 3;
  for (const text of ['Gate Center', 'Profile Transect', 'Outside Audit Zone']) {
    await waitFor(application.cdp, `document.body.innerText.includes(${JSON.stringify(text)})`);
  }
  mark('imported-mixed-geometries', {
    point: 1,
    lineString: 1,
    polygon: 1,
    sourceGeometryRetained: true,
  });

  await clickButtonContaining(application.cdp, 'Gate Center');
  await click(application.cdp, 'Edit selected');
  await setFieldByLabel(application.cdp, 'New feature tag', 'cancelled, tag');
  await click(application.cdp, 'Add tag');
  await click(application.cdp, 'Cancel without saving');
  await click(application.cdp, 'Edit selected');
  if (
    await evaluate(
      application.cdp,
      `document.querySelector('[aria-label="Feature tags"]')?.innerText.includes('cancelled, tag')`,
    )
  )
    throw new Error('Cancel persisted a draft tag.');
  for (const tag of ['north, access', '東京 🌿', 'remove, me']) {
    await setFieldByLabel(application.cdp, 'New feature tag', tag);
    await click(application.cdp, 'Add tag');
  }
  await clickAriaButton(application.cdp, 'Remove tag remove, me');
  const tagEditorText = await elementText(application.cdp, '[aria-label="Feature tags"]');
  if (
    !tagEditorText.includes('north, access') ||
    !tagEditorText.includes('東京 🌿') ||
    tagEditorText.includes('remove, me')
  )
    throw new Error('Structured tag controls changed literal content.');
  const screenshotPath = process.env.LTW_OPERATIONAL_QA_SCREENSHOT;
  if (screenshotPath) {
    if (!path.isAbsolute(screenshotPath)) throw new Error('QA screenshot path must be absolute.');
    await evaluate(
      application.cdp,
      `document.querySelector('[aria-label="Feature tags"]')?.scrollIntoView({ block: 'center' })`,
    );
    const screenshot = await application.cdp.call('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });
    await writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'));
  }
  await click(application.cdp, 'Save feature');
  await click(application.cdp, 'Edit selected');
  const reopenedTags = await elementText(application.cdp, '[aria-label="Feature tags"]');
  if (!reopenedTags.includes('north, access') || !reopenedTags.includes('東京 🌿'))
    throw new Error('Save/reopen split a tag.');
  await click(application.cdp, 'Cancel without saving');
  recordCorrection('structured-tag-editor-save-cancel-reopen', {
    literalComma: true,
    unicode: true,
    addRemove: true,
    cancel: true,
    saveReopen: true,
  });

  await click(application.cdp, 'Duplicate marked/selected');
  await waitForSavedFeatureCount(canonicalDocument, 4);
  const copiedFeatureId = (
    await readDataset(application.cdp, '[aria-label="Operational mapping workspace"]')
  ).operationalSelectedFeatureId;
  const copiedFeature = parseBundle(
    await readNativeDocument(canonicalDocument),
  ).project.operationalFeatures.find((feature) => feature.id === copiedFeatureId);
  if (
    copiedFeature?.provenance.classification !== 'Imported' ||
    !copiedFeature.provenance.copyAudit
  )
    throw new Error('Fresh Imported feature duplication failed.');
  await click(application.cdp, 'Duplicate layer');
  await waitForSavedFeatureCount(canonicalDocument, 8);
  await click(application.cdp, 'Hide layer');
  await clickOperationalLayer(application.cdp, layerName);
  await clickButtonContaining(application.cdp, 'Gate Center copy');
  await click(application.cdp, 'Delete selected');
  await waitForSavedFeatureCount(canonicalDocument, 7);
  const copiedLayer = parseBundle(
    await readNativeDocument(canonicalDocument),
  ).project.operationalFeatureLayers.find((layer) => layer.name === layerName + ' copy');
  if (!copiedLayer || copiedLayer.provenance !== 'Imported' || copiedLayer.featureIds.length !== 4)
    throw new Error('Imported layer duplication failed.');
  assertPackagedCopyAudits(
    parseBundle(await readNativeDocument(canonicalDocument)),
    copiedFeatureId,
  );
  recordCorrection('imported-duplication-independent-copy-audits', {
    featureCopied: true,
    layerCopied: true,
    priorCopyCopied: true,
    sourceDeleted: true,
    copiedFeatures: 4,
  });

  await click(application.cdp, 'New feature');
  await waitFor(application.cdp, `document.querySelector('[data-operational-edit-kind="Point"]')`);
  await setFieldByLabel(application.cdp, 'Feature name', 'Graphical inspection point');
  await focusOperationalEditor(application.cdp);
  await dispatchOperationalEditorKey(application.cdp, 'ArrowRight');
  await dispatchOperationalEditorKey(application.cdp, 'ArrowDown', true);
  await dispatchOperationalEditorKey(application.cdp, 'Enter');
  await waitFor(
    application.cdp,
    `document.querySelector('[data-operational-edit-kind="Point"]')?.dataset.operationalEditCoordinateCount === "1"`,
  );
  const keyboardStatus = await elementText(application.cdp, '#operational-keyboard-cursor-status');
  if (!keyboardStatus.includes('applied at X') || !keyboardStatus.includes('remains transient')) {
    throw new Error(`Packaged keyboard activation status is incomplete: ${keyboardStatus}`);
  }
  const pointX = await readAriaValue(application.cdp, 'Coordinate 1 X');
  await setAriaValue(application.cdp, 'Coordinate 1 X', String(Number(pointX) + 0.25));
  await click(application.cdp, 'Apply');
  await click(application.cdp, 'Save feature');
  await waitFor(application.cdp, `document.body.innerText.includes("Saved Point")`);
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalFeatureCount === "8"`,
  );
  mark('point-edit-save', {
    graphicalCoordinate: true,
    keyboardVisibleFocus: true,
    keyboardFineAndCoarseMovement: true,
    keyboardEnterActivation: true,
    screenReaderStatus: true,
    numericAudit: true,
    persistedOnlyOnSave: true,
    saved: true,
  });

  await selectByAria(application.cdp, 'New operational geometry kind', 'LineString');
  await click(application.cdp, 'New feature');
  await waitFor(
    application.cdp,
    `document.querySelector('[data-operational-edit-kind="LineString"]')`,
  );
  await setFieldByLabel(application.cdp, 'Feature name', 'Graphical service line');
  await clickSvgAtFraction(application.cdp, 0.08, 0.12);
  await clickSvgAtFraction(application.cdp, (400 + 4) / 800, (260 + 20) / 520);
  await waitFor(application.cdp, `document.body.innerText.includes("Snapped")`);
  await clickSvgAtFraction(application.cdp, 0.78, 0.72);
  await waitFor(
    application.cdp,
    `Number(document.querySelector('[data-operational-edit-kind="LineString"]')?.dataset.operationalEditCoordinateCount) === 3`,
  );
  await click(application.cdp, 'Undo');
  await click(application.cdp, 'Redo');
  const lineX = await readAriaValue(application.cdp, 'Coordinate 1 X');
  await setAriaValue(application.cdp, 'Coordinate 1 X', String(Number(lineX) + 0.1));
  await clickFirstEnabledButton(application.cdp, 'Apply');
  const editData = await readDataset(application.cdp, '[data-operational-edit-kind="LineString"]');
  if (
    Number(editData.operationalEditHistoryCount) < 4 ||
    editData.operationalEditValid !== 'true'
  ) {
    throw new Error(`Operational line history/audit is incomplete: ${JSON.stringify(editData)}`);
  }
  await click(application.cdp, 'Save feature');
  await waitFor(application.cdp, `document.body.innerText.includes("Saved LineString")`);
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalFeatureCount === "9"`,
  );
  mark('line-edit-snapping-undo-redo', {
    coordinates: 3,
    snapping: true,
    undoRedo: true,
    numericAudit: true,
    historyEntries: Number(editData.operationalEditHistoryCount),
  });

  const countBeforeCancel = await operationalCount(application.cdp, 'operationalFeatureCount');
  await selectByAria(application.cdp, 'New operational geometry kind', 'Point');
  await click(application.cdp, 'New feature');
  await setFieldByLabel(application.cdp, 'Feature name', 'Cancelled transient point');
  await focusOperationalEditor(application.cdp);
  await dispatchOperationalEditorKey(application.cdp, 'Enter');
  await dispatchOperationalEditorKey(application.cdp, 'Escape');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("no draft geometry was persisted")`,
  );
  const countAfterCancel = await operationalCount(application.cdp, 'operationalFeatureCount');
  if (countAfterCancel !== countBeforeCancel) {
    throw new Error('Cancelling a packaged operational edit changed feature count.');
  }
  mark('edit-cancel-no-mutation', {
    before: countBeforeCancel,
    after: countAfterCancel,
    keyboardEscape: true,
  });

  await clickButtonContaining(application.cdp, 'Profile Transect');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational feature measurements"]')?.dataset.operationalProfileStatus === "available"`,
  );
  await waitFor(application.cdp, `document.body.innerText.includes("Terrain profile:")`);
  const measurementText = await elementText(
    application.cdp,
    '[aria-label="Operational feature measurements"]',
  );
  if (!measurementText.includes('Length:') || !measurementText.includes('resolved')) {
    throw new Error(
      'Packaged operational measurements did not expose length and profile semantics.',
    );
  }
  mark('measurements-and-terrain-profile', {
    projectedLength: true,
    terrainProfile: true,
    unresolvedSemantics: true,
  });

  await click(application.cdp, 'Land records');
  await addLinkedRecord(application.cdp, 'Note', 'Operational acceptance note', 'Synthetic note');
  await addLinkedRecord(
    application.cdp,
    'Observation',
    'Operational acceptance observation',
    'Synthetic observation',
  );
  await addLinkedRecord(
    application.cdp,
    'Work Item',
    'Operational acceptance work item',
    'Synthetic work item',
  );
  await click(application.cdp, 'Add Embedded File');
  openNativeAttachmentDialog({
    source: embeddedAttachment,
    outputRoot: inputRoot,
    rootPid: application.rootPid,
    executable,
  });
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("synthetic-operational-field-note.txt")`,
  );
  await clickCardButton(application.cdp, 'synthetic-operational-field-note.txt', 'Edit');
  await selectByLabel(application.cdp, 'Linked record type', 'operational-feature');
  await selectByLabelText(application.cdp, 'Linked record', 'Profile Transect');
  await click(application.cdp, 'Save Attachment Metadata');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Linked operational-feature: Profile Transect")`,
  );
  mark('records-and-embedded-attachment-linkage', {
    note: true,
    observation: true,
    openWorkItem: true,
    embeddedAttachment: true,
    target: 'Profile Transect',
  });

  await click(application.cdp, 'Terrain');
  await click(application.cdp, 'Orthographic 2D');
  await click(application.cdp, 'Fit Terrain');
  await click(application.cdp, 'Operations');
  try {
    await waitFor(
      application.cdp,
      `document.querySelector('[data-terrain-view-mode="orthographic-2d"]') && Number(document.querySelector('[data-terrain-view-mode="orthographic-2d"]')?.dataset.operationalRenderedVertices) > 0`,
    );
  } catch (error) {
    const telemetry = await evaluate(
      application.cdp,
      `[...document.querySelectorAll('[data-terrain-view-mode]')].map((element) => ({ ...element.dataset, text: element.textContent?.slice(-1200) ?? '' }))`,
    );
    throw new Error(
      `Orthographic operational overlay was not ready: ${JSON.stringify(telemetry)}`,
      {
        cause: error,
      },
    );
  }
  await clickOperationalLayer(application.cdp, layerName);
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalSelectedFeatureId === "" && Number(document.querySelector('[data-terrain-view-mode="orthographic-2d"]')?.dataset.operationalRenderedVertices) > 0`,
  );
  await pickOperationalFeatureAtFraction(application.cdp, 3 / 11, 0.5, 'Gate Center');
  const pickedFeature = await elementText(
    application.cdp,
    '[aria-label="Operational feature measurements"]',
  );
  if (!pickedFeature.includes('Gate Center')) {
    throw new Error(`Terrain picking did not select the center point: ${pickedFeature}`);
  }
  await click(application.cdp, 'Terrain');
  await click(application.cdp, 'Perspective 3D');
  await click(application.cdp, 'Fit Terrain');
  await click(application.cdp, 'Operations');
  await waitFor(
    application.cdp,
    `document.querySelector('[data-terrain-view-mode="perspective-3d"]') && Number(document.querySelector('[data-terrain-view-mode="perspective-3d"]')?.dataset.operationalRenderedVertices) > 0`,
  );
  mark('orthographic-perspective-rendering', {
    orthographic2d: true,
    perspective3d: true,
    terrainDrapedVertices: true,
  });

  await setFieldByLabel(application.cdp, 'Text/name/tag filter', 'Gate Center');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalFilteredFeatureCount === "1"`,
  );
  await setFieldByLabel(application.cdp, 'Text/name/tag filter', '');
  await setFieldByLabel(application.cdp, 'Line width', '1');
  await setFieldByLabel(application.cdp, 'Point size', '4');
  await setFieldByLabel(application.cdp, 'Fill opacity', '0');
  await click(application.cdp, 'Apply metadata/style');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Layer metadata and display style updated.")`,
  );
  await setFieldByLabel(application.cdp, 'Line width', '8');
  await setFieldByLabel(application.cdp, 'Point size', '24');
  await setFieldByLabel(application.cdp, 'Fill opacity', '0.6');
  await selectByLabel(application.cdp, 'Line pattern', 'dashed');
  await selectByLabel(application.cdp, 'Labels', 'name');
  await click(application.cdp, 'Apply metadata/style');
  const renderedBeforeHide = await renderedOperationalVertices(application.cdp);
  await click(application.cdp, 'Hide layer');
  await waitFor(
    application.cdp,
    `Number(document.querySelector('[data-terrain-view-mode]')?.dataset.operationalRenderedVertices) === 0`,
  );
  await click(application.cdp, 'Show layer');
  await waitFor(
    application.cdp,
    `Number(document.querySelector('[data-terrain-view-mode]')?.dataset.operationalRenderedVertices) > 0`,
  );
  await setFieldByLabel(application.cdp, 'New layer name', 'Secondary operational context');
  await click(application.cdp, 'Create layer');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalLayerCount === "3"`,
  );
  await click(application.cdp, 'Move up');
  await clickOperationalLayer(application.cdp, layerName);
  await clickButtonContaining(application.cdp, 'Graphical service line');
  await click(application.cdp, 'Duplicate marked/selected');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalFeatureCount === "10"`,
  );
  const viewerData = await readDataset(application.cdp, '[data-terrain-view-mode]');
  if (Number(viewerData.operationalWarningCount) < 1) {
    throw new Error('No-data/out-of-extent operational placement warnings were not rendered.');
  }
  mark('picking-filter-style-visibility-order-budgets', {
    pickedFeature: 'Gate Center',
    transientFilterCount: 1,
    styled: true,
    exactStyleBounds: {
      lineWidth: [1, 8],
      pointSize: [4, 24],
      fillOpacity: [0, 0.6],
      minimumApplied: true,
      maximumApplied: true,
    },
    hideShow: true,
    reordered: true,
    duplicated: true,
    renderedVertices: renderedBeforeHide,
    placementWarnings: Number(viewerData.operationalWarningCount),
  });

  await click(application.cdp, 'Save');
  await waitForDocumentChange(canonicalDocument, initialCanonicalSha256);
  await waitFor(
    application.cdp,
    `document.body.innerText.includes(' · Saved · Autosave idle') && !document.body.innerText.includes('Unsaved changes')`,
  );
  const populatedBytes = await readNativeDocument(canonicalDocument);
  const populatedSha = sha256(populatedBytes);
  const populatedManifest = parseBundle(populatedBytes);
  assertOperationalManifest(populatedManifest, { minimumLayers: 3, minimumFeatures: 10 });
  projectStateSha256 = operationalProjectStateSha256(populatedManifest);
  network.assertQuiet();
  await network.disable();
  network = null;
  await application.close();
  application = null;

  application = await launchPackaged(profile.path, { waitForChildClose: true });
  await prepareApplication(application);
  network = await installNetworkGuard(application.cdp);
  await waitFor(application.cdp, `document.querySelector('[aria-label="Recent documents"]')`);
  await selectFirstNonEmptyOption(application.cdp, 'Recent documents');
  await click(application.cdp, 'Open Recent');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Opened native document synthetic-operational-acceptance.ltwproj.")`,
  );
  await click(application.cdp, 'Operations');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalFeatureCount === "10"`,
  );
  exactReopenSha256 = sha256(await readNativeDocument(canonicalDocument));
  if (exactReopenSha256 !== populatedSha) {
    throw new Error('Fresh native-document reopen changed canonical bytes.');
  }
  const reopenedManifest = parseBundle(await readNativeDocument(canonicalDocument));
  assertPackagedCopyAudits(reopenedManifest, copiedFeatureId);
  const reopenedGate = reopenedManifest.project.operationalFeatures.find(
    (feature) => feature.name === 'Gate Center',
  );
  if (
    JSON.stringify(reopenedGate.tags) !==
    JSON.stringify(['acceptance', 'synthetic', 'north, access', '東京 🌿'])
  )
    throw new Error('Native reopen changed structured tags.');
  if (operationalProjectStateSha256(reopenedManifest) !== projectStateSha256) {
    throw new Error('Fresh native-document reopen changed operational project state.');
  }
  mark('autosave-close-fresh-reopen-equivalence', {
    canonicalSha256: exactReopenSha256,
    projectStateSha256,
    exactBytes: true,
    copyAuditSurvivesReopen: true,
    literalTagsSurviveReopen: true,
  });

  const hostileBeforeCount = await operationalCount(application.cdp, 'operationalFeatureCount');
  await setFileInput(application.cdp, 'Choose operational GeoJSON file', cancelGeoJson);
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational GeoJSON import review"]')`,
  );
  await click(application.cdp, 'Cancel review');
  await waitFor(application.cdp, `document.body.innerText.includes("review cancelled")`);
  await assertFeatureCount(application.cdp, hostileBeforeCount);

  for (const [candidate, expectedText] of [
    [malformedGeoJson, 'content is malformed or unsupported'],
    [excessiveGeoJson, 'exceeded a bounded resource policy'],
    [legacyCrsGeoJson, 'CRS or focused reprojection is unsupported'],
  ]) {
    const beforeSha = sha256(await readNativeDocument(canonicalDocument));
    await setFileInput(application.cdp, 'Choose operational GeoJSON file', candidate);
    await waitFor(
      application.cdp,
      `document.body.innerText.includes(${JSON.stringify(expectedText)})`,
    );
    await delay(1_000);
    if (sha256(await readNativeDocument(canonicalDocument)) !== beforeSha) {
      throw new Error(`Rejected operational import changed canonical bytes: ${expectedText}.`);
    }
    await assertFeatureCount(application.cdp, hostileBeforeCount);
  }

  await setFileInput(application.cdp, 'Choose operational GeoJSON file', staleGeoJson);
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational GeoJSON import review"]')`,
  );
  const layerCountBeforeStale = await operationalCount(application.cdp, 'operationalLayerCount');
  await setFieldByLabel(application.cdp, 'New layer name', 'Stale review sentinel');
  const beforeSentinelSha = sha256(await readNativeDocument(canonicalDocument));
  await click(application.cdp, 'Create layer');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.operationalLayerCount === ${JSON.stringify(String(layerCountBeforeStale + 1))}`,
  );
  const sentinelSha = await waitForDocumentChange(canonicalDocument, beforeSentinelSha);
  await waitFor(
    application.cdp,
    `!document.querySelector('[aria-label="Operational GeoJSON import review"]')`,
  );
  const staleConfirmAvailable = await evaluate(
    application.cdp,
    `[...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Confirm atomic import')`,
  );
  if (staleConfirmAvailable) {
    throw new Error('Stale operational import confirmation remained available after revision.');
  }
  await delay(1_000);
  if (sha256(await readNativeDocument(canonicalDocument)) !== sentinelSha) {
    throw new Error('Stale operational import commit mutated the canonical document.');
  }
  await assertFeatureCount(application.cdp, hostileBeforeCount);

  await waitFor(application.cdp, `document.body.innerText.includes("Autosave idle")`);
  const beforeExportLayerSelectionSha = sha256(await readNativeDocument(canonicalDocument));
  await clickOperationalLayer(application.cdp, layerName);
  await waitForDocumentChange(canonicalDocument, beforeExportLayerSelectionSha);
  await waitFor(application.cdp, `document.body.innerText.includes("Autosave idle")`);

  await selectByLabel(application.cdp, 'Export target', 'wgs84');
  await selectByLabel(application.cdp, 'Export scope', 'selected-layer');
  await click(application.cdp, 'Prepare export snapshot');
  if (await buttonDisabled(application.cdp, 'Export with native dialog'))
    throw new Error('Prepared native export was unavailable.');
  const beforeRevision = Number(
    (await readDataset(application.cdp, '[aria-label="Operational mapping workspace"]'))
      .operationalContentRevision,
  );
  await click(application.cdp, 'Hide layer');
  if (
    !(await buttonDisabled(application.cdp, 'Export with native dialog')) ||
    !(await buttonDisabled(application.cdp, 'Export to browser'))
  )
    throw new Error('Export snapshot crossed a content revision.');
  await click(application.cdp, 'Show layer');
  const afterRevision = Number(
    (await readDataset(application.cdp, '[aria-label="Operational mapping workspace"]'))
      .operationalContentRevision,
  );
  if (
    afterRevision <= beforeRevision ||
    !(await buttonDisabled(application.cdp, 'Export with native dialog'))
  )
    throw new Error('Restoring content silently revived an old export.');
  await click(application.cdp, 'Save');
  await waitFor(application.cdp, `document.body.innerText.includes("Autosave idle")`);
  const expectedSourceProjectUpdatedAt = parseBundle(await readNativeDocument(canonicalDocument))
    .project.updatedAt;
  recordCorrection('explicit-export-snapshot-revision-invalidation', {
    beforeRevision,
    afterRevision,
    oldSnapshotDisabled: true,
    restoredContentDoesNotRevive: true,
  });
  await application.cdp.call('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: outputRoot,
    eventsEnabled: true,
  });
  const beforeBrowserExport = await fileSnapshot(outputRoot);
  const generatedWindowStartedAt = Date.now();
  await click(application.cdp, 'Prepare export snapshot');
  await click(application.cdp, 'Export to browser');
  browserGeoJson = await waitForNewFile(outputRoot, beforeBrowserExport, /\.geojson$/iu);
  await click(application.cdp, 'Export with native dialog');
  saveNativeOperationalGeoJsonDialog({
    destination: nativeGeoJsonExport,
    outputRoot,
    expectedInitialFilename: expectedLayerExportFilename,
    rootPid: application.rootPid,
    executable,
  });
  await waitForStablePath(nativeGeoJsonExport, 30_000);
  const browserGeoJsonBytes = await readFile(browserGeoJson);
  const nativeGeoJsonBytes = await readFile(nativeGeoJsonExport);
  if (!browserGeoJsonBytes.equals(nativeGeoJsonBytes)) {
    throw new Error('Browser and native operational GeoJSON exports are not byte-identical.');
  }
  const exportedPayload = JSON.parse(nativeGeoJsonBytes.toString('utf8'));
  const gateExport = exportedPayload.features.find(
    (feature) => feature.properties?.ltwName === 'Gate Center',
  );
  const generatedAtMilliseconds = Date.parse(exportedPayload.ltw.generatedAt);
  const exportAssertions = {
    selectedLayerFeatureCount: exportedPayload.features.length === 6,
    inputRootExcluded: !JSON.stringify(exportedPayload).includes(inputRoot),
    attachmentBytesExcluded: !JSON.stringify(exportedPayload).includes(
      'Synthetic operational attachment bytes',
    ),
    losslessStructuredTags:
      JSON.stringify(gateExport?.properties?.ltwTags) ===
      JSON.stringify(['acceptance', 'synthetic', 'north, access', '東京 🌿']),
    generatedAtIsFinite: Number.isFinite(generatedAtMilliseconds),
    generatedAtWithinExportWindow:
      generatedAtMilliseconds >= generatedWindowStartedAt && generatedAtMilliseconds <= Date.now(),
    sourceProjectUpdatedAtMatches:
      exportedPayload.ltw.sourceProjectUpdatedAt === expectedSourceProjectUpdatedAt,
  };
  if (Object.values(exportAssertions).some((assertion) => !assertion)) {
    throw new Error(
      `Operational GeoJSON export scope or privacy boundary is invalid: ${JSON.stringify({
        exportAssertions,
        actualFeatureCount: exportedPayload.features.length,
        actualTags: gateExport?.properties?.ltwTags,
        generatedAt: exportedPayload.ltw.generatedAt,
        generatedWindowStartedAt: new Date(generatedWindowStartedAt).toISOString(),
        sourceProjectUpdatedAt: exportedPayload.ltw.sourceProjectUpdatedAt,
        expectedSourceProjectUpdatedAt,
      })}.`,
    );
  }
  mark('deterministic-native-geojson-export', {
    browserSha256: sha256(browserGeoJsonBytes),
    nativeSha256: sha256(nativeGeoJsonBytes),
    byteIdentical: true,
    featureCount: exportedPayload.features.length,
    targetCrs: exportedPayload.ltw.targetCrs.identifier,
    schemaVersion: exportedPayload.ltw.schemaVersion,
    losslessStructuredTags: true,
    generatedAt: exportedPayload.ltw.generatedAt,
    sourceProjectUpdatedAt: exportedPayload.ltw.sourceProjectUpdatedAt,
    truthfulGeneratedTimestamp: true,
  });

  await clickButtonContaining(application.cdp, 'Profile Transect');
  await click(application.cdp, 'Reports');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Include operational map context"]')`,
  );
  await setCheckboxByAria(application.cdp, 'Include operational map context', true);
  await click(application.cdp, 'Capture and generate');
  await waitFor(application.cdp, `document.body.innerText.includes("operational features")`);
  const beforeReport = await fileSnapshot(outputRoot);
  await click(application.cdp, 'Export HTML');
  reportHtml = await waitForNewFile(outputRoot, beforeReport, /-report\.html$/iu);
  const reportBytes = await readFile(reportHtml);
  const reportText = reportBytes.toString('utf8');
  for (const expected of [
    'Operational map context',
    layerName,
    'Profile Transect',
    'Operational acceptance observation',
    'Operational acceptance work item',
    'Overlay fingerprint',
  ]) {
    if (!reportText.includes(expected)) throw new Error(`Operational report omitted ${expected}.`);
  }
  if (reportText.includes('Synthetic operational attachment bytes')) {
    throw new Error('Operational report embedded private attachment bytes.');
  }
  mark('provenance-report-integration', {
    identity: path.basename(reportHtml),
    sha256: sha256(reportBytes),
    linkedObservation: true,
    linkedOpenWorkItem: true,
    overlayFingerprint: true,
  });
  await click(application.cdp, 'Close');

  await click(application.cdp, 'Save');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes(' · Saved · Autosave idle') && !document.body.innerText.includes('Unsaved changes')`,
  );
  const beforeBundle = await fileSnapshot(outputRoot);
  await click(application.cdp, 'Export Project');
  projectBundle = await waitForNewFile(outputRoot, beforeBundle, /\.ltwproj$/iu);
  const exportedBundleBytes = await readFile(projectBundle);
  const exportedBundleManifest = parseBundle(exportedBundleBytes);
  const transferStateSha256 = operationalProjectStateSha256(exportedBundleManifest);
  const beforeMetadataCanonicalBytes = await readNativeDocument(canonicalDocument);
  finalCanonicalSha256 = sha256(beforeMetadataCanonicalBytes);
  const metadataBundle = path.join(inputRoot, 'synthetic-hostile-metadata.ltwproj');
  const metadataBytes = createMetadataHeavyBundle(exportedBundleBytes);
  if (metadataBytes.readUInt32LE(12) >= 8 * 1024 * 1024)
    throw new Error(
      'Metadata fixture must exercise operational admission below the container limit.',
    );
  await writeFile(metadataBundle, metadataBytes, { flag: 'wx' });
  await setFileInput(application.cdp, 'Choose project bundle', metadataBundle);
  await waitFor(
    application.cdp,
    `/Operational metadata exceeds the aggregate UTF-8 byte budget/i.test(document.body.innerText)`,
  );
  const afterMetadataCanonicalBytes = await readNativeDocument(canonicalDocument);
  if (sha256(afterMetadataCanonicalBytes) !== finalCanonicalSha256) {
    const before = parseBundle(beforeMetadataCanonicalBytes);
    const after = parseBundle(afterMetadataCanonicalBytes);
    console.error('Metadata rejection comparison', {
      changedProjectFields: Object.keys(before.project).filter(
        (key) => stableStringify(before.project[key]) !== stableStringify(after.project[key]),
      ),
      changedDocumentFields: Object.keys(before.document).filter(
        (key) => stableStringify(before.document[key]) !== stableStringify(after.document[key]),
      ),
    });
    throw new Error('Metadata-heavy admission changed the canonical document.');
  }
  await click(application.cdp, 'Operations');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')`,
  );
  await assertFeatureCount(application.cdp, hostileBeforeCount);
  recordCorrection('metadata-heavy-hostile-admission-no-mutation', {
    features: 16,
    geometry: 'Point',
    manifestBytes: metadataBytes.readUInt32LE(12),
    belowContainerLimit: true,
    operationalMetadataRejected: true,
    canonicalUnchanged: true,
  });
  const futureBundle = path.join(inputRoot, 'synthetic-future-bundle.ltwproj');
  await writeFile(futureBundle, createFutureBundle(exportedBundleBytes), { flag: 'wx' });
  await setFileInput(application.cdp, 'Choose project bundle', futureBundle);
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Project bundle format version 3 is unsupported")`,
  );
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("${projectName}") && document.body.innerText.includes("synthetic-operational-acceptance.ltwproj")`,
  );
  if (sha256(await readNativeDocument(canonicalDocument)) !== finalCanonicalSha256) {
    throw new Error('Future bundle import changed the canonical native document.');
  }
  mark('hostile-future-crs-stale-cancel-no-mutation', {
    cancelledReview: true,
    malformedRejected: true,
    excessiveRejected: true,
    unsupportedCrsRejected: true,
    staleCommitRejected: true,
    staleReviewRemovedOnRevision: true,
    futureBundleRejected: true,
    featureCount: hostileBeforeCount,
  });

  await click(application.cdp, 'Close Document');
  await waitFor(application.cdp, `document.body.innerText.includes("No project open")`);
  await setFileInput(application.cdp, 'Choose project bundle', projectBundle);
  await waitFor(
    application.cdp,
    `document.body.innerText.includes('Saved locally') && document.body.innerText.includes(${JSON.stringify(projectName)})`,
  );
  await click(application.cdp, 'Operations');
  await waitFor(
    application.cdp,
    `document.querySelector('[aria-label="Operational mapping workspace"]')?.dataset.projectSchemaVersion === "6"`,
  );
  const transferred = await indexedDbOperationalState(application.cdp, projectName);
  if (transferred.sha256 !== transferStateSha256) {
    throw new Error(
      `Native-to-local bundle transfer changed operational state (${transferStateSha256} != ${transferred.sha256}).`,
    );
  }
  const storageIdentity = await evaluate(
    application.cdp,
    `document.querySelector('[aria-label="Project workspace"] strong')?.nextElementSibling?.textContent ?? ''`,
  );
  const localActionsAvailable = await evaluate(
    application.cdp,
    `[...document.querySelectorAll('[aria-label="Project workspace"] button')].some(button => button.textContent?.trim() === 'Save As') && [...document.querySelectorAll('[aria-label="Project workspace"] button')].some(button => button.textContent?.trim() === 'Delete Project')`,
  );
  if (
    !storageIdentity.startsWith('Saved locally') ||
    storageIdentity.includes('synthetic-operational-acceptance.ltwproj') ||
    !localActionsAvailable
  ) {
    throw new Error('Bundle transfer did not enter independent local-database mode.');
  }
  mark('project-bundle-local-database-transfer', {
    bundleIdentity: path.basename(projectBundle),
    bundleSha256: sha256(exportedBundleBytes),
    operationalStateSha256: transferStateSha256,
    exactEquivalent: true,
    storeSyncClaimed: false,
  });

  finalLayerCount = transferred.layerCount;
  finalFeatureCount = transferred.featureCount;
  const nad83Bundle = path.join(inputRoot, 'synthetic-nad83-identity.ltwproj');
  await writeFile(
    nad83Bundle,
    rewriteBundle(emptyDocumentBytes, (manifest) => {
      manifest.document.documentId = 'synthetic-nad83-document';
      manifest.project.id = 'synthetic-nad83-project';
      manifest.project.name = 'Synthetic NAD83 identity';
      manifest.project.spatialReference = {
        id: 'project-spatial-reference',
        status: 'known',
        crs: { status: 'known', value: { identifier: 'EPSG:4269' } },
        horizontalUnits: { status: 'known', value: { code: 'degree', label: 'degrees' } },
        establishedByTerrainLayerId: null,
        establishedBySourceFingerprint: null,
      };
    }),
    { flag: 'wx' },
  );
  await setFileInput(application.cdp, 'Choose project bundle', nad83Bundle);
  await waitFor(application.cdp, `document.body.innerText.includes("Synthetic NAD83 identity")`);
  await click(application.cdp, 'Operations');
  await setFieldByLabel(application.cdp, 'New layer name', 'NAD83 geographic layer');
  await click(application.cdp, 'Create layer');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("geographic degree editing is disabled")`,
  );
  if (!(await buttonDisabled(application.cdp, 'New feature')))
    throw new Error('EPSG:4269 masqueraded as projected editing.');
  await click(application.cdp, 'Save');
  await waitFor(application.cdp, `document.body.innerText.includes("Saved locally")`);
  const beforeNad83Export = await fileSnapshot(outputRoot);
  await click(application.cdp, 'Export Project');
  const nad83Export = await waitForNewFile(outputRoot, beforeNad83Export, /\.ltwproj$/iu);
  const geographicLayerCrs = parseBundle(await readFile(nad83Export)).project
    .operationalFeatureLayers[0]?.projectCrs;
  if (
    geographicLayerCrs?.identifier !== 'EPSG:4269' ||
    geographicLayerCrs?.kind !== 'geographic' ||
    geographicLayerCrs?.axisOrder !== 'longitude-latitude'
  )
    throw new Error('Saved NAD83 user layer has false CRS semantics.');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes('Saved locally') && !document.body.innerText.includes('Unsaved changes') && [...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Save' && button.disabled)`,
  );
  recordCorrection('nad83-geographic-identity-no-projected-editing', {
    projectCrs: geographicLayerCrs,
    projectedEditingDisabled: true,
  });
  // Populate the legacy stage field only after the native NAD83 assertion above succeeds.
  stageDetails.set(
    'reviewed-wgs84-reprojection',
    Object.freeze({
      ...stageDetails.get('reviewed-wgs84-reprojection'),
      non4326GeographicRefusedAsProjected: true,
    }),
  );
  network.assertQuiet();
  mark('zero-unexpected-network', { unexpectedRequests: 0 });
  await network.disable();
  network = null;
  await application.close();
  application = null;
} catch (error) {
  primaryError = error;
  console.error('[package-operational-mapping] Primary failure:', error);
}

const cleanupErrors = [];
if (network) {
  try {
    await network.disable();
  } catch (error) {
    cleanupErrors.push(new Error('Operational package network cleanup failed.', { cause: error }));
  }
}
if (application) {
  try {
    await application.close();
  } catch (error) {
    cleanupErrors.push(
      new Error('Operational package application cleanup failed.', { cause: error }),
    );
  }
}
let residualProcessCount = null;
let processCensusAttempts = 0;
const incompleteCensusAttempts = [];
try {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    processCensusAttempts = attempt;
    try {
      residualProcessCount = exactExecutableProcessCount(executable, {
        label: 'Operational package residual-process census',
      });
      break;
    } catch (error) {
      if (error?.code !== 'ERR_INCOMPLETE_PROCESS_CENSUS' || attempt === 3) throw error;
      incompleteCensusAttempts.push(attempt);
      console.log(
        '[package-operational-mapping] Incomplete shutdown census attempt ' +
          attempt +
          '; waiting for a fresh complete query.',
      );
      await delay(250);
    }
  }
} catch (error) {
  cleanupErrors.push(error);
}
try {
  if (residualProcessCount !== 0)
    throw new Error(
      'Run-owned roots retained until a complete census proves zero residual processes.',
    );
  await removeOwnedProfile(profile);
  await rm(inputRoot, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  await rm(outputRoot, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  cleanupSucceeded = !existsSync(profile.path) && !existsSync(inputRoot) && !existsSync(outputRoot);
  if (!cleanupSucceeded)
    throw new Error('Run-owned operational package roots remain after cleanup.');
} catch (error) {
  cleanupErrors.push(new Error('Operational package owned-root cleanup failed.', { cause: error }));
}
try {
  protectedAfter = protectedScopeSnapshot();
  if (JSON.stringify(protectedAfter) !== JSON.stringify(protectedBefore)) {
    throw new Error('Protected profile, installation, shortcut, or uninstall state changed.');
  }
} catch (error) {
  cleanupErrors.push(
    new Error('Operational package protected-scope verification failed.', { cause: error }),
  );
}

if (!primaryError && residualProcessCount === 0 && cleanupSucceeded) {
  mark('zero-residual-processes-and-owned-cleanup', {
    residualProcessCount,
    processCensusAttempts,
    incompleteCensusAttempts,
    profileRemoved: true,
    inputsRemoved: true,
    outputsRemoved: true,
  });
}
if (!primaryError && cleanupErrors.length === 0 && protectedAfter) {
  mark('protected-profile-install-shortcut-uninstall-unchanged', {
    unchanged: true,
    realProfilePresent: protectedAfter.realProfile.present,
    realInstallPresent: protectedAfter.realInstall.present,
    startMenuShortcutPresent: protectedAfter.startMenuShortcut.present,
    desktopShortcutPresent: protectedAfter.desktopShortcut.present,
    uninstallEntryPresent: protectedAfter.uninstallEntry.present,
  });
}

if (residualProcessCount !== null && residualProcessCount !== 0 && !primaryError) {
  primaryError = new Error(
    `Operational package smoke left ${residualProcessCount} residual process(es).`,
  );
}
if (primaryError || cleanupErrors.length > 0) {
  const errors = [...(primaryError ? [primaryError] : []), ...cleanupErrors];
  throw errors.length === 1
    ? errors[0]
    : new AggregateError(errors, 'Operational package acceptance and cleanup reported failures.');
}
for (const stage of OPERATIONAL_PACKAGE_STAGES) {
  if (!stageDetails.has(stage))
    throw new Error(`Operational package stage was not proven: ${stage}.`);
}

for (const correction of requiredCorrections) {
  if (!correctionDetails.has(correction))
    throw new Error('Operational correction assertion was not proven: ' + correction);
}

const evidence = {
  reviewCorrections: Object.fromEntries(correctionDetails),
  schemaVersion: 1,
  sourceSha,
  version,
  releaseMode: releaseIdentity?.releaseMode ?? null,
  runId: releaseIdentity?.runId ?? null,
  runStartedAt: releaseIdentity?.runStartedAt ?? null,
  completedAt: new Date().toISOString(),
  status: 'passed',
  stages: OPERATIONAL_PACKAGE_STAGES.map((id) => ({
    id,
    status: 'passed',
    details: stageDetails.get(id),
  })),
  project: {
    schemaVersion: 6,
    importedFeatureCount,
    finalLayerCount,
    finalFeatureCount,
    operationalStateSha256: projectStateSha256,
  },
  nativeDocument: {
    identity: path.basename(canonicalDocument),
    initialSha256: initialCanonicalSha256,
    exactReopenSha256,
    finalSha256: finalCanonicalSha256,
  },
  artifacts: {
    geoJsonIdentity: path.basename(nativeGeoJsonExport),
    geoJsonSha256: stageDetails.get('deterministic-native-geojson-export').nativeSha256,
    reportIdentity: path.basename(reportHtml),
    reportSha256: stageDetails.get('provenance-report-integration').sha256,
    bundleIdentity: path.basename(projectBundle),
    bundleSha256: stageDetails.get('project-bundle-local-database-transfer').bundleSha256,
  },
  unexpectedNetworkRequests: 0,
  residualProcessCount,
  cleanup: { runOwnedRootsRemoved: cleanupSucceeded },
  protectedScopeUnchanged: true,
};
if (releaseIdentity) {
  validateOperationalPackageEvidence(evidence, { sourceSha, version, ...releaseIdentity });
}
await mkdir(evidenceDirectory, { recursive: true });
await writeFile(
  path.join(evidenceDirectory, 'package-operational-mapping.json'),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
await bindPackagedWorkerPerformanceEvidence();
console.log(JSON.stringify(evidence, null, 2));

async function bindPackagedWorkerPerformanceEvidence() {
  if (!releaseIdentity?.runId || !releaseIdentity.runStartedAt) return;
  const filename = path.join(evidenceDirectory, 'operational-mapping-performance.json');
  if (!existsSync(filename)) {
    throw new Error('Operational performance evidence is unavailable for packaged worker binding.');
  }
  const performanceEvidence = JSON.parse(await readFile(filename, 'utf8'));
  if (
    performanceEvidence.schemaVersion !== 2 ||
    performanceEvidence.sourceSha !== sourceSha ||
    performanceEvidence.runId !== releaseIdentity.runId ||
    performanceEvidence.runStartedAt !== releaseIdentity.runStartedAt ||
    performanceEvidence.packagedWorker !== null ||
    !operationalWorkerEvidence
  ) {
    throw new Error('Operational performance evidence cannot accept packaged worker measurements.');
  }
  await writeFile(
    filename,
    `${JSON.stringify(
      { ...performanceEvidence, packagedWorker: operationalWorkerEvidence },
      null,
      2,
    )}\n`,
  );
}

function mark(stage, details) {
  if (!OPERATIONAL_PACKAGE_STAGES.includes(stage)) throw new Error(`Unknown stage ${stage}.`);
  if (stageDetails.has(stage)) throw new Error(`Duplicate operational package stage ${stage}.`);
  stageDetails.set(stage, Object.freeze(details));
  console.log(`[package-operational-mapping] PASS ${stage}`);
}

async function prepareApplication(instance) {
  await instance.cdp.call('Runtime.enable');
  await instance.cdp.call('Page.enable');
  const unsubscribeDialog = instance.cdp.on('Page.javascriptDialogOpening', () => {
    void instance.cdp.call('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
  });
  const close = instance.close;
  instance.close = async () => {
    try {
      return await close();
    } finally {
      unsubscribeDialog();
    }
  };
}

async function evaluate(cdp, expression) {
  const result = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ?? 'Renderer evaluation failed.',
    );
  }
  return result.result.value;
}

async function setFileInput(cdp, label, filename) {
  const documentNode = await cdp.call('DOM.getDocument', { depth: -1, pierce: true });
  const match = await cdp.call('DOM.querySelector', {
    nodeId: documentNode.root.nodeId,
    selector: `input[aria-label="${label}"]`,
  });
  if (!match.nodeId) throw new Error(`File input not found: ${label}.`);
  await cdp.call('DOM.setFileInputFiles', { nodeId: match.nodeId, files: [filename] });
}

async function setFieldByLabel(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => {
      const expected = ${JSON.stringify(label)};
      const matches = [...document.querySelectorAll('label')].filter(item => {
        const clone = item.cloneNode(true);
        clone.querySelectorAll('input,textarea,select,datalist').forEach(node => node.remove());
        return clone.textContent?.trim() === expected;
      });
      if (matches.length !== 1) throw new Error('Expected one field label: ' + expected + ', got ' + matches.length);
      const field = matches[0].htmlFor
        ? document.getElementById(matches[0].htmlFor)
        : matches[0].querySelector('input,textarea,select');
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) {
        throw new Error('Field is unavailable: ' + expected);
      }
      const prototype = field instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : field instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLSelectElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return field.value;
    })()`,
  );
}

async function selectByLabel(cdp, label, value) {
  return setFieldByLabel(cdp, label, value);
}

async function selectByLabelText(cdp, label, optionText) {
  await evaluate(
    cdp,
    `(() => {
      const expected = ${JSON.stringify(label)};
      const target = [...document.querySelectorAll('label')].find(item => {
        const clone = item.cloneNode(true);
        clone.querySelectorAll('input,textarea,select,datalist').forEach(node => node.remove());
        return clone.textContent?.trim() === expected;
      });
      const select = target?.htmlFor ? document.getElementById(target.htmlFor) : target?.querySelector('select');
      if (!(select instanceof HTMLSelectElement)) throw new Error('Select unavailable: ' + expected);
      const option = [...select.options].find(candidate => candidate.textContent?.trim() === ${JSON.stringify(optionText)});
      if (!option) throw new Error('Select option unavailable: ' + ${JSON.stringify(optionText)});
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
  );
}

async function selectByAria(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => {
      const select = document.querySelector('select[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(select instanceof HTMLSelectElement)) throw new Error('Aria select unavailable');
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
  );
}

async function selectFirstNonEmptyOption(cdp, label) {
  await evaluate(
    cdp,
    `(() => {
      const select = document.querySelector('select[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(select instanceof HTMLSelectElement)) throw new Error('Select unavailable');
      const option = [...select.options].find(candidate => candidate.value);
      if (!option) throw new Error('Non-empty option unavailable');
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
  );
}

async function setAriaValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => {
      const field = document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(field instanceof HTMLInputElement)) throw new Error('Aria input unavailable');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
  );
}

async function readAriaValue(cdp, label) {
  return evaluate(
    cdp,
    `document.querySelector('[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]')?.value ?? ''`,
  );
}

async function focusOperationalEditor(cdp) {
  const focused = await evaluate(
    cdp,
    `(() => {
      const surface = document.querySelector('svg[aria-label^="Operational "][aria-label*="graphical editor with visible keyboard cursor"]');
      if (!(surface instanceof SVGSVGElement)) throw new Error('Operational keyboard editor unavailable');
      surface.focus();
      return document.activeElement === surface &&
        Boolean(surface.querySelector('[data-operational-keyboard-cursor="true"]'));
    })()`,
  );
  if (focused !== true)
    throw new Error('Operational keyboard editor did not expose visible focus.');
}

async function dispatchOperationalEditorKey(cdp, key, shiftKey = false) {
  await evaluate(
    cdp,
    `(() => {
      const surface = document.activeElement;
      if (!(surface instanceof SVGSVGElement)) throw new Error('Operational keyboard editor is not focused');
      surface.dispatchEvent(new KeyboardEvent('keydown', {
        key: ${JSON.stringify(key)},
        shiftKey: ${JSON.stringify(shiftKey)},
        bubbles: true,
        cancelable: true,
      }));
    })()`,
  );
}

async function clickSvgAtFraction(cdp, xFraction, yFraction) {
  const point = await evaluate(
    cdp,
    `(() => {
      const surface = document.querySelector('svg[aria-label^="Operational "][aria-label*="graphical editor"]');
      if (!(surface instanceof SVGSVGElement)) throw new Error('Operational edit SVG unavailable');
      surface.scrollIntoView({ block: 'center', inline: 'center' });
      const bounds = surface.getBoundingClientRect();
      return { x: bounds.left + bounds.width * ${xFraction}, y: bounds.top + bounds.height * ${yFraction} };
    })()`,
  );
  await dispatchClick(cdp, point.x, point.y);
}

async function clickTerrainAtFraction(cdp, xFraction, yFraction) {
  const point = await evaluate(
    cdp,
    `(() => {
      const canvas = document.querySelector('canvas[aria-label^="Interactive terrain surface"]');
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Terrain canvas unavailable');
      canvas.scrollIntoView({ block: 'center', inline: 'center' });
      const bounds = canvas.getBoundingClientRect();
      const x = bounds.left + bounds.width * ${xFraction};
      const y = bounds.top + bounds.height * ${yFraction};
      const target = document.elementFromPoint(x, y);
      if (target !== canvas) {
        throw new Error('Terrain canvas center is obscured by ' + (target?.tagName ?? 'nothing'));
      }
      return { x, y };
    })()`,
  );
  await dispatchClick(cdp, point.x, point.y);
}

async function pickOperationalFeatureAtFraction(cdp, xFraction, yFraction, expectedName) {
  const offsets = [
    [0, 0],
    [-0.012, 0],
    [0.012, 0],
    [0, -0.012],
    [0, 0.012],
    [-0.012, -0.012],
    [0.012, -0.012],
    [-0.012, 0.012],
    [0.012, 0.012],
  ];
  for (const [xOffset, yOffset] of offsets) {
    await clickTerrainAtFraction(cdp, xFraction + xOffset, yFraction + yOffset);
    const selected = await evaluate(
      cdp,
      `document.querySelector('[aria-label="Operational feature measurements"]')?.textContent?.includes(${JSON.stringify(expectedName)}) ?? false`,
    );
    if (selected) return;
  }
  throw new Error(`Terrain picking did not select ${expectedName} within the bounded hit target.`);
}

async function dispatchClick(cdp, x, y) {
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
    pointerType: 'mouse',
  });
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
    pointerType: 'mouse',
  });
  await delay(100);
}

async function clickOperationalLayer(cdp, name) {
  await evaluate(
    cdp,
    `(() => {
    const matches = [...document.querySelectorAll('[aria-label="Operational layers"] button')].filter(button => {
      const label = [...button.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim().slice(1).trim();
      return label === ${JSON.stringify(name)} && !button.disabled;
    });
    if (matches.length !== 1) throw new Error('Expected one exact operational layer, got ' + matches.length);
    matches[0].click();
  })()`,
  );
}

async function clickButtonContaining(cdp, text) {
  await waitFor(
    cdp,
    `[...document.querySelectorAll('button')].some(button => button.textContent?.includes(${JSON.stringify(text)}) && !button.disabled)`,
  );
  await evaluate(
    cdp,
    `(() => {
      const matches = [...document.querySelectorAll('button')].filter(button => button.textContent?.includes(${JSON.stringify(text)}) && !button.disabled);
      if (matches.length !== 1) throw new Error('Expected one containing button, got ' + matches.length);
      matches[0].click();
    })()`,
  );
}

async function clickFirstEnabledButton(cdp, text) {
  await evaluate(
    cdp,
    `(() => {
      const button = [...document.querySelectorAll('button')].find(candidate => candidate.textContent?.trim() === ${JSON.stringify(text)} && !candidate.disabled);
      if (!button) throw new Error('Enabled button unavailable: ' + ${JSON.stringify(text)});
      button.click();
    })()`,
  );
}

async function clickCardButton(cdp, heading, buttonText) {
  await evaluate(
    cdp,
    `(() => {
      const title = [...document.querySelectorAll('h3')].find(candidate => candidate.textContent?.trim() === ${JSON.stringify(heading)});
      const card = title?.parentElement;
      const button = [...(card?.querySelectorAll('button') ?? [])].find(candidate => candidate.textContent?.trim() === ${JSON.stringify(buttonText)});
      if (!button) throw new Error('Card action unavailable');
      button.click();
    })()`,
  );
}

async function setCheckboxByAria(cdp, label, checked) {
  await evaluate(
    cdp,
    `(() => {
      const input = document.querySelector('input[aria-label="' + CSS.escape(${JSON.stringify(label)}) + '"]');
      if (!(input instanceof HTMLInputElement) || input.type !== 'checkbox') throw new Error('Checkbox unavailable');
      if (input.checked !== ${Boolean(checked)}) input.click();
    })()`,
  );
}

async function addLinkedRecord(cdp, buttonKind, title, content) {
  await click(cdp, `Add ${buttonKind}`);
  await setLabeledValue(cdp, 'Title', title);
  if (buttonKind === 'Work Item') await setLabeledTextAreaValue(cdp, 'Description', content);
  else await setLabeledTextAreaValue(cdp, 'Content', content);
  const linked = await evaluate(
    cdp,
    `document.getElementById('record-operational-feature')?.selectedOptions?.[0]?.textContent?.includes('Profile Transect') ?? false`,
  );
  if (!linked)
    throw new Error(`${buttonKind} draft did not inherit the selected operational link.`);
  await click(cdp, `Save ${buttonKind.toLowerCase()}`);
  await waitFor(cdp, `document.body.innerText.includes(${JSON.stringify(title)})`);
}

async function readDataset(cdp, selector) {
  return evaluate(
    cdp,
    `(() => { const element=document.querySelector(${JSON.stringify(selector)}); if(!(element instanceof HTMLElement)) throw new Error('Dataset element unavailable'); return {...element.dataset}; })()`,
  );
}

async function elementText(cdp, selector) {
  return evaluate(
    cdp,
    `document.querySelector(${JSON.stringify(selector)})?.innerText ?? document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`,
  );
}

async function operationalCount(cdp, field) {
  const data = await readDataset(cdp, '[aria-label="Operational mapping workspace"]');
  const value = Number(data[field]);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(`Invalid operational count ${field}.`);
  return value;
}

async function assertFeatureCount(cdp, expected) {
  const actual = await operationalCount(cdp, 'operationalFeatureCount');
  if (actual !== expected)
    throw new Error(`Operational feature count changed: ${expected} != ${actual}.`);
}

async function renderedOperationalVertices(cdp) {
  const data = await readDataset(cdp, '[data-terrain-view-mode]');
  const value = Number(data.operationalRenderedVertices);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('Operational rendered vertex evidence is unavailable.');
  }
  return value;
}

async function indexedDbOperationalState(cdp, name) {
  const project = await evaluate(
    cdp,
    `(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('land-terrain-workspace');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const projects = await new Promise((resolve, reject) => {
        const transaction = db.transaction('projects', 'readonly');
        const request = transaction.objectStore('projects').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
      const project = projects.find(candidate => candidate.name === ${JSON.stringify(name)});
      if (!project) throw new Error('Transferred local project is unavailable.');
      return {
        schemaVersion: project.schemaVersion,
        operationalFeatureLayers: project.operationalFeatureLayers,
        operationalFeatures: project.operationalFeatures,
        notes: project.notes,
        observations: project.observations,
        workItems: project.workItems,
        attachments: project.attachments,
        settings: project.settings
      };
    })()`,
  );
  return {
    sha256: sha256(Buffer.from(stableStringify(project))),
    layerCount: project.operationalFeatureLayers.length,
    featureCount: project.operationalFeatures.length,
  };
}

function parseBundle(bytes) {
  if (bytes.subarray(0, 7).toString('ascii') !== 'LTWPROJ') throw new Error('Bundle magic failed.');
  if (bytes.readUInt16LE(8) !== 2) throw new Error('Bundle format version is not 2.');
  const manifestLength = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + manifestLength).toString('utf8'));
}

function assertOperationalManifest(manifest, { minimumLayers, minimumFeatures }) {
  const project = manifest.project;
  if (
    project.schemaVersion !== 6 ||
    project.operationalFeatureLayers.length < minimumLayers ||
    project.operationalFeatures.length < minimumFeatures
  ) {
    throw new Error('Canonical operational manifest is incomplete.');
  }
  const linkedRecords = [...project.notes, ...project.observations, ...project.workItems].filter(
    (record) => record.target?.kind === 'operational-feature',
  );
  const linkedAttachments = project.attachments.filter(
    (attachment) => attachment.linkedRecord?.type === 'operational-feature',
  );
  if (linkedRecords.length !== 3 || linkedAttachments.length !== 1) {
    throw new Error('Canonical operational record/attachment links are incomplete.');
  }
}

function operationalProjectStateSha256(manifest) {
  const project = manifest.project;
  return sha256(
    Buffer.from(
      stableStringify({
        schemaVersion: project.schemaVersion,
        operationalFeatureLayers: project.operationalFeatureLayers,
        operationalFeatures: project.operationalFeatures,
        notes: project.notes,
        observations: project.observations,
        workItems: project.workItems,
        attachments: project.attachments,
        settings: project.settings,
      }),
    ),
  );
}

function operationalFixture() {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'gate-center',
        properties: {
          name: 'Gate Center',
          category: 'gate',
          status: 'active',
          tags: 'acceptance, synthetic',
        },
        geometry: { type: 'Point', coordinates: [-92.99982257743929, 40.65072138276311] },
      },
      {
        type: 'Feature',
        id: 'profile-transect',
        properties: {
          name: 'Profile Transect',
          category: 'trail',
          status: 'active',
          tags: 'profile, synthetic',
        },
        geometry: {
          type: 'LineString',
          coordinates: [
            [-92.999941, 40.650811],
            [-92.999526, 40.650586],
            [-92.99911, 40.650361],
          ],
        },
      },
      {
        type: 'Feature',
        id: 'outside-audit-zone',
        properties: {
          name: 'Outside Audit Zone',
          category: 'hazard',
          status: 'planned',
          tags: 'outside, synthetic',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-92.99917, 40.650766],
              [-92.998695, 40.650766],
              [-92.998695, 40.650406],
              [-92.99917, 40.650406],
              [-92.99917, 40.650766],
            ],
          ],
        },
      },
    ],
  };
}

function nearBudgetWorkerFixture() {
  const retainedPropertyValue = 'synthetic-worker-allocation-'.padEnd(7_500, 'x');
  return {
    type: 'FeatureCollection',
    features: Array.from({ length: 37 }, (_, featureIndex) => ({
      type: 'Feature',
      id: `near-budget-worker-${featureIndex}`,
      properties: {
        name: `Near-budget worker feature ${featureIndex}`,
        category: 'synthetic-worker',
        status: 'active',
        ...Object.fromEntries(
          Array.from({ length: 8 }, (_, propertyIndex) => [
            `boundedPayload${propertyIndex}`,
            retainedPropertyValue,
          ]),
        ),
      },
      geometry: {
        type: 'LineString',
        coordinates: Array.from({ length: 2_000 }, (_, coordinateIndex) => [
          -92.9999 + coordinateIndex * 0.000_000_02,
          40.6508 - featureIndex * 0.000_000_2 - coordinateIndex * 0.000_000_01,
        ]),
      },
    })),
  };
}

function singlePointFixture(id) {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id,
        properties: { name: id, category: 'custom', status: 'active' },
        geometry: { type: 'Point', coordinates: [-92.9995, 40.6506] },
      },
    ],
  };
}

function excessivePropertiesFixture() {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'excessive-properties',
        properties: Object.fromEntries(
          Array.from({ length: 70 }, (_, index) => [`property-${index}`, `value-${index}`]),
        ),
        geometry: { type: 'Point', coordinates: [-92.9995, 40.6506] },
      },
    ],
  };
}

function recordCorrection(name, details) {
  if (!requiredCorrections.includes(name) || correctionDetails.has(name))
    throw new Error('Unexpected or repeated correction assertion.');
  correctionDetails.set(name, Object.freeze(details));
  console.log('[package-operational-mapping] PASS correction ' + name);
}

async function buttonDisabled(cdp, text) {
  return evaluate(
    cdp,
    `(() => { const button = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === ${JSON.stringify(text)}); if (!button) throw new Error('Button unavailable'); return button.disabled; })()`,
  );
}
async function clickAriaButton(cdp, label) {
  await evaluate(
    cdp,
    `(() => { const button = document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(label)}) + ']'); if (!button || button.disabled) throw new Error('Tag button unavailable'); button.click(); })()`,
  );
}
async function readNativeDocument(filename, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      return await readFile(filename);
    } catch (error) {
      // Native replacement briefly moves the previous document to its rollback path.
      if (error?.code !== 'ENOENT' || Date.now() >= deadline) throw error;
    }
    await delay(100);
  }
}

async function waitForSavedFeatureCount(filename, expected) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const bytes = await readNativeDocument(filename, Math.max(0, deadline - Date.now()));
    if (parseBundle(bytes).project.operationalFeatures.length === expected) return;
    await delay(100);
  }
  throw new Error('Native document did not persist the expected operational count.');
}

function assertPackagedCopyAudits(manifest, deletedSourceId) {
  const project = manifest.project;
  if (project.operationalFeatures.some((feature) => feature.id === deletedSourceId))
    throw new Error('Historical source deletion was not exercised.');
  const layer = project.operationalFeatureLayers.find(
    (layer) => layer.name === layerName + ' copy',
  );
  if (!layer) throw new Error('Copied layer missing after reopen.');
  const copies = project.operationalFeatures.filter((feature) => feature.layerId === layer.id);
  if (
    copies.length !== 4 ||
    !copies.every(
      (feature) =>
        feature.provenance.classification === 'Imported' &&
        feature.provenance.copyAudit?.copiedFromGeometryFingerprint ===
          feature.geometryFingerprint &&
        feature.provenance.copyAudit?.copiedFromSourceGeometryFingerprint ===
          feature.sourceGeometryFingerprint &&
        feature.provenance.copyAudit?.copyMethod === 'ltw-record-copy' &&
        feature.provenance.copyAudit?.version === '1.0.0',
    ) ||
    !copies.some((feature) => feature.provenance.copyAudit.copiedFromFeatureId === deletedSourceId)
  )
    throw new Error('Reopened historical copy audits are incomplete.');
}
function rewriteBundle(bytes, mutate) {
  const manifestLength = bytes.readUInt32LE(12);
  const manifest = parseBundle(bytes);
  mutate(manifest);
  const encoded = Buffer.from(JSON.stringify(manifest));
  const output = Buffer.concat([
    bytes.subarray(0, 20),
    encoded,
    bytes.subarray(20 + manifestLength),
  ]);
  output.writeUInt32LE(encoded.length, 12);
  return output;
}
function createMetadataHeavyBundle(bytes) {
  return rewriteBundle(bytes, (manifest) => {
    const template = manifest.project.operationalFeatures.find(
      (feature) => feature.name === 'Gate Center',
    );
    const layer = manifest.project.operationalFeatureLayers.find(
      (layer) => layer.id === template.layerId,
    );
    const features = Array.from({ length: 16 }, (_, index) => ({
      ...template,
      id: 'hostile-metadata-' + index,
      description: 'd'.repeat(20000),
      tags: Array.from({ length: 50 }, (_, tag) => 't'.repeat(77) + String(tag).padStart(3, '0')),
      provenance: {
        ...template.provenance,
        warnings: Array.from({ length: 100 }, () => 'w'.repeat(2000)),
        limitations: Array.from({ length: 100 }, () => 'l'.repeat(2000)),
      },
    }));
    manifest.project.operationalFeatures = features;
    manifest.project.operationalFeatureLayers = [
      { ...layer, order: 0, featureIds: features.map((feature) => feature.id) },
    ];
    manifest.project.settings.selectedOperationalFeatureId = null;
    manifest.project.settings.selectedOperationalLayerId = layer.id;
  });
}

function createFutureBundle(bytes) {
  const output = Buffer.from(bytes);
  output.writeUInt16LE(3, 8);
  return output;
}

async function waitForDocumentChange(filename, previousSha256, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let observedSha256 = null;
  while (Date.now() < deadline) {
    const bytes = await readNativeDocument(filename, Math.max(0, deadline - Date.now()));
    const current = sha256(bytes);
    if (current !== previousSha256 && current === observedSha256) return current;
    observedSha256 = current;
    await delay(100);
  }
  throw new Error('Timed out waiting for native operational document update.');
}

async function fileSnapshot(directory) {
  return new Set(await readdir(directory));
}

async function waitForNewFile(directory, before, pattern, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const entry of await readdir(directory)) {
      if (!before.has(entry) && pattern.test(entry) && !entry.endsWith('.crdownload')) {
        const filename = path.join(directory, entry);
        const info = await stat(filename);
        if (info.isFile() && info.size > 0) return filename;
      }
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for run-owned artifact ${pattern}.`);
}

function protectedScopeSnapshot() {
  const appData = requiredEnvironment('APPDATA');
  const localAppData = requiredEnvironment('LOCALAPPDATA');
  const userProfile = requiredEnvironment('USERPROFILE');
  const realInstall = path.join(localAppData, 'Programs', 'Land Terrain Workspace');
  const startMenuShortcut = path.join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Land Terrain Workspace.lnk',
  );
  const desktopShortcut = path.join(userProfile, 'Desktop', 'Land Terrain Workspace.lnk');
  return {
    realProfile: fingerprintProtectedDirectory(path.join(appData, 'app-gis-software')),
    realInstall: fingerprintProtectedDirectory(realInstall),
    startMenuShortcut: fileFingerprint(startMenuShortcut),
    desktopShortcut: fileFingerprint(desktopShortcut),
    uninstallEntry: registryFingerprint('Land Terrain Workspace'),
  };
}

function fileFingerprint(filename) {
  if (!existsSync(filename)) return { present: false, bytes: 0, sha256: null };
  const bytes = readFileSync(filename);
  return { present: true, bytes: bytes.byteLength, sha256: sha256(bytes) };
}

function registryFingerprint(productName) {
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
  if (![0, 1].includes(result.status)) throw new Error('Protected uninstall inventory failed.');
  const normalized = String(result.stdout ?? '').replaceAll('\\', '/');
  return {
    present: /DisplayName\s+REG_SZ\s+Land Terrain Workspace(?:\s|$)/iu.test(normalized),
    sha256: sha256(Buffer.from(normalized)),
  };
}

function currentReleaseIdentity() {
  const releaseMode = process.env.LAND_TERRAIN_RELEASE_MODE;
  const runId = process.env.LAND_TERRAIN_RELEASE_RUN_ID;
  const runStartedAt = process.env.LAND_TERRAIN_RELEASE_STARTED_AT;
  const supplied = [releaseMode, runId, runStartedAt].filter(Boolean).length;
  if (supplied === 0) return null;
  if (supplied !== 3 || !['windows', 'all'].includes(releaseMode)) {
    throw new Error('Operational package release identity must be one complete Windows identity.');
  }
  return { releaseMode, runId, runStartedAt };
}

function command(executableName, args) {
  const result = spawnSync(executableName, args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`${executableName} ${args.join(' ')} failed.`);
  return result.stdout.trim();
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(',')}}`;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Required environment ${name} is unavailable.`);
  return value;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
