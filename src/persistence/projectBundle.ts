import {
  createLandProject,
  LAND_PROJECT_SCHEMA_VERSION,
  MAX_PROJECT_RECORDS_PER_COLLECTION,
  MAX_PROJECT_TERRAIN_LAYERS,
  type LandProject,
} from '../domain/project';
import {
  createAttachmentContent,
  createProjectDocument,
  MAX_AGGREGATE_EMBEDDED_ATTACHMENT_BYTES,
  MAX_UNIQUE_EMBEDDED_ATTACHMENT_CONTENTS,
  PROJECT_DOCUMENT_BUNDLE_FORMAT_VERSION,
  type AttachmentContent,
  type ProjectDocument,
} from '../domain/projectDocument';
import { fingerprintBytes } from '../domain/provenance';
import { assertSha256, sha256Bytes } from '../domain/sha256';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
  assertInterpolationWorkSupported,
  normalizeInterpolationMethodRequest,
} from '../domain/interpolationMethods';
import { createTerrainDataset, validateDimensions, type TerrainDataset } from '../domain/terrain';
import { migrateProjectRecord, UnsupportedProjectVersionError } from './migrations';
import { ProjectRepositoryError } from './projectRepository';

export const PROJECT_BUNDLE_EXTENSION = '.ltwproj';
export const LEGACY_PROJECT_BUNDLE_FORMAT_VERSION = 1;
export const PROJECT_BUNDLE_FORMAT_VERSION = PROJECT_DOCUMENT_BUNDLE_FORMAT_VERSION;
export const PROJECT_BUNDLE_MAGIC = 'LTWPROJ';
export const PROJECT_BUNDLE_HEADER_BYTES = 20;
export const MAX_PROJECT_BUNDLE_BYTES = 512 * 1024 * 1024;
export const MAX_PROJECT_MANIFEST_BYTES = 8 * 1024 * 1024;
export const MAX_PROJECT_BINARY_BLOCKS =
  MAX_PROJECT_TERRAIN_LAYERS * 2 + MAX_UNIQUE_EMBEDDED_ATTACHMENT_CONTENTS;
export const MAX_PROJECT_AGGREGATE_TERRAIN_CELLS = 8_000_000;
export const ESTIMATED_DECODED_BYTES_PER_TERRAIN_CELL = 48;
export const MAX_PROJECT_DECODED_TERRAIN_BYTES =
  MAX_PROJECT_AGGREGATE_TERRAIN_CELLS * ESTIMATED_DECODED_BYTES_PER_TERRAIN_CELL;

type BlockKind = 'elevations' | 'no-data-mask' | 'attachment-content';
type BlockEncoding = 'float64-le' | 'uint8' | 'raw';

interface BinaryBlockDescriptor {
  readonly id: string;
  readonly terrainLayerId?: string;
  readonly contentId?: string;
  readonly kind: BlockKind;
  readonly encoding: BlockEncoding;
  readonly offset: number;
  readonly byteLength: number;
  readonly fingerprint: string;
}

interface TerrainManifest extends Omit<TerrainDataset, 'elevations' | 'noData'> {
  readonly noData: Omit<TerrainDataset['noData'], 'mask'>;
  readonly elevationBlockId: string;
  readonly maskBlockId: string;
}

type ProjectManifest = Omit<LandProject, 'terrainLayers'> & {
  readonly schemaVersion: number;
  readonly terrainLayers: readonly TerrainManifest[];
};

interface AttachmentContentManifest {
  readonly contentId: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly blockId: string;
}

interface ProjectDocumentManifest {
  readonly documentId: string;
  readonly documentRevision: number;
  readonly parentContentFingerprint: string | null;
  readonly bundleFormatVersion: typeof PROJECT_BUNDLE_FORMAT_VERSION;
}

interface ProjectBundleManifestV1 {
  readonly format: 'land-terrain-workspace-project';
  readonly formatVersion: typeof LEGACY_PROJECT_BUNDLE_FORMAT_VERSION;
  readonly exportedAt: string;
  readonly project: ProjectManifest;
  readonly blocks: readonly BinaryBlockDescriptor[];
}

interface ProjectBundleManifestV2 {
  readonly format: 'land-terrain-workspace-project';
  readonly formatVersion: typeof PROJECT_BUNDLE_FORMAT_VERSION;
  readonly exportedAt: string;
  readonly document: ProjectDocumentManifest;
  readonly project: ProjectManifest;
  readonly attachmentContents: readonly AttachmentContentManifest[];
  readonly blocks: readonly BinaryBlockDescriptor[];
}

type ProjectBundleManifest = ProjectBundleManifestV1 | ProjectBundleManifestV2;

export interface ParseProjectBundleOptions {
  readonly migratedAt?: string;
  readonly onBeforeTerrainHydration?: (terrainId: string) => void;
  readonly onBeforeAttachmentHydration?: (contentId: string) => void;
}

/** Compatibility API for callers that have no embedded attachment payloads. */
export function exportProjectBundle(project: LandProject, exportedAt: string): Uint8Array {
  return exportProjectDocumentBundle(
    createProjectDocument({
      documentId: project.id,
      project,
      attachmentContents: [],
      documentRevision: 0,
      parentContentFingerprint: null,
    }),
    exportedAt,
  );
}

export function exportProjectDocumentBundle(
  document: ProjectDocument,
  exportedAt: string,
): Uint8Array {
  if (!Number.isFinite(Date.parse(exportedAt))) {
    throw new ProjectRepositoryError(
      'validation',
      'Export timestamp must be a valid ISO date/time.',
    );
  }
  const validated = createProjectDocument(document);
  validateAggregateTerrainBudget(validated.project.terrainLayers);
  const terrainManifests: TerrainManifest[] = [];
  const blockDescriptors: BinaryBlockDescriptor[] = [];
  const blockBytes: Uint8Array[] = [];
  let binaryOffset = 0;

  for (const terrain of validated.project.terrainLayers) {
    const elevationBytes = encodeElevations(terrain.elevations);
    const maskBytes = Uint8Array.from(terrain.noData.mask, (missing) => (missing ? 1 : 0));
    const elevationBlockId = `${terrain.id}:elevations`;
    const maskBlockId = `${terrain.id}:no-data-mask`;
    blockDescriptors.push({
      id: elevationBlockId,
      terrainLayerId: terrain.id,
      kind: 'elevations',
      encoding: 'float64-le',
      offset: binaryOffset,
      byteLength: elevationBytes.byteLength,
      fingerprint: fingerprintBytes(elevationBytes),
    });
    blockBytes.push(elevationBytes);
    binaryOffset += elevationBytes.byteLength;
    blockDescriptors.push({
      id: maskBlockId,
      terrainLayerId: terrain.id,
      kind: 'no-data-mask',
      encoding: 'uint8',
      offset: binaryOffset,
      byteLength: maskBytes.byteLength,
      fingerprint: fingerprintBytes(maskBytes),
    });
    blockBytes.push(maskBytes);
    binaryOffset += maskBytes.byteLength;
    const { elevations: _elevations, noData, ...terrainMetadata } = terrain;
    void _elevations;
    terrainManifests.push({
      ...terrainMetadata,
      noData: { sourceValue: noData.sourceValue },
      elevationBlockId,
      maskBlockId,
    });
  }

  const attachmentContents: AttachmentContentManifest[] = [];
  for (const content of [...validated.attachmentContents].sort((a, b) =>
    a.contentId.localeCompare(b.contentId),
  )) {
    const bytes = content.copyBytes();
    const blockId = `${content.contentId}:attachment-content`;
    blockDescriptors.push({
      id: blockId,
      contentId: content.contentId,
      kind: 'attachment-content',
      encoding: 'raw',
      offset: binaryOffset,
      byteLength: bytes.byteLength,
      fingerprint: content.sha256,
    });
    blockBytes.push(bytes);
    binaryOffset += bytes.byteLength;
    attachmentContents.push({
      contentId: content.contentId,
      sha256: content.sha256,
      byteLength: content.byteLength,
      blockId,
    });
  }

  const manifest: ProjectBundleManifestV2 = {
    format: 'land-terrain-workspace-project',
    formatVersion: PROJECT_BUNDLE_FORMAT_VERSION,
    exportedAt,
    document: {
      documentId: validated.documentId,
      documentRevision: validated.documentRevision,
      parentContentFingerprint: validated.parentContentFingerprint,
      bundleFormatVersion: validated.bundleFormatVersion,
    },
    project: { ...validated.project, terrainLayers: terrainManifests },
    attachmentContents,
    blocks: blockDescriptors,
  };
  const manifestBytes = new TextEncoder().encode(stableStringify(manifest));
  if (manifestBytes.byteLength > MAX_PROJECT_MANIFEST_BYTES) {
    throw new ProjectRepositoryError(
      'validation',
      'Project manifest exceeds the supported size limit.',
    );
  }
  const totalLength = PROJECT_BUNDLE_HEADER_BYTES + manifestBytes.byteLength + binaryOffset;
  if (!Number.isSafeInteger(totalLength) || totalLength > MAX_PROJECT_BUNDLE_BYTES) {
    throw new ProjectRepositoryError(
      'validation',
      'Project bundle exceeds the supported size limit.',
    );
  }
  const output = new Uint8Array(totalLength);
  output.set(new TextEncoder().encode(PROJECT_BUNDLE_MAGIC), 0);
  const view = new DataView(output.buffer);
  view.setUint16(8, PROJECT_BUNDLE_FORMAT_VERSION, true);
  view.setUint16(10, 0, true);
  view.setUint32(12, manifestBytes.byteLength, true);
  view.setUint32(16, blockDescriptors.length, true);
  output.set(manifestBytes, PROJECT_BUNDLE_HEADER_BYTES);
  let writeOffset = PROJECT_BUNDLE_HEADER_BYTES + manifestBytes.byteLength;
  for (const bytes of blockBytes) {
    output.set(bytes, writeOffset);
    writeOffset += bytes.byteLength;
  }
  return output;
}

export function parseProjectBundle(
  bundle: Uint8Array | ArrayBuffer,
  options: ParseProjectBundleOptions = {},
): LandProject {
  return parseProjectDocumentBundle(bundle, options).project;
}

export function parseProjectDocumentBundle(
  bundle: Uint8Array | ArrayBuffer,
  options: ParseProjectBundleOptions = {},
): ProjectDocument {
  const bytes = bundle instanceof Uint8Array ? bundle : new Uint8Array(bundle);
  if (bytes.byteLength > MAX_PROJECT_BUNDLE_BYTES)
    throw integrityError('Project bundle exceeds the supported size limit.');
  if (bytes.byteLength < PROJECT_BUNDLE_HEADER_BYTES)
    throw integrityError('Project bundle is truncated before its fixed header.');
  const magic = new TextDecoder().decode(bytes.subarray(0, 7));
  if (magic !== PROJECT_BUNDLE_MAGIC)
    throw integrityError('Project bundle magic header is invalid.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(8, true);
  if (
    version !== LEGACY_PROJECT_BUNDLE_FORMAT_VERSION &&
    version !== PROJECT_BUNDLE_FORMAT_VERSION
  ) {
    throw new ProjectRepositoryError(
      'unsupported-version',
      `Project bundle format version ${version} is unsupported.`,
    );
  }
  if (view.getUint16(10, true) !== 0)
    throw integrityError('Project bundle uses unsupported header flags.');
  const manifestLength = view.getUint32(12, true);
  const declaredBlockCount = view.getUint32(16, true);
  if (manifestLength > MAX_PROJECT_MANIFEST_BYTES)
    throw integrityError('Project bundle manifest exceeds the supported size limit.');
  if (declaredBlockCount > MAX_PROJECT_BINARY_BLOCKS)
    throw integrityError('Project bundle declares too many binary blocks.');
  const binaryStart = PROJECT_BUNDLE_HEADER_BYTES + manifestLength;
  if (!Number.isSafeInteger(binaryStart) || binaryStart > bytes.byteLength)
    throw integrityError('Project bundle is truncated inside its manifest.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        bytes.subarray(PROJECT_BUNDLE_HEADER_BYTES, binaryStart),
      ),
    ) as unknown;
  } catch (error) {
    throw new ProjectRepositoryError('validation', 'Project bundle manifest is malformed.', error);
  }
  assertSafeManifestJson(parsed);
  const manifest = readManifest(parsed, version);
  if (manifest.blocks.length !== declaredBlockCount)
    throw integrityError('Project bundle block count does not match its manifest.');
  const descriptors = validateBlockDescriptors(
    manifest.blocks,
    bytes.byteLength - binaryStart,
    version,
  );
  verifyBlockFingerprints(descriptors, bytes, binaryStart);
  const attachmentCount =
    manifest.formatVersion === PROJECT_BUNDLE_FORMAT_VERSION
      ? manifest.attachmentContents.length
      : 0;
  const terrainManifests = validateTerrainBlockOwnership(
    manifest.project.terrainLayers,
    descriptors,
    attachmentCount,
  );
  const attachmentManifests =
    manifest.formatVersion === PROJECT_BUNDLE_FORMAT_VERSION
      ? validateAttachmentBlockOwnership(manifest.attachmentContents, manifest.project, descriptors)
      : [];
  validateRecordCollectionCounts(manifest.project);
  validateInterpolationManifestWorkBudget(terrainManifests);

  let terrainLayers: TerrainDataset[];
  let attachmentContents: AttachmentContent[];
  try {
    terrainLayers = terrainManifests.map((terrain) =>
      hydrateTerrain(terrain, descriptors, bytes, binaryStart, options.onBeforeTerrainHydration),
    );
    attachmentContents = attachmentManifests.map((content) => {
      options.onBeforeAttachmentHydration?.(content.contentId);
      const descriptor = descriptors.get(content.blockId);
      if (!descriptor) throw integrityError(`Attachment content ${content.contentId} is missing.`);
      return createAttachmentContent({
        contentId: content.contentId,
        sha256: content.sha256,
        bytes: blockSlice(bytes, binaryStart, descriptor),
      });
    });
  } catch (error) {
    if (error instanceof ProjectRepositoryError) throw error;
    throw new ProjectRepositoryError(
      'validation',
      error instanceof Error ? error.message : 'Project payload failed domain validation.',
      error,
    );
  }

  let project: LandProject;
  try {
    const migrated = migrateProjectRecord(
      { ...manifest.project, terrainLayers },
      options.migratedAt ?? manifest.exportedAt,
    );
    project = createLandProject(migrated as unknown as Parameters<typeof createLandProject>[0]);
  } catch (error) {
    if (error instanceof UnsupportedProjectVersionError)
      throw new ProjectRepositoryError('unsupported-version', error.message, error);
    throw new ProjectRepositoryError(
      'validation',
      error instanceof Error ? error.message : 'Project migration failed.',
      error,
    );
  }
  try {
    return createProjectDocument(
      manifest.formatVersion === LEGACY_PROJECT_BUNDLE_FORMAT_VERSION
        ? {
            documentId: project.id,
            project,
            attachmentContents: [],
            documentRevision: 0,
            parentContentFingerprint: null,
          }
        : { ...manifest.document, project, attachmentContents },
    );
  } catch (error) {
    throw new ProjectRepositoryError(
      'validation',
      error instanceof Error ? error.message : 'Project document failed domain validation.',
      error,
    );
  }
}

function validateInterpolationManifestWorkBudget(terrains: readonly TerrainManifest[]): void {
  for (const terrain of terrains) {
    if (!isRecord(terrain.provenance) || terrain.provenance.classification !== 'Derived') continue;
    const method = terrain.provenance.method;
    if (!isRecord(method) || !isRecord(method.parameters)) continue;
    if (
      method.name !== FOUR_NEIGHBOR_MEAN_METHOD_ID &&
      method.name !== NEAREST_VALID_CELL_METHOD_ID
    )
      continue;
    try {
      const request = normalizeInterpolationMethodRequest(method.name, method.parameters);
      assertInterpolationWorkSupported(request, terrain.width * terrain.height);
    } catch (error) {
      throw new ProjectRepositoryError(
        'validation',
        error instanceof Error
          ? error.message
          : `Terrain ${terrain.id} has an unsupported interpolation work request.`,
        error,
      );
    }
  }
}

function readManifest(value: unknown, headerVersion: number): ProjectBundleManifest {
  if (!isRecord(value))
    throw new ProjectRepositoryError('validation', 'Project bundle manifest must be an object.');
  if (
    Number.isInteger(value.formatVersion) &&
    (value.formatVersion as number) > PROJECT_BUNDLE_FORMAT_VERSION
  ) {
    throw new ProjectRepositoryError(
      'unsupported-version',
      `Project bundle format version ${String(value.formatVersion)} is unsupported.`,
    );
  }
  if (value.format !== 'land-terrain-workspace-project' || value.formatVersion !== headerVersion) {
    throw new ProjectRepositoryError(
      'validation',
      'Project bundle manifest format is unsupported or disagrees with its header.',
    );
  }
  if (typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt)))
    throw new ProjectRepositoryError('validation', 'Project bundle export timestamp is invalid.');
  if (!isRecord(value.project) || !Array.isArray(value.project.terrainLayers))
    throw new ProjectRepositoryError(
      'validation',
      'Project bundle is missing its project terrain list.',
    );
  if (!Array.isArray(value.blocks))
    throw new ProjectRepositoryError(
      'validation',
      'Project bundle is missing binary block descriptors.',
    );
  if (headerVersion === PROJECT_BUNDLE_FORMAT_VERSION) {
    if (!isRecord(value.document) || !Array.isArray(value.attachmentContents))
      throw new ProjectRepositoryError(
        'validation',
        'Project bundle v2 is missing document or attachment-content metadata.',
      );
    validateDocumentManifest(value.document);
  }
  return value as unknown as ProjectBundleManifest;
}

function validateDocumentManifest(value: Record<string, unknown>): void {
  if (typeof value.documentId !== 'string' || !value.documentId)
    throw integrityError('Project document ID is invalid.');
  if (!Number.isSafeInteger(value.documentRevision) || (value.documentRevision as number) < 0)
    throw integrityError('Project document revision is invalid.');
  if (value.parentContentFingerprint !== null) {
    if (typeof value.parentContentFingerprint !== 'string')
      throw integrityError('Project document parent fingerprint is invalid.');
    try {
      assertSha256(value.parentContentFingerprint, 'Project document parent fingerprint');
    } catch (error) {
      throw integrityError(
        error instanceof Error ? error.message : 'Project parent fingerprint is invalid.',
      );
    }
  }
  if (value.bundleFormatVersion !== PROJECT_BUNDLE_FORMAT_VERSION)
    throw integrityError('Project document metadata declares an unsupported bundle format.');
}

function validateBlockDescriptors(
  rawDescriptors: readonly unknown[],
  payloadLength: number,
  formatVersion: number,
): ReadonlyMap<string, BinaryBlockDescriptor> {
  const descriptors = new Map<string, BinaryBlockDescriptor>();
  const ranges: Array<{ start: number; end: number; id: string }> = [];
  for (const raw of rawDescriptors) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id)
      throw integrityError('Project bundle contains an invalid binary block descriptor.');
    if (descriptors.has(raw.id))
      throw integrityError(`Project bundle contains duplicate block ID ${raw.id}.`);
    const kind = raw.kind;
    const encoding = raw.encoding;
    const isTerrain = kind === 'elevations' || kind === 'no-data-mask';
    const isAttachment = kind === 'attachment-content';
    if (
      (!isTerrain && !isAttachment) ||
      (kind === 'elevations' && encoding !== 'float64-le') ||
      (kind === 'no-data-mask' && encoding !== 'uint8') ||
      (kind === 'attachment-content' && encoding !== 'raw') ||
      (isAttachment && formatVersion !== PROJECT_BUNDLE_FORMAT_VERSION) ||
      (isTerrain && (typeof raw.terrainLayerId !== 'string' || !raw.terrainLayerId)) ||
      (isTerrain && raw.contentId !== undefined) ||
      (isAttachment && (typeof raw.contentId !== 'string' || !raw.contentId)) ||
      (isAttachment && raw.terrainLayerId !== undefined) ||
      typeof raw.fingerprint !== 'string'
    ) {
      throw integrityError(`Project block ${raw.id} has invalid type metadata.`);
    }
    if (
      typeof raw.offset !== 'number' ||
      !Number.isSafeInteger(raw.offset) ||
      raw.offset < 0 ||
      typeof raw.byteLength !== 'number' ||
      !Number.isSafeInteger(raw.byteLength) ||
      raw.byteLength < 0 ||
      (isTerrain && raw.byteLength === 0)
    )
      throw integrityError(`Project block ${raw.id} has an invalid offset or byte length.`);
    const end = raw.offset + raw.byteLength;
    if (!Number.isSafeInteger(end) || end > payloadLength)
      throw integrityError(`Project block ${raw.id} extends beyond the bundle.`);
    const descriptor: BinaryBlockDescriptor = {
      id: raw.id,
      ...(isTerrain ? { terrainLayerId: raw.terrainLayerId as string } : {}),
      ...(isAttachment ? { contentId: raw.contentId as string } : {}),
      kind: kind as BlockKind,
      encoding: encoding as BlockEncoding,
      offset: raw.offset,
      byteLength: raw.byteLength,
      fingerprint: raw.fingerprint,
    };
    descriptors.set(raw.id, descriptor);
    ranges.push({ start: raw.offset, end, id: raw.id });
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
  let expectedOffset = 0;
  for (const range of ranges) {
    if (range.start < expectedOffset)
      throw integrityError(`Project block ${range.id} overlaps a preceding binary block.`);
    if (range.start > expectedOffset)
      throw integrityError(`Project bundle has an unowned payload gap before block ${range.id}.`);
    expectedOffset = range.end;
  }
  if (expectedOffset !== payloadLength)
    throw integrityError('Project bundle contains trailing or unowned binary payload bytes.');
  return descriptors;
}

function verifyBlockFingerprints(
  descriptors: ReadonlyMap<string, BinaryBlockDescriptor>,
  bundle: Uint8Array,
  binaryStart: number,
): void {
  for (const descriptor of descriptors.values()) {
    const block = blockSlice(bundle, binaryStart, descriptor);
    const actual =
      descriptor.kind === 'attachment-content' ? sha256Bytes(block) : fingerprintBytes(block);
    if (actual !== descriptor.fingerprint)
      throw integrityError(`Project block ${descriptor.id} failed its integrity fingerprint.`);
  }
}

function validateTerrainBlockOwnership(
  rawTerrains: readonly unknown[],
  descriptors: ReadonlyMap<string, BinaryBlockDescriptor>,
  attachmentContentCount: number,
): readonly TerrainManifest[] {
  if (rawTerrains.length > MAX_PROJECT_TERRAIN_LAYERS)
    throw integrityError(
      `Project bundle exceeds the ${MAX_PROJECT_TERRAIN_LAYERS}-terrain-layer limit.`,
    );
  const terrainIds = new Set<string>();
  const terrains: TerrainManifest[] = [];
  let aggregateCells = 0;
  for (const rawTerrain of rawTerrains) {
    if (
      !isRecord(rawTerrain) ||
      typeof rawTerrain.id !== 'string' ||
      !rawTerrain.id ||
      typeof rawTerrain.width !== 'number' ||
      typeof rawTerrain.height !== 'number' ||
      typeof rawTerrain.elevationBlockId !== 'string' ||
      !rawTerrain.elevationBlockId ||
      typeof rawTerrain.maskBlockId !== 'string' ||
      !rawTerrain.maskBlockId
    )
      throw integrityError('Project bundle contains an invalid terrain block manifest.');
    if (terrainIds.has(rawTerrain.id))
      throw integrityError(`Project bundle contains duplicate terrain ID ${rawTerrain.id}.`);
    terrainIds.add(rawTerrain.id);
    try {
      validateDimensions(rawTerrain.width, rawTerrain.height);
    } catch (error) {
      throw new ProjectRepositoryError(
        'validation',
        error instanceof Error ? error.message : 'Terrain dimensions are invalid.',
        error,
      );
    }
    aggregateCells += rawTerrain.width * rawTerrain.height;
    if (exceedsAggregateTerrainBudget(aggregateCells))
      throw integrityError(
        `Project terrain exceeds the aggregate decoded-cell limit of ${MAX_PROJECT_AGGREGATE_TERRAIN_CELLS.toLocaleString()}.`,
      );
    terrains.push(rawTerrain as unknown as TerrainManifest);
  }
  if (descriptors.size !== rawTerrains.length * 2 + attachmentContentCount) {
    throw integrityError(
      attachmentContentCount === 0
        ? 'Project bundle must contain exactly two binary blocks per terrain layer.'
        : 'Project bundle binary block ownership count is invalid.',
    );
  }
  const referencedBlocks = new Set<string>();
  for (const terrain of terrains) {
    const cellCount = terrain.width * terrain.height;
    const expectedBlocks = [
      {
        id: terrain.elevationBlockId,
        kind: 'elevations',
        encoding: 'float64-le',
        byteLength: cellCount * 8,
      },
      { id: terrain.maskBlockId, kind: 'no-data-mask', encoding: 'uint8', byteLength: cellCount },
    ] as const;
    for (const expected of expectedBlocks) {
      if (referencedBlocks.has(expected.id))
        throw integrityError(`Project block ${expected.id} is referenced more than once.`);
      const descriptor = descriptors.get(expected.id);
      if (!descriptor)
        throw integrityError(`Terrain ${terrain.id} is missing required block ${expected.id}.`);
      validateTerrainBlock(
        descriptor,
        terrain.id,
        expected.kind,
        expected.encoding,
        expected.byteLength,
      );
      referencedBlocks.add(expected.id);
    }
  }
  return terrains;
}

function validateAttachmentBlockOwnership(
  rawContents: readonly unknown[],
  project: ProjectManifest,
  descriptors: ReadonlyMap<string, BinaryBlockDescriptor>,
): readonly AttachmentContentManifest[] {
  if (rawContents.length > MAX_UNIQUE_EMBEDDED_ATTACHMENT_CONTENTS)
    throw integrityError('Project bundle contains too many unique attachment payloads.');
  const contents: AttachmentContentManifest[] = [];
  const contentIds = new Set<string>();
  const blockIds = new Set<string>();
  let aggregateBytes = 0;
  for (const raw of rawContents) {
    if (
      !isRecord(raw) ||
      typeof raw.contentId !== 'string' ||
      !raw.contentId ||
      typeof raw.sha256 !== 'string' ||
      typeof raw.blockId !== 'string' ||
      !raw.blockId ||
      !Number.isSafeInteger(raw.byteLength) ||
      (raw.byteLength as number) < 0
    )
      throw integrityError('Project bundle contains invalid attachment-content metadata.');
    try {
      assertSha256(raw.sha256, 'Attachment content SHA-256');
    } catch (error) {
      throw integrityError(
        error instanceof Error ? error.message : 'Attachment digest is invalid.',
      );
    }
    if (raw.contentId !== `sha256:${raw.sha256}`)
      throw integrityError('Attachment content ID is not bound to its SHA-256 digest.');
    if (contentIds.has(raw.contentId) || blockIds.has(raw.blockId))
      throw integrityError('Project bundle contains duplicate attachment content ownership.');
    const descriptor = descriptors.get(raw.blockId);
    if (
      !descriptor ||
      descriptor.kind !== 'attachment-content' ||
      descriptor.encoding !== 'raw' ||
      descriptor.contentId !== raw.contentId ||
      descriptor.byteLength !== raw.byteLength ||
      descriptor.fingerprint !== raw.sha256
    )
      throw integrityError(`Attachment content ${raw.contentId} has an invalid block descriptor.`);
    aggregateBytes += raw.byteLength as number;
    if (
      !Number.isSafeInteger(aggregateBytes) ||
      aggregateBytes > MAX_AGGREGATE_EMBEDDED_ATTACHMENT_BYTES
    )
      throw integrityError('Project bundle exceeds the aggregate embedded attachment-byte limit.');
    contentIds.add(raw.contentId);
    blockIds.add(raw.blockId);
    contents.push(raw as unknown as AttachmentContentManifest);
  }
  if (!Array.isArray(project.attachments))
    throw integrityError('Project attachments collection must be an array.');
  const referenced = new Set<string>();
  for (const rawAttachment of project.attachments) {
    if (!isRecord(rawAttachment))
      throw integrityError('Project bundle contains invalid attachment metadata.');
    if (rawAttachment.storageKind !== 'embedded') continue;
    if (
      typeof rawAttachment.contentId !== 'string' ||
      typeof rawAttachment.sha256 !== 'string' ||
      !Number.isSafeInteger(rawAttachment.byteSize)
    )
      throw integrityError('Embedded attachment metadata is incomplete.');
    const content = contents.find((candidate) => candidate.contentId === rawAttachment.contentId);
    if (
      !content ||
      content.sha256 !== rawAttachment.sha256 ||
      content.byteLength !== rawAttachment.byteSize
    )
      throw integrityError(
        `Embedded attachment ${String(rawAttachment.id)} does not resolve exactly.`,
      );
    referenced.add(content.contentId);
  }
  for (const content of contents)
    if (!referenced.has(content.contentId))
      throw integrityError(`Attachment content ${content.contentId} is unowned.`);
  for (const descriptor of descriptors.values())
    if (descriptor.kind === 'attachment-content' && !blockIds.has(descriptor.id))
      throw integrityError(`Attachment block ${descriptor.id} is unowned.`);
  return contents;
}

function hydrateTerrain(
  terrain: TerrainManifest,
  descriptors: ReadonlyMap<string, BinaryBlockDescriptor>,
  bundle: Uint8Array,
  binaryStart: number,
  onBeforeHydration?: (terrainId: string) => void,
): TerrainDataset {
  validateDimensions(terrain.width, terrain.height);
  const cellCount = terrain.width * terrain.height;
  const elevationDescriptor = descriptors.get(terrain.elevationBlockId);
  const maskDescriptor = descriptors.get(terrain.maskBlockId);
  if (!elevationDescriptor || !maskDescriptor)
    throw integrityError(`Terrain ${terrain.id} is missing a required binary block.`);
  validateTerrainBlock(elevationDescriptor, terrain.id, 'elevations', 'float64-le', cellCount * 8);
  validateTerrainBlock(maskDescriptor, terrain.id, 'no-data-mask', 'uint8', cellCount);
  onBeforeHydration?.(terrain.id);
  const elevationBytes = blockSlice(bundle, binaryStart, elevationDescriptor);
  const maskBytes = blockSlice(bundle, binaryStart, maskDescriptor);
  const elevations = new Array<number>(cellCount);
  const elevationView = new DataView(
    elevationBytes.buffer,
    elevationBytes.byteOffset,
    elevationBytes.byteLength,
  );
  for (let index = 0; index < cellCount; index += 1)
    elevations[index] = elevationView.getFloat64(index * 8, true);
  const mask = Array.from(maskBytes, (value, index) => {
    if (value !== 0 && value !== 1)
      throw integrityError(`Terrain ${terrain.id} mask cell ${index} is not 0 or 1.`);
    return value === 1;
  });
  const {
    elevationBlockId: _elevationBlockId,
    maskBlockId: _maskBlockId,
    noData,
    ...metadata
  } = terrain;
  void _elevationBlockId;
  void _maskBlockId;
  return createTerrainDataset({ ...metadata, elevations, noData: { ...noData, mask } });
}

function validateTerrainBlock(
  descriptor: BinaryBlockDescriptor,
  terrainId: string,
  kind: 'elevations' | 'no-data-mask',
  encoding: 'float64-le' | 'uint8',
  expectedLength: number,
): void {
  if (
    descriptor.terrainLayerId !== terrainId ||
    descriptor.kind !== kind ||
    descriptor.encoding !== encoding ||
    descriptor.byteLength !== expectedLength
  )
    throw integrityError(`Terrain ${terrainId} has an invalid ${kind} block descriptor.`);
}

function blockSlice(
  bundle: Uint8Array,
  binaryStart: number,
  descriptor: BinaryBlockDescriptor,
): Uint8Array {
  return bundle.subarray(
    binaryStart + descriptor.offset,
    binaryStart + descriptor.offset + descriptor.byteLength,
  );
}

function encodeElevations(elevations: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(elevations.length * 8);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < elevations.length; index += 1)
    view.setFloat64(index * 8, elevations[index], true);
  return bytes;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortForStableJson(value));
}

function validateAggregateTerrainBudget(
  terrains: readonly Pick<TerrainDataset, 'width' | 'height'>[],
): void {
  let aggregateCells = 0;
  for (const terrain of terrains) {
    aggregateCells += terrain.width * terrain.height;
    if (exceedsAggregateTerrainBudget(aggregateCells))
      throw new ProjectRepositoryError(
        'validation',
        `Project terrain exceeds the aggregate decoded-cell limit of ${MAX_PROJECT_AGGREGATE_TERRAIN_CELLS.toLocaleString()}.`,
      );
  }
}

function exceedsAggregateTerrainBudget(cellCount: number): boolean {
  return (
    !Number.isSafeInteger(cellCount) ||
    cellCount > MAX_PROJECT_AGGREGATE_TERRAIN_CELLS ||
    cellCount * ESTIMATED_DECODED_BYTES_PER_TERRAIN_CELL > MAX_PROJECT_DECODED_TERRAIN_BYTES
  );
}

function validateRecordCollectionCounts(project: ProjectManifest): void {
  for (const [key, label] of [
    ['parcels', 'parcels'],
    ['observations', 'observations'],
    ['notes', 'notes'],
    ['workItems', 'work items'],
    ['attachments', 'attachments'],
    ['terrainAcquisitions', 'terrain acquisitions'],
    ['terrainVerifications', 'terrain verifications'],
  ] as const) {
    const value = project[key];
    if (value !== undefined && !Array.isArray(value))
      throw integrityError(`Project ${label} collection must be an array.`);
    if (Array.isArray(value) && value.length > MAX_PROJECT_RECORDS_PER_COLLECTION)
      throw integrityError(
        `Project ${label} exceeds the ${MAX_PROJECT_RECORDS_PER_COLLECTION.toLocaleString()}-record limit.`,
      );
  }
}

function assertSafeManifestJson(root: unknown): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      for (const entry of value) stack.push(entry);
      continue;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new ProjectRepositoryError(
        'validation',
        'Project bundle manifest contains a non-plain object.',
      );
    for (const [key, entry] of Object.entries(value)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor')
        throw new ProjectRepositoryError(
          'validation',
          `Project bundle manifest contains forbidden object key ${key}.`,
        );
      stack.push(entry);
    }
  }
}

function sortForStableJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortForStableJson);
  if (!isRecord(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortForStableJson(value[key]);
  return sorted;
}

function integrityError(message: string): ProjectRepositoryError {
  return new ProjectRepositoryError('integrity', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function bundleSchemaVersion(): number {
  return LAND_PROJECT_SCHEMA_VERSION;
}
