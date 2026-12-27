import { spawn } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  closeTrackedApplication,
  createIsolatedProfile,
  finalizeWithPrimary,
  guardSpawnedApplicationStartup,
  removeOwnedProfile,
  terminateOwnedProcessTree,
} from './packaged-runner-safety.mjs';

if (process.platform !== 'win32')
  throw new Error('The packaged Electron security smoke is Windows-only.');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = path.join(
  root,
  'release-artifacts',
  'win-unpacked',
  'Land Terrain Workspace.exe',
);
if (!existsSync(executable)) throw new Error(`Packaged executable not found: ${executable}`);

const profileLease = await createIsolatedProfile({
  temporaryRoot: os.tmpdir(),
  prefix: 'land-terrain-security-',
});
const profile = profileLease.path;
let port = null;
let child = null;
let stderr = '';

let cdp = null;
let runError = null;
try {
  port = await availablePort();
  child = spawn(
    executable,
    [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--user-data-dir=${profile}`],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  cdp = await guardSpawnedApplicationStartup({
    child,
    executable,
    label: 'Packaged Electron security application',
    start: async () => {
      const target = (await waitForTargets(port, child, () => stderr)).find(
        (candidate) => candidate.type === 'page',
      );
      if (!target) throw new Error('Packaged renderer target did not become available.');
      return connectCdp(target.webSocketDebuggerUrl);
    },
  });
  const consoleEvents = [];
  let productionCspHeader = '';
  cdp.on('Runtime.consoleAPICalled', (event) => {
    if (event.type === 'error' || event.type === 'warning') consoleEvents.push(event.type);
  });
  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  const initialLoadDeadline = Date.now() + 15_000;
  let initialLoadReady = false;
  while (Date.now() < initialLoadDeadline && !initialLoadReady) {
    initialLoadReady = await evaluate(
      cdp,
      `location.pathname.endsWith('/dist/index.html') && document.readyState === 'complete'`,
    ).catch(() => false);
    if (!initialLoadReady) await delay(100);
  }
  if (!initialLoadReady) throw new Error('Packaged production entry did not finish initial load.');
  cdp.on('Network.responseReceived', (event) => {
    if (event.type !== 'Document' || !event.response.url.endsWith('/dist/index.html')) return;
    const header = Object.entries(event.response.headers).find(
      ([name]) => name.toLowerCase() === 'content-security-policy',
    );
    productionCspHeader = String(header?.[1] ?? '');
  });
  await cdp.call('Network.enable');
  await cdp.call('Page.reload');
  const reloadDeadline = Date.now() + 15_000;
  while (Date.now() < reloadDeadline && !productionCspHeader) await delay(100);
  let result;
  while (Date.now() < reloadDeadline && !result?.bodyReady) {
    result = await evaluate(
      cdp,
      `(() => ({
      requireType: typeof globalThis.require,
      processType: typeof globalThis.process,
      electronType: typeof globalThis.electron,
      ipcRendererType: typeof globalThis.ipcRenderer,
      landTerrainType: typeof globalThis.landTerrain,
      landTerrainKeys: Object.keys(globalThis.landTerrain ?? {}).sort(),
      landTerrainFrozen: Object.isFrozen(globalThis.landTerrain),
      documentBridgeType: typeof globalThis.landTerrain?.documents,
      documentBridgeKeys: Object.keys(globalThis.landTerrain?.documents ?? {}).sort(),
      documentBridgeFrozen: Object.isFrozen(globalThis.landTerrain?.documents),
      reportBridgeType: typeof globalThis.landTerrain?.reports,
      reportBridgeKeys: Object.keys(globalThis.landTerrain?.reports ?? {}).sort(),
      reportBridgeFrozen: Object.isFrozen(globalThis.landTerrain?.reports),
      reportSavePdfType: typeof globalThis.landTerrain?.reports?.savePdf,
      openedWindow: window.open("https://example.com", "_blank") !== null,
      protocol: location.protocol,
      pathname: location.pathname,
      search: location.search,
      bodyText: document.body?.innerText ?? '',
      bodyReady: Boolean(document.body)
      }))()`,
    ).catch(() => undefined);
    if (!result?.bodyReady) await delay(100);
  }
  if (!result) throw new Error('Packaged renderer did not become evaluable after reload.');
  if (
    result.requireType !== 'undefined' ||
    result.processType !== 'undefined' ||
    result.electronType !== 'undefined' ||
    result.ipcRendererType !== 'undefined' ||
    result.landTerrainType !== 'object' ||
    JSON.stringify(result.landTerrainKeys) !== JSON.stringify(['documents', 'reports']) ||
    result.landTerrainFrozen !== true ||
    result.documentBridgeType !== 'object' ||
    JSON.stringify(result.documentBridgeKeys) !==
      JSON.stringify([
        'adoptDocumentCandidate',
        'beginRead',
        'beginWrite',
        'bindDocumentIdentity',
        'bindSession',
        'cancelTransfer',
        'chooseAttachment',
        'chooseAttachmentExport',
        'chooseOpen',
        'chooseOperationalExport',
        'chooseOperationalImport',
        'chooseSaveAs',
        'commitWrite',
        'discardDocumentCandidate',
        'discardRecovery',
        'endSession',
        'finishRead',
        'openRecent',
        'queryBoundDocument',
        'queryRecentDocuments',
        'queryRecovery',
        'queryRecoveryCatalog',
        'readChunk',
        'rotateSession',
        'updateRecentDocuments',
        'writeChunk',
      ]) ||
    result.documentBridgeFrozen !== true ||
    result.reportBridgeType !== 'object' ||
    JSON.stringify(result.reportBridgeKeys) !== JSON.stringify(['savePdf']) ||
    result.reportBridgeFrozen !== true ||
    result.reportSavePdfType !== 'function' ||
    result.openedWindow ||
    result.protocol !== 'file:' ||
    !result.pathname.endsWith('/dist/index.html') ||
    !result.bodyReady
  ) {
    throw new Error(`Packaged renderer security invariant failed: ${JSON.stringify(result)}`);
  }
  for (const directive of [
    "script-src 'self'",
    "object-src 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
  ]) {
    if (!productionCspHeader.includes(directive))
      throw new Error(`Packaged production CSP is missing ${directive}: ${productionCspHeader}`);
  }
  if (consoleEvents.length)
    throw new Error(`Packaged renderer emitted console events: ${consoleEvents}`);
  await cdp.call('Page.close').catch(() => undefined);
  await closeTrackedApplication({
    child,
    executable,
    closeTransport: () => cdp.close(),
    requestWindowClose: false,
    timeoutMs: 15_000,
    label: 'Packaged Electron security application',
  });
  cdp = null;
  const exitCode = child.exitCode;
  if (exitCode !== 0 && exitCode !== null)
    throw new Error(`Packaged app exited ${exitCode}: ${stderr}`);

  const fuseCli = path.join(root, 'node_modules', '@electron', 'fuses', 'dist', 'bin.js');
  const fuseRead = spawnSync(process.execPath, [fuseCli, 'read', '--app', executable], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (fuseRead.status !== 0) throw new Error(`Electron fuse read failed:\n${fuseRead.stderr}`);
  const required = [
    'RunAsNode is Disabled',
    'EnableNodeOptionsEnvironmentVariable is Disabled',
    'EnableNodeCliInspectArguments is Disabled',
    'EnableEmbeddedAsarIntegrityValidation is Enabled',
    'OnlyLoadAppFromAsar is Enabled',
  ];
  for (const line of required) {
    if (!fuseRead.stdout.includes(line))
      throw new Error(`Expected fuse state was not present: ${line}\n${fuseRead.stdout}`);
  }
  console.log(
    JSON.stringify(
      {
        renderer: result,
        productionCsp: productionCspHeader,
        fuses: required,
        consoleWarningsOrErrors: 0,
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
    { name: 'CDP transport close', run: () => cdp?.close() },
    {
      name: 'owned application process-tree cleanup',
      run: () => (child ? terminateOwnedProcessTree(child.pid, executable) : undefined),
    },
    { name: 'run-owned profile cleanup', run: () => removeOwnedProfile(profileLease) },
  ],
  'Packaged Electron security smoke',
);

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

async function waitForTargets(port, processHandle, readStderr) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (processHandle.exitCode !== null)
      throw new Error(`Packaged application exited before startup. ${readStderr()}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = await response.json();
        if (targets.length) return targets;
      }
    } catch {
      // Debugging endpoint is not ready yet.
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for packaged startup. ${readStderr()}`);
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
  const listeners = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timeout);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
      return;
    }
    for (const listener of listeners.get(message.method) ?? []) listener(message.params);
  });
  return {
    on(method, listener) {
      const entries = listeners.get(method) ?? [];
      entries.push(listener);
      listeners.set(method, entries);
    },
    call(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP call timed out: ${method}`));
        }, 15_000);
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
