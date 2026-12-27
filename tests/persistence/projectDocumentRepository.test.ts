import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { projectWithChanges } from '../../src/domain/project';
import { createAttachmentContent, createProjectDocument } from '../../src/domain/projectDocument';
import { createAttachmentMetadata } from '../../src/domain/records';
import {
  ATTACHMENT_CONTENT_OBJECT_STORE,
  IndexedDbProjectRepository,
} from '../../src/persistence/indexedDbProjectRepository';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import type { ProjectDocumentRepository } from '../../src/persistence/projectRepository';
import { createProjectFixture, FIXED_TIME } from '../helpers/projectFixture';

describe('IndexedDB project document storage', () => {
  it('stores raw ArrayBuffer payloads atomically and reuses one content row per digest', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'schema-5-document-storage';
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName);
    const source = createProjectFixture();
    const content = createAttachmentContent({ bytes: new Uint8Array([9, 8, 7, 6]) });
    const attachments = ['embedded-a', 'embedded-b'].map((id) =>
      createAttachmentMetadata(
        {
          id,
          createdAt: FIXED_TIME,
          updatedAt: FIXED_TIME,
          storageKind: 'embedded',
          contentId: content.contentId,
          sha256: content.sha256,
          filename: `${id}.bin`,
          mediaType: 'application/octet-stream',
          byteSize: content.byteLength,
          linkedRecord: { type: 'project', id: source.id },
        },
        { id: () => id, clock: () => FIXED_TIME },
      ),
    );
    const project = projectWithChanges(source, { attachments }, () => FIXED_TIME);
    await repository.createDocument(
      createProjectDocument({ project, attachmentContents: [content] }),
    );

    const restored = await repository.loadDocument(project.id);
    expect(restored.attachmentContents).toHaveLength(1);
    expect(restored.attachmentContents[0].copyBytes()).toEqual(new Uint8Array([9, 8, 7, 6]));

    const request = indexedDb.open(databaseName);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(ATTACHMENT_CONTENT_OBJECT_STORE, 'readonly');
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const getAll = transaction.objectStore(ATTACHMENT_CONTENT_OBJECT_STORE).getAll();
      getAll.onsuccess = () => resolve(getAll.result);
      getAll.onerror = () => reject(getAll.error);
    });
    expect(rows).toHaveLength(1);
    const storedBytes = (rows[0] as { bytes: { readonly byteLength: number } }).bytes;
    expect(Array.isArray(storedBytes)).toBe(false);
    expect(storedBytes.byteLength).toBe(4);
  });
});

describe.each([
  ['Memory', () => new MemoryProjectRepository()],
  [
    'IndexedDB',
    () =>
      new IndexedDbProjectRepository(new IDBFactory(), `document-save-as-${crypto.randomUUID()}`),
  ],
] as const)('%s exact ProjectDocument Save As', (_name, createRepository) => {
  it('copies current attachment bytes, deduplicates payloads, relinks project metadata, and preserves the source', async () => {
    const repository = createRepository() as ProjectDocumentRepository;
    const source = createProjectFixture();
    const persistedContent = createAttachmentContent({ bytes: new Uint8Array([1, 2, 3]) });
    const currentContent = createAttachmentContent({ bytes: new Uint8Array([7, 8, 9, 10]) });
    const persistedAttachment = embeddedAttachment(
      'persisted-attachment',
      source.id,
      persistedContent,
    );
    const persistedProject = projectWithChanges(
      source,
      { attachments: [persistedAttachment] },
      () => FIXED_TIME,
    );
    await repository.createDocument(
      createProjectDocument({
        documentId: 'source-document',
        project: persistedProject,
        attachmentContents: [persistedContent],
      }),
    );
    const currentAttachments = [
      embeddedAttachment('current-a', source.id, currentContent),
      embeddedAttachment('current-b', source.id, currentContent),
    ];
    const currentProject = projectWithChanges(
      persistedProject,
      { attachments: currentAttachments },
      () => '2026-08-26T01:00:00.000Z',
    );
    const currentDocument = createProjectDocument({
      documentId: 'source-document',
      project: currentProject,
      attachmentContents: [currentContent],
      documentRevision: 11,
    });
    const ids = ['copied-project', 'copied-document'];
    const copied = await repository.saveDocumentAs(currentDocument, 'Exact current copy', {
      id: () => ids.shift()!,
      clock: () => '2026-08-26T02:00:00.000Z',
    });

    expect(copied.project.id).toBe('copied-project');
    expect(copied.documentId).toBe('copied-document');
    expect(copied.project.attachments).toHaveLength(2);
    expect(
      copied.project.attachments.every(
        (attachment) => attachment.linkedRecord.id === 'copied-project',
      ),
    ).toBe(true);
    expect(copied.attachmentContents).toHaveLength(1);
    expect(copied.attachmentContents[0].copyBytes()).toEqual(currentContent.copyBytes());
    expect(copied.documentRevision).toBe(0);
    expect(copied.parentContentFingerprint).toBeNull();

    const original = await repository.loadDocument(source.id);
    expect(original.documentId).toBe('source-document');
    expect(original.project.attachments.map((attachment) => attachment.id)).toEqual([
      'persisted-attachment',
    ]);
    expect(original.attachmentContents[0].copyBytes()).toEqual(persistedContent.copyBytes());
  });
});

function embeddedAttachment(
  id: string,
  projectId: string,
  content: ReturnType<typeof createAttachmentContent>,
) {
  return createAttachmentMetadata(
    {
      id,
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
      storageKind: 'embedded',
      contentId: content.contentId,
      sha256: content.sha256,
      filename: `${id}.bin`,
      mediaType: 'application/octet-stream',
      byteSize: content.byteLength,
      linkedRecord: { type: 'project', id: projectId },
    },
    { id: () => id, clock: () => FIXED_TIME },
  );
}
