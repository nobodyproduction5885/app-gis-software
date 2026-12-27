import { createLandProject, LAND_PROJECT_SCHEMA_VERSION, type LandProject } from './project';
import { assertIdentifier, type DomainFactories } from './records';
import { assertSha256, sha256Bytes } from './sha256';

export const PROJECT_DOCUMENT_BUNDLE_FORMAT_VERSION = 2;
export const MAX_EMBEDDED_ATTACHMENT_BYTES = 32 * 1024 * 1024;
export const MAX_AGGREGATE_EMBEDDED_ATTACHMENT_BYTES = 128 * 1024 * 1024;
export const MAX_UNIQUE_EMBEDDED_ATTACHMENT_CONTENTS = 256;

export interface AttachmentContent {
  readonly contentId: string;
  readonly sha256: string;
  readonly byteLength: number;
  copyBytes(): Uint8Array;
}

export interface AttachmentContentInput {
  readonly contentId?: string;
  readonly sha256?: string;
  readonly bytes: Uint8Array | ArrayBuffer;
}

export interface ProjectDocument {
  readonly documentId: string;
  readonly project: LandProject;
  readonly attachmentContents: readonly AttachmentContent[];
  readonly documentRevision: number;
  readonly parentContentFingerprint: string | null;
  readonly bundleFormatVersion: typeof PROJECT_DOCUMENT_BUNDLE_FORMAT_VERSION;
}

export interface ProjectDocumentInput {
  readonly documentId?: string;
  readonly project: LandProject;
  readonly attachmentContents?: readonly (AttachmentContent | AttachmentContentInput)[];
  readonly documentRevision?: number;
  readonly parentContentFingerprint?: string | null;
  readonly bundleFormatVersion?: number;
}

const VALIDATED_ATTACHMENT_CONTENTS = new WeakSet<object>();

export function createAttachmentContent(input: AttachmentContentInput): AttachmentContent {
  const source = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes);
  if (source.byteLength > MAX_EMBEDDED_ATTACHMENT_BYTES) {
    throw new Error(
      `Embedded attachment exceeds the ${MAX_EMBEDDED_ATTACHMENT_BYTES.toLocaleString()}-byte limit.`,
    );
  }
  const bytes = source.slice();
  const sha256 = sha256Bytes(bytes);
  if (input.sha256 !== undefined && assertSha256(input.sha256, 'Attachment SHA-256') !== sha256) {
    throw new Error('Embedded attachment bytes do not match the declared SHA-256 digest.');
  }
  const contentId = assertIdentifier(
    input.contentId ?? `sha256:${sha256}`,
    'Attachment content ID',
  );
  if (contentId !== `sha256:${sha256}`) {
    throw new Error('Attachment content ID must be exactly bound to its SHA-256 digest.');
  }
  const content = Object.freeze({
    contentId,
    sha256,
    byteLength: bytes.byteLength,
    copyBytes: () => bytes.slice(),
  });
  VALIDATED_ATTACHMENT_CONTENTS.add(content);
  return content;
}

export function isValidatedAttachmentContent(value: unknown): value is AttachmentContent {
  return value !== null && typeof value === 'object' && VALIDATED_ATTACHMENT_CONTENTS.has(value);
}

export function createProjectDocument(
  input: ProjectDocumentInput,
  factories: DomainFactories = {},
): ProjectDocument {
  if (
    input.bundleFormatVersion !== undefined &&
    input.bundleFormatVersion !== PROJECT_DOCUMENT_BUNDLE_FORMAT_VERSION
  ) {
    throw new Error(`Project document bundle format ${input.bundleFormatVersion} is unsupported.`);
  }
  const project =
    Object.isFrozen(input.project) && input.project.schemaVersion === LAND_PROJECT_SCHEMA_VERSION
      ? input.project
      : createLandProject(input.project);
  const documentId = assertIdentifier(
    input.documentId ?? factories.id?.() ?? project.id,
    'Project document ID',
  );
  const documentRevision = input.documentRevision ?? 0;
  if (!Number.isSafeInteger(documentRevision) || documentRevision < 0) {
    throw new Error('Project document revision must be a non-negative safe integer.');
  }
  const parentContentFingerprint = input.parentContentFingerprint ?? null;
  if (parentContentFingerprint !== null) {
    assertSha256(parentContentFingerprint, 'Parent document content fingerprint');
  }

  const contents = (input.attachmentContents ?? []).map((candidate) =>
    isValidatedAttachmentContent(candidate) ? candidate : createAttachmentContent(candidate),
  );
  if (contents.length > MAX_UNIQUE_EMBEDDED_ATTACHMENT_CONTENTS) {
    throw new Error(
      `A project document may contain at most ${MAX_UNIQUE_EMBEDDED_ATTACHMENT_CONTENTS} unique embedded attachment payloads.`,
    );
  }
  const byId = new Map<string, AttachmentContent>();
  let aggregateBytes = 0;
  for (const content of contents) {
    if (byId.has(content.contentId)) {
      throw new Error(
        `Project document contains duplicate attachment content ${content.contentId}.`,
      );
    }
    byId.set(content.contentId, content);
    aggregateBytes += content.byteLength;
    if (
      !Number.isSafeInteger(aggregateBytes) ||
      aggregateBytes > MAX_AGGREGATE_EMBEDDED_ATTACHMENT_BYTES
    ) {
      throw new Error(
        `Embedded attachments exceed the ${MAX_AGGREGATE_EMBEDDED_ATTACHMENT_BYTES.toLocaleString()}-byte aggregate limit.`,
      );
    }
  }

  const referencedContentIds = new Set<string>();
  for (const attachment of project.attachments) {
    if (attachment.storageKind !== 'embedded') continue;
    const content = byId.get(attachment.contentId);
    if (!content) {
      throw new Error(
        `Embedded attachment ${attachment.id} references missing content ${attachment.contentId}.`,
      );
    }
    if (content.sha256 !== attachment.sha256 || content.byteLength !== attachment.byteSize) {
      throw new Error(`Embedded attachment ${attachment.id} does not match its immutable content.`);
    }
    referencedContentIds.add(content.contentId);
  }
  for (const content of contents) {
    if (!referencedContentIds.has(content.contentId)) {
      throw new Error(
        `Attachment content ${content.contentId} is not referenced by project metadata.`,
      );
    }
  }

  return Object.freeze({
    documentId,
    project,
    attachmentContents: Object.freeze(contents),
    documentRevision,
    parentContentFingerprint,
    bundleFormatVersion: PROJECT_DOCUMENT_BUNDLE_FORMAT_VERSION,
  });
}

export function attachmentContentById(
  document: ProjectDocument,
  contentId: string,
): AttachmentContent | undefined {
  return document.attachmentContents.find((content) => content.contentId === contentId);
}

export function projectDocumentWithProject(
  document: ProjectDocument,
  project: LandProject,
  documentRevision: number,
): ProjectDocument {
  const referenced = new Set(
    project.attachments.flatMap((attachment) =>
      attachment.storageKind === 'embedded' ? [attachment.contentId] : [],
    ),
  );
  return createProjectDocument({
    ...document,
    project,
    documentRevision,
    attachmentContents: document.attachmentContents.filter((content) =>
      referenced.has(content.contentId),
    ),
  });
}
