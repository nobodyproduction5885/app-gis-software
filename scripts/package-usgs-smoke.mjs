import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertEquivalentStoredEvidence,
  assertOfflineLaunchQuiet,
  buildStoredProjectEvidence,
  deriveOfflineRequestEvidence,
  offlineGuardOrigins,
} from './usgs-smoke-evidence.mjs';
import {
  assertExpectedDefaultProfile,
  closeTrackedApplication,
  createIsolatedProfile,
  finalizeWithPrimary,
  guardSpawnedApplicationStartup,
  removeOwnedProfile,
} from './packaged-runner-safety.mjs';
import { selectOptionExpression } from './package-smoke-dom.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const liveMode = process.env.LAND_TERRAIN_PACKAGE_USGS_MODE === 'live';
const mode = liveMode ? 'live' : 'fixture';
if (liveMode && process.env.LAND_TERRAIN_ALLOW_LIVE_USGS !== '1')
  throw new Error('Live packaged USGS acceptance requires LAND_TERRAIN_ALLOW_LIVE_USGS=1.');
const executable =
  process.env.LAND_TERRAIN_PACKAGED_EXECUTABLE ??
  path.join(root, 'release-artifacts', 'win-unpacked', 'Land Terrain Workspace.exe');
const fixtures = path.join(root, 'tests', 'fixtures', 'usgs');
if (process.platform !== 'win32') throw new Error('Packaged USGS smoke is Windows-only.');
if (!existsSync(executable)) throw new Error('Build the unpacked Windows package first.');

const suppliedProfile = process.env.LAND_TERRAIN_PACKAGED_PROFILE;
const useDefaultProfile = process.env.LAND_TERRAIN_USE_DEFAULT_PROFILE === '1';
const expectedDefaultProfile = process.env.LAND_TERRAIN_EXPECTED_DEFAULT_PROFILE;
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
  prefix: 'land-terrain-package-usgs-',
  preserve: process.env.LAND_TERRAIN_PRESERVE_PROFILE === '1',
});
const profile = profileLease.path;
let downloads;
try {
  downloads = await mkdtemp(path.join(tmpdir(), 'land-terrain-usgs-bundles-'));
} catch (error) {
  await finalizeWithPrimary(
    error,
    [{ name: 'run-owned profile cleanup', run: () => removeOwnedProfile(profileLease) }],
    'Packaged USGS setup',
  );
}
const expectedOrigin = new Set([
  'https://tnmaccess.nationalmap.gov',
  'https://elevation.nationalmap.gov',
  'https://epqs.nationalmap.gov',
]);
const evidence = { requests: [], launches: [], project: null };
let initialStoredEvidence;
let launch2OfflineRequests = [];
let launch3OfflineRequests = [];
const acceptanceAoi = liveMode
  ? { west: '-110.7504', south: '43.74975', east: '-110.7496', north: '43.75025' }
  : { west: '-93.001', south: '44', east: '-93', north: '44.0005' };

let runError = null;
try {
  console.log('[package-usgs-smoke] launch 1: mocked official acquisition');
  const first = await launch(profile);
  let network;
  let firstError = null;
  try {
    await first.cdp.call('Network.enable');
    network = await (liveMode
      ? installLiveNetworkRecorder(first.cdp)
      : installNetworkFixtureInterceptor(first.cdp));
    await waitFor(first.cdp, `document.body?.innerText.includes("No project open")`);
    await delay(250);
    if (network.requests.length) throw new Error('USGS request occurred on application launch.');
    await click(first.cdp, 'New Project');
    await setLabeledValue(first.cdp, 'Project name', 'Packaged USGS acceptance');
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
    await setLabeledValue(first.cdp, 'Requested output cell size (metres)', '30');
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
    if (process.env.LAND_TERRAIN_SEED_COMPLETE_PROJECT === '1') {
      await seedCompleteProject(first.cdp);
    }
    await click(first.cdp, 'Save');
    await waitFor(first.cdp, `document.body.innerText.includes("Project saved locally")`);
    initialStoredEvidence = await storedEvidence(first.cdp);
    evidence.project = initialStoredEvidence.summary;
    evidence.launches.push({ stage: 'initial-save', ...initialStoredEvidence.summary });
    if (evidence.project.acquisitionCount !== 1 || evidence.project.verificationCount !== 1)
      throw new Error(`USGS provenance was not stored: ${JSON.stringify(evidence.project)}`);
    evidence.requests = network.requests;
    if (liveMode) assertLiveRequests(network);
    else assertRequests(network.requests, network.unexpectedRequests);
    assertConsole(first.consoleMessages);
  } catch (error) {
    firstError = error;
    throw error;
  } finally {
    await finalizeLaunch(first, network, firstError);
  }
  if (useDefaultProfile && expectedDefaultProfile && !existsSync(expectedDefaultProfile)) {
    throw new Error(
      'Packaged application did not use the expected default application-data identity.',
    );
  }

  const second = await launch(profile);
  console.log('[package-usgs-smoke] launch 2: offline reopen and bundle restore');
  let secondOffline;
  let secondError = null;
  try {
    await runPhase(
      'launch 2 offline reopen and bundle restore',
      async () => {
        secondOffline = await installOfflineNetworkGuard(second.cdp, 2, mode);
        await waitFor(
          second.cdp,
          `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Packaged USGS acceptance")`,
        );
        await selectOption(second.cdp, 'Local projects', 'Packaged USGS acceptance');
        await click(second.cdp, 'Open Local Project');
        await waitFor(
          second.cdp,
          `document.body.innerText.includes("Opened Packaged USGS acceptance")`,
        );
        await waitFor(
          second.cdp,
          `document.querySelector('canvas[aria-label^="Interactive terrain surface"]') !== null`,
        );
        const reopened = await storedEvidence(second.cdp);
        assertEquivalentStoredEvidence(initialStoredEvidence, reopened, 'First offline reopen');
        evidence.launches.push({ stage: 'offline-reopen', ...reopened.summary });
        console.log('[package-usgs-smoke] launch 2: persisted evidence matched');

        await second.cdp.call('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: downloads,
          eventsEnabled: true,
        });
        await click(second.cdp, 'Export Project');
        await clickLink(second.cdp, 'Download prepared bundle');
        const bundle = await waitForBundle(downloads);
        console.log('[package-usgs-smoke] launch 2: bundle downloaded');
        await click(second.cdp, 'Delete Project');
        await waitFor(second.cdp, `document.body.innerText.includes("No project open")`);
        await setFileInput(second.cdp, 'Choose project bundle', bundle);
        await waitFor(
          second.cdp,
          `document.body.innerText.includes("Imported project bundle") || document.body.innerText.includes("Packaged USGS acceptance")`,
        );
        const imported = await storedEvidence(second.cdp);
        assertEquivalentStoredEvidence(initialStoredEvidence, imported, 'Export/delete/import');
        evidence.launches.push({ stage: 'bundle-import', ...imported.summary });
        launch2OfflineRequests = [...secondOffline.requests];
        assertOfflineLaunchQuiet(
          deriveOfflineRequestEvidence(launch2OfflineRequests, launch3OfflineRequests),
          2,
        );
        assertConsole(second.consoleMessages);
      },
      120_000,
    );
  } catch (error) {
    secondError = error;
    throw error;
  } finally {
    await finalizeLaunch(second, secondOffline, secondError);
  }

  const third = await launch(profile);
  console.log('[package-usgs-smoke] launch 3: offline restored-project reopen');
  let thirdOffline;
  let thirdError = null;
  try {
    thirdOffline = await installOfflineNetworkGuard(third.cdp, 3, mode);
    await waitFor(
      third.cdp,
      `[...document.querySelectorAll('select[aria-label="Local projects"] option')].some(option => option.textContent === "Packaged USGS acceptance")`,
    );
    await selectOption(third.cdp, 'Local projects', 'Packaged USGS acceptance');
    await click(third.cdp, 'Open Local Project');
    await waitFor(
      third.cdp,
      `document.querySelector('canvas[aria-label^="Interactive terrain surface"]') !== null`,
    );
    const restored = await storedEvidence(third.cdp);
    assertEquivalentStoredEvidence(initialStoredEvidence, restored, 'Restored offline reopen');
    evidence.launches.push({ stage: 'restored-offline-reopen', ...restored.summary });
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
  console.log(
    JSON.stringify(
      {
        mode: liveMode ? 'live' : 'fixture',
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
      name: 'bundle-download cleanup',
      run: () => rm(downloads, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }),
    },
  ],
  'Packaged USGS smoke',
);

async function finalizeLaunch(application, network, primaryError) {
  await finalizeWithPrimary(
    primaryError,
    [
      { name: 'network interception disable', run: () => network?.disable?.() },
      { name: 'application close', run: () => application.close() },
      { name: 'fixture network close', run: () => network?.close?.() },
    ],
    'Packaged USGS phase',
  );
}

async function seedCompleteProject(cdp) {
  await click(cdp, 'Fill Elevation Gaps');
  await waitFor(cdp, `document.body.innerText.includes("Elevation-gap interpolation preview")`);
  await click(cdp, 'Preview');
  await waitFor(cdp, `document.body.innerText.includes("Preview ready:")`);
  await click(cdp, 'Commit Derived Layer');
  await waitFor(
    cdp,
    `document.body.innerText.includes("Committed exact iterative-four-neighbor-mean preview")`,
  );
  await click(cdp, 'Parcels');
  await click(cdp, 'Add Parcel');
  await setLabeledValue(cdp, 'Name', 'USGS acceptance parcel');
  await setLabeledValue(
    cdp,
    'Closed polygon coordinate rows (x, y)',
    '500005, 4499995\n500055, 4499995\n500055, 4499975\n500005, 4499975\n500005, 4499995',
  );
  await click(cdp, 'Save Parcel');
  await waitFor(cdp, `document.body.innerText.includes("USGS acceptance parcel")`);
  await click(cdp, 'Select');

  await click(cdp, 'Land records');
  await click(cdp, 'Add Observation');
  await setLabeledValue(cdp, 'Title', 'USGS acceptance observation');
  await setLabeledValue(cdp, 'Content', 'Observed during installed upgrade acceptance.');
  await selectOption(cdp, 'Linked parcel (optional)', 'USGS acceptance parcel');
  await click(cdp, 'Save observation');

  await click(cdp, 'Add Note');
  await setLabeledValue(cdp, 'Title', 'USGS acceptance note');
  await setLabeledValue(cdp, 'Content', 'Retained across the candidate upgrade.');
  await selectOption(cdp, 'Linked parcel (optional)', 'USGS acceptance parcel');
  await click(cdp, 'Save note');

  await click(cdp, 'Add Work Item');
  await setLabeledValue(cdp, 'Title', 'USGS acceptance work item');
  await setLabeledValue(cdp, 'Description', 'Exercise the v0.5 field workspace after upgrade.');
  await selectOption(cdp, 'Linked parcel (optional)', 'USGS acceptance parcel');
  await click(cdp, 'Save work item');

  await click(cdp, 'Add Legacy Reference');
  await setLabeledValue(cdp, 'Filename', 'usgs-acceptance-photo.jpg');
  await setLabeledValue(cdp, 'Media type', 'image/jpeg');
  await setLabeledValue(cdp, 'Declared byte size', '2048');
  await selectOption(cdp, 'Linked record type', 'observation');
  await selectOption(cdp, 'Linked record', 'USGS acceptance observation');
  await setLabeledValue(cdp, 'Description', 'Metadata-only installed acceptance reference.');
  await setLabeledValue(cdp, 'Reference location (optional)', 'acceptance://field/photo');
  await click(cdp, 'Save Attachment Metadata');
  await waitFor(cdp, `document.body.innerText.includes("usgs-acceptance-photo.jpg")`);
}

async function installNetworkFixtureInterceptor(cdp) {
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
        body = readFileSync(path.join(fixtures, 'export-success.json'));
        contentType = 'application/json';
        stage = 'prepare';
      } else if (url.searchParams.has('f') && !url.pathname.endsWith('.tif')) {
        body = readFileSync(path.join(fixtures, 'image-service-metadata.json'));
        contentType = 'application/json';
        stage = 'metadata';
      } else {
        body = readFileSync(path.join(fixtures, 'bounded-extract-sample.tif'));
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

function installLiveNetworkRecorder(cdp) {
  const requests = [];
  const unexpectedRequests = [];
  cdp.on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url);
    if (!expectedOrigin.has(url.origin)) {
      if (url.protocol === 'http:' || url.protocol === 'https:') unexpectedRequests.push(url.href);
      return;
    }
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]),
    );
    if (headers.cookie || headers.authorization)
      throw new Error('Live USGS request included credentials or cookies.');
    requests.push({ stage: 'live', url: url.href, method: request.method, credentials: false });
  });
  return { requests, unexpectedRequests };
}

function assertLiveRequests(network) {
  if (network.unexpectedRequests.length)
    throw new Error(
      `Unexpected live packaged network requests: ${JSON.stringify(network.unexpectedRequests)}`,
    );
  const origins = new Set(network.requests.map((request) => new URL(request.url).origin));
  if (
    network.requests.length < 5 ||
    [...expectedOrigin].some((origin) => !origins.has(origin)) ||
    network.requests.some((request) => request.method !== 'GET' || request.credentials)
  )
    throw new Error(
      `Live packaged request contract was incomplete: ${JSON.stringify(network.requests)}`,
    );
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
    const project = projects.find(project => project.name === "Packaged USGS acceptance");
    if (!project) throw new Error("Packaged USGS project missing.");
    return project;
  })()`,
  );
  return buildStoredProjectEvidence(project);
}

async function launch(profile) {
  const port = await availablePort();
  const profileArguments = profile ? [`--user-data-dir=${profile}`] : [];
  const child = spawn(
    executable,
    [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...profileArguments],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  const cdp = await guardSpawnedApplicationStartup({
    child,
    executable,
    label: 'Packaged USGS application',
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
        label: 'Packaged USGS application',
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
async function selectOption(cdp, label, text) {
  await evaluate(cdp, selectOptionExpression(label, text));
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

async function runPhase(label, operation, timeoutMs) {
  console.log(`[package-usgs-smoke] ${label}: start`);
  const result = await withTimeout(Promise.resolve().then(operation), timeoutMs, label);
  console.log(`[package-usgs-smoke] ${label}: complete`);
  return result;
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
