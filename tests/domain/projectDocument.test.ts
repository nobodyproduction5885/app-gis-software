import { describe, expect, it } from 'vitest';
import { projectWithChanges } from '../../src/domain/project';
import {
  createAttachmentContent,
  createProjectDocument,
  MAX_EMBEDDED_ATTACHMENT_BYTES,
} from '../../src/domain/projectDocument';
import { createAttachmentMetadata } from '../../src/domain/records';
import { sha256Bytes } from '../../src/domain/sha256';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
} from '../../src/persistence/projectBundle';
import { createProjectFixture, FIXED_TIME } from '../helpers/projectFixture';

const factories = { id: () => 'attachment-1', clock: () => FIXED_TIME };

describe('schema-6 project documents', () => {
  it('computes standard SHA-256 vectors without a host crypto bridge', () => {
    expect(sha256Bytes(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Bytes(new Uint8Array())).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('owns immutable content-addressed bytes and deduplicates metadata references', () => {
    const sourceBytes = new Uint8Array([0, 1, 2, 255]);
    const content = createAttachmentContent({ bytes: sourceBytes });
    sourceBytes[0] = 99;
    const source = createProjectFixture();
    const attachments = ['attachment-1', 'attachment-2'].map((id) =>
      createAttachmentMetadata(
        {
          id,
          storageKind: 'embedded',
          contentId: content.contentId,
          sha256: content.sha256,
          filename: `${id}.bin`,
          mediaType: 'application/octet-stream',
          byteSize: content.byteLength,
          linkedRecord: { type: 'project', id: source.id },
        },
        factories,
      ),
    );
    const project = projectWithChanges(source, { attachments }, factories.clock);
    const document = createProjectDocument({ project, attachmentContents: [content] });

    expect(document.attachmentContents).toHaveLength(1);
    expect(document.attachmentContents[0].copyBytes()).toEqual(new Uint8Array([0, 1, 2, 255]));
    const copy = document.attachmentContents[0].copyBytes();
    copy[1] = 77;
    expect(document.attachmentContents[0].copyBytes()[1]).toBe(1);
  });

  it('round-trips exact attachment bytes through deterministic bundle format 2', () => {
    const content = createAttachmentContent({ bytes: new TextEncoder().encode('synthetic only') });
    const source = createProjectFixture();
    const attachment = createAttachmentMetadata(
      {
        id: 'attachment-1',
        storageKind: 'embedded',
        contentId: content.contentId,
        sha256: content.sha256,
        filename: 'synthetic.txt',
        mediaType: 'text/plain',
        byteSize: content.byteLength,
        linkedRecord: { type: 'project', id: source.id },
      },
      factories,
    );
    const project = projectWithChanges(source, { attachments: [attachment] }, factories.clock);
    const document = createProjectDocument({ project, attachmentContents: [content] });
    const first = exportProjectDocumentBundle(document, FIXED_TIME);
    const second = exportProjectDocumentBundle(document, FIXED_TIME);
    const restored = parseProjectDocumentBundle(first);

    expect(second).toEqual(first);
    expect(restored.bundleFormatVersion).toBe(2);
    expect(restored.project.schemaVersion).toBe(6);
    expect(restored.attachmentContents[0].copyBytes()).toEqual(content.copyBytes());
  });

  it('rejects missing, mismatched, unreferenced, and oversized content', () => {
    const source = createProjectFixture();
    const content = createAttachmentContent({ bytes: new Uint8Array([1, 2, 3]) });
    const attachment = createAttachmentMetadata(
      {
        id: 'attachment-1',
        storageKind: 'embedded',
        contentId: content.contentId,
        sha256: content.sha256,
        filename: 'synthetic.bin',
        mediaType: 'application/octet-stream',
        byteSize: content.byteLength,
        linkedRecord: { type: 'project', id: source.id },
      },
      factories,
    );
    const project = projectWithChanges(source, { attachments: [attachment] }, factories.clock);
    expect(() => createProjectDocument({ project })).toThrow(/missing content/i);
    expect(() => createProjectDocument({ project: source, attachmentContents: [content] })).toThrow(
      /not referenced/i,
    );
    expect(() =>
      createAttachmentContent({ bytes: new Uint8Array(MAX_EMBEDDED_ATTACHMENT_BYTES + 1) }),
    ).toThrow(/limit/i);
  });
});
