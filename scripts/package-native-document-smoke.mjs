import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exactExecutableProcessCount } from './application-process-census.mjs';
import {
  openNativeAttachmentDialog,
  openNativeProjectDialog,
  saveNativeAttachmentExportDialog,
  saveNativeProjectDialog,
} from './native-project-dialog.mjs';
import {
  click,
  installNetworkGuard,
  launchPackaged,
  setLabeledValue,
  setLabeledTextAreaValue,
  waitFor,
  waitForStablePath,
} from './package-native-pdf-dialog.mjs';
import {
  assertNoExistingExactExecutable,
  createIsolatedProfile,
  removeOwnedProfile,
  terminateOwnedProcessTree,
} from './packaged-runner-safety.mjs';
import { fingerprintProtectedDirectory } from './protected-directory-integrity.mjs';
import { NATIVE_DOCUMENT_SCENARIO_STAGES } from './native-document-evidence.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = path.join(
  root,
  'release-artifacts',
  'win-unpacked',
  'Land Terrain Workspace.exe',
);
if (process.platform !== 'win32') throw new Error('Native document smoke is Windows-only.');
if (!existsSync(executable)) throw new Error('Build the unpacked Windows package first.');

const realProfile = path.join(requiredEnvironment('APPDATA'), 'app-gis-software');
const protectedBefore = fingerprintProtectedDirectory(realProfile);
assertNoExistingExactExecutable(
  executable,
  exactExecutableProcessCount(executable, { label: 'Native document smoke preflight' }),
);
const profile = await createIsolatedProfile({
  temporaryRoot: tmpdir(),
  prefix: 'land-terrain-native-document-profile-',
});
const outputRoot = await mkdtemp(path.join(tmpdir(), 'land-terrain-native-document-output-'));
const inputRoot = await mkdtemp(path.join(tmpdir(), 'land-terrain-native-document-input-'));
const destination = path.join(outputRoot, 'synthetic-native-document.ltwproj');
const preservedDestination = path.join(outputRoot, 'preserved-local-edits.ltwproj');
const attachmentSource = path.join(inputRoot, 'synthetic-attachment-a.bin');
const attachmentSourceTwo = path.join(inputRoot, 'synthetic-attachment-b.bin');
const attachmentSourceDuplicate = path.join(inputRoot, 'synthetic-attachment-a-copy.bin');
const attachmentExport = path.join(outputRoot, 'synthetic-attachment-export.bin');
const corruptCandidate = path.join(inputRoot, 'corrupt-candidate.ltwproj');
const futureCandidate = path.join(inputRoot, 'future-candidate.ltwproj');
const attachmentBytes = Buffer.from('synthetic attachment bytes\n', 'utf8');
const attachmentBytesTwo = Buffer.from('second distinct synthetic attachment bytes\n', 'utf8');
await writeFile(attachmentSource, attachmentBytes, { flag: 'wx' });
await writeFile(attachmentSourceTwo, attachmentBytesTwo, { flag: 'wx' });
await writeFile(attachmentSourceDuplicate, attachmentBytes, { flag: 'wx' });
await writeFile(corruptCandidate, Buffer.from([1, 2, 3, 4]), { flag: 'wx' });
let application;
let network;
let primaryError;
const passedStages = new Set();
let evidenceValues = null;
try {
  passStage('zero-pre-existing-processes');
  passStage('isolated-owned-roots');
  logStage('launch');
  application = await launchPackaged(profile.path);
  network = await installNetworkGuard(application.cdp);
  logStage('create-project');
  await waitFor(application.cdp, `document.body?.innerText.includes("No project open")`);
  await click(application.cdp, 'New Project');
  await setLabeledValue(application.cdp, 'Project name', 'Native document acceptance');
  await click(application.cdp, 'Create Project');
  passStage('new-project');
  logStage('invoke-save-as');
  logStage('own-save-dialog');
  await saveProjectDestination(
    application,
    destination,
    outputRoot,
    'Native document acceptance.ltwproj',
  );
  logStage('verify-initial-save');
  await waitForStablePath(destination, 30_000);
  await waitFor(application.cdp, `document.body.innerText.includes("Native document saved.")`);
  const durabilityResult = await evaluate(
    application.cdp,
    `(() => { const entry=performance.getEntriesByName('native-document-directory-durability-completed').at(-1); return entry && 'detail' in entry ? entry.detail : null; })()`,
  );
  if (
    durabilityResult?.mechanism !== 'windows-directory-handle-filehandle-sync' ||
    durabilityResult.rollbackAttempted !== false
  ) {
    throw new Error('Packaged native save did not exercise production directory durability.');
  }
  const initial = await readFile(destination);
  assertBundle(initial, outputRoot);
  const initialSha256 = sha256(initial);
  passStage('canonical-v2-schema-6-save-as');
  passStage('production-directory-durability');

  logStage('populate-project');
  await setFileInput(
    application.cdp,
    'Choose terrain file',
    path.join(root, 'tests', 'fixtures', 'geotiff', 'projected-real.tif'),
  );
  await waitFor(application.cdp, `document.body.innerText.includes("projected-real.tif")`);
  passStage('projected-terrain-import');
  await click(application.cdp, 'Parcels');
  await click(application.cdp, 'Add Parcel');
  await setLabeledValue(application.cdp, 'Name', 'Acceptance parcel');
  await setLabeledTextAreaValue(
    application.cdp,
    'Closed polygon coordinate rows (x, y)',
    '0, 0\n20, 0\n20, 20\n0, 20\n0, 0',
  );
  await click(application.cdp, 'Save Parcel');
  await waitFor(application.cdp, `document.body.innerText.includes("Acceptance parcel")`);
  passStage('parcel-create-edit');
  await click(application.cdp, 'Land records');
  await addRecord(application.cdp, 'Note', 'Acceptance note', 'Synthetic note content');
  await addRecord(
    application.cdp,
    'Observation',
    'Acceptance observation',
    'Synthetic observed content',
  );
  await addRecord(application.cdp, 'Work Item', 'Acceptance work item', 'Synthetic planned work');
  passStage('representative-records');

  logStage('verify-attachment-import-export');
  for (const source of [attachmentSource, attachmentSourceTwo, attachmentSourceDuplicate]) {
    await click(application.cdp, 'Add Embedded File');
    openNativeAttachmentDialog({
      source,
      outputRoot: inputRoot,
      rootPid: application.rootPid,
      executable,
    });
    await waitFor(
      application.cdp,
      `document.body.innerText.includes(${JSON.stringify(path.basename(source))})`,
    );
  }
  passStage('two-distinct-embedded-attachments');
  passStage('duplicate-content-attachment');
  await waitFor(application.cdp, `document.body.innerText.includes("Autosave idle")`, 30_000);
  const attachmentAutosavedSha256 = await waitForFingerprintChange(
    destination,
    initialSha256,
    30_000,
  );
  const populated = await readFile(destination);
  const populatedManifest = assertBundle(populated, outputRoot);
  if (populatedManifest.project.attachments.length !== 3) {
    throw new Error('Packaged document did not retain three attachment metadata records.');
  }
  if (populatedManifest.attachmentContents.length !== 2) {
    throw new Error('Packaged document did not deduplicate attachment payloads to two blocks.');
  }
  assertEmbeddedAttachmentPayloads(populated, populatedManifest, [
    attachmentBytes,
    attachmentBytesTwo,
  ]);
  passStage('attachment-deduplication');
  await clickFirstButton(application.cdp, 'Export File');
  saveNativeAttachmentExportDialog({
    destination: attachmentExport,
    outputRoot,
    expectedInitialFilename: 'synthetic-attachment-a.bin',
    rootPid: application.rootPid,
    executable,
  });
  await waitForStablePath(attachmentExport, 30_000);
  if (!Buffer.from(await readFile(attachmentExport)).equals(attachmentBytes)) {
    throw new Error('Native attachment export did not preserve exact bytes.');
  }
  passStage('attachment-export-sha256');

  logStage('verify-autosave');
  const autosavedSha256 = attachmentAutosavedSha256;
  await waitFor(application.cdp, `document.body.innerText.includes("Autosave idle")`);
  passStage('autosave-canonical-transition');

  network.assertQuiet();
  await network.disable();
  network = null;
  await closePackagedCompletely(application);
  application = null;
  passStage('complete-close');

  logStage('fresh-relaunch-recent');
  application = await launchPackaged(profile.path);
  network = await installNetworkGuard(application.cdp);
  await waitFor(application.cdp, `document.querySelector('[aria-label="Recent documents"]')`);
  await selectFirstOption(application.cdp, 'Recent documents');
  await click(application.cdp, 'Open Recent');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Opened native document synthetic-native-document.ltwproj.")`,
  );
  passStage('fresh-relaunch-open');
  await waitFor(application.cdp, `document.body.innerText.includes("projected-real.tif")`);
  await click(application.cdp, 'Parcels');
  await waitFor(application.cdp, `document.body.innerText.includes("Acceptance parcel")`);
  await click(application.cdp, 'Land records');
  for (const text of [
    'Acceptance note',
    'Acceptance observation',
    'Acceptance work item',
    'synthetic-attachment-a.bin',
    'synthetic-attachment-b.bin',
    'synthetic-attachment-a-copy.bin',
  ]) {
    await waitFor(application.cdp, `document.body.innerText.includes(${JSON.stringify(text)})`);
  }
  const reopened = await readFile(destination);
  if (sha256(reopened) !== autosavedSha256) {
    throw new Error('Fresh relaunch changed the canonical project document bytes.');
  }
  assertEmbeddedAttachmentPayloads(reopened, assertBundle(reopened, outputRoot), [
    attachmentBytes,
    attachmentBytesTwo,
  ]);
  passStage('complete-document-round-trip');

  await writeFile(futureCandidate, createFutureBundle(reopened), { flag: 'wx' });
  for (const [candidate, expectedText, stage] of [
    [corruptCandidate, 'truncated before its fixed header', 'corrupt-open-preserves-active'],
    [futureCandidate, 'format version 3 is unsupported', 'future-open-preserves-active'],
  ]) {
    await openProjectCandidate(application, candidate, inputRoot);
    await waitFor(
      application.cdp,
      `document.body.innerText.includes(${JSON.stringify(expectedText)})`,
    );
    await waitFor(application.cdp, `document.body.innerText.includes("Acceptance parcel")`);
    if (sha256(await readFile(destination)) !== autosavedSha256) {
      throw new Error('Failed provisional Open changed the active canonical document.');
    }
    passStage(stage);
  }
  await click(application.cdp, 'Land records');
  await addRecord(
    application.cdp,
    'Note',
    'Post-failed-open canonical note',
    'Synthetic save proves the original active canonical remains bound',
  );
  await click(application.cdp, 'Save');
  await waitFor(application.cdp, `document.body.innerText.includes("Native document saved.")`);
  const postFailedOpenSaveSha256 = await waitForFingerprintChange(
    destination,
    autosavedSha256,
    30_000,
  );
  passStage('post-failed-open-canonical-save');

  const sameBytes = await readFile(destination);
  await writeFile(destination, sameBytes);
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  await assertBodyExcludes(application.cdp, 'External document conflict:');
  passStage('same-byte-rewrite-no-conflict');

  const external = Buffer.from(initial);
  await writeFile(destination, external);
  const externalSha256 = sha256(external);
  logStage('verify-external-conflict');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("External document conflict: changed")`,
    30_000,
  );
  await waitFor(
    application.cdp,
    `[...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Save' && button.disabled)`,
  );
  await click(application.cdp, 'Land records');
  await click(application.cdp, 'Add Note');
  await setLabeledValue(application.cdp, 'Title', 'Conflict-preserved local edit');
  await setLabeledTextAreaValue(application.cdp, 'Content', 'Synthetic edit after external change');
  await click(application.cdp, 'Save note');
  await waitFor(application.cdp, `document.body.innerText.includes("Unsaved")`);
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Recovery snapshot available")`,
    30_000,
  );
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  if (sha256(await readFile(destination)) !== externalSha256) {
    throw new Error('Autosave overwrote an externally changed native document.');
  }
  passStage('real-conflict-blocking');
  const inventoryBeforeRejectedSaveAs = (await readdir(outputRoot)).sort();
  const heldCanonical = path.join(inputRoot, 'same-canonical-held.ltwproj');
  await rename(destination, heldCanonical);
  try {
    await saveProjectDestination(
      application,
      destination,
      outputRoot,
      'Native document acceptance.ltwproj',
    );
  } finally {
    await rename(heldCanonical, destination);
  }
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Save As requires a different destination")`,
  );
  if (sha256(await readFile(destination)) !== externalSha256) {
    throw new Error('Rejected same-canonical Save As changed the external canonical bytes.');
  }
  if (
    JSON.stringify((await readdir(outputRoot)).sort()) !==
    JSON.stringify(inventoryBeforeRejectedSaveAs)
  ) {
    throw new Error('Rejected same-canonical Save As created an unexpected artifact.');
  }
  passStage('same-canonical-save-as-rejected');
  await saveProjectDestination(
    application,
    preservedDestination,
    outputRoot,
    'Native document acceptance.ltwproj',
  );
  await waitForStablePath(preservedDestination, 30_000);
  await waitFor(application.cdp, `document.body.innerText.includes("Native document saved.")`);
  if (sha256(await readFile(destination)) !== externalSha256) {
    throw new Error('Conflict Save As changed the external canonical bytes.');
  }
  passStage('conflict-save-as-preservation');

  await writeFile(preservedDestination, external);
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("External document conflict: changed")`,
    30_000,
  );
  await click(application.cdp, 'Reload External');
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Opened native document preserved-local-edits.ltwproj.")`,
  );
  passStage('reload-external');

  const recoveryCanonical = await readFile(preservedDestination);
  await writeFile(preservedDestination, populated);
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("External document conflict: changed")`,
    30_000,
  );
  await click(application.cdp, 'Land records');
  await addRecord(
    application.cdp,
    'Note',
    'Crash recovery note',
    'Dirty content must survive a complete process crash',
  );
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Recovery snapshot available")`,
    30_000,
  );
  passStage('newer-dirty-recovery');
  network.assertQuiet();
  await terminateOwnedProcessTree(application.rootPid, executable);
  await application.cdp.close().catch(() => undefined);
  await writeFile(preservedDestination, recoveryCanonical);
  network = null;
  application = null;
  passStage('controlled-crash');

  application = await launchPackaged(profile.path);
  network = await installNetworkGuard(application.cdp);
  passStage('fresh-crash-relaunch');
  await waitFor(application.cdp, `document.body.innerText.includes("Recovery snapshot available")`);
  await click(application.cdp, 'Restore Recovery');
  await click(application.cdp, 'Land records');
  await waitFor(application.cdp, `document.body.innerText.includes("Crash recovery note")`);
  passStage('startup-recovery-restore');
  await click(application.cdp, 'Save');
  await waitFor(application.cdp, `document.body.innerText.includes("Native document saved.")`);
  passStage('recovered-canonical-save');
  await waitFor(
    application.cdp,
    `!document.body.innerText.includes("Recovery snapshot available")`,
  );
  passStage('recovery-cleanup');

  const legacyPath = path.join(inputRoot, 'legacy-v1-schema-4.ltwproj');
  await writeFile(legacyPath, createLegacySchema4Bundle(initial), { flag: 'wx' });
  await openProjectCandidate(application, legacyPath, inputRoot);
  await waitFor(
    application.cdp,
    `document.body.innerText.includes("Opened native document legacy-v1-schema-4.ltwproj.")`,
  );
  await click(application.cdp, 'Land records');
  await waitFor(application.cdp, `document.body.innerText.includes("legacy-reference.txt")`);
  passStage('legacy-v1-schema-4');

  logStage('verify-final-boundaries');
  network.assertQuiet();
  passStage('zero-unexpected-network');
  const finalFileInventory = (await readdir(outputRoot)).sort();
  if (
    JSON.stringify(finalFileInventory) !==
    JSON.stringify(
      [
        path.basename(attachmentExport),
        path.basename(preservedDestination),
        path.basename(destination),
      ].sort(),
    )
  ) {
    throw new Error('Native-document output inventory contains unexpected files.');
  }
  evidenceValues = {
    initialSha256,
    attachmentAutosavedSha256,
    autosavedSha256,
    externalSha256,
    preservedSha256: sha256(await readFile(preservedDestination)),
    postFailedOpenSaveSha256,
    durabilityMechanism: durabilityResult.mechanism,
    attachmentExportSha256: sha256(attachmentBytes),
    finalFileInventory: finalFileInventory.map((filename) => `output/${filename}`),
  };
} catch (error) {
  primaryError = error;
} finally {
  const cleanupErrors = [];
  await network?.disable().catch(() => undefined);
  if (application) {
    await closePackagedCompletely(application).catch((error) => {
      cleanupErrors.push(error);
    });
  }
  try {
    const residual = exactExecutableProcessCount(executable, {
      label: 'Native document smoke final process census',
    });
    if (residual !== 0)
      cleanupErrors.push(new Error(`Native document smoke left ${residual} residual process(es).`));
    else if (!primaryError) passStage('zero-residual-processes');
  } catch (error) {
    cleanupErrors.push(error);
  }
  await removeOwnedProfile(profile).catch((error) => cleanupErrors.push(error));
  await rm(inputRoot, { recursive: true, force: true }).catch((error) => cleanupErrors.push(error));
  await rm(outputRoot, { recursive: true, force: true }).catch((error) =>
    cleanupErrors.push(error),
  );
  if (!primaryError && cleanupErrors.length === 0) passStage('owned-cleanup');
  try {
    const protectedAfter = fingerprintProtectedDirectory(realProfile);
    if (JSON.stringify(protectedAfter) !== JSON.stringify(protectedBefore)) {
      cleanupErrors.push(new Error('Native document smoke changed the protected default profile.'));
    } else if (!primaryError && cleanupErrors.length === 0) passStage('protected-scope-unchanged');
  } catch (error) {
    cleanupErrors.push(error);
  }
  if (!primaryError && cleanupErrors.length > 0) primaryError = cleanupErrors[0];
}
if (primaryError) throw primaryError;
if (!evidenceValues) throw new Error('Native-document acceptance did not produce final evidence.');
if (
  passedStages.size !== NATIVE_DOCUMENT_SCENARIO_STAGES.length ||
  NATIVE_DOCUMENT_SCENARIO_STAGES.some((stage) => !passedStages.has(stage))
) {
  throw new Error('Native-document acceptance did not complete the exact required stage sequence.');
}
const packageVersion = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const releaseIdentity = releaseRunIdentity();
const result = {
  status: 'passed',
  version: packageVersion,
  bundleFormatVersion: 2,
  projectSchemaVersion: 6,
  stagesPassed: passedStages.size,
  ...evidenceValues,
  unexpectedNetworkRequests: 0,
};
if (releaseIdentity) {
  const evidenceDirectory = path.join(root, '.release-evidence');
  await mkdir(evidenceDirectory, { recursive: true });
  await writeFile(
    path.join(evidenceDirectory, 'package-native-document.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        bundleFormatVersion: 2,
        projectSchemaVersion: 6,
        sourceSha: gitHead(),
        version: packageVersion,
        releaseMode: releaseIdentity.releaseMode,
        runId: releaseIdentity.runId,
        runStartedAt: releaseIdentity.runStartedAt,
        completedAt: new Date().toISOString(),
        status: 'passed',
        stages: NATIVE_DOCUMENT_SCENARIO_STAGES.map((id) => ({ id, status: 'passed' })),
        canonicalIdentity: `output/${path.basename(destination)}`,
        saveAsIdentity: `output/${path.basename(preservedDestination)}`,
        attachmentExportIdentity: `output/${path.basename(attachmentExport)}`,
        attachmentMetadataCount: 3,
        attachmentContentCount: 2,
        canonicalSha256: evidenceValues.externalSha256,
        saveAsSha256: evidenceValues.preservedSha256,
        attachmentExportSha256: evidenceValues.attachmentExportSha256,
        externalCanonicalSha256: evidenceValues.externalSha256,
        deduplicated: true,
        autosavePassed: true,
        sameByteRewriteIgnored: true,
        realConflictBlocked: true,
        conflictSaveAsPassed: true,
        externalCanonicalPreserved: true,
        atomicCandidateAdoptionPassed: true,
        corruptOpenPreservedActive: true,
        futureOpenPreservedActive: true,
        postFailedOpenCanonicalSavePassed: true,
        sameCanonicalSaveAsRejected: true,
        rejectedOperationArtifactsAbsent: true,
        durabilityMechanism: evidenceValues.durabilityMechanism,
        durabilityAttempted: true,
        durabilityCompleted: true,
        rollbackDurabilityAttempted: false,
        restartRecentPassed: true,
        crashRecoveryPassed: true,
        legacyCompatibilityPassed: true,
        recoveryCleaned: true,
        unexpectedNetworkRequests: 0,
        processCensus: { before: 0, after: 0 },
        cleanup: { temporary: true, recovery: true, rollback: true },
        finalFileInventory: evidenceValues.finalFileInventory,
        protectedScopeUnchanged: true,
      },
      null,
      2,
    )}\n`,
  );
}
console.log(JSON.stringify(result));

function assertBundle(bytes, privateRoot) {
  if (bytes.subarray(0, 7).toString('ascii') !== 'LTWPROJ')
    throw new Error('Native file magic is invalid.');
  if (bytes.readUInt16LE(8) !== 2) throw new Error('Native file bundle version is not 2.');
  const manifestLength = bytes.readUInt32LE(12);
  const manifest = JSON.parse(bytes.subarray(20, 20 + manifestLength).toString('utf8'));
  if (manifest.project?.schemaVersion !== 6)
    throw new Error('Native file project schema is not 6.');
  if (JSON.stringify(manifest).includes(privateRoot))
    throw new Error('Portable manifest leaked a native path.');
  return manifest;
}

function assertEmbeddedAttachmentPayloads(bytes, manifest, expectedPayloads) {
  const binaryStart = 20 + bytes.readUInt32LE(12);
  const contentIds = new Set(manifest.attachmentContents.map((content) => content.contentId));
  const actualPayloadSha256 = manifest.attachmentContents.map((content) => {
    const block = manifest.blocks.find((candidate) => candidate.id === content.blockId);
    if (
      !block ||
      block.kind !== 'attachment-content' ||
      block.encoding !== 'raw' ||
      block.contentId !== content.contentId ||
      block.byteLength !== content.byteLength
    ) {
      throw new Error('Packaged document attachment block ownership is invalid.');
    }
    const payload = bytes.subarray(
      binaryStart + block.offset,
      binaryStart + block.offset + block.byteLength,
    );
    const digest = sha256(payload);
    if (payload.byteLength !== block.byteLength || digest !== content.sha256) {
      throw new Error('Packaged document attachment payload bytes failed exact verification.');
    }
    return digest;
  });
  const expectedSha256 = expectedPayloads.map((payload) => sha256(payload));
  if (JSON.stringify(actualPayloadSha256.sort()) !== JSON.stringify(expectedSha256.sort())) {
    throw new Error('Packaged document did not preserve every distinct attachment payload.');
  }
  if (
    manifest.project.attachments.some(
      (attachment) =>
        attachment.storageKind === 'embedded' && !contentIds.has(attachment.contentId),
    )
  ) {
    throw new Error('Packaged document contains an attachment with a missing content reference.');
  }
}

async function waitForFingerprintChange(filename, prior, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = sha256(await readFile(filename));
    if (current !== prior) return current;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for serialized native autosave.');
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Required environment variable ${name} is unavailable.`);
  return value;
}

function logStage(stage) {
  console.log(`[native-document-smoke] ${stage}`);
}

function passStage(stage) {
  if (!NATIVE_DOCUMENT_SCENARIO_STAGES.includes(stage)) {
    throw new Error(`Unknown native-document scenario stage: ${stage}.`);
  }
  if (passedStages.has(stage)) {
    throw new Error(`Native-document scenario stage repeated: ${stage}.`);
  }
  passedStages.add(stage);
  logStage(stage);
}

async function addRecord(cdp, kind, title, content) {
  await click(cdp, `Add ${kind}`);
  await setLabeledValue(cdp, 'Title', title);
  await setLabeledTextAreaValue(cdp, kind === 'Work Item' ? 'Description' : 'Content', content);
  await click(cdp, `Save ${kind.toLowerCase()}`);
  await waitFor(cdp, `document.body.innerText.includes(${JSON.stringify(title)})`);
}

async function clickFirstButton(cdp, label) {
  await evaluate(
    cdp,
    `(() => { const label=${JSON.stringify(label)}; const button=[...document.querySelectorAll('button')].find((candidate)=>(candidate.textContent?.trim()??'')===label&&!candidate.disabled); if(!button) throw new Error('Enabled button unavailable'); button.click(); return true; })()`,
  );
}

async function openProjectCandidate(candidateApplication, source, ownedInputRoot) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await click(candidateApplication.cdp, 'Open Document');
    try {
      openNativeProjectDialog({
        source,
        outputRoot: ownedInputRoot,
        rootPid: candidateApplication.rootPid,
        executable,
      });
      return;
    } catch (error) {
      lastError = error;
      if (attempt === 2) break;
      await waitFor(
        candidateApplication.cdp,
        `[...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Open Document' && !button.disabled)`,
      );
    }
  }
  throw lastError;
}

async function saveProjectDestination(
  candidateApplication,
  target,
  ownedOutputRoot,
  expectedInitialFilename,
) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await click(candidateApplication.cdp, 'Save As Document');
    try {
      saveNativeProjectDialog({
        destination: target,
        outputRoot: ownedOutputRoot,
        expectedInitialFilename,
        rootPid: candidateApplication.rootPid,
        executable,
      });
      return;
    } catch (error) {
      lastError = error;
      if (attempt === 2) break;
      await waitFor(
        candidateApplication.cdp,
        `[...document.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Save As Document' && !button.disabled)`,
      );
    }
  }
  throw lastError;
}

async function selectFirstOption(cdp, ariaLabel) {
  await evaluate(
    cdp,
    `(() => { const select=document.querySelector('select[aria-label=${JSON.stringify(ariaLabel)}]'); if(!(select instanceof HTMLSelectElement)||select.options.length<2) throw new Error('Catalog option unavailable'); const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')?.set; if(!setter) throw new Error('Select setter unavailable'); setter.call(select,select.options[1].value); select.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`,
  );
}

async function setFileInput(cdp, ariaLabel, filename) {
  const documentNode = await cdp.call('DOM.getDocument', { depth: -1, pierce: true });
  const match = await cdp.call('DOM.querySelector', {
    nodeId: documentNode.root.nodeId,
    selector: `input[aria-label="${ariaLabel}"]`,
  });
  if (!match.nodeId) throw new Error(`File input not found: ${ariaLabel}.`);
  await cdp.call('DOM.setFileInputFiles', { nodeId: match.nodeId, files: [filename] });
}

async function assertBodyExcludes(cdp, text) {
  const absent = await evaluate(cdp, `!document.body.innerText.includes(${JSON.stringify(text)})`);
  if (!absent) throw new Error(`Unexpected packaged status remained visible: ${text}.`);
}

async function evaluate(cdp, expression) {
  const response = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails) throw new Error('Packaged renderer evaluation failed.');
  return response.result?.value;
}

function createLegacySchema4Bundle(currentBytes) {
  const oldManifestLength = currentBytes.readUInt32LE(12);
  const currentManifest = JSON.parse(
    currentBytes.subarray(20, 20 + oldManifestLength).toString('utf8'),
  );
  const project = {
    ...currentManifest.project,
    schemaVersion: 4,
    sourceSchemaVersion: 4,
    attachments: [
      {
        id: 'legacy-reference-attachment',
        filename: 'legacy-reference.txt',
        mediaType: 'text/plain',
        byteSize: 12,
        referenceLocation: 'legacy/reference-only',
        linkedRecord: { type: 'project', id: currentManifest.project.id },
        createdAt: '2026-08-26T12:00:00.000Z',
        updatedAt: '2026-08-26T12:00:00.000Z',
      },
    ],
  };
  const legacyManifest = Buffer.from(
    JSON.stringify({
      format: 'land-terrain-workspace-project',
      formatVersion: 1,
      exportedAt: '2026-08-26T12:00:00.000Z',
      project,
      blocks: currentManifest.blocks,
    }),
    'utf8',
  );
  const payload = currentBytes.subarray(20 + oldManifestLength);
  const output = Buffer.alloc(20 + legacyManifest.byteLength + payload.byteLength);
  currentBytes.copy(output, 0, 0, 8);
  output.writeUInt16LE(1, 8);
  output.writeUInt16LE(0, 10);
  output.writeUInt32LE(legacyManifest.byteLength, 12);
  output.writeUInt32LE(currentManifest.blocks.length, 16);
  legacyManifest.copy(output, 20);
  payload.copy(output, 20 + legacyManifest.byteLength);
  return output;
}

function createFutureBundle(currentBytes) {
  const output = Buffer.from(currentBytes);
  output.writeUInt16LE(3, 8);
  return output;
}

function releaseRunIdentity() {
  const releaseMode = process.env.LAND_TERRAIN_RELEASE_MODE;
  const runId = process.env.LAND_TERRAIN_RELEASE_RUN_ID;
  const runStartedAt = process.env.LAND_TERRAIN_RELEASE_STARTED_AT;
  if (!releaseMode && !runId && !runStartedAt) return null;
  if (!['windows', 'all'].includes(releaseMode) || !runId || !runStartedAt) {
    throw new Error('Native-document release evidence requires a complete Windows run identity.');
  }
  return { releaseMode, runId, runStartedAt };
}

function gitHead() {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

async function closePackagedCompletely(candidate) {
  try {
    await candidate.close();
  } catch (error) {
    const residual = exactExecutableProcessCount(executable, {
      label: 'Native document smoke close verification',
    });
    if (residual !== 0) throw error;
  }
}
