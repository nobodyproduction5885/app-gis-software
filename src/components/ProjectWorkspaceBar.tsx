import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import styled from 'styled-components';
import { MAX_PROJECT_BUNDLE_BYTES, PROJECT_BUNDLE_EXTENSION } from '../persistence/projectBundle';
import { useProjectActions, useProjectState } from '../state/ProjectContext';

const Bar = styled.section`
  min-height: 76px;
  background: #121518;
  border-bottom: 1px solid #3f474e;
  color: #fff;
  display: flex;
  align-items: center;
  align-content: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 14px;
`;

const Identity = styled.div`
  min-width: 210px;
  flex: 1 1 210px;
  margin-right: auto;

  strong,
  span {
    display: block;
  }

  span {
    margin-top: 3px;
    color: #aebbc5;
    font-size: 12px;
  }
`;

const Button = styled.button`
  min-height: 40px;
  min-width: auto;
  padding: 0 11px;
  border: 1px solid #626d76;
  border-radius: 6px;
  color: #fff;
  background: #343a40;
  white-space: nowrap;

  &:hover:not(:disabled) {
    background: #47515a;
  }

  &:disabled {
    color: #818991;
    background: #282d31;
    cursor: not-allowed;
  }
`;

const PrimaryButton = styled(Button)`
  background: #2779bd;
  border-color: #4a9eff;
`;

const DownloadLink = styled.a`
  color: #9bd1ff;
  font-size: 12px;
  white-space: nowrap;
`;

const Select = styled.select`
  min-height: 40px;
  flex: 1 1 180px;
  max-width: 210px;
  border: 1px solid #626d76;
  border-radius: 6px;
  color: #fff;
  background: #171a1d;
  padding: 0 8px;
`;

const Status = styled.div<{ $tone: 'success' | 'error' | 'working' }>`
  max-width: 230px;
  color: ${({ $tone }) =>
    $tone === 'error' ? '#ffb3a7' : $tone === 'working' ? '#ffe49a' : '#9be38f'};
  font-size: 12px;
  line-height: 1.35;
`;

const EntryNotice = styled.div`
  max-width: 250px;
  color: #ffe49a;
  font-size: 12px;
  line-height: 1.35;

  strong {
    display: block;
  }
`;

const HiddenInput = styled.input`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
`;

const InlineDialog = styled.form`
  position: absolute;
  top: 84px;
  left: 100px;
  z-index: 500;
  width: min(430px, calc(100vw - 130px));
  padding: 18px;
  border: 1px solid #65727c;
  border-radius: 8px;
  background: #24282c;
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.55);

  h2 {
    margin-bottom: 12px;
    font-size: 18px;
  }

  label {
    display: block;
    margin: 9px 0 4px;
    color: #d7e2e7;
    font-size: 13px;
  }

  input,
  textarea {
    width: 100%;
    min-height: 40px;
    padding: 8px;
    border: 1px solid #626d76;
    border-radius: 5px;
    background: #171a1d;
    color: #fff;
  }
`;

const DialogActions = styled.div`
  display: flex;
  gap: 8px;
  margin-top: 14px;
`;

const CollisionDialog = styled(InlineDialog)`
  p {
    color: #d7e2e7;
    line-height: 1.5;
  }
`;

type DialogMode = 'new' | 'save-as' | null;

const ProjectWorkspaceBar = () => {
  const state = useProjectState();
  const actions = useProjectActions();
  const importRef = useRef<HTMLInputElement>(null);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [selectedRecentId, setSelectedRecentId] = useState('');
  const [dialogMode, setDialogMode] = useState<DialogMode>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [pendingImport, setPendingImport] = useState<{
    readonly bytes: Uint8Array;
    readonly name: string;
  } | null>(null);
  const [preparedDownload, setPreparedDownload] = useState<{
    readonly url: string;
    readonly filename: string;
  } | null>(null);
  const [importValidationError, setImportValidationError] = useState<string | null>(null);
  const importWorking = state.busy && state.operationType === 'import';
  const deleteWorking = state.busy && state.operationType === 'delete';

  useEffect(() => {
    if (!preparedDownload) return;
    const timeout = window.setTimeout(() => setPreparedDownload(null), 60_000);
    return () => {
      window.clearTimeout(timeout);
      URL.revokeObjectURL(preparedDownload.url);
    };
  }, [preparedDownload]);

  const currentSummary = useMemo(
    () => state.summaries.find((summary) => summary.id === state.project?.id),
    [state.project?.id, state.summaries],
  );
  const selectedSummary = useMemo(
    () => state.summaries.find((summary) => summary.id === selectedProjectId),
    [selectedProjectId, state.summaries],
  );

  const openDialog = (mode: Exclude<DialogMode, null>) => {
    setDialogMode(mode);
    setName(mode === 'save-as' && state.project ? `${state.project.name} copy` : '');
    setDescription(mode === 'new' ? '' : (state.project?.description ?? ''));
  };

  const submitDialog = async (event: FormEvent) => {
    event.preventDefault();
    const success =
      dialogMode === 'new'
        ? await actions.newProject(name, description)
        : await actions.saveProjectAs(name);
    if (success) setDialogMode(null);
  };

  const exportProject = () => {
    const bytes = actions.exportCurrentProject();
    if (!bytes || !state.project) return;
    const binary = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(binary).set(bytes);
    const blob = new Blob([binary], {
      type: 'application/vnd.land-terrain-workspace.project',
    });
    const url = URL.createObjectURL(blob);
    const filename = `${safeFilename(state.project.name)}${PROJECT_BUNDLE_EXTENSION}`;
    setPreparedDownload({ url, filename });
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  };

  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImportValidationError(null);
    if (file.size > MAX_PROJECT_BUNDLE_BYTES) {
      setImportValidationError('Project bundle exceeds the supported 512 MiB import limit.');
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await actions.importProject(bytes, 'reject');
      if (result.status === 'duplicate') {
        setPendingImport({ bytes, name: result.project.projectName });
      }
    } catch (error) {
      actions.reportError(error, 'Could not read the selected project bundle.');
    }
  };

  const resolveCollision = async (strategy: 'replace' | 'copy') => {
    if (!pendingImport) return;
    const result = await actions.importProject(pendingImport.bytes, strategy);
    if (result.status === 'imported') setPendingImport(null);
  };

  const deleteCurrentProject = async () => {
    if (!state.project) return;
    const deletedId = state.project.id;
    if (!window.confirm(`Delete "${state.project.name}" from local storage?`)) return;
    if (await actions.deleteCurrentProject()) {
      setSelectedProjectId((selectedId) => (selectedId === deletedId ? '' : selectedId));
    }
  };

  return (
    <>
      <Bar aria-label="Project workspace">
        <Identity>
          <strong>{state.project?.name ?? 'No project open'}</strong>
          <span>
            {state.project
              ? state.storageMode === 'native-document'
                ? `${state.canonicalDisplayFilename ?? 'Native document'} · ${state.dirty ? 'Unsaved changes' : 'Saved'} · Autosave ${state.autosaveState}`
                : state.dirty
                  ? 'Unsaved changes'
                  : `Saved locally${state.lastSavedAt ? ` · ${formatTimestamp(state.lastSavedAt)}` : ''}`
              : 'Create or open a local project'}
          </span>
        </Identity>

        <PrimaryButton type="button" disabled={importWorking} onClick={() => openDialog('new')}>
          New Project
        </PrimaryButton>
        <Select
          aria-label="Local projects"
          disabled={importWorking}
          value={selectedProjectId}
          onChange={(event) => setSelectedProjectId(event.target.value)}
        >
          <option value="">Select local project</option>
          {state.summaries.map((summary) => (
            <option key={summary.id} value={summary.id}>
              {summary.entryState.status === 'unsupported'
                ? `Requires newer app version: ${summary.name}`
                : summary.entryState.status === 'corrupt'
                  ? `Corrupt: ${summary.name}`
                  : summary.name}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          disabled={importWorking || !selectedProjectId}
          onClick={() => void actions.openProject(selectedProjectId)}
        >
          Open Local Project
        </Button>
        {state.nativeAvailable ? (
          <Button
            type="button"
            disabled={importWorking || state.busy}
            onClick={() => void actions.openNativeDocument()}
          >
            Open Document
          </Button>
        ) : null}
        {state.nativeAvailable && state.recentDocuments.length > 0 ? (
          <>
            <Select
              aria-label="Recent documents"
              value={selectedRecentId}
              onChange={(event) => setSelectedRecentId(event.target.value)}
            >
              <option value="">Select recent document</option>
              {state.recentDocuments.map((document) => (
                <option key={document.recentId} value={document.recentId}>
                  {document.availability === 'available'
                    ? document.displayFilename
                    : `${document.displayFilename} (${document.availability})`}
                </option>
              ))}
            </Select>
            <Button
              type="button"
              disabled={!selectedRecentId || state.busy}
              onClick={() => void actions.openRecentDocument(selectedRecentId)}
            >
              Open Recent
            </Button>
            <Button
              type="button"
              disabled={!selectedRecentId || state.busy}
              onClick={() => {
                void actions.removeRecentDocument(selectedRecentId).then((removed) => {
                  if (removed) setSelectedRecentId('');
                });
              }}
            >
              Remove Recent
            </Button>
          </>
        ) : null}
        {selectedSummary?.entryState.status === 'unsupported' ? (
          <EntryNotice role="status">
            <strong>Requires newer app version: {selectedSummary.name}</strong>
            {selectedSummary.entryState.reason}
          </EntryNotice>
        ) : null}
        {selectedSummary?.entryState.status === 'corrupt' ? (
          <Button
            type="button"
            disabled={importWorking || deleteWorking}
            title={selectedSummary.entryState.reason}
            onClick={() => {
              if (
                window.confirm(
                  `Permanently delete the corrupt local entry "${selectedSummary.name}"?`,
                )
              ) {
                void actions.deleteLocalProject(selectedSummary.id);
              }
            }}
          >
            Delete Corrupt Entry
          </Button>
        ) : null}
        <Button
          type="button"
          disabled={
            importWorking ||
            !state.project ||
            state.externalChange !== 'none' ||
            (!state.dirty && Boolean(currentSummary) && state.storageMode === 'indexed-db')
          }
          onClick={() => void actions.saveProject()}
        >
          Save
        </Button>
        <Button
          type="button"
          disabled={importWorking || !state.project}
          onClick={() => openDialog('save-as')}
        >
          {state.storageMode === 'native-document' ? 'Save Local Copy' : 'Save As'}
        </Button>
        {state.nativeAvailable ? (
          <Button
            type="button"
            disabled={importWorking || !state.project || state.busy}
            onClick={() => void actions.saveAsNativeDocument()}
          >
            Save As Document
          </Button>
        ) : null}
        <Button type="button" disabled={importWorking || !state.project} onClick={exportProject}>
          Export Project
        </Button>
        {preparedDownload ? (
          <DownloadLink href={preparedDownload.url} download={preparedDownload.filename}>
            Download prepared bundle
          </DownloadLink>
        ) : null}
        <Button type="button" disabled={importWorking} onClick={() => importRef.current?.click()}>
          Import Project
        </Button>
        <HiddenInput
          ref={importRef}
          type="file"
          accept={PROJECT_BUNDLE_EXTENSION}
          aria-label="Choose project bundle"
          disabled={importWorking}
          onChange={(event) => void handleImport(event)}
        />
        <Button
          type="button"
          disabled={importWorking || deleteWorking || !state.project}
          onClick={() => void deleteCurrentProject()}
        >
          {state.storageMode === 'native-document' ? 'Close Document' : 'Delete Project'}
        </Button>
        {state.externalChange !== 'none' ? (
          <EntryNotice role="alert">
            <strong>External document conflict: {state.externalChange}</strong>
            Autosave is paused. Reload discards local edits; Save As Document preserves them in a
            new file, while Save Local Copy creates an independent local-database copy.
            <Button type="button" onClick={() => void actions.reloadExternalDocument()}>
              Reload External
            </Button>
            <Button type="button" onClick={actions.keepEditingAfterConflict}>
              Keep Editing
            </Button>
          </EntryNotice>
        ) : null}
        {state.recoveryAvailable ? (
          <EntryNotice role="status">
            <strong>Recovery snapshot available</strong>
            <Button type="button" onClick={() => void actions.restoreRecovery()}>
              Restore Recovery
            </Button>
            <Button type="button" onClick={() => void actions.discardRecovery()}>
              Discard Recovery
            </Button>
          </EntryNotice>
        ) : null}
        {importValidationError ? (
          <Status $tone="error" role="alert" aria-live="polite">
            {importValidationError}
          </Status>
        ) : state.status ? (
          <Status
            $tone={state.status.tone}
            role={state.status.tone === 'error' ? 'alert' : 'status'}
            aria-live="polite"
          >
            {state.status.message}
          </Status>
        ) : null}
      </Bar>

      {dialogMode ? (
        <InlineDialog
          aria-label={dialogMode === 'new' ? 'New project' : 'Save project as'}
          aria-busy={importWorking}
          onSubmit={submitDialog}
        >
          <h2>{dialogMode === 'new' ? 'New local project' : 'Save project as'}</h2>
          <label htmlFor="project-name">Project name</label>
          <input
            id="project-name"
            value={name}
            maxLength={200}
            required
            autoFocus
            disabled={importWorking}
            onChange={(event) => setName(event.target.value)}
          />
          {dialogMode === 'new' ? (
            <>
              <label htmlFor="project-description">Description</label>
              <textarea
                id="project-description"
                value={description}
                disabled={importWorking}
                onChange={(event) => setDescription(event.target.value)}
              />
            </>
          ) : null}
          <DialogActions>
            <PrimaryButton type="submit" disabled={importWorking}>
              {dialogMode === 'new' ? 'Create Project' : 'Save Copy'}
            </PrimaryButton>
            <Button type="button" disabled={importWorking} onClick={() => setDialogMode(null)}>
              Cancel
            </Button>
          </DialogActions>
        </InlineDialog>
      ) : null}

      {pendingImport ? (
        <CollisionDialog
          aria-label="Duplicate project decision"
          aria-busy={importWorking}
          onSubmit={(event) => event.preventDefault()}
        >
          <h2>Project ID already exists</h2>
          <p>
            “{pendingImport.name}” has the same stable project ID as a local project. Choose whether
            to replace the local entry or import a new copy with a new project ID.
          </p>
          <DialogActions>
            <PrimaryButton
              type="button"
              disabled={importWorking}
              onClick={() => void resolveCollision('copy')}
            >
              Import as Copy
            </PrimaryButton>
            <Button
              type="button"
              disabled={importWorking}
              onClick={() => void resolveCollision('replace')}
            >
              Replace Existing
            </Button>
            <Button type="button" disabled={importWorking} onClick={() => setPendingImport(null)}>
              Cancel
            </Button>
          </DialogActions>
        </CollisionDialog>
      ) : null}
    </>
  );
};

function safeFilename(value: string): string {
  const sanitized = [...value]
    .map((character) =>
      '<>:"/\\|?*'.includes(character) || character.charCodeAt(0) < 32 ? '-' : character,
    )
    .join('')
    .trim();
  return sanitized || 'land-project';
}

function formatTimestamp(value: string): string {
  return new Date(value).toLocaleString();
}

export default ProjectWorkspaceBar;
