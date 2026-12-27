const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
const { writeFile } = require('node:fs/promises');
const path = require('path');
const packageMetadata = require('../package.json');
const { pathToFileURL } = require('url');
const {
  browserWindowPreferences,
  configureSessionSecurity,
  configureWebContentsSecurity,
} = require('./security-policy');
const { registerTerrainReportPdfIpc } = require('./report-export-policy');
const { registerNativeDocumentIpc } = require('./native-document-policy');
const { createWindowsDirectoryDurability } = require('./native-document-store');

let mainWindow = null;
const isDevelopment = process.env.NODE_ENV === 'development';
const developmentUrl = 'http://localhost:3000/';
const productionEntry = path.join(__dirname, '../dist/index.html');
const productionUrl = pathToFileURL(productionEntry).href;
const errorPage = path.join(__dirname, 'error.html');
const errorPageUrl = pathToFileURL(errorPage).href;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 720,
    backgroundColor: '#101820',
    icon: path.join(__dirname, '../build/icons/icon.png'),
    show: false,
    webPreferences: {
      ...browserWindowPreferences({ isDevelopment }),
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  configureWebContentsSecurity(
    mainWindow.webContents,
    { isDevelopment, developmentUrl, productionUrl, errorPageUrl },
    (errorCode, errorDescription) =>
      mainWindow.loadFile(errorPage, {
        query: { code: String(errorCode), description: errorDescription },
      }),
  );

  if (isDevelopment) {
    void mainWindow.loadURL(developmentUrl);
    if (process.env.OPEN_DEVTOOLS === '1') {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    void mainWindow.loadFile(productionEntry);
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    if (process.env.LAND_TERRAIN_PACKAGED_SMOKE === '1') {
      setImmediate(() => mainWindow?.close());
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

registerTerrainReportPdfIpc({
  ipcMain,
  BrowserWindow,
  showSaveDialog: (...args) => dialog.showSaveDialog(...args),
  writeFile,
});

app.whenReady().then(() => {
  configureSessionSecurity(session.defaultSession, { isDevelopment });
  const userDataRoot = app.getPath('userData');
  registerNativeDocumentIpc({
    ipcMain,
    BrowserWindow,
    showOpenDialog: (...args) => dialog.showOpenDialog(...args),
    showSaveDialog: (...args) => dialog.showSaveDialog(...args),
    recoveryRoot: path.join(userDataRoot, 'native-document-recovery'),
    catalogRoot: path.join(userDataRoot, 'native-document-catalog'),
    applicationVersion: packageMetadata.version,
    syncDirectory: createWindowsDirectoryDurability(),
  });
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
