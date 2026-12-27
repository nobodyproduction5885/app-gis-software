const PRODUCTION_WEB_PREFERENCES = Object.freeze({
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  devTools: false,
});

const CSP_DIRECTIVES = Object.freeze({
  defaultSrc: "default-src 'self'",
  scriptSrc: "script-src 'self'",
  styleSrc: "style-src 'self' 'unsafe-inline'",
  imageSrc: "img-src 'self' data:",
  fontSrc: "font-src 'self'",
  workerSrc: "worker-src 'self'",
  objectSrc: "object-src 'none'",
  baseUri: "base-uri 'none'",
  formAction: "form-action 'none'",
  frameSrc: "frame-src 'none'",
  childSrc: "child-src 'none'",
  frameAncestors: "frame-ancestors 'none'",
});

const USGS_CONNECT_ORIGINS = Object.freeze([
  'https://tnmaccess.nationalmap.gov',
  'https://elevation.nationalmap.gov',
  'https://epqs.nationalmap.gov',
  'https://prd-tnm.s3.amazonaws.com',
]);

function contentSecurityPolicy({ isDevelopment }) {
  return [
    CSP_DIRECTIVES.defaultSrc,
    CSP_DIRECTIVES.scriptSrc,
    CSP_DIRECTIVES.styleSrc,
    CSP_DIRECTIVES.imageSrc,
    CSP_DIRECTIVES.fontSrc,
    CSP_DIRECTIVES.workerSrc,
    isDevelopment
      ? `connect-src 'self' http://localhost:3000 ws://localhost:3000 ${USGS_CONNECT_ORIGINS.join(' ')}`
      : `connect-src 'self' ${USGS_CONNECT_ORIGINS.join(' ')}`,
    CSP_DIRECTIVES.objectSrc,
    CSP_DIRECTIVES.baseUri,
    CSP_DIRECTIVES.formAction,
    CSP_DIRECTIVES.frameSrc,
    CSP_DIRECTIVES.childSrc,
    CSP_DIRECTIVES.frameAncestors,
  ].join('; ');
}

function browserWindowPreferences({ isDevelopment }) {
  return Object.freeze({
    ...PRODUCTION_WEB_PREFERENCES,
    devTools: Boolean(isDevelopment),
  });
}

function isAllowedTopLevelUrl(targetUrl, { isDevelopment, developmentUrl, productionUrl }) {
  if (!isDevelopment) return targetUrl === productionUrl;
  try {
    return new URL(targetUrl).origin === new URL(developmentUrl).origin;
  } catch {
    return false;
  }
}

function configureSessionSecurity(activeSession, { isDevelopment }) {
  activeSession.setPermissionCheckHandler(() => false);
  activeSession.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false),
  );
  activeSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [contentSecurityPolicy({ isDevelopment })],
      },
    });
  });
}

function configureWebContentsSecurity(webContents, policy, loadErrorPage) {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const preventUnexpectedNavigation = (event, targetUrl) => {
    if (!isAllowedTopLevelUrl(targetUrl, policy)) event.preventDefault();
  };
  webContents.on('will-navigate', preventUnexpectedNavigation);
  webContents.on('will-redirect', preventUnexpectedNavigation);
  webContents.on('will-attach-webview', (event) => event.preventDefault());
  webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      // Chromium reports ERR_ABORTED (-3) for an intentional reload or a
      // superseded navigation. It is not a failed application entry load and
      // must not race the replacement document into the restricted error page.
      if (errorCode === -3 || !isMainFrame || validatedUrl === policy.errorPageUrl) return;
      void loadErrorPage(errorCode, errorDescription);
    },
  );
}

module.exports = {
  CSP_DIRECTIVES,
  PRODUCTION_WEB_PREFERENCES,
  USGS_CONNECT_ORIGINS,
  browserWindowPreferences,
  configureSessionSecurity,
  configureWebContentsSecurity,
  contentSecurityPolicy,
  isAllowedTopLevelUrl,
};
