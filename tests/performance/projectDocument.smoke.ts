import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { projectWithChanges } from '../../src/domain/project';
import { createAttachmentContent, createProjectDocument } from '../../src/domain/projectDocument';
import { createAttachmentMetadata } from '../../src/domain/records';
import {
  exportProjectDocumentBundle,
  parseProjectDocumentBundle,
} from '../../src/persistence/projectBundle';
import { createProjectFixture, FIXED_TIME } from '../helpers/projectFixture';

describe('bounded project-document attachment smoke', () => {
  it('round-trips an 8 MiB attachment inside measured time and memory bounds', () => {
    const beforeRss = process.memoryUsage().rss;
    const bytes = new Uint8Array(8 * 1024 * 1024);
    for (let offset = 0; offset < bytes.length; offset += 4096) bytes[offset] = offset & 0xff;
    const content = createAttachmentContent({ bytes });
    const source = createProjectFixture();
    const attachment = createAttachmentMetadata(
      {
        id: 'performance-attachment',
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
        storageKind: 'embedded',
        contentId: content.contentId,
        sha256: content.sha256,
        filename: 'synthetic-performance.bin',
        mediaType: 'application/octet-stream',
        byteSize: content.byteLength,
        linkedRecord: { type: 'project', id: source.id },
      },
      { id: () => 'performance-attachment', clock: () => FIXED_TIME },
    );
    const project = projectWithChanges(source, { attachments: [attachment] }, () => FIXED_TIME);
    const document = createProjectDocument({ project, attachmentContents: [content] });
    const started = performance.now();
    const bundle = exportProjectDocumentBundle(document, FIXED_TIME);
    const restored = parseProjectDocumentBundle(bundle);
    const elapsedMilliseconds = performance.now() - started;
    const rssDelta = process.memoryUsage().rss - beforeRss;

    expect(restored.attachmentContents[0].copyBytes()).toEqual(bytes);
    expect(elapsedMilliseconds).toBeLessThan(10_000);
    expect(rssDelta).toBeLessThan(160 * 1024 * 1024);
    console.log(
      JSON.stringify({
        attachmentMiB: bytes.byteLength / 1024 / 1024,
        bundleMiB: Number((bundle.byteLength / 1024 / 1024).toFixed(2)),
        elapsedMilliseconds: Number(elapsedMilliseconds.toFixed(1)),
        rssDeltaMiB: Number((rssDelta / 1024 / 1024).toFixed(1)),
      }),
    );
  });
});
