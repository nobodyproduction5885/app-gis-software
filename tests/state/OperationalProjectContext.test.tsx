import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { buildOperationalGeoJsonImportReview } from '../../src/domain/operationalGeoJson';
import { projectOperationalCrs } from '../../src/domain/projectionAdapter';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectActions,
  useProjectState,
} from '../../src/state/ProjectContext';
import { createOperationalProjectFixture } from '../helpers/operationalFixture';
import { validateOperationalFeatureCollections } from '../../src/domain/operationalFeature';

function operationalFactories() {
  let id = 0;
  let minute = 0;
  return {
    id: () => `state-${++id}`,
    clock: () => `2026-08-28T12:${String(minute++).padStart(2, '0')}:00.000Z`,
  };
}

function Harness() {
  const state = useProjectState();
  const actions = useProjectActions();
  const createdLayerId = useRef<string | null>(null);
  const pendingReview = useRef<ReturnType<typeof buildOperationalGeoJsonImportReview> | null>(null);
  const project = state.project;
  return (
    <div>
      <p data-testid="counts">
        {project
          ? `${project.operationalFeatureLayers.length}/${project.operationalFeatures.length}`
          : '0/0'}
      </p>
      <p data-testid="layer-order">
        {project?.operationalFeatureLayers.map((layer) => layer.name).join('|') ?? ''}
      </p>
      <p data-testid="selection">
        {project
          ? `${project.settings.selectedOperationalLayerId ?? ''}/${project.settings.selectedOperationalFeatureId ?? ''}`
          : ''}
      </p>
      <p data-testid="status">{state.status?.message ?? ''}</p>
      <button type="button" onClick={() => void actions.openProject('project-fixture')}>
        Open
      </button>
      <button
        type="button"
        onClick={() => {
          createdLayerId.current = actions.addOperationalLayer('Field markup', 'Synthetic only.');
        }}
      >
        Add layer
      </button>
      <button
        type="button"
        onClick={() => {
          if (!createdLayerId.current) return;
          actions.addOperationalFeature({
            id: 'operational-feature-gate',
            layerId: createdLayerId.current,
            geometry: { type: 'Point', coordinates: [500_005, 4_099_995] },
            sourceGeometry: null,
            category: 'gate',
            name: 'Gate B',
            status: 'active',
            provenance: {
              classification: 'Observed',
              sourceFeatureIndex: null,
              sourcePartIndex: null,
              warnings: [],
              limitations: ['Synthetic test feature.'],
            },
            transform: null,
          });
        }}
      >
        Add feature
      </button>
      <button
        type="button"
        onClick={() => {
          if (!project) return;
          actions.reorderOperationalLayers(
            [...project.operationalFeatureLayers].reverse().map((layer) => layer.id),
          );
        }}
      >
        Reverse layers
      </button>
      <button
        type="button"
        onClick={() => {
          const id = project?.settings.selectedOperationalLayerId;
          if (id) actions.updateOperationalLayer(id, { visible: false });
        }}
      >
        Hide selected layer
      </button>
      <button
        type="button"
        onClick={() => {
          const id = project?.settings.selectedOperationalFeatureId;
          if (id) actions.duplicateOperationalFeatures([id]);
        }}
      >
        Duplicate selected feature
      </button>
      <button
        type="button"
        onClick={() => {
          const id = project?.settings.selectedOperationalLayerId;
          if (id) actions.duplicateOperationalLayer(id);
        }}
      >
        Duplicate selected layer
      </button>
      <button
        type="button"
        onClick={() => {
          const id = project?.settings.selectedOperationalFeatureId;
          if (id) actions.deleteOperationalFeature(id);
        }}
      >
        Delete selected feature
      </button>
      <button
        type="button"
        onClick={() => {
          if (!project) return;
          const featureId = project.operationalFeatures[0]?.id;
          if (!featureId) return;
          actions.addNote({
            id: 'note-operational-link',
            title: 'Linked note',
            content: 'Synthetic.',
            occurredAt: '2026-08-28T12:00:00.000Z',
            target: { kind: 'operational-feature', id: featureId },
          });
          actions.selectOperationalFeature(project.operationalFeatures[0].layerId, featureId);
        }}
      >
        Link first feature
      </button>
      <button
        type="button"
        onClick={() => {
          if (!project) return;
          const operationalCollections = validateOperationalFeatureCollections(
            project.operationalFeatureLayers,
            project.operationalFeatures,
          );
          pendingReview.current = buildOperationalGeoJsonImportReview({
            filename: 'state-import.geojson',
            bytes: new TextEncoder().encode(
              JSON.stringify({
                type: 'FeatureCollection',
                features: [
                  {
                    type: 'Feature',
                    properties: { name: 'Imported gate', category: 'gate' },
                    geometry: { type: 'Point', coordinates: [-93, 45] },
                  },
                ],
              }),
            ),
            sourceContract: 'rfc7946-wgs84',
            context: {
              projectId: project.id,
              projectSessionGeneration: state.projectSessionGeneration,
              projectContentRevision: state.contentRevision,
              projectCrs: projectOperationalCrs(project.spatialReference),
              existingLayerIds: project.operationalFeatureLayers.map((layer) => layer.id),
              existingFeatureIds: project.operationalFeatures.map((feature) => feature.id),
              existingProjectCoordinateCount: operationalCollections.projectCoordinateCount,
              existingSourceCoordinateCount: operationalCollections.sourceCoordinateCount,
              existingTotalStoredCoordinateCount: operationalCollections.totalStoredCoordinateCount,
              existingPropertyBytes: operationalCollections.propertyBytes,
              existingMetadataBytes: operationalCollections.metadataBytes,
              existingMetadataStructuralBytes: operationalCollections.metadataStructuralBytes,
              existingFeatureCount: project.operationalFeatures.length,
              existingLayerCount: project.operationalFeatureLayers.length,
            },
          });
        }}
      >
        Prepare import
      </button>
      <button
        type="button"
        onClick={() => {
          const review = pendingReview.current;
          if (review) void actions.commitOperationalGeoJsonImport(review, 'reject');
        }}
      >
        Commit import
      </button>
    </div>
  );
}

async function setup() {
  const repository = new MemoryProjectRepository();
  await repository.create(createOperationalProjectFixture());
  const user = userEvent.setup();
  render(
    <ProjectProvider repository={repository} factories={operationalFactories()}>
      <Harness />
    </ProjectProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Open' }));
  expect(screen.getByTestId('counts')).toHaveTextContent('1/1');
  return user;
}

describe('operational project state actions', () => {
  it('creates, styles, reorders, duplicates, selects, and deletes without rewriting source geometry', async () => {
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'Add layer' }));
    await user.click(screen.getByRole('button', { name: 'Add feature' }));
    expect(screen.getByTestId('counts')).toHaveTextContent('2/2');
    expect(screen.getByTestId('selection')).toHaveTextContent(
      /operational-layer-state-1\/operational-feature-gate/,
    );

    await user.click(screen.getByRole('button', { name: 'Hide selected layer' }));
    await user.click(screen.getByRole('button', { name: 'Reverse layers' }));
    expect(screen.getByTestId('layer-order')).toHaveTextContent(
      'Field markup|Access and infrastructure',
    );

    await user.click(screen.getByRole('button', { name: 'Duplicate selected feature' }));
    expect(screen.getByTestId('counts')).toHaveTextContent('2/3');
    await user.click(screen.getByRole('button', { name: 'Delete selected feature' }));
    expect(screen.getByTestId('counts')).toHaveTextContent('2/2');
    await user.click(screen.getByRole('button', { name: 'Duplicate selected layer' }));
    expect(screen.getByTestId('counts')).toHaveTextContent('3/3');
  });

  it('blocks linked deletion and rejects stale import confirmation without partial mutation', async () => {
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'Link first feature' }));
    await user.click(screen.getByRole('button', { name: 'Delete selected feature' }));
    expect(screen.getByTestId('counts')).toHaveTextContent('1/1');
    expect(screen.getByTestId('status')).toHaveTextContent(/Relink or delete record/);

    await user.click(screen.getByRole('button', { name: 'Prepare import' }));
    await user.click(screen.getByRole('button', { name: 'Hide selected layer' }));
    await user.click(screen.getByRole('button', { name: 'Commit import' }));
    await waitFor(() => {
      expect(screen.getByTestId('counts')).toHaveTextContent('1/1');
      expect(screen.getByTestId('status')).toHaveTextContent(/stale/);
    });

    await user.click(screen.getByRole('button', { name: 'Prepare import' }));
    await user.click(screen.getByRole('button', { name: 'Commit import' }));
    await waitFor(() => expect(screen.getByTestId('counts')).toHaveTextContent('2/2'));
  });
});
