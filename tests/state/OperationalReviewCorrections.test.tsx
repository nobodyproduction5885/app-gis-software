import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { createLandProject } from '../../src/domain/project';
import {
  createOperationalFeatureFixture,
  createOperationalProjectFixture,
} from '../helpers/operationalFixture';
import {
  CORRECTION_TIME,
  correctionReference,
  importedCorrectionProject,
} from '../helpers/operationalReviewCorrectionFixture';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import {
  ProjectProvider,
  useProjectState,
  useProjectActions,
} from '../../src/state/ProjectContext';
async function setup(project = importedCorrectionProject()) {
  const repository = new MemoryProjectRepository();
  await repository.create(project);
  let nextId = 0;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ProjectProvider
      repository={repository}
      factories={{ id: () => 'correction-' + ++nextId, clock: () => CORRECTION_TIME }}
      confirmUnsavedChanges={() => true}
    >
      {children}
    </ProjectProvider>
  );
  const hook = renderHook(() => ({ state: useProjectState(), actions: useProjectActions() }), {
    wrapper,
  });
  await act(async () => {
    await hook.result.current.actions.openProject(project.id);
  });
  await waitFor(() => expect(hook.result.current.state.project?.id).toBe(project.id));
  return { ...hook, repository };
}
describe('operational correction state transactions', () => {
  it('atomically binds a pre-CRS empty layer when its first feature is added', async () => {
    const { result } = await setup(
      createLandProject({
        id: 'before-crs',
        name: 'Before CRS',
        createdAt: CORRECTION_TIME,
        updatedAt: CORRECTION_TIME,
      }),
    );
    let layerId = '';
    act(() => {
      layerId = result.current.actions.addOperationalLayer('Unbound empty')!;
    });
    expect(result.current.state.project?.operationalFeatureLayers[0].projectCrs).toBeNull();
    const feature = { ...createOperationalFeatureFixture(), layerId };
    const before = result.current.state.project;
    act(() => {
      expect(result.current.actions.addOperationalFeature(feature)).toBe(false);
    });
    expect(result.current.state.project).toBe(before);
    act(() => {
      expect(
        result.current.actions.setTerrainSource(createOperationalProjectFixture().terrainLayers[0]),
      ).toBe(true);
    });
    expect(result.current.state.project?.operationalFeatureLayers[0].projectCrs).toBeNull();
    act(() => {
      expect(result.current.actions.addOperationalFeature(feature)).toBe(true);
    });
    expect(result.current.state.project?.operationalFeatureLayers[0].projectCrs).toEqual({
      identifier: 'EPSG:32615',
      kind: 'projected',
      axisOrder: 'easting-northing',
    });
  });
  it('creates EPSG:4269 layers with truthful geographic semantics', async () => {
    const { result } = await setup(
      createLandProject({
        id: 'nad83-project',
        name: 'NAD83',
        createdAt: CORRECTION_TIME,
        updatedAt: CORRECTION_TIME,
        spatialReference: correctionReference('EPSG:4269', 'degree'),
      }),
    );
    act(() => {
      expect(result.current.actions.addOperationalLayer('Geographic')).not.toBeNull();
    });
    expect(result.current.state.project?.operationalFeatureLayers[0].projectCrs).toEqual({
      identifier: 'EPSG:4269',
      kind: 'geographic',
      axisOrder: 'longitude-latitude',
    });
  });
  it('duplicates freshly Imported features and layers, deletes their source and reopens copy audits', async () => {
    const { result, repository } = await setup();
    const source = result.current.state.project!.operationalFeatures[0];
    let featureCopy = '';
    let layerCopy = '';
    act(() => {
      featureCopy = result.current.actions.duplicateOperationalFeatures([source.id])[0];
    });
    expect(featureCopy).toBeTruthy();
    act(() => {
      layerCopy = result.current.actions.duplicateOperationalLayer(source.layerId)!;
    });
    expect(layerCopy).toBeTruthy();
    const copiedLayer = result.current.state.project!.operationalFeatureLayers.find(
      (layer) => layer.id === layerCopy,
    )!;
    expect(copiedLayer.provenance).toBe('Imported');
    expect(copiedLayer.featureIds).toHaveLength(2);
    act(() => {
      expect(result.current.actions.deleteOperationalLayer(source.layerId)).toBe(true);
    });
    const independent = result.current.state.project!;
    expect(
      independent.operationalFeatures.every(
        (feature) =>
          feature.provenance.classification === 'Imported' && feature.provenance.copyAudit,
      ),
    ).toBe(true);
    await act(async () => {
      expect(await result.current.actions.saveProject()).toBe(true);
    });
    expect((await repository.load(independent.id)).operationalFeatures).toEqual(
      independent.operationalFeatures,
    );
    await act(async () => {
      expect(await result.current.actions.openProject(independent.id)).toBe(true);
    });
    expect(result.current.state.project!.operationalFeatures).toEqual(
      independent.operationalFeatures,
    );
    const before = result.current.state.project;
    act(() => {
      expect(
        result.current.actions.duplicateOperationalFeatures(
          [independent.operationalFeatures[0].id],
          'missing-layer',
        ),
      ).toEqual([]);
    });
    expect(result.current.state.project).toBe(before);
  });
});
