import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const policy = require('../../electron/report-export-policy.js') as {
  MAX_REPORT_HTML_BYTES: number;
  REPORT_PDF_CHANNEL: string;
  configureReportPdfWindow: (window: FakeWindow) => void;
  createTerrainReportPdfHandler: (
    dependencies: Record<string, unknown>,
  ) => (event: unknown, request: unknown) => Promise<Record<string, unknown>>;
  normalizeSuggestedPdfFilename: (value: unknown) => string;
  registerTerrainReportPdfIpc: (dependencies: Record<string, unknown>) => void;
  reportPdfWindowOptions: () => Record<string, unknown>;
  validateGeneratedPdf: (value: unknown) => Buffer;
  validateTerrainReportHtml: (html: string) => void;
  validateTerrainReportPdfRequest: (value: unknown) => {
    html: string;
    htmlBytes: number;
    suggestedFilename: string;
  };
};

const csp =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'";

function validHtml(body = '<h1>Terrain report</h1>'): string {
  return `<!doctype html><html lang="en" data-land-terrain-report-schema="1"><head><meta http-equiv="Content-Security-Policy" content="${csp}"><style>body { color: #123; }</style></head><body>${body}<img src="data:image/png;base64,AA=="></body></html>`;
}

class FakeWindow {
  static instances: FakeWindow[] = [];
  readonly options: Record<string, unknown>;
  readonly listeners = new Map<string, (...args: unknown[]) => void>();
  readonly permissionCheck = vi.fn();
  readonly permissionRequest = vi.fn();
  readonly onBeforeRequest = vi.fn();
  readonly setWindowOpenHandler = vi.fn();
  readonly loadURL = vi.fn().mockResolvedValue(undefined);
  readonly destroy = vi.fn(() => {
    this.destroyed = true;
  });
  readonly printToPDF = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.7\nbody\n%%EOF'));
  destroyed = false;
  readonly webContents = {
    setWindowOpenHandler: this.setWindowOpenHandler,
    on: (name: string, listener: (...args: unknown[]) => void) =>
      this.listeners.set(name, listener),
    session: {
      setPermissionCheckHandler: this.permissionCheck,
      setPermissionRequestHandler: this.permissionRequest,
      webRequest: { onBeforeRequest: this.onBeforeRequest },
    },
    printToPDF: this.printToPDF,
  };

  constructor(options: Record<string, unknown>) {
    this.options = options;
    FakeWindow.instances.push(this);
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

function dependencies(overrides: Record<string, unknown> = {}) {
  return {
    BrowserWindow: FakeWindow,
    showSaveDialog: vi
      .fn()
      .mockResolvedValue({ canceled: false, filePath: 'C:\\safe\\report.pdf' }),
    writeFile: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('narrow terrain report PDF policy', () => {
  it('accepts only a marked, bounded, self-contained report and normalizes a basename', () => {
    const html = validHtml('<p>A user-entered https://example.test reference is inert text.</p>');
    const request = policy.validateTerrainReportPdfRequest({
      html,
      suggestedFilename: 'project-report',
    });
    expect(request).toEqual({
      html,
      htmlBytes: Buffer.byteLength(html),
      suggestedFilename: 'project-report.pdf',
    });
    expect(Object.isFrozen(request)).toBe(true);
    expect(() =>
      policy.validateTerrainReportPdfRequest({
        html,
        suggestedFilename: 'project-report.pdf',
        destination: 'C:\\unsafe',
      }),
    ).toThrow(/unsupported fields/i);
    expect(() =>
      policy.validateTerrainReportPdfRequest({
        html: 'x'.repeat(policy.MAX_REPORT_HTML_BYTES + 1),
        suggestedFilename: 'large.pdf',
      }),
    ).toThrow(/between 1/i);
  });

  it.each([
    ['missing schema marker', validHtml().replace(' data-land-terrain-report-schema="1"', '')],
    [
      'schema marker outside the root tag',
      validHtml().replace(
        ' data-land-terrain-report-schema="1"',
        '</head><body><p data-land-terrain-report-schema="1">not a root marker</p>',
      ),
    ],
    ['missing CSP', validHtml().replace(/<meta[^>]+>/, '')],
    ['expanded CSP', validHtml().replace(csp, `${csp}; script-src 'unsafe-inline'`)],
    ['script', validHtml('<script>alert(1)</script>')],
    ['event handler', validHtml('<p onclick="alert(1)">x</p>')],
    ['frame', validHtml('<iframe src="data:text/html,x"></iframe>')],
    ['refresh', validHtml('<meta http-equiv="refresh" content="0;url=x">')],
    ['remote image', validHtml('<img src="https://example.test/a.png">')],
    ['navigable href', validHtml('<a href="data:image/png;base64,AA==">x</a>')],
    [
      'stylesheet URL',
      validHtml().replace('body { color: #123; }', 'body { background: url(https://x); }'),
    ],
  ])('rejects hostile %s report HTML', (_name, html) => {
    expect(() => policy.validateTerrainReportHtml(html)).toThrow();
  });

  it('checks actual tag attributes without rejecting inert escaped user text', () => {
    const inertUserText = validHtml(
      '<p>User observation: src=field-camera; href=parcel-record; &lt;img src=x onerror=alert(1)&gt;</p>',
    );
    expect(() => policy.validateTerrainReportHtml(inertUserText)).not.toThrow();
    expect(() =>
      policy.validateTerrainReportHtml(validHtml('<img src=data:image/png;base64,AA==>')),
    ).toThrow(/unquoted resource reference/i);
    expect(() =>
      policy.validateTerrainReportHtml(validHtml('<a href=https://example.test/report>link</a>')),
    ).toThrow(/unquoted resource reference/i);
  });

  it('rejects paths, control characters, reserved names, and non-PDF destinations', () => {
    expect(policy.normalizeSuggestedPdfFilename('field report.PDF')).toBe('field report.PDF');
    for (const value of [
      '../report',
      'folder\\report',
      'NUL.pdf',
      'x\u0000.pdf',
      'trailing. ',
      '',
      '.',
    ]) {
      expect(() => policy.normalizeSuggestedPdfFilename(value)).toThrow();
    }
  });

  it('uses an isolated JavaScript-disabled renderer with no Node, preload, webview, or DevTools', () => {
    const options = policy.reportPdfWindowOptions() as {
      webPreferences: Record<string, unknown>;
    };
    expect(options.show).toBe(false);
    expect(options.webPreferences).toMatchObject({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      javascript: false,
      partition: 'report-pdf',
    });
    expect(options.webPreferences).not.toHaveProperty('preload');
  });

  it('denies navigation, windows, webviews, and report-session permissions', () => {
    const window = new FakeWindow({});
    policy.configureReportPdfWindow(window);
    const openHandler = window.setWindowOpenHandler.mock.calls[0][0] as () => unknown;
    expect(openHandler()).toEqual({ action: 'deny' });
    for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
      const event = { preventDefault: vi.fn() };
      window.listeners.get(name)?.(event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
    }
    const checkHandler = window.permissionCheck.mock.calls[0][0] as () => boolean;
    expect(checkHandler()).toBe(false);
    const requestHandler = window.permissionRequest.mock.calls[0][0] as (
      contents: unknown,
      permission: unknown,
      callback: (allowed: boolean) => void,
    ) => void;
    const callback = vi.fn();
    requestHandler(null, 'geolocation', callback);
    expect(callback).toHaveBeenCalledWith(false);
    expect(window.onBeforeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ urls: expect.arrayContaining(['http://*/*', 'https://*/*']) }),
      expect.any(Function),
    );
    const requestGuard = window.onBeforeRequest.mock.calls[0][1] as (
      details: unknown,
      callback: (result: unknown) => void,
    ) => void;
    const requestCallback = vi.fn();
    requestGuard({ url: 'https://example.test/' }, requestCallback);
    expect(requestCallback).toHaveBeenCalledWith({ cancel: true });
  });

  it('prints, validates, saves through the native choice, and destroys the hidden window', async () => {
    FakeWindow.instances.length = 0;
    const deps = dependencies();
    const handler = policy.createTerrainReportPdfHandler(deps);
    const result = await handler(null, {
      html: validHtml(),
      suggestedFilename: 'project.pdf',
    });
    const window = FakeWindow.instances.at(-1)!;
    expect(result).toEqual({ status: 'saved', bytes: Buffer.byteLength('%PDF-1.7\nbody\n%%EOF') });
    expect(window.loadURL).toHaveBeenCalledWith(expect.stringMatching(/^data:text\/html/));
    expect(window.printToPDF).toHaveBeenCalledWith({
      printBackground: true,
      preferCSSPageSize: true,
      landscape: false,
    });
    expect(deps.showSaveDialog).toHaveBeenCalledWith(
      window,
      expect.objectContaining({ defaultPath: 'project.pdf' }),
    );
    expect(deps.writeFile).toHaveBeenCalledWith('C:\\safe\\report.pdf', expect.any(Buffer));
    expect(window.destroy).toHaveBeenCalledOnce();
  });

  it('does not write after cancellation and destroys on rendering or PDF validation failure', async () => {
    FakeWindow.instances.length = 0;
    const cancelled = dependencies({
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: true }),
    });
    await expect(
      policy.createTerrainReportPdfHandler(cancelled)(null, {
        html: validHtml(),
        suggestedFilename: 'project.pdf',
      }),
    ).resolves.toEqual({ status: 'cancelled' });
    expect(cancelled.writeFile).not.toHaveBeenCalled();
    expect(FakeWindow.instances.at(-1)?.destroy).toHaveBeenCalledOnce();

    const invalid = dependencies();
    const handler = policy.createTerrainReportPdfHandler(invalid);
    const promise = handler(null, { html: validHtml(), suggestedFilename: 'project.pdf' });
    FakeWindow.instances.at(-1)!.printToPDF.mockResolvedValueOnce(Buffer.from('not-a-pdf'));
    await expect(promise).rejects.toThrow(/byte length|signature/i);
    expect(invalid.writeFile).not.toHaveBeenCalled();
    expect(FakeWindow.instances.at(-1)?.destroy).toHaveBeenCalledOnce();
  });

  it('validates PDF framing and registers exactly one named IPC handler', () => {
    expect(policy.validateGeneratedPdf(Buffer.from('%PDF-1.7\n%%EOF'))).toBeInstanceOf(Buffer);
    expect(() => policy.validateGeneratedPdf(Buffer.from('12345678'))).toThrow(/signature/i);
    const ipcMain = { handle: vi.fn() };
    policy.registerTerrainReportPdfIpc({ ...dependencies(), ipcMain });
    expect(ipcMain.handle).toHaveBeenCalledOnce();
    expect(ipcMain.handle).toHaveBeenCalledWith(policy.REPORT_PDF_CHANNEL, expect.any(Function));
  });
});
