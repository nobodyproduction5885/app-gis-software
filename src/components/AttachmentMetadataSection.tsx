import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import styled from 'styled-components';
import { attachmentContentById, MAX_EMBEDDED_ATTACHMENT_BYTES } from '../domain/projectDocument';
import type { AttachmentMetadata, LinkedRecordType } from '../domain/records';
import { useProjectActions, useProjectState } from '../state/ProjectContext';

const Section = styled.section`
  margin-top: 28px;
  padding-top: 20px;
  border-top: 1px solid #3f474e;

  h2 {
    margin-bottom: 6px;
  }

  > p {
    color: #aebbc5;
    margin-bottom: 14px;
  }
`;

const ButtonRow = styled.div`
  display: flex;
  gap: 8px;
  margin: 10px 0 16px;
  flex-wrap: wrap;
`;

const Button = styled.button`
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid #626d76;
  border-radius: 6px;
  background: #343a40;
  color: #fff;
`;

const PrimaryButton = styled(Button)`
  background: #2779bd;
  border-color: #4a9eff;
`;

const Filter = styled.input`
  min-height: 40px;
  min-width: 280px;
  padding: 8px;
  border: 1px solid #626d76;
  border-radius: 6px;
  background: #24282c;
  color: #fff;
`;

const HiddenFile = styled.input`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
`;

const Form = styled.form`
  max-width: 760px;
  margin-bottom: 18px;
  padding: 18px;
  border: 1px solid #65727c;
  border-radius: 8px;
  background: #24282c;

  label {
    display: block;
    margin: 10px 0 4px;
  }

  input,
  select,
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

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 14px;
`;

const Card = styled.article`
  padding: 16px;
  border: 1px solid #3f474e;
  border-top: 4px solid #b68cff;
  border-radius: 8px;
  background: #24282c;

  p {
    margin: 5px 0;
    color: #c2ccd3;
    overflow-wrap: anywhere;
  }
`;

interface AttachmentDraft {
  readonly filename: string;
  readonly mediaType: string;
  readonly byteSize: string;
  readonly description: string;
  readonly referenceLocation: string;
  readonly linkedType: LinkedRecordType;
  readonly linkedId: string;
}

const emptyDraft: AttachmentDraft = {
  filename: '',
  mediaType: 'application/octet-stream',
  byteSize: '0',
  description: '',
  referenceLocation: '',
  linkedType: 'project',
  linkedId: '',
};

export default function AttachmentMetadataSection() {
  const { project, document, nativeAvailable } = useProjectState();
  const actions = useProjectActions();
  const embeddedFileRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<AttachmentDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const targets = useMemo(() => (project ? linkTargets(project) : []), [project]);
  if (!project) return null;

  const filtered = project.attachments.filter((attachment) => {
    const target = targets.find(
      (candidate) =>
        candidate.type === attachment.linkedRecord.type &&
        candidate.id === attachment.linkedRecord.id,
    );
    return [
      attachment.filename,
      attachment.mediaType,
      attachment.description ?? '',
      attachment.referenceLocation ?? '',
      attachment.linkedRecord.type,
      target?.name ?? '',
    ]
      .join(' ')
      .toLowerCase()
      .includes(filter.trim().toLowerCase());
  });
  const availableTargets = targets.filter((target) => target.type === draft?.linkedType);
  const editingAttachment = editingId
    ? project.attachments.find((attachment) => attachment.id === editingId)
    : undefined;

  const beginAdd = () => {
    setEditingId(null);
    setDraft({ ...emptyDraft, linkedId: project.id });
  };

  const addEmbeddedFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_EMBEDDED_ATTACHMENT_BYTES) {
      actions.reportError(
        new Error('Embedded attachment exceeds the 32 MiB per-file limit.'),
        'Attachment is too large.',
      );
      return;
    }
    await actions.addEmbeddedAttachmentBytes(
      new Uint8Array(await readFileBytes(file)),
      file.name,
      file.type || 'application/octet-stream',
      { type: 'project', id: project.id },
    );
  };

  const beginEdit = (attachment: AttachmentMetadata) => {
    setEditingId(attachment.id);
    setDraft({
      filename: attachment.filename,
      mediaType: attachment.mediaType,
      byteSize: String(attachment.byteSize),
      description: attachment.description ?? '',
      referenceLocation: attachment.referenceLocation ?? '',
      linkedType: attachment.linkedRecord.type,
      linkedId: attachment.linkedRecord.id,
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    try {
      const input = {
        filename: draft.filename,
        mediaType: draft.mediaType,
        byteSize: Number(draft.byteSize),
        description: draft.description,
        referenceLocation: draft.referenceLocation,
        linkedRecord: { type: draft.linkedType, id: draft.linkedId },
      };
      if (editingId) actions.updateAttachment(editingId, input);
      else actions.addAttachment(input);
      setDraft(null);
      setEditingId(null);
    } catch (error) {
      actions.reportError(error, 'Attachment metadata validation failed.');
    }
  };

  return (
    <Section aria-labelledby="attachments-heading">
      <h2 id="attachments-heading">Attachment vault</h2>
      <p>
        Embedded files are content-addressed and travel with project documents. Legacy references
        remain metadata-only and never imply that bytes were recovered.
      </p>
      <ButtonRow>
        <PrimaryButton
          type="button"
          onClick={() => {
            if (nativeAvailable) {
              void actions.addEmbeddedAttachment({ type: 'project', id: project.id });
            } else {
              embeddedFileRef.current?.click();
            }
          }}
        >
          Add Embedded File
        </PrimaryButton>
        <HiddenFile
          ref={embeddedFileRef}
          type="file"
          aria-label="Choose embedded attachment"
          onChange={(event) => void addEmbeddedFile(event)}
        />
        <PrimaryButton type="button" onClick={beginAdd}>
          Add Legacy Reference
        </PrimaryButton>
        <Filter
          aria-label="Filter attachment metadata"
          placeholder="Filter attachments or linked records"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      </ButtonRow>

      {draft ? (
        <Form
          aria-label={editingId ? 'Edit attachment metadata' : 'Add attachment metadata'}
          onSubmit={submit}
        >
          <h3>{editingId ? 'Edit' : 'Add'} attachment metadata</h3>
          <label htmlFor="attachment-filename">Filename</label>
          <input
            id="attachment-filename"
            required
            value={draft.filename}
            onChange={(event) => setDraft({ ...draft, filename: event.target.value })}
          />
          <label htmlFor="attachment-media-type">Media type</label>
          <input
            id="attachment-media-type"
            required
            value={draft.mediaType}
            onChange={(event) => setDraft({ ...draft, mediaType: event.target.value })}
          />
          {editingAttachment?.storageKind === 'embedded' ? (
            <p>Embedded bytes and their exact SHA-256 identity remain unchanged while editing.</p>
          ) : (
            <>
              <label htmlFor="attachment-byte-size">Declared byte size</label>
              <input
                id="attachment-byte-size"
                type="number"
                min="0"
                step="1"
                required
                value={draft.byteSize}
                onChange={(event) => setDraft({ ...draft, byteSize: event.target.value })}
              />
            </>
          )}
          <label htmlFor="attachment-linked-type">Linked record type</label>
          <select
            id="attachment-linked-type"
            value={draft.linkedType}
            onChange={(event) => {
              const linkedType = event.target.value as LinkedRecordType;
              const firstTarget = targets.find((target) => target.type === linkedType);
              setDraft({ ...draft, linkedType, linkedId: firstTarget?.id ?? '' });
            }}
          >
            {(
              [
                'project',
                'parcel',
                'operational-feature',
                'note',
                'observation',
                'work-item',
              ] as const
            ).map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
          <label htmlFor="attachment-linked-record">Linked record</label>
          <select
            id="attachment-linked-record"
            required
            value={draft.linkedId}
            onChange={(event) => setDraft({ ...draft, linkedId: event.target.value })}
          >
            {availableTargets.length === 0 ? <option value="">No records available</option> : null}
            {availableTargets.map((target) => (
              <option key={`${target.type}:${target.id}`} value={target.id}>
                {target.name}
              </option>
            ))}
          </select>
          <label htmlFor="attachment-description">Description</label>
          <textarea
            id="attachment-description"
            value={draft.description}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
          {editingAttachment?.storageKind !== 'embedded' ? (
            <>
              <label htmlFor="attachment-reference">Reference location (optional)</label>
              <input
                id="attachment-reference"
                value={draft.referenceLocation}
                onChange={(event) => setDraft({ ...draft, referenceLocation: event.target.value })}
              />
            </>
          ) : null}
          <ButtonRow>
            <PrimaryButton type="submit">Save Attachment Metadata</PrimaryButton>
            <Button
              type="button"
              onClick={() => {
                setDraft(null);
                setEditingId(null);
              }}
            >
              Cancel
            </Button>
          </ButtonRow>
        </Form>
      ) : null}

      <Grid>
        {filtered.map((attachment) => {
          const target = targets.find(
            (candidate) =>
              candidate.type === attachment.linkedRecord.type &&
              candidate.id === attachment.linkedRecord.id,
          );
          return (
            <Card key={attachment.id}>
              <h3>{attachment.filename}</h3>
              <p>
                {attachment.mediaType} · {attachment.byteSize.toLocaleString()} bytes ·{' '}
                {attachment.storageKind === 'embedded' ? 'Embedded' : 'Legacy reference only'}
              </p>
              <p>
                Linked {attachment.linkedRecord.type}: {target?.name ?? attachment.linkedRecord.id}
              </p>
              <p>{attachment.description ?? 'No description'}</p>
              {attachment.storageKind === 'embedded' ? (
                <>
                  <p>SHA-256: {attachment.sha256}</p>
                  <p>
                    Content reuse:{' '}
                    {
                      project.attachments.filter(
                        (candidate) =>
                          candidate.storageKind === 'embedded' &&
                          candidate.contentId === attachment.contentId,
                      ).length
                    }{' '}
                    metadata record(s)
                  </p>
                </>
              ) : (
                <p>Reference: {attachment.referenceLocation ?? 'None'}</p>
              )}
              <ButtonRow>
                <Button type="button" onClick={() => beginEdit(attachment)}>
                  Edit
                </Button>
                {attachment.storageKind === 'embedded' ? (
                  <Button
                    type="button"
                    onClick={() => {
                      if (nativeAvailable) {
                        void actions.exportEmbeddedAttachment(attachment.id);
                        return;
                      }
                      const content = document
                        ? attachmentContentById(document, attachment.contentId)
                        : undefined;
                      if (!content) {
                        actions.reportError(
                          new Error('Embedded attachment content is missing.'),
                          'Could not export attachment.',
                        );
                        return;
                      }
                      downloadAttachment(
                        content.copyBytes(),
                        attachment.filename,
                        attachment.mediaType,
                      );
                    }}
                  >
                    Export File
                  </Button>
                ) : null}
                <Button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Delete attachment metadata “${attachment.filename}”?`)) {
                      actions.deleteAttachment(attachment.id);
                    }
                  }}
                >
                  Delete
                </Button>
              </ButtonRow>
            </Card>
          );
        })}
      </Grid>
    </Section>
  );
}

function downloadAttachment(bytes: Uint8Array, filename: string, mediaType: string) {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const url = URL.createObjectURL(new Blob([copy], { type: mediaType }));
  const link = globalThis.document.createElement('a');
  link.href = url;
  link.download = filename;
  globalThis.document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function readFileBytes(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('Could not read the selected attachment bytes.'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the selected file.'));
    reader.readAsArrayBuffer(file);
  });
}

function linkTargets(project: NonNullable<ReturnType<typeof useProjectState>['project']>) {
  return [
    { type: 'project' as const, id: project.id, name: project.name },
    ...project.parcels.map((record) => ({
      type: 'parcel' as const,
      id: record.id,
      name: record.name,
    })),
    ...project.operationalFeatures.map((record) => ({
      type: 'operational-feature' as const,
      id: record.id,
      name: record.name,
    })),
    ...project.notes.map((record) => ({
      type: 'note' as const,
      id: record.id,
      name: record.title,
    })),
    ...project.observations.map((record) => ({
      type: 'observation' as const,
      id: record.id,
      name: record.title,
    })),
    ...project.workItems.map((record) => ({
      type: 'work-item' as const,
      id: record.id,
      name: record.title,
    })),
  ];
}
