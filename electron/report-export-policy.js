const REPORT_PDF_CHANNEL = 'land-terrain:save-report-pdf';
const REPORT_HTML_SCHEMA = 1;
const MAX_REPORT_HTML_BYTES = 8 * 1024 * 1024;
const MAX_REPORT_PDF_BYTES = 64 * 1024 * 1024;

const REPORT_CSP_DIRECTIVES = Object.freeze([
  "default-src 'none'",
  'img-src data:',
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-src 'none'",
]);

const REPORT_WINDOW_OPTIONS = Object.freeze({
  show: false,
  width: 1120,
  height: 900,
  backgroundColor: '#ffffff',
  webPreferences: Object.freeze({
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    devTools: false,
    javascript: false,
    spellcheck: false,
    partition: 'report-pdf',
  }),
});

function validateTerrainReportPdfRequest(value) {
  if (!isPlainRecord(value)) throw new Error('Report PDF request must be a plain object.');
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'html,suggestedFilename') {
    throw new Error('Report PDF request contains unsupported fields.');
  }
  if (typeof value.html !== 'string') throw new Error('Report HTML must be a string.');
  const htmlBytes = Buffer.byteLength(value.html, 'utf8');
  if (htmlBytes === 0 || htmlBytes > MAX_REPORT_HTML_BYTES) {
    throw new Error(
      `Report HTML must be between 1 and ${MAX_REPORT_HTML_BYTES.toLocaleString()} UTF-8 bytes.`,
    );
  }
  validateTerrainReportHtml(value.html);
  return Object.freeze({
    html: value.html,
    htmlBytes,
    suggestedFilename: normalizeSuggestedPdfFilename(value.suggestedFilename),
  });
}

function validateTerrainReportHtml(html) {
  const rootTag = html.match(/^<!doctype html>\s*(<html\b[^>]*>)/i)?.[1];
  if (!rootTag) {
    throw new Error('Report HTML must be a complete HTML document.');
  }
  const marker = new RegExp(
    `\\bdata-land-terrain-report-schema=["']${REPORT_HTML_SCHEMA}["']`,
    'i',
  );
  if (!marker.test(rootTag)) {
    throw new Error(`Report HTML is missing schema marker ${REPORT_HTML_SCHEMA}.`);
  }
  const cspMeta = [...html.matchAll(/<meta\b[^>]*>/gi)].find((match) =>
    /\bhttp-equiv\s*=\s*["']Content-Security-Policy["']/i.test(match[0]),
  )?.[0];
  const cspMatch = cspMeta?.match(/\bcontent\s*=\s*(["'])(.*?)\1/i);
  if (!cspMatch) throw new Error('Report HTML is missing its restrictive Content Security Policy.');
  for (const directive of REPORT_CSP_DIRECTIVES) {
    if (!cspMatch[2].includes(directive)) {
      throw new Error(`Report HTML CSP is missing ${directive}.`);
    }
  }
  const normalizedCsp = cspMatch[2]
    .split(';')
    .map((directive) => directive.trim())
    .filter(Boolean);
  if (
    normalizedCsp.length !== REPORT_CSP_DIRECTIVES.length ||
    normalizedCsp.some((directive) => !REPORT_CSP_DIRECTIVES.includes(directive))
  ) {
    throw new Error('Report HTML CSP contains an unsupported directive.');
  }
  validateReportTagAttributes(html);
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    if (/@import\b|url\s*\(/i.test(match[1])) {
      throw new Error('Report HTML styles contain an external resource reference.');
    }
  }
}

const FORBIDDEN_REPORT_ELEMENTS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'base',
  'link',
  'svg',
  'math',
  'video',
  'audio',
  'source',
]);

function validateReportTagAttributes(html) {
  visitHtmlStartTags(html, (tagName, attributes) => {
    if (FORBIDDEN_REPORT_ELEMENTS.has(tagName)) {
      throw new Error(
        'Report HTML contains an executable, navigable, or external-resource element.',
      );
    }

    for (const attribute of attributes) {
      if (
        /^on[a-z]+$/i.test(attribute.name) ||
        ['srcdoc', 'srcset', 'style'].includes(attribute.name)
      ) {
        throw new Error('Report HTML contains an executable event or embedded-document attribute.');
      }
      if (
        tagName === 'meta' &&
        attribute.name === 'http-equiv' &&
        attribute.value.toLowerCase() === 'refresh'
      ) {
        throw new Error('Report HTML contains a refresh navigation.');
      }
      if (attribute.name !== 'src' && attribute.name !== 'href') continue;
      if (!attribute.hasValue || !attribute.quoted) {
        throw new Error('Report HTML contains an unquoted resource reference.');
      }
      if (
        attribute.name !== 'src' ||
        !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(attribute.value)
      ) {
        throw new Error('Report HTML contains a non-embedded resource reference.');
      }
    }
  });
}

function visitHtmlStartTags(html, visitor) {
  let cursor = 0;
  while (cursor < html.length) {
    const opening = html.indexOf('<', cursor);
    if (opening === -1) return;
    if (html.startsWith('<!--', opening)) {
      const commentEnd = html.indexOf('-->', opening + 4);
      if (commentEnd === -1) throw new Error('Report HTML contains an incomplete comment.');
      cursor = commentEnd + 3;
      continue;
    }

    const marker = html[opening + 1];
    if (marker === '/' || marker === '!' || marker === '?') {
      cursor = findHtmlTagEnd(html, opening + 2) + 1;
      continue;
    }
    if (!marker || !/[A-Za-z]/.test(marker)) {
      cursor = opening + 1;
      continue;
    }

    let nameEnd = opening + 2;
    while (nameEnd < html.length && /[A-Za-z0-9:-]/.test(html[nameEnd])) nameEnd += 1;
    const tagName = html.slice(opening + 1, nameEnd).toLowerCase();
    const tagEnd = findHtmlTagEnd(html, nameEnd);
    visitor(tagName, parseHtmlAttributes(html.slice(nameEnd, tagEnd)));
    cursor = tagEnd + 1;

    if (tagName === 'style') {
      const closing = html.toLowerCase().indexOf('</style', cursor);
      if (closing === -1) throw new Error('Report HTML contains an incomplete style element.');
      cursor = findHtmlTagEnd(html, closing + 7) + 1;
    }
  }
}

function findHtmlTagEnd(html, start) {
  let quote = null;
  for (let cursor = start; cursor < html.length; cursor += 1) {
    const character = html[cursor];
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '>') return cursor;
  }
  throw new Error('Report HTML contains an incomplete tag.');
}

function parseHtmlAttributes(source) {
  const attributes = [];
  let cursor = 0;
  while (cursor < source.length) {
    while (/\s/.test(source[cursor] ?? '')) cursor += 1;
    if (cursor >= source.length) break;
    if (source[cursor] === '/') {
      cursor += 1;
      while (/\s/.test(source[cursor] ?? '')) cursor += 1;
      if (cursor !== source.length) throw new Error('Report HTML contains a malformed tag.');
      break;
    }

    const nameStart = cursor;
    while (cursor < source.length && !/[\s=/>'"<]/.test(source[cursor])) cursor += 1;
    if (cursor === nameStart) throw new Error('Report HTML contains a malformed attribute.');
    const name = source.slice(nameStart, cursor).toLowerCase();
    while (/\s/.test(source[cursor] ?? '')) cursor += 1;

    let hasValue = false;
    let quoted = false;
    let value = '';
    if (source[cursor] === '=') {
      hasValue = true;
      cursor += 1;
      while (/\s/.test(source[cursor] ?? '')) cursor += 1;
      const quote = source[cursor];
      if (quote === '"' || quote === "'") {
        quoted = true;
        cursor += 1;
        const valueStart = cursor;
        while (cursor < source.length && source[cursor] !== quote) cursor += 1;
        if (cursor >= source.length)
          throw new Error('Report HTML contains an incomplete attribute.');
        value = source.slice(valueStart, cursor);
        cursor += 1;
      } else {
        const valueStart = cursor;
        while (cursor < source.length && !/\s/.test(source[cursor])) cursor += 1;
        if (cursor === valueStart)
          throw new Error('Report HTML contains an empty attribute value.');
        value = source.slice(valueStart, cursor);
      }
    }
    attributes.push({ name, hasValue, quoted, value });
  }
  return attributes;
}

function normalizeSuggestedPdfFilename(value) {
  if (typeof value !== 'string') throw new Error('Suggested report filename must be a string.');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 180 || containsControlCharacter(trimmed)) {
    throw new Error(
      'Suggested report filename is empty, too long, or contains control characters.',
    );
  }
  if (/[\\/:*?"<>|]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new Error('Suggested report filename must not contain a path or reserved characters.');
  }
  if (/[. ]$/.test(trimmed)) {
    throw new Error('Suggested report filename must not end with a dot or space.');
  }
  const filename = trimmed.toLowerCase().endsWith('.pdf') ? trimmed : `${trimmed}.pdf`;
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)) {
    throw new Error('Suggested report filename is reserved by Windows.');
  }
  return filename;
}

function reportPdfWindowOptions() {
  return {
    ...REPORT_WINDOW_OPTIONS,
    webPreferences: { ...REPORT_WINDOW_OPTIONS.webPreferences },
  };
}

function configureReportPdfWindow(window) {
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const prevent = (event) => event.preventDefault();
  contents.on('will-navigate', prevent);
  contents.on('will-redirect', prevent);
  contents.on('will-attach-webview', prevent);
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false),
  );
  contents.session.webRequest.onBeforeRequest(
    {
      urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*', 'file://*/*'],
    },
    (_details, callback) => callback({ cancel: true }),
  );
}

function reportPdfSaveDialogOptions(suggestedFilename) {
  return Object.freeze({
    title: 'Save terrain report PDF',
    defaultPath: normalizeSuggestedPdfFilename(suggestedFilename),
    buttonLabel: 'Save report',
    filters: Object.freeze([{ name: 'PDF document', extensions: Object.freeze(['pdf']) }]),
    properties: Object.freeze(['createDirectory', 'showOverwriteConfirmation']),
  });
}

function validateGeneratedPdf(value) {
  if (!(Buffer.isBuffer(value) || value instanceof Uint8Array)) {
    throw new Error('Generated report PDF must be binary data.');
  }
  const pdf = Buffer.from(value);
  if (pdf.byteLength < 8 || pdf.byteLength > MAX_REPORT_PDF_BYTES) {
    throw new Error('Generated report PDF has an unsupported byte length.');
  }
  if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('Generated report output does not have a PDF signature.');
  }
  if (!pdf.subarray(Math.max(0, pdf.byteLength - 1_024)).includes(Buffer.from('%%EOF'))) {
    throw new Error('Generated report output does not have a PDF terminator.');
  }
  return pdf;
}

function createTerrainReportPdfHandler(dependencies) {
  assertHandlerDependencies(dependencies);
  return async (_event, unsafeRequest) => {
    const request = validateTerrainReportPdfRequest(unsafeRequest);
    const window = new dependencies.BrowserWindow(reportPdfWindowOptions());
    configureReportPdfWindow(window);
    try {
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(request.html)}`);
      const pdf = validateGeneratedPdf(
        await window.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true,
          landscape: false,
        }),
      );
      const selection = await dependencies.showSaveDialog(
        window,
        reportPdfSaveDialogOptions(request.suggestedFilename),
      );
      if (selection.canceled || !selection.filePath) return Object.freeze({ status: 'cancelled' });
      if (!selection.filePath.toLowerCase().endsWith('.pdf')) {
        throw new Error('Report PDF destination must use the .pdf extension.');
      }
      await dependencies.writeFile(selection.filePath, pdf);
      return Object.freeze({ status: 'saved', bytes: pdf.byteLength });
    } finally {
      if (!window.isDestroyed()) window.destroy();
    }
  };
}

function registerTerrainReportPdfIpc(dependencies) {
  if (!dependencies?.ipcMain || typeof dependencies.ipcMain.handle !== 'function') {
    throw new Error('Terrain report PDF IPC registration requires ipcMain.handle.');
  }
  dependencies.ipcMain.handle(REPORT_PDF_CHANNEL, createTerrainReportPdfHandler(dependencies));
}

function assertHandlerDependencies(value) {
  if (
    !value ||
    typeof value.BrowserWindow !== 'function' ||
    typeof value.showSaveDialog !== 'function' ||
    typeof value.writeFile !== 'function'
  ) {
    throw new Error('Terrain report PDF handler dependencies are incomplete.');
  }
}

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function containsControlCharacter(value) {
  return [...value].some((character) => {
    const code = character.codePointAt(0);
    return code !== undefined && (code < 32 || code === 127);
  });
}

module.exports = {
  MAX_REPORT_HTML_BYTES,
  MAX_REPORT_PDF_BYTES,
  REPORT_CSP_DIRECTIVES,
  REPORT_HTML_SCHEMA,
  REPORT_PDF_CHANNEL,
  REPORT_WINDOW_OPTIONS,
  configureReportPdfWindow,
  createTerrainReportPdfHandler,
  normalizeSuggestedPdfFilename,
  registerTerrainReportPdfIpc,
  reportPdfSaveDialogOptions,
  reportPdfWindowOptions,
  validateGeneratedPdf,
  validateTerrainReportHtml,
  validateTerrainReportPdfRequest,
};
