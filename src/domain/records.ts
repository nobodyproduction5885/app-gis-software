import type { ProvenanceClassification } from './provenance';
import {
  assertIsoTimestamp,
  assertNonEmptyText,
  copyAndFreezeJson,
  normalizeOptionalText,
  normalizeTags,
} from './immutable';
import { PROJECT_SPATIAL_REFERENCE_ID } from './spatialReference';
import { assertSha256 } from './sha256';

export type IdFactory = () => string;
export type Clock = () => string;

export interface DomainFactories {
  readonly id?: IdFactory;
  readonly clock?: Clock;
}

export type ObservationType =
  'soil' | 'ecosystem' | 'water' | 'wildlife' | 'vegetation' | 'infrastructure' | 'other';

export type WorkItemStatus = 'planned' | 'in-progress' | 'blocked' | 'completed' | 'cancelled';
export type WorkItemPriority = 'low' | 'normal' | 'high' | 'urgent';
export type LinkedRecordType =
  'parcel' | 'note' | 'observation' | 'work-item' | 'operational-feature' | 'project';

export interface OperationalFeatureRecordTarget {
  readonly kind: 'operational-feature';
  readonly id: string;
}

interface RecordIdentity {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Note extends RecordIdentity {
  readonly title: string;
  readonly content: string;
  readonly occurredAt: string;
  readonly tags: readonly string[];
  readonly parcelId?: string;
  readonly target?: OperationalFeatureRecordTarget;
}

export interface Observation extends RecordIdentity {
  readonly provenance: Extract<ProvenanceClassification, 'Observed'>;
  readonly observationType: ObservationType;
  readonly title: string;
  readonly content: string;
  readonly observedAt: string;
  readonly coordinates?: readonly [number, number];
  readonly spatialReferenceId?: typeof PROJECT_SPATIAL_REFERENCE_ID;
  readonly parcelId?: string;
  readonly target?: OperationalFeatureRecordTarget;
  readonly tags: readonly string[];
}

export interface WorkItem extends RecordIdentity {
  readonly title: string;
  readonly description: string;
  readonly status: WorkItemStatus;
  readonly priority: WorkItemPriority;
  readonly dueAt?: string;
  readonly completedAt?: string;
  readonly parcelId?: string;
  readonly target?: OperationalFeatureRecordTarget;
  readonly tags: readonly string[];
}

interface AttachmentMetadataBase extends RecordIdentity {
  readonly filename: string;
  readonly mediaType: string;
  readonly byteSize: number;
  readonly description?: string;
  readonly linkedRecord: {
    readonly type: LinkedRecordType;
    readonly id: string;
  };
}

export interface EmbeddedAttachmentMetadata extends AttachmentMetadataBase {
  readonly storageKind: 'embedded';
  readonly contentId: string;
  readonly sha256: string;
  readonly referenceLocation?: never;
}

export interface ReferenceOnlyAttachmentMetadata extends AttachmentMetadataBase {
  readonly storageKind: 'reference-only';
  readonly referenceLocation?: string;
}

export type AttachmentMetadata = EmbeddedAttachmentMetadata | ReferenceOnlyAttachmentMetadata;

export type NoteInput = Omit<Note, keyof RecordIdentity | 'tags'> &
  Partial<RecordIdentity> & { readonly tags?: readonly string[] };
export type ObservationInput = Omit<Observation, keyof RecordIdentity | 'tags' | 'provenance'> &
  Partial<RecordIdentity> & { readonly tags?: readonly string[] };
export type WorkItemInput = Omit<WorkItem, keyof RecordIdentity | 'tags'> &
  Partial<RecordIdentity> & { readonly tags?: readonly string[] };
export type AttachmentMetadataInput =
  | (Omit<ReferenceOnlyAttachmentMetadata, keyof RecordIdentity | 'storageKind'> &
      Partial<RecordIdentity> & { readonly storageKind?: 'reference-only' })
  | (Omit<EmbeddedAttachmentMetadata, keyof RecordIdentity> & Partial<RecordIdentity>);

export function createNote(input: NoteInput, factories: DomainFactories = {}): Note {
  const identity = recordIdentity(input, factories);
  const occurredAt = assertIsoTimestamp(input.occurredAt, 'Note date/time');
  return copyAndFreezeJson({
    ...identity,
    title: assertNonEmptyText(input.title, 'Note title', 200),
    content: assertNonEmptyText(input.content, 'Note content', 100_000),
    occurredAt,
    tags: normalizeTags(input.tags),
    ...(input.parcelId ? { parcelId: assertIdentifier(input.parcelId, 'Parcel ID') } : {}),
    ...(input.target ? { target: normalizeOperationalFeatureTarget(input.target) } : {}),
  });
}

export function createObservation(
  input: ObservationInput,
  factories: DomainFactories = {},
): Observation {
  const identity = recordIdentity(input, factories);
  const observationTypes: readonly ObservationType[] = [
    'soil',
    'ecosystem',
    'water',
    'wildlife',
    'vegetation',
    'infrastructure',
    'other',
  ];
  if (!observationTypes.includes(input.observationType)) {
    throw new Error(`Unsupported observation type: ${String(input.observationType)}.`);
  }

  let coordinates: readonly [number, number] | undefined;
  if (input.coordinates) {
    if (
      input.coordinates.length !== 2 ||
      !Number.isFinite(input.coordinates[0]) ||
      !Number.isFinite(input.coordinates[1])
    ) {
      throw new Error('Observation coordinates must contain two finite project-coordinate values.');
    }
    coordinates = Object.freeze([input.coordinates[0], input.coordinates[1]]);
  }
  if (!coordinates && input.spatialReferenceId) {
    throw new Error('Observation spatial-reference ID requires coordinates.');
  }
  if (
    input.spatialReferenceId !== undefined &&
    input.spatialReferenceId !== PROJECT_SPATIAL_REFERENCE_ID
  ) {
    throw new Error(`Observation spatial-reference ID must be ${PROJECT_SPATIAL_REFERENCE_ID}.`);
  }

  return copyAndFreezeJson({
    ...identity,
    provenance: 'Observed' as const,
    observationType: input.observationType,
    title: assertNonEmptyText(input.title, 'Observation title', 200),
    content: assertNonEmptyText(input.content, 'Observation content', 100_000),
    observedAt: assertIsoTimestamp(input.observedAt, 'Observed date/time'),
    ...(coordinates ? { coordinates } : {}),
    ...(coordinates
      ? { spatialReferenceId: input.spatialReferenceId ?? PROJECT_SPATIAL_REFERENCE_ID }
      : {}),
    ...(input.parcelId ? { parcelId: assertIdentifier(input.parcelId, 'Parcel ID') } : {}),
    ...(input.target ? { target: normalizeOperationalFeatureTarget(input.target) } : {}),
    tags: normalizeTags(input.tags),
  });
}

export function createWorkItem(input: WorkItemInput, factories: DomainFactories = {}): WorkItem {
  const identity = recordIdentity(input, factories);
  const statuses: readonly WorkItemStatus[] = [
    'planned',
    'in-progress',
    'blocked',
    'completed',
    'cancelled',
  ];
  const priorities: readonly WorkItemPriority[] = ['low', 'normal', 'high', 'urgent'];
  if (!statuses.includes(input.status)) {
    throw new Error(`Unsupported work-item status: ${String(input.status)}.`);
  }
  if (!priorities.includes(input.priority)) {
    throw new Error(`Unsupported work-item priority: ${String(input.priority)}.`);
  }
  if (input.status === 'completed' && !input.completedAt) {
    throw new Error('Completed work items require a completed timestamp.');
  }
  if (input.status !== 'completed' && input.completedAt) {
    throw new Error('Only completed work items may have a completed timestamp.');
  }

  return copyAndFreezeJson({
    ...identity,
    title: assertNonEmptyText(input.title, 'Work-item title', 200),
    description: normalizeOptionalText(input.description, 'Work-item description', 100_000) ?? '',
    status: input.status,
    priority: input.priority,
    ...(input.dueAt ? { dueAt: assertIsoTimestamp(input.dueAt, 'Due date/time') } : {}),
    ...(input.completedAt
      ? { completedAt: assertIsoTimestamp(input.completedAt, 'Completed date/time') }
      : {}),
    ...(input.parcelId ? { parcelId: assertIdentifier(input.parcelId, 'Parcel ID') } : {}),
    ...(input.target ? { target: normalizeOperationalFeatureTarget(input.target) } : {}),
    tags: normalizeTags(input.tags),
  });
}

export function createAttachmentMetadata(
  input: AttachmentMetadataInput,
  factories: DomainFactories = {},
): AttachmentMetadata {
  const identity = recordIdentity(input, factories);
  const linkedTypes: readonly LinkedRecordType[] = [
    'parcel',
    'note',
    'observation',
    'work-item',
    'operational-feature',
    'project',
  ];
  if (!linkedTypes.includes(input.linkedRecord.type)) {
    throw new Error(`Unsupported attachment link type: ${String(input.linkedRecord.type)}.`);
  }
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 0) {
    throw new Error('Attachment byte size must be a non-negative safe integer.');
  }

  const storageKind = input.storageKind ?? 'reference-only';
  if (storageKind !== 'embedded' && storageKind !== 'reference-only') {
    throw new Error(`Unsupported attachment storage kind: ${String(storageKind)}.`);
  }
  const common = {
    ...identity,
    filename: assertNonEmptyText(input.filename, 'Attachment filename', 500),
    mediaType: assertNonEmptyText(input.mediaType, 'Attachment media type', 200),
    byteSize: input.byteSize,
    ...(normalizeOptionalText(input.description, 'Attachment description', 10_000)
      ? {
          description: normalizeOptionalText(input.description, 'Attachment description', 10_000),
        }
      : {}),
    linkedRecord: {
      type: input.linkedRecord.type,
      id: assertIdentifier(input.linkedRecord.id, 'Linked record ID'),
    },
  };

  if (storageKind === 'embedded') {
    const embedded = input as Extract<
      AttachmentMetadataInput,
      { readonly storageKind: 'embedded' }
    >;
    const sha256 = assertSha256(embedded.sha256, 'Attachment SHA-256');
    const contentId = assertIdentifier(embedded.contentId, 'Attachment content ID');
    if (contentId !== `sha256:${sha256}`) {
      throw new Error('Attachment content ID must be exactly bound to its SHA-256 digest.');
    }
    if ('referenceLocation' in input && input.referenceLocation !== undefined) {
      throw new Error('Embedded attachments cannot retain a reference location.');
    }
    return copyAndFreezeJson({ ...common, storageKind: 'embedded' as const, contentId, sha256 });
  }

  return copyAndFreezeJson({
    ...common,
    storageKind: 'reference-only' as const,
    ...(normalizeOptionalText(input.referenceLocation, 'Reference location', 2_000)
      ? {
          referenceLocation: normalizeOptionalText(
            input.referenceLocation,
            'Reference location',
            2_000,
          ),
        }
      : {}),
  });
}

export function assertIdentifier(value: string, label: string): string {
  const id = value.trim();
  if (!id || id.length > 200) {
    throw new Error(`${label} must contain between 1 and 200 characters.`);
  }
  return id;
}

function normalizeOperationalFeatureTarget(value: unknown): OperationalFeatureRecordTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Record target must be an operational-feature kind/ID object.');
  }
  const target = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(target).sort();
  if (keys.length !== 2 || keys[0] !== 'id' || keys[1] !== 'kind') {
    throw new Error('Record target must contain exactly kind and id.');
  }
  if (target.kind !== 'operational-feature') {
    throw new Error(`Unsupported record target kind: ${String(target.kind)}.`);
  }
  if (typeof target.id !== 'string') {
    throw new Error('Operational-feature target ID must be text.');
  }
  return Object.freeze({
    kind: 'operational-feature',
    id: assertIdentifier(target.id, 'Operational feature target ID'),
  });
}

function recordIdentity(
  input: Partial<RecordIdentity>,
  factories: DomainFactories,
): RecordIdentity {
  const timestamp = input.createdAt ?? factories.clock?.() ?? new Date().toISOString();
  const createdAt = assertIsoTimestamp(timestamp, 'Created timestamp');
  const updatedAt = assertIsoTimestamp(
    input.updatedAt ?? factories.clock?.() ?? timestamp,
    'Updated timestamp',
  );
  if (Date.parse(updatedAt) < Date.parse(createdAt)) {
    throw new Error('Updated timestamp cannot be earlier than created timestamp.');
  }
  const id = assertIdentifier(input.id ?? factories.id?.() ?? defaultId(), 'Record ID');
  return Object.freeze({ id, createdAt, updatedAt });
}

function defaultId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `local-${Date.now().toString(36)}-${Math.floor(Math.random() * 0x1_0000_0000).toString(36)}`;
}
