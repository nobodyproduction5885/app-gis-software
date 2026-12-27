import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from 'react';
import styled from 'styled-components';
import { calculateParcelArea, type Parcel, type ParcelStatus } from '../domain/parcel';
import type { LandProject } from '../domain/project';
import { deterministicLayerId } from '../domain/provenance';
import type { TerrainDataset } from '../domain/terrain';
import type { TerrainDisplayGrid } from '../rendering/terrainDisplay';
import { useProjectActions, useProjectState } from '../state/ProjectContext';
import LazyParcelGraphicalEditor from './LazyParcelGraphicalEditor';
import type {
  ParcelEditorSelectedSourceCell,
  ParcelGraphicalEditorProps,
} from './ParcelGraphicalEditor';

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
  gap: 18px;
  align-items: end;
  margin-bottom: 18px;

  p {
    color: #aebbc5;
    margin-top: 5px;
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

const Filter = styled.input`
  min-height: 40px;
  width: min(300px, 40vw);
  padding: 8px 10px;
  border: 1px solid #626d76;
  border-radius: 6px;
  background: #24282c;
  color: #fff;
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 14px;
`;

const Card = styled.article<{ $selected: boolean }>`
  padding: 16px;
  border: 1px solid ${({ $selected }) => ($selected ? '#4a9eff' : '#3f474e')};
  border-radius: 8px;
  background: #24282c;

  h3 {
    margin-bottom: 8px;
  }

  p {
    margin: 5px 0;
    color: #c2ccd3;
    line-height: 1.4;
  }
`;

const Actions = styled.div`
  display: flex;
  gap: 8px;
  margin-top: 12px;
  flex-wrap: wrap;
`;

const Empty = styled.div`
  padding: 24px;
  border: 1px dashed #626d76;
  border-radius: 8px;
  color: #c2ccd3;
`;

const EditorFallback = styled.div`
  display: grid;
  min-height: 320px;
  place-items: center;
  color: #d8e3e8;
  background: #171a1d;
`;

const Form = styled.form`
  max-width: 760px;
  margin-bottom: 20px;
  padding: 18px;
  border: 1px solid #65727c;
  border-radius: 8px;
  background: #24282c;

  label {
    display: block;
    margin: 10px 0 4px;
    color: #d7e2e7;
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
    min-height: 100px;
    resize: vertical;
  }
`;

interface ParcelDraft {
  readonly name: string;
  readonly description: string;
  readonly status: ParcelStatus;
  readonly tags: string;
  readonly coordinates: string;
  readonly soilObservation: string;
  readonly ecosystemObservation: string;
}

const emptyDraft: ParcelDraft = {
  name: '',
  description: '',
  status: 'active',
  tags: '',
  coordinates: '0, 0\n100, 0\n100, 100\n0, 100\n0, 0',
  soilObservation: '',
  ecosystemObservation: '',
};

export interface ParcelManagerProps {
  readonly activeTerrain?: TerrainDataset | null;
  readonly displayGrid?: Pick<
    TerrainDisplayGrid,
    'sourceColumnIndices' | 'sourceRowIndices'
  > | null;
  readonly selectedSourceCell?: ParcelEditorSelectedSourceCell | null;
  /** Test seam for the project-command boundary; production retains the lazy editor by default. */
  readonly graphicalEditorComponent?: ComponentType<ParcelGraphicalEditorProps>;
  readonly renderTerrainEditSurface?: (request: ParcelTerrainEditSurfaceRequest) => ReactNode;
  readonly onRequestGraphicalEdit?: (sessionId: string) => boolean;
  readonly onReleaseGraphicalEdit?: (sessionId: string) => void;
}

export interface ParcelTerrainEditSurfaceRequest {
  readonly editSessionId: string;
  readonly orthographicNorthUpRequested: boolean;
  readonly onSessionViewReady: (sessionId: string) => void;
}

interface GraphicalEditTarget {
  readonly editSessionId: string;
  readonly parcelId: string | null;
  readonly newParcelDraftId: string | null;
}

const ParcelManager = ({
  activeTerrain = null,
  displayGrid = null,
  selectedSourceCell = null,
  graphicalEditorComponent: GraphicalEditor = LazyParcelGraphicalEditor,
  renderTerrainEditSurface,
  onRequestGraphicalEdit = () => true,
  onReleaseGraphicalEdit = () => undefined,
}: ParcelManagerProps) => {
  const { project, projectSessionGeneration, contentRevision } = useProjectState();
  const actions = useProjectActions();
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState<ParcelDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [numericEditSessionId, setNumericEditSessionId] = useState<string | null>(null);
  const [graphicalEdit, setGraphicalEdit] = useState<GraphicalEditTarget | null>(null);
  const [editViewReady, setEditViewReady] = useState(false);
  const [editViewRequested, setEditViewRequested] = useState(false);
  const [nextEditSession, setNextEditSession] = useState(1);
  const graphicalEditRef = useRef(graphicalEdit);
  const numericEditSessionRef = useRef(numericEditSessionId);
  const onReleaseGraphicalEditRef = useRef(onReleaseGraphicalEdit);
  useEffect(() => {
    graphicalEditRef.current = graphicalEdit;
    numericEditSessionRef.current = numericEditSessionId;
    onReleaseGraphicalEditRef.current = onReleaseGraphicalEdit;
  }, [graphicalEdit, numericEditSessionId, onReleaseGraphicalEdit]);
  useEffect(
    () => () => {
      const activeEdit = graphicalEditRef.current;
      if (activeEdit) onReleaseGraphicalEditRef.current(activeEdit.editSessionId);
      const numericSession = numericEditSessionRef.current;
      if (numericSession && numericSession !== activeEdit?.editSessionId) {
        onReleaseGraphicalEditRef.current(numericSession);
      }
    },
    [],
  );
  const normalizedFilter = filter.trim().toLowerCase();
  const parcels = useMemo(
    () =>
      (project?.parcels ?? []).filter((parcel) =>
        [parcel.name, parcel.status, ...parcel.tags]
          .join(' ')
          .toLowerCase()
          .includes(normalizedFilter),
      ),
    [normalizedFilter, project?.parcels],
  );

  if (!project) {
    return (
      <Panel>
        <h2>Land parcels</h2>
        <Empty>Create or open a project before adding parcel geometry.</Empty>
      </Panel>
    );
  }

  if (graphicalEdit && activeTerrain) {
    const graphicalParcel = graphicalEdit.parcelId
      ? (project.parcels.find((parcel) => parcel.id === graphicalEdit.parcelId) ?? null)
      : null;
    const terrainSurface = renderTerrainEditSurface?.({
      editSessionId: graphicalEdit.editSessionId,
      orthographicNorthUpRequested: editViewRequested,
      onSessionViewReady: (sessionId) => {
        if (sessionId === graphicalEdit.editSessionId && editViewRequested) {
          setEditViewReady(true);
        }
      },
    });
    const editorProps: ParcelGraphicalEditorProps = {
      editSessionId: graphicalEdit.editSessionId,
      projectId: project.id,
      projectSessionGeneration,
      projectContentRevision: contentRevision,
      activeTerrain,
      projectSpatialReference: project.spatialReference,
      parcel: graphicalParcel,
      ...(graphicalEdit.newParcelDraftId
        ? { newParcelDraftId: graphicalEdit.newParcelDraftId }
        : {}),
      parcels: project.parcels,
      displayGrid,
      selectedSourceCell,
      viewMode: editViewReady ? 'orthographic-2d' : project.settings.viewMode,
      northUp: editViewReady,
      ...(terrainSurface ? { terrainSurface } : {}),
      onRequestOrthographicNorthUp: () => {
        if (renderTerrainEditSurface) {
          setEditViewReady(false);
          setEditViewRequested(true);
          return;
        }
        // Unit-level coordinators without a renderer retain the explicit test seam.
        setEditViewReady(true);
      },
      onSave: (commit) => {
        let accepted: boolean;
        if (commit.isNewParcel) {
          accepted = actions.addParcel({
            id: commit.parcelId,
            name: `Parcel ${project.parcels.length + 1}`,
            polygon: commit.polygon,
            status: 'active',
          });
        } else {
          if (!graphicalParcel) throw new Error('The parcel being edited no longer exists.');
          accepted = actions.updateParcel(graphicalParcel.id, {
            ...graphicalParcel,
            polygon: commit.polygon,
          });
        }
        if (!accepted) return false;
        actions.selectParcel(commit.parcelId);
        onReleaseGraphicalEdit(graphicalEdit.editSessionId);
        setGraphicalEdit(null);
        setEditViewReady(false);
        setEditViewRequested(false);
        return true;
      },
      onCancel: () => {
        onReleaseGraphicalEdit(graphicalEdit.editSessionId);
        setGraphicalEdit(null);
        setEditViewReady(false);
        setEditViewRequested(false);
      },
    };
    return (
      <Suspense
        fallback={<EditorFallback role="status">Loading graphical parcel editor…</EditorFallback>}
      >
        <GraphicalEditor {...editorProps} />
      </Suspense>
    );
  }

  const startGraphicalEdit = (parcel: Parcel | null) => {
    const allocation = allocateGraphicalEditIdentity(project, nextEditSession, parcel);
    if (!onRequestGraphicalEdit(allocation.editSessionId)) return;
    setNextEditSession(allocation.nextSessionNumber);
    setEditViewReady(false);
    setEditViewRequested(false);
    setGraphicalEdit({
      editSessionId: allocation.editSessionId,
      parcelId: parcel?.id ?? null,
      newParcelDraftId: allocation.newParcelDraftId,
    });
  };

  const startEdit = (parcel: Parcel) => {
    const sessionId = deterministicLayerId(
      'parcel-edit',
      `${project.id}:numeric:${nextEditSession}`,
    );
    if (!onRequestGraphicalEdit(sessionId)) return;
    setNextEditSession((current) => current + 1);
    setNumericEditSessionId(sessionId);
    setEditingId(parcel.id);
    setDraft({
      name: parcel.name,
      description: parcel.description ?? '',
      status: parcel.status,
      tags: parcel.tags.join(', '),
      coordinates: parcel.polygon.map(([x, y]) => `${x}, ${y}`).join('\n'),
      soilObservation: parcel.soilObservations.join('\n'),
      ecosystemObservation: parcel.ecosystemObservations.join('\n'),
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    try {
      const input = {
        name: draft.name,
        description: draft.description,
        status: draft.status,
        tags: splitList(draft.tags),
        polygon: parseCoordinateRows(draft.coordinates),
        soilObservations: splitLines(draft.soilObservation),
        ecosystemObservations: splitLines(draft.ecosystemObservation),
      };
      const accepted = editingId
        ? actions.updateParcel(editingId, input)
        : actions.addParcel(input);
      if (!accepted) return;
      if (numericEditSessionId) onReleaseGraphicalEdit(numericEditSessionId);
      setNumericEditSessionId(null);
      setDraft(null);
      setEditingId(null);
    } catch (error) {
      actions.reportError(error, 'Parcel geometry is invalid.');
    }
  };

  return (
    <Panel aria-labelledby="parcels-heading">
      <Header>
        <div>
          <h2 id="parcels-heading">Land parcels</h2>
          <p>
            Coordinates remain in the durable project spatial reference. Valid parcels are
            synchronized with the terrain overlay when the active affine transform is compatible.
          </p>
        </div>
        <Filter
          aria-label="Filter parcels"
          placeholder="Filter by name, status, or tag"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <PrimaryButton
          type="button"
          onClick={() => {
            const sessionId = deterministicLayerId(
              'parcel-edit',
              `${project.id}:numeric:${nextEditSession}`,
            );
            if (!onRequestGraphicalEdit(sessionId)) return;
            setNextEditSession((current) => current + 1);
            setNumericEditSessionId(sessionId);
            setEditingId(null);
            setDraft(emptyDraft);
          }}
        >
          Add Parcel
        </PrimaryButton>
        <PrimaryButton
          type="button"
          disabled={!activeTerrain}
          title={
            activeTerrain
              ? 'Draw a parcel in an explicit orthographic north-up editing session.'
              : 'Load terrain before graphical parcel editing.'
          }
          onClick={() => startGraphicalEdit(null)}
        >
          Draw Parcel Graphically
        </PrimaryButton>
      </Header>

      {draft ? (
        <Form aria-label={editingId ? 'Edit parcel' : 'Add parcel'} onSubmit={submit}>
          <h3>{editingId ? 'Edit parcel' : 'Add parcel'}</h3>
          <label htmlFor="parcel-name">Name</label>
          <input
            id="parcel-name"
            required
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          <label htmlFor="parcel-status">Status</label>
          <select
            id="parcel-status"
            value={draft.status}
            onChange={(event) => setDraft({ ...draft, status: event.target.value as ParcelStatus })}
          >
            <option value="planned">Planned</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="archived">Archived</option>
          </select>
          <label htmlFor="parcel-coordinates">Closed polygon coordinate rows (x, y)</label>
          <textarea
            id="parcel-coordinates"
            required
            value={draft.coordinates}
            onChange={(event) => setDraft({ ...draft, coordinates: event.target.value })}
          />
          <label htmlFor="parcel-tags">Tags (comma separated)</label>
          <input
            id="parcel-tags"
            value={draft.tags}
            onChange={(event) => setDraft({ ...draft, tags: event.target.value })}
          />
          <label htmlFor="parcel-description">Description</label>
          <textarea
            id="parcel-description"
            value={draft.description}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
          <label htmlFor="parcel-soil-observation">User-entered soil observations</label>
          <textarea
            id="parcel-soil-observation"
            value={draft.soilObservation}
            onChange={(event) => setDraft({ ...draft, soilObservation: event.target.value })}
          />
          <label htmlFor="parcel-ecosystem-observation">User-entered ecosystem observations</label>
          <textarea
            id="parcel-ecosystem-observation"
            value={draft.ecosystemObservation}
            onChange={(event) => setDraft({ ...draft, ecosystemObservation: event.target.value })}
          />
          <Actions>
            <PrimaryButton type="submit">Save Parcel</PrimaryButton>
            <Button
              type="button"
              onClick={() => {
                if (numericEditSessionId) onReleaseGraphicalEdit(numericEditSessionId);
                setNumericEditSessionId(null);
                setDraft(null);
                setEditingId(null);
              }}
            >
              Cancel
            </Button>
          </Actions>
        </Form>
      ) : null}

      {parcels.length === 0 ? (
        <Empty>
          No parcels match this view. New projects start empty; add validated polygon coordinates
          when ready.
        </Empty>
      ) : (
        <Grid>
          {parcels.map((parcel) => {
            const area = calculateParcelArea(parcel, project.spatialReference);
            const linkedCount = [
              ...project.notes,
              ...project.observations,
              ...project.workItems,
            ].filter((record) => record.parcelId === parcel.id).length;
            return (
              <Card key={parcel.id} $selected={project.settings.selectedParcelId === parcel.id}>
                <h3>{parcel.name}</h3>
                <p>Status: {parcel.status}</p>
                <p>
                  Area:{' '}
                  {area.status === 'available'
                    ? `${area.acres.toFixed(3)} acres (planar shoelace)`
                    : `Unavailable — ${area.reason}`}
                </p>
                <p>
                  {parcel.polygon.length - 1} polygon vertices · {linkedCount} linked records
                </p>
                <p>Tags: {parcel.tags.join(', ') || 'None'}</p>
                <Actions>
                  <Button
                    type="button"
                    onClick={() =>
                      actions.selectParcel(
                        project.settings.selectedParcelId === parcel.id ? null : parcel.id,
                      )
                    }
                  >
                    {project.settings.selectedParcelId === parcel.id ? 'Deselect' : 'Select'}
                  </Button>
                  <Button type="button" onClick={() => startEdit(parcel)}>
                    Edit Coordinates
                  </Button>
                  <Button
                    type="button"
                    disabled={!activeTerrain}
                    title={
                      activeTerrain
                        ? 'Edit this parcel in orthographic north-up coordinates.'
                        : 'Load compatible terrain before graphical editing.'
                    }
                    onClick={() => startGraphicalEdit(parcel)}
                  >
                    Edit Graphically
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Delete parcel "${parcel.name}"?`)) {
                        actions.deleteParcel(parcel.id);
                      }
                    }}
                  >
                    Delete
                  </Button>
                </Actions>
              </Card>
            );
          })}
        </Grid>
      )}
    </Panel>
  );
};

function allocateGraphicalEditIdentity(
  project: Pick<LandProject, 'id' | 'parcels'>,
  startingSessionNumber: number,
  parcel: Parcel | null,
): {
  readonly editSessionId: string;
  readonly newParcelDraftId: string | null;
  readonly nextSessionNumber: number;
} {
  const existingIds = new Set(project.parcels.map((candidate) => candidate.id));
  let sessionNumber = startingSessionNumber;
  while (sessionNumber <= startingSessionNumber + project.parcels.length + 1) {
    const seed = `${project.id}:${sessionNumber}`;
    const newParcelDraftId = parcel ? null : deterministicLayerId('parcel-draft', seed);
    if (newParcelDraftId === null || !existingIds.has(newParcelDraftId)) {
      return {
        editSessionId: deterministicLayerId('parcel-edit', seed),
        newParcelDraftId,
        nextSessionNumber: sessionNumber + 1,
      };
    }
    sessionNumber += 1;
  }
  throw new Error('A unique graphical parcel draft ID could not be allocated safely.');
}

function parseCoordinateRows(value: string): [number, number][] {
  const rows = value
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  return rows.map((row, index) => {
    const values = row
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (values.length !== 2 || values.some((coordinate) => !Number.isFinite(coordinate))) {
      throw new Error(`Coordinate row ${index + 1} must contain finite x and y values.`);
    }
    return [values[0], values[1]];
  });
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export default ParcelManager;
