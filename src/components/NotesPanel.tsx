import { useMemo, useState, type FormEvent } from 'react';
import styled from 'styled-components';
import type {
  Note,
  Observation,
  ObservationType,
  WorkItem,
  WorkItemPriority,
  WorkItemStatus,
} from '../domain/records';
import { useProjectActions, useProjectState } from '../state/ProjectContext';
import AttachmentMetadataSection from './AttachmentMetadataSection';

const Panel = styled.section`
  width: 100%;
  height: 100%;
  padding: 26px;
  overflow-y: auto;
  background: #171a1d;
`;

const Header = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: end;
  gap: 14px;
  margin-bottom: 18px;

  p {
    margin-top: 5px;
    color: #aebbc5;
  }
`;

const Button = styled.button`
  min-width: auto;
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

const Controls = styled.div`
  display: flex;
  gap: 8px;
  flex-wrap: wrap;

  input,
  select {
    min-height: 40px;
    padding: 8px;
    border: 1px solid #626d76;
    border-radius: 6px;
    background: #24282c;
    color: #fff;
  }
`;

const AddButtons = styled(Controls)`
  margin-bottom: 16px;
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

  textarea {
    min-height: 95px;
  }
`;

const RecordGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 14px;
`;

const Card = styled.article`
  padding: 16px;
  border: 1px solid #3f474e;
  border-top: 4px solid #4a9eff;
  border-radius: 8px;
  background: #24282c;

  h3 {
    margin-bottom: 8px;
  }

  p {
    margin: 5px 0;
    color: #c2ccd3;
    line-height: 1.45;
  }
`;

const Actions = styled.div`
  display: flex;
  gap: 8px;
  margin-top: 12px;
`;

const Empty = styled.div`
  padding: 22px;
  border: 1px dashed #626d76;
  border-radius: 8px;
  color: #c2ccd3;
`;

type RecordKind = 'note' | 'observation' | 'work-item';

interface RecordDraft {
  readonly kind: RecordKind;
  readonly title: string;
  readonly content: string;
  readonly dateTime: string;
  readonly parcelId: string;
  readonly operationalFeatureId: string;
  readonly tags: string;
  readonly observationType: ObservationType;
  readonly status: WorkItemStatus;
  readonly priority: WorkItemPriority;
  readonly dueAt: string;
}

interface DisplayRecord {
  readonly kind: RecordKind;
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly date: string;
  readonly parcelId?: string;
  readonly operationalFeatureId?: string;
  readonly tags: readonly string[];
  readonly source: Note | Observation | WorkItem;
}

const NotesPanel = () => {
  const { project } = useProjectState();
  const actions = useProjectActions();
  const [draft, setDraft] = useState<RecordDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [parcelFilter, setParcelFilter] = useState('');
  const [recordKindFilter, setRecordKindFilter] = useState<'all' | RecordKind>('all');
  const [operationalLayerFilter, setOperationalLayerFilter] = useState('');
  const [operationalFeatureFilter, setOperationalFeatureFilter] = useState('');
  const [operationalCategoryFilter, setOperationalCategoryFilter] = useState('');
  const [operationalStatusFilter, setOperationalStatusFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');

  const records = useMemo(() => {
    if (!project) return [];
    const all: DisplayRecord[] = [
      ...project.notes.map((note) => ({
        kind: 'note' as const,
        id: note.id,
        title: note.title,
        content: note.content,
        date: note.occurredAt,
        parcelId: note.parcelId,
        operationalFeatureId: note.target?.id,
        tags: note.tags,
        source: note,
      })),
      ...project.observations.map((observation) => ({
        kind: 'observation' as const,
        id: observation.id,
        title: observation.title,
        content: observation.content,
        date: observation.observedAt,
        parcelId: observation.parcelId,
        operationalFeatureId: observation.target?.id,
        tags: observation.tags,
        source: observation,
      })),
      ...project.workItems.map((workItem) => ({
        kind: 'work-item' as const,
        id: workItem.id,
        title: workItem.title,
        content: workItem.description,
        date: workItem.dueAt ?? workItem.updatedAt,
        parcelId: workItem.parcelId,
        operationalFeatureId: workItem.target?.id,
        tags: workItem.tags,
        source: workItem,
      })),
    ];
    const query = filter.trim().toLowerCase();
    const tagQuery = tagFilter.trim().toLowerCase();
    return all
      .filter((record) => !parcelFilter || record.parcelId === parcelFilter)
      .filter((record) => recordKindFilter === 'all' || record.kind === recordKindFilter)
      .filter(
        (record) =>
          !operationalFeatureFilter || record.operationalFeatureId === operationalFeatureFilter,
      )
      .filter((record) => {
        if (!operationalLayerFilter && !operationalCategoryFilter && !operationalStatusFilter) {
          return true;
        }
        const feature = project.operationalFeatures.find(
          (candidate) => candidate.id === record.operationalFeatureId,
        );
        return Boolean(
          feature &&
          (!operationalLayerFilter || feature.layerId === operationalLayerFilter) &&
          (!operationalCategoryFilter || feature.category === operationalCategoryFilter) &&
          (!operationalStatusFilter || feature.status === operationalStatusFilter),
        );
      })
      .filter(
        (record) => !tagQuery || record.tags.some((tag) => tag.toLowerCase().includes(tagQuery)),
      )
      .filter((record) =>
        [record.kind, record.title, record.content, ...record.tags]
          .join(' ')
          .toLowerCase()
          .includes(query),
      )
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [
    filter,
    operationalCategoryFilter,
    operationalFeatureFilter,
    operationalLayerFilter,
    operationalStatusFilter,
    parcelFilter,
    project,
    recordKindFilter,
    tagFilter,
  ]);

  if (!project) {
    return (
      <Panel>
        <h2>Notes, observations, and work</h2>
        <Empty>Create or open a project before adding land records.</Empty>
      </Panel>
    );
  }

  const beginAdd = (kind: RecordKind) => {
    setEditingId(null);
    setDraft(
      emptyDraft(
        kind,
        project.settings.selectedParcelId ?? '',
        project.settings.selectedOperationalFeatureId ?? '',
      ),
    );
  };

  const beginEdit = (record: DisplayRecord) => {
    setEditingId(record.id);
    if (record.kind === 'note') {
      const note = record.source as Note;
      setDraft({
        ...emptyDraft('note', note.parcelId ?? '', note.target?.id ?? ''),
        title: note.title,
        content: note.content,
        dateTime: toDateTimeLocal(note.occurredAt),
        tags: note.tags.join(', '),
      });
    } else if (record.kind === 'observation') {
      const observation = record.source as Observation;
      setDraft({
        ...emptyDraft('observation', observation.parcelId ?? '', observation.target?.id ?? ''),
        title: observation.title,
        content: observation.content,
        dateTime: toDateTimeLocal(observation.observedAt),
        tags: observation.tags.join(', '),
        observationType: observation.observationType,
      });
    } else {
      const work = record.source as WorkItem;
      setDraft({
        ...emptyDraft('work-item', work.parcelId ?? '', work.target?.id ?? ''),
        title: work.title,
        content: work.description,
        tags: work.tags.join(', '),
        status: work.status,
        priority: work.priority,
        dueAt: work.dueAt ? toDateTimeLocal(work.dueAt) : '',
      });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    try {
      const parcelId = draft.parcelId || undefined;
      const target = draft.operationalFeatureId
        ? ({ kind: 'operational-feature', id: draft.operationalFeatureId } as const)
        : undefined;
      const tags = splitTags(draft.tags);
      if (draft.kind === 'note') {
        const input = {
          title: draft.title,
          content: draft.content,
          occurredAt: new Date(draft.dateTime).toISOString(),
          parcelId,
          target,
          tags,
        };
        if (editingId) actions.updateNote(editingId, input);
        else actions.addNote(input);
      } else if (draft.kind === 'observation') {
        const input = {
          observationType: draft.observationType,
          title: draft.title,
          content: draft.content,
          observedAt: new Date(draft.dateTime).toISOString(),
          parcelId,
          target,
          tags,
        };
        if (editingId) actions.updateObservation(editingId, input);
        else actions.addObservation(input);
      } else {
        const existing = editingId
          ? project.workItems.find((work) => work.id === editingId)
          : undefined;
        const input = {
          title: draft.title,
          description: draft.content,
          status: draft.status,
          priority: draft.priority,
          dueAt: draft.dueAt ? new Date(draft.dueAt).toISOString() : undefined,
          completedAt:
            draft.status === 'completed'
              ? (existing?.completedAt ?? new Date().toISOString())
              : undefined,
          parcelId,
          target,
          tags,
        };
        if (editingId) actions.updateWorkItem(editingId, input);
        else actions.addWorkItem(input);
      }
      setDraft(null);
      setEditingId(null);
    } catch (error) {
      actions.reportError(error, 'Land record validation failed.');
    }
  };

  const remove = (record: DisplayRecord) => {
    if (!window.confirm(`Delete "${record.title}"?`)) return;
    if (record.kind === 'note') actions.deleteNote(record.id);
    else if (record.kind === 'observation') actions.deleteObservation(record.id);
    else actions.deleteWorkItem(record.id);
  };

  return (
    <Panel aria-labelledby="records-heading">
      <Header>
        <div>
          <h2 id="records-heading">Notes, observations, and work items</h2>
          <p>Observations are user-entered and explicitly labeled Observed.</p>
        </div>
        <Controls>
          <input
            aria-label="Filter records"
            placeholder="Filter records"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <select
            aria-label="Filter records by parcel"
            value={parcelFilter}
            onChange={(event) => setParcelFilter(event.target.value)}
          >
            <option value="">All parcels</option>
            {project.parcels.map((parcel) => (
              <option key={parcel.id} value={parcel.id}>
                {parcel.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter records by record type"
            value={recordKindFilter}
            onChange={(event) => setRecordKindFilter(event.target.value as 'all' | RecordKind)}
          >
            <option value="all">All record types</option>
            <option value="note">Notes</option>
            <option value="observation">Observations</option>
            <option value="work-item">Work items</option>
          </select>
          <select
            aria-label="Filter records by operational layer"
            value={operationalLayerFilter}
            onChange={(event) => {
              setOperationalLayerFilter(event.target.value);
              setOperationalFeatureFilter('');
            }}
          >
            <option value="">All operational layers</option>
            {project.operationalFeatureLayers.map((layer) => (
              <option key={layer.id} value={layer.id}>
                {layer.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter records by operational feature"
            value={operationalFeatureFilter}
            onChange={(event) => setOperationalFeatureFilter(event.target.value)}
          >
            <option value="">All operational features</option>
            {project.operationalFeatures
              .filter(
                (feature) => !operationalLayerFilter || feature.layerId === operationalLayerFilter,
              )
              .map((feature) => (
                <option key={feature.id} value={feature.id}>
                  {feature.name}
                </option>
              ))}
          </select>
          <select
            aria-label="Filter records by operational category"
            value={operationalCategoryFilter}
            onChange={(event) => setOperationalCategoryFilter(event.target.value)}
          >
            <option value="">All operational categories</option>
            {[...new Set(project.operationalFeatures.map((feature) => feature.category))]
              .sort()
              .map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
          </select>
          <select
            aria-label="Filter records by operational status"
            value={operationalStatusFilter}
            onChange={(event) => setOperationalStatusFilter(event.target.value)}
          >
            <option value="">All operational statuses</option>
            <option value="planned">Planned</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="archived">Archived</option>
          </select>
          <input
            aria-label="Filter records by tag"
            placeholder="Tag contains"
            value={tagFilter}
            onChange={(event) => setTagFilter(event.target.value)}
          />
        </Controls>
      </Header>

      <AddButtons>
        <PrimaryButton type="button" onClick={() => beginAdd('note')}>
          Add Note
        </PrimaryButton>
        <PrimaryButton type="button" onClick={() => beginAdd('observation')}>
          Add Observation
        </PrimaryButton>
        <PrimaryButton type="button" onClick={() => beginAdd('work-item')}>
          Add Work Item
        </PrimaryButton>
      </AddButtons>

      {draft ? (
        <Form aria-label={`${editingId ? 'Edit' : 'Add'} ${draft.kind}`} onSubmit={submit}>
          <h3>
            {editingId ? 'Edit' : 'Add'} {recordKindLabel(draft.kind)}
          </h3>
          <label htmlFor="record-title">Title</label>
          <input
            id="record-title"
            required
            value={draft.title}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
          <label htmlFor="record-content">
            {draft.kind === 'work-item' ? 'Description' : 'Content'}
          </label>
          <textarea
            id="record-content"
            required
            value={draft.content}
            onChange={(event) => setDraft({ ...draft, content: event.target.value })}
          />
          {draft.kind !== 'work-item' ? (
            <>
              <label htmlFor="record-date">
                {draft.kind === 'observation' ? 'Observed date/time' : 'Note date/time'}
              </label>
              <input
                id="record-date"
                type="datetime-local"
                required
                value={draft.dateTime}
                onChange={(event) => setDraft({ ...draft, dateTime: event.target.value })}
              />
            </>
          ) : null}
          {draft.kind === 'observation' ? (
            <>
              <label htmlFor="observation-type">Observation type</label>
              <select
                id="observation-type"
                value={draft.observationType}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    observationType: event.target.value as ObservationType,
                  })
                }
              >
                {[
                  'soil',
                  'ecosystem',
                  'water',
                  'wildlife',
                  'vegetation',
                  'infrastructure',
                  'other',
                ].map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          {draft.kind === 'work-item' ? (
            <>
              <label htmlFor="work-status">Status</label>
              <select
                id="work-status"
                value={draft.status}
                onChange={(event) =>
                  setDraft({ ...draft, status: event.target.value as WorkItemStatus })
                }
              >
                {['planned', 'in-progress', 'blocked', 'completed', 'cancelled'].map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
              <label htmlFor="work-priority">Priority</label>
              <select
                id="work-priority"
                value={draft.priority}
                onChange={(event) =>
                  setDraft({ ...draft, priority: event.target.value as WorkItemPriority })
                }
              >
                {['low', 'normal', 'high', 'urgent'].map((priority) => (
                  <option key={priority} value={priority}>
                    {priority}
                  </option>
                ))}
              </select>
              <label htmlFor="work-due">Due date/time (optional)</label>
              <input
                id="work-due"
                type="datetime-local"
                value={draft.dueAt}
                onChange={(event) => setDraft({ ...draft, dueAt: event.target.value })}
              />
            </>
          ) : null}
          <label htmlFor="record-parcel">Linked parcel (optional)</label>
          <select
            id="record-parcel"
            value={draft.parcelId}
            onChange={(event) => setDraft({ ...draft, parcelId: event.target.value })}
          >
            <option value="">No parcel link</option>
            {project.parcels.map((parcel) => (
              <option key={parcel.id} value={parcel.id}>
                {parcel.name}
              </option>
            ))}
          </select>
          <label htmlFor="record-tags">Tags (comma separated)</label>
          <label htmlFor="record-operational-feature">Linked operational feature (optional)</label>
          <select
            id="record-operational-feature"
            value={draft.operationalFeatureId}
            onChange={(event) => setDraft({ ...draft, operationalFeatureId: event.target.value })}
          >
            <option value="">No operational feature link</option>
            {project.operationalFeatureLayers.map((layer) => (
              <optgroup key={layer.id} label={layer.name}>
                {layer.featureIds.map((featureId) => {
                  const feature = project.operationalFeatures.find(
                    (candidate) => candidate.id === featureId,
                  );
                  return feature ? (
                    <option key={feature.id} value={feature.id}>
                      {feature.name} · {feature.category} · {feature.status}
                    </option>
                  ) : null;
                })}
              </optgroup>
            ))}
          </select>
          <input
            id="record-tags"
            value={draft.tags}
            onChange={(event) => setDraft({ ...draft, tags: event.target.value })}
          />
          <Actions>
            <PrimaryButton type="submit">Save {recordKindLabel(draft.kind)}</PrimaryButton>
            <Button
              type="button"
              onClick={() => {
                setDraft(null);
                setEditingId(null);
              }}
            >
              Cancel
            </Button>
          </Actions>
        </Form>
      ) : null}

      {records.length === 0 ? (
        <Empty>No records match this view. New projects contain no seeded claims.</Empty>
      ) : (
        <RecordGrid>
          {records.map((record) => {
            const parcel = project.parcels.find((candidate) => candidate.id === record.parcelId);
            const operationalFeature = project.operationalFeatures.find(
              (candidate) => candidate.id === record.operationalFeatureId,
            );
            const provenance = record.kind === 'observation' ? 'Observed' : 'User-authored';
            return (
              <Card key={`${record.kind}:${record.id}`}>
                <h3>{record.title}</h3>
                <p>
                  {recordKindLabel(record.kind)} · {provenance}
                </p>
                <p>{record.content || 'No description'}</p>
                <p>Parcel: {parcel?.name ?? 'Unlinked'}</p>
                <p>Operational feature: {operationalFeature?.name ?? 'Unlinked'}</p>
                <p>Tags: {record.tags.join(', ') || 'None'}</p>
                {record.kind === 'work-item' ? (
                  <p>
                    {(record.source as WorkItem).status} · {(record.source as WorkItem).priority}{' '}
                    priority
                  </p>
                ) : null}
                <Actions>
                  <Button type="button" onClick={() => beginEdit(record)}>
                    Edit
                  </Button>
                  <Button type="button" onClick={() => remove(record)}>
                    Delete
                  </Button>
                </Actions>
              </Card>
            );
          })}
        </RecordGrid>
      )}
      <AttachmentMetadataSection />
    </Panel>
  );
};

function emptyDraft(kind: RecordKind, parcelId: string, operationalFeatureId: string): RecordDraft {
  return {
    kind,
    title: '',
    content: '',
    dateTime: toDateTimeLocal(new Date().toISOString()),
    parcelId,
    operationalFeatureId,
    tags: '',
    observationType: 'other',
    status: 'planned',
    priority: 'normal',
    dueAt: '',
  };
}

function splitTags(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function toDateTimeLocal(value: string): string {
  return new Date(value).toISOString().slice(0, 16);
}

function recordKindLabel(kind: RecordKind): string {
  if (kind === 'note') return 'note';
  if (kind === 'observation') return 'observation';
  return 'work item';
}

export default NotesPanel;
