import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProjectWorkspaceBar from '../../src/components/ProjectWorkspaceBar';
import { createProjectDocument } from '../../src/domain/projectDocument';
import { sha256Bytes } from '../../src/domain/sha256';
import type { NativeDocumentBridge } from '../../src/native/nativeDocumentBridge';
import { exportProjectDocumentBundle } from '../../src/persistence/projectBundle';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { ProjectProvider, useProjectState } from '../../src/state/ProjectContext';
import { createProjectFixture } from '../helpers/projectFixture';

afterEach(() => {
  delete window.landTerrain;
});

describe('native ProjectContext review corrections', () => {
  it('keeps conflict Save As available while canonical Save is blocked', async () => {
    const bundle = fixtureBundle();
    const writes: Array<Record<string, unknown>> = [];
    const bridge = fakeBridge(bundle, {
      queryBoundDocument: vi.fn().mockResolvedValue({ status: 'changed' }),
      beginWrite: vi.fn(async (request: Record<string, unknown>) => {
        writes.push(request);
        return { transferId: 'write-transfer', maximumChunkBytes: 1024 * 1024 };
      }),
      commitWrite: vi.fn(async () => ({
        status: 'saved',
        sha256: writes[0].sha256,
        recoveryDiscarded: true,
        recentCatalogUpdated: true,
      })),
    });
    installBridge(bridge);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <ProjectWorkspaceBar />
        <StateProbe />
      </ProjectProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Open Document' }));
    await screen.findByText('Opened native document fixture.ltwproj.');
    await screen.findByText(/External document conflict: changed/u);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Local Copy' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save As Document' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Save As Document' }));
    await screen.findByText('Native document saved.');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ purpose: 'document-save-as', destinationId: 'save-as-id' });
    expect(screen.getByTestId('external-change')).toHaveTextContent('none');
  });

  it('discovers recovery before a session, rotates a fresh session, and restores dirty content', async () => {
    const bundle = fixtureBundle();
    const recoveryId = 'a'.repeat(64);
    const bridge = fakeBridge(bundle, {
      queryRecoveryCatalog: vi.fn().mockResolvedValue([
        {
          status: 'available',
          recoveryId,
          documentId: 'document-fixture',
          projectId: 'project-fixture',
          documentRevision: 3,
          createdAt: '2026-08-26T12:00:00.000Z',
        },
      ]),
      queryRecovery: vi.fn().mockResolvedValue({
        status: 'available',
        sourceId: 'recovery-source',
        sha256: sha256Bytes(bundle),
        byteLength: bundle.byteLength,
        createdAt: '2026-08-26T12:00:00.000Z',
        documentId: 'document-fixture',
        projectId: 'project-fixture',
        canonicalBound: true,
        displayFilename: 'fixture.ltwproj',
        openedContentFingerprint: sha256Bytes(bundle),
      }),
      commitWrite: vi.fn(async (request) => ({
        status: 'saved',
        sha256: request.sha256,
        recoveryDiscarded: false,
        recentCatalogUpdated: true,
      })),
    });
    installBridge(bridge);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <ProjectWorkspaceBar />
        <StateProbe />
      </ProjectProvider>,
    );

    await screen.findByText('Recovery snapshot available');
    expect(bridge.queryRecoveryCatalog).toHaveBeenCalledWith({});
    await user.click(screen.getByRole('button', { name: 'Restore Recovery' }));
    await screen.findByText('Recovery restored as unsaved workspace content.');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(screen.getByTestId('storage-mode')).toHaveTextContent('native-document');
    expect(bridge.bindSession).toHaveBeenCalledOnce();
    expect(bridge.rotateSession).toHaveBeenCalledOnce();
    expect(bridge.queryRecovery).toHaveBeenCalledWith(expect.objectContaining({ recoveryId }));

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/recovery snapshot could not be removed/u);
    expect(screen.getByText('Recovery snapshot available')).toBeInTheDocument();
  });

  it('rechecks startup catalogs after a transient empty native-host response', async () => {
    const recoveryId = 'b'.repeat(64);
    const queryRecoveryCatalog = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        {
          status: 'available',
          recoveryId,
          documentId: 'document-fixture',
          projectId: 'project-fixture',
          documentRevision: 3,
          createdAt: '2026-08-26T12:00:00.000Z',
        },
      ]);
    installBridge(fakeBridge(fixtureBundle(), { queryRecoveryCatalog }));

    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <ProjectWorkspaceBar />
      </ProjectProvider>,
    );

    await screen.findByText('Recovery snapshot available');
    expect(queryRecoveryCatalog).toHaveBeenCalledTimes(2);
  });

  it('keeps the active native project usable after corrupt and future candidates fail validation', async () => {
    const valid = fixtureBundle();
    const corrupt = new Uint8Array([1, 2, 3, 4]);
    const future = new Uint8Array(valid);
    new DataView(future.buffer, future.byteOffset, future.byteLength).setUint16(8, 3, true);
    const payloads = new Map([
      ['candidate-valid', valid],
      ['candidate-checksum', valid],
      ['candidate-corrupt', corrupt],
      ['candidate-future', future],
    ]);
    let current = valid;
    let currentSource = 'candidate-valid';
    let readOffset = 0;
    const bridge = fakeBridge(valid, {
      chooseOpen: vi
        .fn()
        .mockResolvedValueOnce(candidateSelection('candidate-valid', valid))
        .mockResolvedValueOnce(candidateSelection('candidate-checksum', valid))
        .mockResolvedValueOnce(candidateSelection('candidate-corrupt', corrupt))
        .mockResolvedValueOnce(candidateSelection('candidate-future', future)),
      beginRead: vi.fn(async (request) => {
        currentSource = request.sourceId;
        current = payloads.get(request.sourceId) ?? corrupt;
        readOffset = 0;
        return {
          transferId: `read-${request.sourceId}`,
          totalBytes: current.byteLength,
          maximumChunkBytes: Math.max(1, current.byteLength),
        };
      }),
      readChunk: vi.fn(async (request) => {
        const bytes = current.slice(readOffset);
        const response = { offset: request.offset, bytes, done: true };
        readOffset += bytes.byteLength;
        return response;
      }),
      finishRead: vi.fn(async () => ({
        totalBytes: current.byteLength,
        sha256: currentSource === 'candidate-checksum' ? '0'.repeat(64) : sha256Bytes(current),
      })),
    });
    installBridge(bridge);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <ProjectWorkspaceBar />
        <StateProbe />
      </ProjectProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Open Document' }));
    await screen.findByText('Opened native document fixture.ltwproj.');
    for (const expectedError of [
      /did not match its transferred bytes/u,
      /truncated before its fixed header/u,
      /format version 3 is unsupported/u,
    ]) {
      await user.click(screen.getByRole('button', { name: 'Open Document' }));
      await screen.findByText(expectedError);
      expect(screen.getByTestId('storage-mode')).toHaveTextContent('native-document');
      expect(screen.getByText('North property')).toBeInTheDocument();
    }
    expect(bridge.adoptDocumentCandidate).toHaveBeenCalledTimes(1);
    expect(bridge.discardDocumentCandidate).toHaveBeenCalledTimes(3);
    expect(bridge.endSession).not.toHaveBeenCalled();
  });

  it('keeps the prior session and conflict state when external reload parsing fails', async () => {
    const valid = fixtureBundle();
    const corrupt = new Uint8Array([1, 2, 3, 4]);
    let current = valid;
    let readOffset = 0;
    const queryBoundDocument = vi.fn(async (request: Record<string, unknown>) =>
      request.prepareCandidate === true
        ? {
            status: 'changed',
            sourceId: 'reload-corrupt',
            candidateToken: 'reload-corrupt',
            displayFilename: 'fixture.ltwproj',
          }
        : { status: 'changed' },
    );
    const bridge = fakeBridge(valid, {
      queryBoundDocument,
      beginRead: vi.fn(async (request) => {
        current = request.sourceId === 'reload-corrupt' ? corrupt : valid;
        readOffset = 0;
        return {
          transferId: `read-${String(request.sourceId)}`,
          totalBytes: current.byteLength,
          maximumChunkBytes: Math.max(1, current.byteLength),
        };
      }),
      readChunk: vi.fn(async (request) => {
        const bytes = current.slice(readOffset);
        const response = { offset: request.offset, bytes, done: true };
        readOffset += bytes.byteLength;
        return response;
      }),
      finishRead: vi.fn(async () => ({
        totalBytes: current.byteLength,
        sha256: sha256Bytes(current),
      })),
    });
    installBridge(bridge);
    const user = userEvent.setup();
    render(
      <ProjectProvider repository={new MemoryProjectRepository()}>
        <ProjectWorkspaceBar />
        <StateProbe />
      </ProjectProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Open Document' }));
    await screen.findByText('Opened native document fixture.ltwproj.');
    await screen.findByText(/External document conflict: changed/u);
    const adoptedBeforeReload = vi.mocked(bridge.adoptDocumentCandidate).mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'Reload External' }));
    await screen.findByText(/truncated before its fixed header/u);
    expect(screen.getByText('North property')).toBeInTheDocument();
    expect(screen.getByTestId('external-change')).toHaveTextContent('changed');
    expect(bridge.rotateSession).not.toHaveBeenCalled();
    expect(bridge.adoptDocumentCandidate).toHaveBeenCalledTimes(adoptedBeforeReload);
    expect(bridge.discardDocumentCandidate).toHaveBeenCalledWith(
      expect.objectContaining({ candidateToken: 'reload-corrupt' }),
    );
    expect(queryBoundDocument).toHaveBeenCalledWith(
      expect.objectContaining({ prepareCandidate: true }),
    );
  });
});

function StateProbe() {
  const state = useProjectState();
  return (
    <>
      <output data-testid="dirty">{String(state.dirty)}</output>
      <output data-testid="storage-mode">{state.storageMode}</output>
      <output data-testid="external-change">{state.externalChange}</output>
    </>
  );
}

function fixtureBundle() {
  const project = createProjectFixture();
  return exportProjectDocumentBundle(
    createProjectDocument({ documentId: 'document-fixture', project }),
    '2026-08-26T12:00:00.000Z',
  );
}

function candidateSelection(candidateToken: string, bytes: Uint8Array) {
  return {
    status: 'selected',
    sourceId: candidateToken,
    candidateToken,
    displayFilename: 'fixture.ltwproj',
    sha256: sha256Bytes(bytes),
  };
}

function installBridge(bridge: NativeDocumentBridge) {
  Object.defineProperty(window, 'landTerrain', {
    configurable: true,
    value: { documents: bridge },
  });
}

function fakeBridge(
  bundle: Uint8Array,
  overrides: Partial<NativeDocumentBridge> = {},
): NativeDocumentBridge {
  let readOffset = 0;
  let writeOffset = 0;
  let writeSha = '';
  return {
    bindSession: vi.fn().mockResolvedValue({ status: 'bound' }),
    rotateSession: vi.fn().mockImplementation(async (request) => ({
      status: 'rotated',
      sessionId: request.nextSessionId,
      generation: request.nextGeneration,
    })),
    endSession: vi.fn().mockResolvedValue({ status: 'ended' }),
    bindDocumentIdentity: vi.fn().mockResolvedValue({ status: 'bound' }),
    chooseOpen: vi.fn().mockResolvedValue({
      status: 'selected',
      sourceId: 'open-source',
      candidateToken: 'open-source',
      displayFilename: 'fixture.ltwproj',
      sha256: sha256Bytes(bundle),
    }),
    openRecent: vi.fn(),
    adoptDocumentCandidate: vi.fn().mockImplementation(async (request) => ({
      status: 'adopted',
      sessionId: request.nextSessionId,
      generation: request.nextGeneration,
      recentCatalogUpdated: true,
      recentCatalogIdentityMatched: true,
    })),
    discardDocumentCandidate: vi.fn().mockResolvedValue({ status: 'discarded' }),
    chooseSaveAs: vi.fn().mockResolvedValue({
      status: 'selected',
      destinationId: 'save-as-id',
      displayFilename: 'preserved.ltwproj',
    }),
    chooseAttachment: vi.fn(),
    chooseAttachmentExport: vi.fn(),
    beginRead: vi.fn().mockImplementation(async () => {
      readOffset = 0;
      return {
        transferId: 'read-transfer',
        totalBytes: bundle.byteLength,
        maximumChunkBytes: bundle.byteLength,
      };
    }),
    readChunk: vi.fn().mockImplementation(async (request) => {
      const bytes = bundle.slice(readOffset);
      const response = { offset: request.offset, bytes, done: true };
      readOffset += bytes.byteLength;
      return response;
    }),
    finishRead: vi.fn().mockResolvedValue({
      totalBytes: bundle.byteLength,
      sha256: sha256Bytes(bundle),
    }),
    beginWrite: vi.fn().mockImplementation(async (request) => {
      writeOffset = 0;
      writeSha = request.sha256;
      return { transferId: 'write-transfer', maximumChunkBytes: 1024 * 1024 };
    }),
    writeChunk: vi.fn().mockImplementation(async (request) => {
      writeOffset += request.bytes.byteLength;
      return { nextOffset: writeOffset };
    }),
    commitWrite: vi.fn().mockImplementation(async () => ({
      status: 'saved',
      sha256: writeSha,
      recoveryDiscarded: true,
      recentCatalogUpdated: true,
    })),
    cancelTransfer: vi.fn().mockResolvedValue({ status: 'cancelled' }),
    queryBoundDocument: vi.fn().mockResolvedValue({ status: 'unchanged' }),
    queryRecoveryCatalog: vi.fn().mockResolvedValue([]),
    queryRecovery: vi.fn(),
    discardRecovery: vi.fn(),
    queryRecentDocuments: vi.fn().mockResolvedValue([]),
    updateRecentDocuments: vi.fn(),
    ...overrides,
  };
}
