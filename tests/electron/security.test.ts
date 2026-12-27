import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const policy = require('../../electron/security-policy.js') as {
  PRODUCTION_WEB_PREFERENCES: Record<string, boolean>;
  browserWindowPreferences: (options: { isDevelopment: boolean }) => Record<string, boolean>;
  contentSecurityPolicy: (options: { isDevelopment: boolean }) => string;
  isAllowedTopLevelUrl: (
    target: string,
    options: { isDevelopment: boolean; developmentUrl: string; productionUrl: string },
  ) => boolean;
  configureSessionSecurity: (
    session: Record<string, unknown>,
    options: { isDevelopment: boolean },
  ) => void;
  configureWebContentsSecurity: (
    webContents: Record<string, unknown>,
    options: Record<string, unknown>,
    loadError: (code: number, description: string) => Promise<void>,
  ) => void;
};

const mainSource = readFileSync(resolve('electron/main.js'), 'utf8');
const preloadSource = readFileSync(resolve('electron/preload.js'), 'utf8');
const errorPage = readFileSync(resolve('electron/error.html'), 'utf8');
const productionUrl = pathToFileURL(resolve('dist/index.html')).href;

describe('Electron security regression policy', () => {
  it('keeps the renderer isolated, sandboxed, and without webviews or production DevTools', () => {
    expect(policy.PRODUCTION_WEB_PREFERENCES).toEqual({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
    });
    expect(policy.browserWindowPreferences({ isDevelopment: false }).devTools).toBe(false);
    expect(policy.browserWindowPreferences({ isDevelopment: true }).devTools).toBe(true);
  });

  it('uses an explicit production CSP with object, form, frame, child, and base restrictions', () => {
    const csp = policy.contentSecurityPolicy({ isDevelopment: false });
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("worker-src 'self'");
    expect(csp).not.toContain('localhost');
    for (const directive of [
      "object-src 'none'",
      "form-action 'none'",
      "frame-src 'none'",
      "child-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp).toContain(directive);
      expect(errorPage).toContain(directive);
    }
  });

  it('keeps development exceptions narrow and explicit', () => {
    const csp = policy.contentSecurityPolicy({ isDevelopment: true });
    expect(csp).toContain('http://localhost:3000');
    expect(csp).toContain('ws://localhost:3000');
    for (const origin of policy.USGS_CONNECT_ORIGINS) expect(csp).toContain(origin);
    expect(csp).not.toContain('https: *');
    expect(csp).not.toContain('https://example.com');
  });

  it('allows only exact official USGS connect origins', () => {
    expect(policy.USGS_CONNECT_ORIGINS).toEqual([
      'https://tnmaccess.nationalmap.gov',
      'https://elevation.nationalmap.gov',
      'https://epqs.nationalmap.gov',
      'https://prd-tnm.s3.amazonaws.com',
    ]);
    const csp = policy.contentSecurityPolicy({ isDevelopment: false });
    expect(csp).not.toContain('connect-src *');
    expect(csp).not.toContain('http://');
  });

  it('allows only the expected production entry and the development origin', () => {
    const options = {
      isDevelopment: false,
      developmentUrl: 'http://localhost:3000/',
      productionUrl,
    };
    expect(policy.isAllowedTopLevelUrl(productionUrl, options)).toBe(true);
    expect(policy.isAllowedTopLevelUrl(`${productionUrl}?changed=1`, options)).toBe(false);
    expect(policy.isAllowedTopLevelUrl('https://example.com/', options)).toBe(false);
    expect(
      policy.isAllowedTopLevelUrl('http://localhost:3000/workspace', {
        ...options,
        isDevelopment: true,
      }),
    ).toBe(true);
    expect(
      policy.isAllowedTopLevelUrl('http://localhost.example.com:3000/', {
        ...options,
        isDevelopment: true,
      }),
    ).toBe(false);
  });

  it('denies permission checks and requests and installs the production CSP header', () => {
    let checkHandler: (() => boolean) | undefined;
    let requestHandler:
      ((wc: unknown, permission: string, callback: (value: boolean) => void) => void) | undefined;
    let headersHandler:
      | ((
          details: { responseHeaders: Record<string, string[]> },
          callback: (value: unknown) => void,
        ) => void)
      | undefined;
    policy.configureSessionSecurity(
      {
        setPermissionCheckHandler(handler: () => boolean) {
          checkHandler = handler;
        },
        setPermissionRequestHandler(handler: typeof requestHandler) {
          requestHandler = handler;
        },
        webRequest: {
          onHeadersReceived(handler: typeof headersHandler) {
            headersHandler = handler;
          },
        },
      },
      { isDevelopment: false },
    );
    expect(checkHandler?.()).toBe(false);
    const callback = vi.fn();
    requestHandler?.(null, 'geolocation', callback);
    expect(callback).toHaveBeenCalledWith(false);
    const headerCallback = vi.fn();
    headersHandler?.({ responseHeaders: { Existing: ['value'] } }, headerCallback);
    expect(headerCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        responseHeaders: expect.objectContaining({
          Existing: ['value'],
          'Content-Security-Policy': [policy.contentSecurityPolicy({ isDevelopment: false })],
        }),
      }),
    );
  });

  it('denies windows, webviews, redirects, and unapproved top-level navigation', () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const openHandler = vi.fn();
    policy.configureWebContentsSecurity(
      {
        setWindowOpenHandler(handler: () => unknown) {
          openHandler.mockImplementation(handler);
        },
        on(name: string, handler: (...args: unknown[]) => void) {
          listeners.set(name, handler);
        },
      },
      {
        isDevelopment: false,
        developmentUrl: 'http://localhost:3000/',
        productionUrl,
        errorPageUrl: pathToFileURL(resolve('electron/error.html')).href,
      },
      vi.fn(),
    );
    expect(openHandler()).toEqual({ action: 'deny' });
    for (const eventName of ['will-navigate', 'will-redirect']) {
      const blocked = { preventDefault: vi.fn() };
      listeners.get(eventName)?.(blocked, 'https://example.com/');
      expect(blocked.preventDefault).toHaveBeenCalledOnce();
      const allowed = { preventDefault: vi.fn() };
      listeners.get(eventName)?.(allowed, productionUrl);
      expect(allowed.preventDefault).not.toHaveBeenCalled();
    }
    const webview = { preventDefault: vi.fn() };
    listeners.get('will-attach-webview')?.(webview);
    expect(webview.preventDefault).toHaveBeenCalledOnce();
  });

  it('loads only the restricted local error page for main-frame failures', async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const loadError = vi.fn().mockResolvedValue(undefined);
    const errorPageUrl = pathToFileURL(resolve('electron/error.html')).href;
    policy.configureWebContentsSecurity(
      {
        setWindowOpenHandler() {},
        on(name: string, handler: (...args: unknown[]) => void) {
          listeners.set(name, handler);
        },
      },
      {
        isDevelopment: false,
        developmentUrl: 'http://localhost:3000/',
        productionUrl,
        errorPageUrl,
      },
      loadError,
    );
    listeners.get('did-fail-load')?.({}, -6, 'failure', productionUrl, true);
    expect(loadError).toHaveBeenCalledWith(-6, 'failure');
    loadError.mockClear();
    listeners.get('did-fail-load')?.({}, -6, 'failure', errorPageUrl, true);
    listeners.get('did-fail-load')?.({}, -6, 'failure', productionUrl, false);
    listeners.get('did-fail-load')?.({}, -3, 'aborted', productionUrl, true);
    expect(loadError).not.toHaveBeenCalled();
  });

  it('exposes only the named report-PDF preload bridge and no generic renderer capability', () => {
    expect(mainSource).toMatch(/preload\s*:/);
    expect(mainSource).not.toContain('@electron/remote');
    expect(mainSource).not.toContain('enableRemoteModule');
    expect(mainSource).toContain("process.env.OPEN_DEVTOOLS === '1'");
    expect(mainSource.match(/openDevTools/g)).toHaveLength(1);
    expect(preloadSource).toContain("'landTerrain'");
    expect(preloadSource).toContain('DOCUMENT_CHANNELS');
    expect(preloadSource).not.toContain("require('./native-document-policy')");
    expect(preloadSource).toContain("'land-terrain:save-report-pdf'");
    expect(preloadSource).toContain('ipcRenderer.invoke');
    expect(preloadSource).not.toMatch(/ipcRenderer\.(?:send|on|sendSync|postMessage)/);
    expect(preloadSource).not.toMatch(/require\(['"](?:node:)?(?:fs|path|child_process|shell)/);
    expect(preloadSource.match(/exposeInMainWorld/g)).toHaveLength(1);
    expect(mainSource).toContain('createWindowsDirectoryDurability');
    expect(mainSource).toContain('syncDirectory: createWindowsDirectoryDurability()');
    expect(preloadSource).toContain('adoptDocumentCandidate');
    expect(preloadSource).toContain('discardDocumentCandidate');
    expect(preloadSource).not.toContain('syncDirectory');
  });
});
