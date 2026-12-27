import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  exactExecutableProcessCount,
  isIncompleteExecutableProcessCensusError,
} from './application-process-census.mjs';
import {
  NATIVE_PDF_DIALOG_CYCLES,
  assertNativePdfDirectoryTransition,
  buildNativePdfRunIdentity,
  validateNativePdfArtifact,
} from './native-pdf-dialog-evidence.mjs';
import { saveNativePdfDialog } from './native-pdf-dialog.mjs';
import {
  assertNoExistingExactExecutable,
  createIsolatedProfile,
  guardSpawnedApplicationStartup,
  removeOwnedProfile,
  terminateOwnedProcessTree,
  waitForOwnedProcessTreeExit,
} from './packaged-runner-safety.mjs';
import { fingerprintProtectedDirectory } from './protected-directory-integrity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = path.join(
  root,
  'release-artifacts',
  'win-unpacked',
  'Land Terrain Workspace.exe',
);
const terrainFixture = path.join(root, 'tests', 'fixtures', 'geotiff', 'projected-real.tif');
const evidenceDirectory = path.join(root, '.release-evidence');
const evidenceFile = path.join(evidenceDirectory, 'package-native-pdf-dialog.json');
const projectName = 'Native PDF dialog acceptance';
const expectedInitialFilename = 'Native-PDF-dialog-acceptance-project-report.pdf';

if (isMain()) await runNativePdfDialogAcceptance();

export async function runNativePdfDialogAcceptance() {
  if (process.platform !== 'win32') throw new Error('Native PDF dialog smoke is Windows-only.');
  if (!existsSync(executable)) throw new Error('Build the unpacked Windows package first.');
  if (!existsSync(terrainFixture)) throw new Error('Projected GeoTIFF fixture is missing.');
  const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const runIdentity = buildNativePdfRunIdentity(process.env, {
    now: () => new Date().toISOString(),
    randomId: randomUUID,
  });
  const sourceSha = gitHead();
  const realUserData = path.join(requiredEnvironmentPath('APPDATA'), 'app-gis-software');

  assertNoExistingExactExecutable(
    executable,
    exactExecutableProcessCount(executable, {
      label: 'Native PDF dialog smoke preflight process census',
    }),
  );
  const protectedBefore = fingerprintProtectedDirectory(realUserData);
  const profileLease = await createIsolatedProfile({
    temporaryRoot: tmpdir(),
    prefix: 'land-terrain-native-pdf-profile-',
  });
  let outputRoot;
  try {
    outputRoot = await mkdtemp(path.join(tmpdir(), 'land-terrain-native-pdf-output-'));
  } catch (error) {
    await removeOwnedProfile(profileLease);
    throw error;
  }
  await mkdir(evidenceDirectory, { recursive: true });
  await rm(evidenceFile, { force: true });

  const evidence = {
    schemaVersion: 1,
    sourceSha,
    version: packageJson.version,
    ...runIdentity,
    command: 'test:package-native-pdf-dialog',
    status: 'running',
    completedAt: null,
    cyclesExpected: NATIVE_PDF_DIALOG_CYCLES,
    cyclesCompleted: 0,
    cycles: [],
    finalResidualProcessCount: null,
    protectedScope: {
      definition: 'Read-only fingerprint of the default APPDATA application profile.',
      before: protectedBefore,
      after: null,
      unchanged: false,
    },
    cleanup: {
      status: 'pending',
      applicationClosed: false,
      application: {
        pageCloseRequested: false,
        transportClosed: false,
        gracefulClose: false,
        scopedTerminationUsed: false,
        scopedTerminationSucceeded: false,
      },
      profileRemoved: false,
      outputRemoved: false,
    },
  };

  let application = null;
  let network = null;
  let primaryError = null;
  try {
    application = await launchPackaged(profileLease.path);
    network = await installNetworkGuard(application.cdp);
    await createReport(application.cdp);
    network.assertQuiet();
    const baselineProjectState = await snapshotProjectState(application.cdp);
    for (let ordinal = 1; ordinal <= NATIVE_PDF_DIALOG_CYCLES; ordinal += 1) {
      const started = Date.now();
      try {
        const cycle = await exportPdfCycle({
          application,
          baselineProjectState,
          network,
          ordinal,
          outputRoot,
        });
        evidence.cycles.push(cycle);
        evidence.cyclesCompleted += 1;
      } catch (error) {
        evidence.cycles.push({
          ordinal,
          outcome: 'failed',
          diagnosticStage: classifyCycleFailure(error),
          elapsedMs: Date.now() - started,
          ...nativeDialogFailureMetadata(error),
          ...nativeArtifactWaitFailureMetadata(error),
          ...nativeProcessCensusFailureMetadata(error),
        });
        throw error;
      }
    }
  } catch (error) {
    primaryError = error;
  }

  const finalizationErrors = [];
  await finalizationStep(finalizationErrors, 'network interception disable', async () => {
    await network?.disable();
  });
  await finalizationStep(finalizationErrors, 'tracked application close', async () => {
    if (!application) return;
    try {
      evidence.cleanup.application = await application.close();
    } catch (error) {
      if (error?.closeOutcome) evidence.cleanup.application = error.closeOutcome;
      throw error;
    } finally {
      evidence.cleanup.applicationClosed =
        evidence.cleanup.application.gracefulClose ||
        evidence.cleanup.application.scopedTerminationSucceeded;
    }
  });
  await finalizationStep(finalizationErrors, 'final packaged-process census', async () => {
    evidence.finalResidualProcessCount = exactExecutableProcessCount(executable, {
      label: 'Native PDF dialog smoke final process census',
    });
    if (evidence.finalResidualProcessCount !== 0) {
      throw new Error('Native PDF dialog smoke left residual packaged processes.');
    }
  });
  await finalizationStep(finalizationErrors, 'protected-scope comparison', async () => {
    evidence.protectedScope.after = fingerprintProtectedDirectory(realUserData);
    evidence.protectedScope.unchanged =
      JSON.stringify(evidence.protectedScope.before) ===
      JSON.stringify(evidence.protectedScope.after);
    if (!evidence.protectedScope.unchanged) {
      throw new Error('Native PDF dialog smoke changed the protected default profile.');
    }
  });
  await finalizationStep(finalizationErrors, 'run-owned profile cleanup', async () => {
    await removeOwnedProfile(profileLease);
    evidence.cleanup.profileRemoved = !existsSync(profileLease.path);
    if (!evidence.cleanup.profileRemoved) throw new Error('Run-owned profile still exists.');
  });
  await finalizationStep(finalizationErrors, 'run-owned output cleanup', async () => {
    await rm(outputRoot, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
    evidence.cleanup.outputRemoved = !existsSync(outputRoot);
    if (!evidence.cleanup.outputRemoved) throw new Error('Run-owned output still exists.');
  });

  const successful =
    !primaryError &&
    finalizationErrors.length === 0 &&
    evidence.cyclesCompleted === NATIVE_PDF_DIALOG_CYCLES;
  evidence.status = successful ? 'passed' : 'failed';
  evidence.cleanup.status = finalizationErrors.length === 0 ? 'passed' : 'failed';
  evidence.completedAt = new Date().toISOString();
  await writeFile(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

  if (!successful) {
    const errors = [...(primaryError ? [primaryError] : []), ...finalizationErrors];
    if (errors.length === 1) throw errors[0];
    throw new AggregateError(
      errors,
      'Native PDF dialog smoke failed and finalization also reported failures.',
    );
  }
  console.log(JSON.stringify(evidence, null, 2));
  return Object.freeze(evidence);
}

export function nativeDialogFailureMetadata(error) {
  const message = safeMessage(error);
  const substage = /filename-entry substage=(\d+)/u.exec(message);
  const probeAttempts = /probeAttempts=(\d+)/u.exec(message);
  const probeResult = /valuePatternProbeResult=(supported|unsupported|incomplete)/u.exec(message);
  const failureDialogClose = /failureDialogCloseSubstage=(\d+)/u.exec(message);
  const metadata = {};
  if (substage) metadata.filenameEntrySubstage = Number.parseInt(substage[1], 10);
  if (probeAttempts) metadata.valuePatternProbeAttempts = Number.parseInt(probeAttempts[1], 10);
  if (probeResult) metadata.valuePatternProbeResult = probeResult[1];
  if (failureDialogClose) {
    metadata.failureDialogCloseSubstage = Number.parseInt(failureDialogClose[1], 10);
  }
  return Object.freeze(metadata);
}

export function nativeArtifactWaitFailureMetadata(error) {
  const diagnostic = error?.nativePdfArtifactWaitDiagnostic;
  if (
    !diagnostic ||
    !Number.isSafeInteger(diagnostic.outputFileCount) ||
    diagnostic.outputFileCount < 0 ||
    !Array.isArray(diagnostic.outputArtifacts) ||
    diagnostic.outputArtifacts.length !== diagnostic.outputFileCount ||
    diagnostic.outputArtifacts.some(
      (artifact) =>
        !artifact ||
        typeof artifact !== 'object' ||
        !/^<run-output>\/(?:[A-Za-z0-9._-]+\.pdf|<unexpected-leaf>)$/iu.test(artifact.identity) ||
        !Number.isSafeInteger(artifact.bytes) ||
        artifact.bytes < 0 ||
        !/^[0-9a-f]{64}$/u.test(artifact.sha256),
    ) ||
    !['saved', 'cancelled', 'working', 'error', 'unknown'].includes(diagnostic.rendererStatus)
  ) {
    return Object.freeze({});
  }
  return Object.freeze({
    artifactWaitDiagnostic: Object.freeze({
      outputFileCount: diagnostic.outputFileCount,
      outputArtifacts: Object.freeze([...diagnostic.outputArtifacts]),
      rendererStatus: diagnostic.rendererStatus,
    }),
  });
}

export function nativeProcessCensusFailureMetadata(error) {
  const diagnostic = error?.nativePdfProcessCensusDiagnostic;
  if (!isValidProcessCensusDiagnostic(diagnostic, 'failed')) return Object.freeze({});
  return Object.freeze({ processCensus: diagnostic });
}

export async function boundedExactExecutableProcessCensus(
  executablePath,
  {
    label,
    maxAttempts = 5,
    retryDelayMs = 250,
    processCount = exactExecutableProcessCount,
    wait = delay,
  } = {},
) {
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new Error('Native PDF process census retry bound is invalid.');
  }
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 1_000) {
    throw new Error('Native PDF process census retry delay is invalid.');
  }
  const attempts = [];
  for (let ordinal = 1; ordinal <= maxAttempts; ordinal += 1) {
    try {
      const count = processCount(executablePath, { label });
      attempts.push(Object.freeze({ ordinal, status: 'passed', count }));
      return Object.freeze({
        status: 'passed',
        maxAttempts,
        retryDelayMs,
        retryCount: ordinal - 1,
        attempts: Object.freeze(attempts),
        count,
      });
    } catch (error) {
      if (!isIncompleteExecutableProcessCensusError(error)) throw error;
      attempts.push(Object.freeze({ ordinal, status: 'incomplete-unreadable-path' }));
      if (ordinal === maxAttempts) {
        Object.defineProperty(error, 'nativePdfProcessCensusDiagnostic', {
          value: Object.freeze({
            status: 'failed',
            maxAttempts,
            retryDelayMs,
            retryCount: ordinal - 1,
            attempts: Object.freeze(attempts),
          }),
          enumerable: false,
        });
        throw error;
      }
      await wait(retryDelayMs);
    }
  }
  throw new Error('Native PDF process census exhausted without a classified result.');
}

async function exportPdfCycle({ application, baselineProjectState, network, ordinal, outputRoot }) {
  const started = Date.now();
  const filename = `native-pdf-dialog-cycle-${String(ordinal).padStart(2, '0')}.pdf`;
  const destination = path.join(outputRoot, filename);
  const beforeManifest = await directoryManifest(outputRoot);
  if (existsSync(destination) || beforeManifest.has(filename)) {
    throw new Error('Native PDF destination already existed before the cycle.');
  }
  const projectBefore = await snapshotProjectState(application.cdp);
  if (projectBefore.sha256 !== baselineProjectState.sha256) {
    throw new Error('Project state changed before the native PDF cycle.');
  }
  network.assertQuiet();

  await click(application.cdp, 'Export PDF');
  const dialog = saveNativePdfDialog({
    destination,
    outputRoot,
    expectedFilename: filename,
    expectedInitialFilename,
    rootPid: application.rootPid,
    executable: application.executable,
  });
  try {
    await waitForStablePath(destination, 30_000);
  } catch (error) {
    const diagnosticManifest = await directoryManifest(outputRoot);
    const rendererStatus = await constrainedRendererPdfStatus(application.cdp);
    Object.defineProperty(error, 'nativePdfArtifactWaitDiagnostic', {
      value: Object.freeze({
        outputFileCount: diagnosticManifest.size,
        outputArtifacts: Object.freeze(
          [...diagnosticManifest.entries()].map(([name, artifact]) => ({
            identity: /^[A-Za-z0-9._-]+\.pdf$/iu.test(name)
              ? `<run-output>/${name}`
              : '<run-output>/<unexpected-leaf>',
            bytes: artifact.bytes,
            sha256: artifact.sha256,
          })),
        ),
        rendererStatus,
      }),
      enumerable: false,
    });
    throw error;
  }
  await waitFor(
    application.cdp,
    `[...document.querySelectorAll('button')].some((button) => (button.textContent?.trim() ?? "") === "Export PDF" && !button.disabled) && /Saved .+\\.pdf \\(\\d[\\d,]* bytes\\)\\./.test(document.body?.innerText ?? "")`,
  );
  const afterManifest = await directoryManifest(outputRoot);
  const staleDuplicateProtection = assertNativePdfDirectoryTransition({
    before: beforeManifest,
    after: afterManifest,
    expectedFilename: filename,
  });
  const bytes = await readFile(destination);
  const structure = validateNativePdfArtifact(bytes);
  const projectAfter = await snapshotProjectState(application.cdp);
  if (projectAfter.sha256 !== projectBefore.sha256) {
    throw new Error('Project state changed during the native PDF cycle.');
  }
  network.assertQuiet();
  const responsiveness = await proveResponsiveness(application.cdp);
  const processCensus = await boundedExactExecutableProcessCensus(executable, {
    label: `Native PDF dialog cycle ${ordinal} process census`,
  });
  const trackedExecutableProcessCount = processCensus.count;
  if (trackedExecutableProcessCount < 1) {
    throw new Error('Tracked packaged executable was not running after the native PDF cycle.');
  }

  return Object.freeze({
    ordinal,
    outcome: 'passed',
    diagnosticStage: 'success',
    elapsedMs: Date.now() - started,
    artifact: {
      identity: `<run-output>/${filename}`,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...structure,
    },
    staleDuplicateProtection,
    dialog: {
      ownedDialogPid: dialog.ownedDialogPid,
      ownedDialogThreadId: dialog.ownedDialogThreadId,
      matchCount: dialog.matchCount,
      filenameControlMatchCount: dialog.filenameControlMatchCount,
      saveControlMatchCount: dialog.saveControlMatchCount,
      saveInvocationMechanism: dialog.saveInvocationMechanism,
      filenameEntryMechanism: dialog.filenameEntryMechanism,
      filenameEntrySubstage: dialog.filenameEntrySubstage,
      valuePatternProbeResult: dialog.valuePatternProbeResult,
      valuePatternProbeAttempts: dialog.valuePatternProbeAttempts,
      redactedExpectedFilename: dialog.redactedExpectedFilename,
      closed: dialog.closed,
      remainingMatchCount: dialog.remainingMatchCount,
    },
    trackedExecutableProcessCount,
    processCensus,
    network: { status: 'passed', unexpectedRequestCount: network.requests.length },
    responsiveness,
    projectState: {
      unchanged: true,
      beforeSha256: projectBefore.sha256,
      afterSha256: projectAfter.sha256,
    },
  });
}

async function createReport(cdp) {
  await waitFor(cdp, `document.body?.innerText.includes("No project open")`);
  await click(cdp, 'New Project');
  await setLabeledValue(cdp, 'Project name', projectName);
  await click(cdp, 'Create Project');
  await setFileInput(cdp, 'Choose terrain file', terrainFixture);
  await waitFor(cdp, `document.body.innerText.includes("Imported projected-real")`);
  await click(cdp, 'Save');
  await waitFor(cdp, `document.body.innerText.includes("Project saved locally")`);
  await click(cdp, 'Terrain');
  await click(cdp, 'Reports');
  await waitFor(cdp, `document.body.innerText.includes("Provenance-bearing report")`);
  await click(cdp, 'Capture and generate');
  await waitFor(cdp, `document.body.innerText.includes("Report contents")`);
}

async function snapshotProjectState(cdp) {
  const serialized = await evaluate(
    cdp,
    `(async () => {
      const canonicalize = (value) => {
        if (value === null || typeof value === "string" || typeof value === "boolean") return value;
        if (typeof value === "number") {
          if (Number.isNaN(value)) return { number: "NaN" };
          if (value === Infinity) return { number: "+Infinity" };
          if (value === -Infinity) return { number: "-Infinity" };
          if (Object.is(value, -0)) return { number: "-0" };
          return value;
        }
        if (Array.isArray(value)) return value.map(canonicalize);
        if (ArrayBuffer.isView(value)) return { typedArray: value.constructor.name, values: [...value] };
        if (value instanceof ArrayBuffer) return { arrayBuffer: [...new Uint8Array(value)] };
        if (typeof value === "object") {
          return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
        }
        throw new Error("Unsupported project value");
      };
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open("land-terrain-workspace");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const projects = await new Promise((resolve, reject) => {
          const transaction = database.transaction("projects", "readonly");
          const request = transaction.objectStore("projects").getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const matches = projects.filter((project) => project?.name === ${JSON.stringify(projectName)});
        if (matches.length !== 1) throw new Error("Expected exactly one synthetic acceptance project");
        return JSON.stringify(canonicalize(matches[0]));
      } finally {
        database.close();
      }
    })()`,
  );
  if (typeof serialized !== 'string' || serialized.length === 0) {
    throw new Error('Could not serialize the synthetic project state.');
  }
  return Object.freeze({
    bytes: Buffer.byteLength(serialized, 'utf8'),
    sha256: createHash('sha256').update(serialized, 'utf8').digest('hex'),
  });
}

async function directoryManifest(directory) {
  const manifest = new Map();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error('Native PDF output contains an unexpected entry.');
    const bytes = await readFile(path.join(directory, entry.name));
    manifest.set(entry.name, {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  return manifest;
}

async function proveResponsiveness(cdp) {
  const started = Date.now();
  const result = await evaluate(
    cdp,
    `new Promise((resolve) => setTimeout(() => resolve({ ready: document.readyState === "complete", reportVisible: document.body?.innerText.includes("Report contents") === true }), 0))`,
  );
  if (result?.ready !== true || result?.reportVisible !== true) {
    throw new Error('Packaged renderer did not remain responsive after PDF export.');
  }
  return Object.freeze({ status: 'passed', roundTripMs: Date.now() - started });
}

async function constrainedRendererPdfStatus(cdp) {
  try {
    const status = await evaluate(
      cdp,
      `(() => { const text=document.body?.innerText??""; if (/Saved .+\\.pdf \\(\\d[\\d,]* bytes\\)\\./.test(text)) return "saved"; if (text.includes("PDF export cancelled; no report file was written.")) return "cancelled"; if (text.includes("Preparing a sandboxed printable PDF")) return "working"; if (text.includes("Could not") && text.includes("PDF")) return "error"; return "unknown"; })()`,
    );
    return ['saved', 'cancelled', 'working', 'error'].includes(status) ? status : 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function installNetworkGuard(cdp) {
  const requests = [];
  await cdp.call('Network.enable');
  await cdp.call('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
  const unsubscribe = cdp.on('Network.requestWillBeSent', ({ request, type }) => {
    let parsed;
    try {
      parsed = new URL(request.url);
    } catch {
      return;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) return;
    requests.push({
      scheme: parsed.protocol.slice(0, -1),
      origin: parsed.origin,
      method: request.method,
      resourceType: type,
    });
  });
  return {
    requests,
    assertQuiet() {
      if (requests.length !== 0) {
        throw new Error('Native PDF smoke observed an unexpected network request.');
      }
    },
    async disable() {
      unsubscribe();
      await cdp.call('Network.setBlockedURLs', { urls: [] }).catch(() => undefined);
      await cdp.call('Network.disable').catch(() => undefined);
    },
  };
}

async function finalizationStep(errors, name, run) {
  try {
    await run();
  } catch (error) {
    errors.push(new Error(`${name} failed: ${safeMessage(error)}`, { cause: error }));
  }
}

export async function finalizeNativePdfApplicationClose({
  requestPageClose,
  closeTransport,
  waitForExit,
  terminate,
}) {
  const outcome = {
    pageCloseRequested: false,
    transportClosed: false,
    gracefulClose: false,
    scopedTerminationUsed: false,
    scopedTerminationSucceeded: false,
  };
  const failures = [];
  try {
    await requestPageClose();
    outcome.pageCloseRequested = true;
  } catch (error) {
    failures.push(new Error('Packaged renderer close request failed.', { cause: error }));
  }
  try {
    await closeTransport();
    outcome.transportClosed = true;
  } catch (error) {
    failures.push(new Error('Packaged renderer transport close failed.', { cause: error }));
  }
  try {
    await waitForExit();
    outcome.gracefulClose = true;
  } catch (error) {
    failures.push(new Error('Packaged process tree did not exit gracefully.', { cause: error }));
    outcome.scopedTerminationUsed = true;
    try {
      await terminate();
      outcome.scopedTerminationSucceeded = true;
    } catch (terminationError) {
      failures.push(
        new Error('Scoped packaged-process termination failed.', { cause: terminationError }),
      );
    }
  }
  const closeOutcome = Object.freeze({ ...outcome });
  if (failures.length) {
    const error =
      failures.length === 1
        ? failures[0]
        : new AggregateError(failures, 'Packaged application close reported multiple failures.');
    Object.defineProperty(error, 'closeOutcome', { value: closeOutcome, enumerable: false });
    throw error;
  }
  return closeOutcome;
}

export async function launchPackaged(userDataDirectory, { waitForChildClose = false } = {}) {
  const port = await availablePort();
  const child = spawn(
    executable,
    [
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${userDataDirectory}`,
    ],
    {
      cwd: root,
      stdio: ['ignore', waitForChildClose ? 'ignore' : 'pipe', 'pipe'],
      windowsHide: false,
    },
  );
  const childClosed = new Promise((resolve) => child.once('close', resolve));
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  const cdp = await guardSpawnedApplicationStartup({
    child,
    executable,
    label: 'Native PDF dialog packaged application',
    start: async () => {
      const targets = await waitForTargets(port, child, () => stderr);
      const page = targets.find((target) => target.type === 'page');
      if (!page) throw new Error('No packaged renderer target became available.');
      return connectCdp(page.webSocketDebuggerUrl);
    },
  });
  return {
    cdp,
    rootPid: child.pid,
    executable,
    async close() {
      try {
        return await finalizeNativePdfApplicationClose({
          requestPageClose: () => cdp.call('Page.close', {}, 5_000),
          closeTransport: async () => {
            // Operational acceptance keeps close-dialog handling alive through process exit.
            if (!waitForChildClose) cdp.close();
          },
          waitForExit: async () => {
            if (waitForChildClose) {
              let closeTimeout;
              try {
                await Promise.race([
                  childClosed,
                  new Promise((_, reject) => {
                    closeTimeout = setTimeout(
                      () => reject(new Error('Owned application child handle did not close.')),
                      30_000,
                    );
                  }),
                ]);
              } finally {
                clearTimeout(closeTimeout);
              }
              if (child.exitCode !== 0) throw new Error('Owned application exited unsuccessfully.');
            }
            await waitForOwnedProcessTreeExit(child.pid, executable, 30_000);
          },
          terminate: () => terminateOwnedProcessTree(child.pid, executable),
        });
      } finally {
        if (waitForChildClose) {
          cdp.close();
          child.stderr.destroy();
        }
      }
    },
  };
}

export async function click(cdp, label) {
  const expected = JSON.stringify(label);
  await waitFor(
    cdp,
    `[...document.querySelectorAll('button')].some((button) => ((button.textContent?.trim() ?? "") === ${expected} || button.getAttribute("aria-label") === ${expected}) && !button.disabled)`,
  );
  await evaluate(
    cdp,
    `(() => { const expected=${expected}; const matches=[...document.querySelectorAll('button')].filter((item)=>(item.textContent?.trim()??"")===expected||item.getAttribute("aria-label")===expected); if(matches.length!==1||matches[0].disabled) throw new Error("Expected one enabled button"); matches[0].click(); })()`,
  );
}

export async function setLabeledValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => { const matches=[...document.querySelectorAll('label')].filter((item)=>item.textContent?.trim()===${JSON.stringify(label)}); if(matches.length!==1) throw new Error("Expected one label"); const input=matches[0].htmlFor?document.getElementById(matches[0].htmlFor):null; if(!(input instanceof HTMLInputElement)) throw new Error("Input unavailable"); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set; if(!setter) throw new Error("Value setter unavailable"); setter.call(input,${JSON.stringify(value)}); input.dispatchEvent(new Event("input",{bubbles:true})); input.dispatchEvent(new Event("change",{bubbles:true})); })()`,
  );
}

export async function setLabeledTextAreaValue(cdp, label, value) {
  await evaluate(
    cdp,
    `(() => { const matches=[...document.querySelectorAll('label')].filter((item)=>item.textContent?.trim()===${JSON.stringify(label)}); if(matches.length!==1) throw new Error("Expected one label"); const input=matches[0].htmlFor?document.getElementById(matches[0].htmlFor):null; if(!(input instanceof HTMLTextAreaElement)) throw new Error("Textarea unavailable"); const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set; if(!setter) throw new Error("Value setter unavailable"); setter.call(input,${JSON.stringify(value)}); input.dispatchEvent(new Event("input",{bubbles:true})); input.dispatchEvent(new Event("change",{bubbles:true})); })()`,
  );
}

async function setFileInput(cdp, label, filename) {
  const documentNode = await cdp.call('DOM.getDocument', { depth: -1, pierce: true });
  const match = await cdp.call('DOM.querySelector', {
    nodeId: documentNode.root.nodeId,
    selector: `input[aria-label="${label}"]`,
  });
  if (!match.nodeId) throw new Error(`File input not found: ${label}`);
  await cdp.call('DOM.setFileInputFiles', { nodeId: match.nodeId, files: [filename] });
}

export async function waitFor(cdp, predicate, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(cdp, `Boolean(${predicate})`)) return;
    } catch {
      // The renderer can be between commits while the bounded predicate is retried.
    }
    await delay(100);
  }
  throw new Error('Timed out waiting for the packaged renderer state.');
}

export async function waitForStablePath(filename, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let previousIdentity = null;
  let stableReadCount = 0;
  while (Date.now() < deadline) {
    if (existsSync(filename)) {
      const current = await stat(filename);
      const identity = `${current.size}:${current.mtimeMs}`;
      if (current.size > 0 && identity === previousIdentity) stableReadCount += 1;
      else stableReadCount = 0;
      previousIdentity = identity;
      if (stableReadCount >= 2) return;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for native PDF artifact: ${path.basename(filename)}`);
}

async function evaluate(cdp, expression) {
  const response = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.exception?.description ?? response.exceptionDetails.text,
    );
  }
  return response.result.value;
}

async function waitForTargets(port, child, readStderr) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Packaged app exited before startup: ${boundedDiagnostic(readStderr())}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = await response.json();
        if (targets.length > 0) return targets;
      }
    } catch {
      // The run-owned debugging endpoint is not ready yet.
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for packaged startup: ${boundedDiagnostic(readStderr())}`);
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
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

function connectCdp(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    const listeners = new Map();
    let nextId = 1;
    const startupTimeout = setTimeout(() => reject(new Error('CDP connection timed out.')), 10_000);
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(startupTimeout);
        socket.addEventListener('message', (event) => {
          const message = JSON.parse(event.data);
          if (!Object.hasOwn(message, 'id')) {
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
        resolve({
          on(method, listener) {
            const values = listeners.get(method) ?? new Set();
            values.add(listener);
            listeners.set(method, values);
            return () => values.delete(listener);
          },
          call(method, params = {}, timeoutMs = 15_000) {
            return new Promise((requestResolve, requestReject) => {
              const id = nextId++;
              const timeout = setTimeout(() => {
                pending.delete(id);
                requestReject(new Error(`CDP call timed out: ${method}`));
              }, timeoutMs);
              pending.set(id, { resolve: requestResolve, reject: requestReject, timeout });
              socket.send(JSON.stringify({ id, method, params }));
            });
          },
          async close() {
            if (socket.readyState === WebSocket.CLOSED) return;
            socket.close();
            await new Promise((done) => {
              socket.addEventListener('close', done, { once: true });
              setTimeout(done, 1_000);
            });
          },
        });
      },
      { once: true },
    );
    socket.addEventListener('error', reject, { once: true });
  });
}

function gitHead() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0 || !/^[0-9a-f]{40}$/.test(result.stdout.trim())) {
    throw new Error('Could not bind native PDF evidence to the exact source SHA.');
  }
  return result.stdout.trim();
}

function requiredEnvironmentPath(name) {
  const value = process.env[name];
  if (!value || !path.isAbsolute(value)) throw new Error(`${name} must be an absolute path.`);
  return value;
}

function classifyCycleFailure(error) {
  const message = safeMessage(error);
  if (/process.*census|process path|packaged process/i.test(message)) return 'process-census';
  if (/dialog/i.test(message)) return 'owned-dialog';
  if (/PDF artifact|destination|stale|duplicate/i.test(message)) return 'artifact-validation';
  if (/project state/i.test(message)) return 'project-state';
  if (/network/i.test(message)) return 'network';
  if (/responsive/i.test(message)) return 'responsiveness';
  if (/process/i.test(message)) return 'process-census';
  return 'cycle-execution';
}

function isValidProcessCensusDiagnostic(diagnostic, expectedStatus) {
  if (
    !diagnostic ||
    typeof diagnostic !== 'object' ||
    diagnostic.status !== expectedStatus ||
    !Number.isSafeInteger(diagnostic.maxAttempts) ||
    diagnostic.maxAttempts < 1 ||
    diagnostic.maxAttempts > 5 ||
    !Number.isSafeInteger(diagnostic.retryDelayMs) ||
    diagnostic.retryDelayMs < 0 ||
    diagnostic.retryDelayMs > 1_000 ||
    !Number.isSafeInteger(diagnostic.retryCount) ||
    diagnostic.retryCount < 0 ||
    !Array.isArray(diagnostic.attempts) ||
    diagnostic.attempts.length < 1 ||
    diagnostic.attempts.length > diagnostic.maxAttempts ||
    diagnostic.retryCount !== diagnostic.attempts.length - 1
  ) {
    return false;
  }
  return diagnostic.attempts.every(
    (attempt, index) =>
      attempt &&
      typeof attempt === 'object' &&
      attempt.ordinal === index + 1 &&
      attempt.status === 'incomplete-unreadable-path' &&
      !Object.hasOwn(attempt, 'count'),
  );
}

function boundedDiagnostic(value) {
  return String(value ?? '')
    .replace(/[A-Za-z]:[\\/][^\r\n]*/g, '<redacted-path>')
    .slice(0, 1_000);
}

function safeMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isMain() {
  return (
    Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}
