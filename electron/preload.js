const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed preload code cannot import the main-only policy module because that module owns
// filesystem and cryptographic capabilities. Keep this fixed, named channel table data-only.
const DOCUMENT_CHANNELS = Object.freeze({
  bindSession: 'land-terrain:documents:bind-session',
  rotateSession: 'land-terrain:documents:rotate-session',
  endSession: 'land-terrain:documents:end-session',
  bindDocumentIdentity: 'land-terrain:documents:bind-document-identity',
  chooseOpen: 'land-terrain:documents:choose-open',
  openRecent: 'land-terrain:documents:open-recent',
  adoptDocumentCandidate: 'land-terrain:documents:adopt-document-candidate',
  discardDocumentCandidate: 'land-terrain:documents:discard-document-candidate',
  chooseSaveAs: 'land-terrain:documents:choose-save-as',
  chooseAttachment: 'land-terrain:documents:choose-attachment',
  chooseAttachmentExport: 'land-terrain:documents:choose-attachment-export',
  chooseOperationalImport: 'land-terrain:documents:choose-operational-import',
  chooseOperationalExport: 'land-terrain:documents:choose-operational-export',
  beginRead: 'land-terrain:documents:begin-read',
  readChunk: 'land-terrain:documents:read-chunk',
  finishRead: 'land-terrain:documents:finish-read',
  beginWrite: 'land-terrain:documents:begin-write',
  writeChunk: 'land-terrain:documents:write-chunk',
  commitWrite: 'land-terrain:documents:commit-write',
  cancelTransfer: 'land-terrain:documents:cancel-transfer',
  queryBoundDocument: 'land-terrain:documents:query-bound',
  queryRecovery: 'land-terrain:documents:query-recovery',
  queryRecoveryCatalog: 'land-terrain:documents:query-recovery-catalog',
  discardRecovery: 'land-terrain:documents:discard-recovery',
  queryRecentDocuments: 'land-terrain:documents:query-recent',
  updateRecentDocuments: 'land-terrain:documents:update-recent',
});

const REPORT_PDF_CHANNEL = 'land-terrain:save-report-pdf';

const invoke = (channel) => (request) => ipcRenderer.invoke(channel, request);

const documents = Object.freeze({
  bindSession: invoke(DOCUMENT_CHANNELS.bindSession),
  rotateSession: invoke(DOCUMENT_CHANNELS.rotateSession),
  endSession: invoke(DOCUMENT_CHANNELS.endSession),
  bindDocumentIdentity: invoke(DOCUMENT_CHANNELS.bindDocumentIdentity),
  chooseOpen: invoke(DOCUMENT_CHANNELS.chooseOpen),
  openRecent: invoke(DOCUMENT_CHANNELS.openRecent),
  adoptDocumentCandidate: invoke(DOCUMENT_CHANNELS.adoptDocumentCandidate),
  discardDocumentCandidate: invoke(DOCUMENT_CHANNELS.discardDocumentCandidate),
  chooseSaveAs: invoke(DOCUMENT_CHANNELS.chooseSaveAs),
  chooseAttachment: invoke(DOCUMENT_CHANNELS.chooseAttachment),
  chooseAttachmentExport: invoke(DOCUMENT_CHANNELS.chooseAttachmentExport),
  chooseOperationalImport: invoke(DOCUMENT_CHANNELS.chooseOperationalImport),
  chooseOperationalExport: invoke(DOCUMENT_CHANNELS.chooseOperationalExport),
  beginRead: invoke(DOCUMENT_CHANNELS.beginRead),
  readChunk: invoke(DOCUMENT_CHANNELS.readChunk),
  finishRead: invoke(DOCUMENT_CHANNELS.finishRead),
  beginWrite: invoke(DOCUMENT_CHANNELS.beginWrite),
  writeChunk: invoke(DOCUMENT_CHANNELS.writeChunk),
  commitWrite: invoke(DOCUMENT_CHANNELS.commitWrite),
  cancelTransfer: invoke(DOCUMENT_CHANNELS.cancelTransfer),
  queryBoundDocument: invoke(DOCUMENT_CHANNELS.queryBoundDocument),
  queryRecovery: invoke(DOCUMENT_CHANNELS.queryRecovery),
  queryRecoveryCatalog: invoke(DOCUMENT_CHANNELS.queryRecoveryCatalog),
  discardRecovery: invoke(DOCUMENT_CHANNELS.discardRecovery),
  queryRecentDocuments: invoke(DOCUMENT_CHANNELS.queryRecentDocuments),
  updateRecentDocuments: invoke(DOCUMENT_CHANNELS.updateRecentDocuments),
});

contextBridge.exposeInMainWorld(
  'landTerrain',
  Object.freeze({
    documents,
    reports: Object.freeze({
      savePdf(request) {
        return ipcRenderer.invoke(REPORT_PDF_CHANNEL, request);
      },
    }),
  }),
);
