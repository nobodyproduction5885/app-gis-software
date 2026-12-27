import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { interpolateMissingElevations } from '../../src/domain/analysis';
import {
  commitInterpolationPreview,
  createInterpolationPreview,
  type InterpolationPreview,
} from '../../src/domain/interpolationPreview';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
  type InterpolationMethodId,
  type InterpolationParameterInput,
} from '../../src/domain/interpolationMethods';
import { createParcel } from '../../src/domain/parcel';
import {
  prepareParcelEditCommit,
  startParcelEditSession,
  updateParcelEditVertex,
} from '../../src/domain/parcelEditSession';
import {
  projectWithChanges,
  projectWithTrustedTerrainLayers,
  type LandProject,
} from '../../src/domain/project';
import { IndexedDbProjectRepository } from '../../src/persistence/indexedDbProjectRepository';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { exportProjectBundle, parseProjectBundle } from '../../src/persistence/projectBundle';
import type { ProjectRepository } from '../../src/persistence/projectRepository';
import { buildTerrainReport } from '../../src/reporting/reportBuilder';
import type { TerrainReport, TerrainReportCaptureInput } from '../../src/reporting/reportModel';
import { createProjectFixture } from '../helpers/projectFixture';

const INTERPOLATED_AT = '2026-08-12T12:01:00.000Z';
const TERRAIN_COMMITTED_AT = '2026-08-12T12:02:00.000Z';
const PARCEL_COMMITTED_AT = '2026-08-12T12:03:00.000Z';
const EXPORTED_AT = '2026-08-12T13:00:00.000Z';
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=';

const INTERPOLATION_CASES = [
  {
    name: 'complete four-neighbor',
    methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
    methodParameters: { maxIterations: 25, minimumNeighbors: 2 },
  },
  {
    name: 'complete nearest-cell',
    methodId: NEAREST_VALID_CELL_METHOD_ID,
    methodParameters: { maximumDistanceCells: null },
  },
] satisfies readonly {
  readonly name: string;
  readonly methodId: InterpolationMethodId;
  readonly methodParameters: InterpolationParameterInput;
}[];

describe.each(INTERPOLATION_CASES)(
  'v0.5 field-workspace persistence boundaries ($name)',
  ({ methodId, methodParameters }) => {
    it('round-trips exact committed interpolation provenance, arrays, parcel edits, and links through .ltwproj', () => {
      const fixture = createCommittedWorkspaceFixture(methodId, methodParameters);

      const firstBundle = exportProjectBundle(fixture.project, EXPORTED_AT);
      const secondBundle = exportProjectBundle(fixture.project, EXPORTED_AT);
      const restored = parseProjectBundle(firstBundle);

      expect(firstBundle).toEqual(secondBundle);
      expect(restored).toEqual(fixture.project);
      expectDurableWorkspacePayload(restored, fixture.project, methodId);
      expectTransientStateExcluded(firstBundle, fixture.preview, fixture.report, restored);
    });

    it.each([
      {
        name: 'Memory',
        repositoryHarness: (): RepositoryHarness => {
          const repository = new MemoryProjectRepository();
          return { repository, reopen: () => repository };
        },
      },
      {
        name: 'IndexedDB',
        repositoryHarness: (): RepositoryHarness => {
          const indexedDb = new IDBFactory();
          const databaseName = 'v05-field-workspace-round-trip';
          return {
            repository: new IndexedDbProjectRepository(indexedDb, databaseName),
            reopen: () => new IndexedDbProjectRepository(indexedDb, databaseName),
          };
        },
      },
    ])(
      '$name preserves committed field state through load, Save As, and Import as Copy',
      async ({ repositoryHarness }) => {
        const fixture = createCommittedWorkspaceFixture(methodId, methodParameters);
        const { repository, reopen } = repositoryHarness();

        await repository.create(fixture.project);
        const loaded = await reopen().load(fixture.project.id);
        expect(loaded).toEqual(fixture.project);
        expectDurableWorkspacePayload(loaded, fixture.project, methodId);
        expectTransientPropertiesAbsent(loaded);

        const savedAs = await reopen().saveAs(fixture.project, 'Saved field-workspace copy', {
          id: () => 'saved-field-workspace-copy',
          clock: () => '2026-08-12T13:05:00.000Z',
        });
        expect(savedAs).toMatchObject({
          id: 'saved-field-workspace-copy',
          name: 'Saved field-workspace copy',
          createdAt: '2026-08-12T13:05:00.000Z',
          updatedAt: '2026-08-12T13:05:00.000Z',
        });
        expectDurableWorkspacePayload(savedAs, fixture.project, methodId);
        expectTransientPropertiesAbsent(savedAs);

        const importedCopy = await reopen().import(
          exportProjectBundle(fixture.project, EXPORTED_AT),
          {
            collisionStrategy: 'copy',
            copyName: 'Imported field-workspace copy',
            importedAt: '2026-08-12T13:10:00.000Z',
            factories: {
              id: () => 'imported-field-workspace-copy',
              clock: () => '2026-08-12T13:10:00.000Z',
            },
          },
        );
        expect(importedCopy).toMatchObject({
          id: 'imported-field-workspace-copy',
          name: 'Imported field-workspace copy',
          createdAt: '2026-08-12T13:10:00.000Z',
          updatedAt: '2026-08-12T13:10:00.000Z',
        });
        expectDurableWorkspacePayload(importedCopy, fixture.project, methodId);
        expectTransientPropertiesAbsent(importedCopy);

        const reopened = reopen();
        expectDurableWorkspacePayload(
          await reopened.load('saved-field-workspace-copy'),
          fixture.project,
          methodId,
        );
        expectDurableWorkspacePayload(
          await reopened.load('imported-field-workspace-copy'),
          fixture.project,
          methodId,
        );
        expect((await reopened.list()).map((summary) => summary.id).sort()).toEqual([
          'imported-field-workspace-copy',
          'project-fixture',
          'saved-field-workspace-copy',
        ]);
      },
    );
  },
);

interface RepositoryHarness {
  readonly repository: ProjectRepository;
  readonly reopen: () => ProjectRepository;
}

interface CommittedWorkspaceFixture {
  readonly project: LandProject;
  readonly preview: InterpolationPreview;
  readonly report: TerrainReport;
}

function createCommittedWorkspaceFixture(
  methodId: InterpolationMethodId,
  methodParameters: InterpolationParameterInput,
): CommittedWorkspaceFixture {
  const base = createProjectFixture();
  const source = base.terrainLayers.find((layer) => layer.id === 'terrain-source');
  if (!source) throw new Error('The persistence fixture requires its Imported source terrain.');

  const interpolation = interpolateMissingElevations(source, {
    methodId,
    methodParameters,
    generatedAt: INTERPOLATED_AT,
  });
  const ownership = {
    projectId: base.id,
    projectSessionGeneration: 9,
    contentRevision: 0,
    operationId: 17,
  } as const;
  const preview = createInterpolationPreview(source, interpolation, ownership);
  const committedInterpolation = commitInterpolationPreview(preview, {
    ...ownership,
    sourceDataset: source,
    expectedPreviewId: preview.id,
    expectedMethodId: preview.method,
    expectedMethodVersion: preview.methodVersion,
    expectedParameters: preview.parameters,
  });

  const mappingCompatibilityFingerprint = 'parcel-mapping-fixture-v1';
  const startingParcel = base.parcels[0];
  let parcelEdit = startParcelEditSession({
    editSessionId: 'parcel-edit-persistence-fixture',
    projectId: base.id,
    projectSessionGeneration: ownership.projectSessionGeneration,
    startingProjectContentRevision: ownership.contentRevision,
    mapping: {
      startedTerrainLayerId: source.id,
      compatibilityFingerprint: mappingCompatibilityFingerprint,
    },
    parcel: startingParcel,
  });
  parcelEdit = updateParcelEditVertex(parcelEdit, 1, [500_120, 4_100_000]);
  const parcelCommit = prepareParcelEditCommit(
    parcelEdit,
    {
      projectId: base.id,
      projectSessionGeneration: ownership.projectSessionGeneration,
      projectContentRevision: ownership.contentRevision,
      mappingCompatibilityFingerprint,
      parcel: startingParcel,
    },
    { spatialReference: base.spatialReference },
  );
  const editedParcel = createParcel({
    ...startingParcel,
    polygon: parcelCommit.polygon,
    updatedAt: PARCEL_COMMITTED_AT,
  });

  const withTerrain = projectWithTrustedTerrainLayers(
    base,
    [source, committedInterpolation.dataset],
    committedInterpolation.dataset.id,
    () => TERRAIN_COMMITTED_AT,
  );
  const project = projectWithChanges(
    withTerrain,
    { parcels: [editedParcel] },
    () => PARCEL_COMMITTED_AT,
  );
  const report = buildTerrainReport({
    project,
    reportType: 'parcel',
    parcelId: startingParcel.id,
    includeNotes: true,
    projectContentRevision: 2,
    projectSessionGeneration: ownership.projectSessionGeneration,
    capture: reportCapture(project, 2, ownership.projectSessionGeneration),
    applicationVersion: '0.5.0-rc.1',
    clock: () => '2026-08-12T13:05:00.000Z',
  });

  return Object.freeze({ project, preview, report });
}

function reportCapture(
  project: LandProject,
  projectContentRevision: number,
  projectSessionGeneration: number,
): TerrainReportCaptureInput {
  const terrain = project.terrainLayers.find((layer) => layer.id === project.activeTerrainLayerId);
  if (!terrain) throw new Error('The report fixture requires active terrain.');
  return {
    projectId: project.id,
    projectContentRevision,
    projectSessionGeneration,
    activeTerrainLayerId: terrain.id,
    terrainFingerprint: terrain.source.fingerprint,
    viewMode: project.settings.viewMode,
    cameraFraming: {
      viewMode: project.settings.viewMode,
      orientation: 'orthographic-north-up',
      position: [1, 2, 3],
      target: [0, 0, 0],
      zoom: 1,
      northUp: true,
    },
    colorRamp: project.settings.colorRamp,
    wireframe: project.settings.wireframe,
    gridVisible: project.settings.gridVisible,
    terrainOpacity: project.settings.terrainOpacity,
    verticalExaggeration: project.settings.verticalExaggeration,
    selectedParcelId: project.settings.selectedParcelId,
    parcelOverlayVisible: project.settings.parcelOverlayVisible,
    parcelOverlayOpacity: project.settings.parcelOverlayOpacity,
    legend: {
      representedValue: 'Elevation',
      units: { status: 'available', value: 'metres' },
      displayOnly: true,
      noDataAppearance: 'Transparent holes',
    },
    capturedAt: EXPORTED_AT,
    width: 1,
    height: 1,
    pngDataUrl: PNG_DATA_URL,
    alternativeText: 'Deterministic terrain and parcel capture.',
  };
}

function expectDurableWorkspacePayload(
  actual: LandProject,
  expected: LandProject,
  methodId: InterpolationMethodId,
): void {
  expect(actual.spatialReference).toEqual(expected.spatialReference);
  expect(actual.activeTerrainLayerId).toBe(expected.activeTerrainLayerId);
  expect(actual.terrainLayers).toEqual(expected.terrainLayers);
  expect(actual.parcels).toEqual(expected.parcels);
  expect(actual.observations).toEqual(expected.observations);
  expect(actual.notes).toEqual(expected.notes);
  expect(actual.workItems).toEqual(expected.workItems);
  expect(actual.attachments).toEqual(expected.attachments);
  expect(actual.settings).toEqual(expected.settings);

  const source = actual.terrainLayers[0];
  const derived = actual.terrainLayers[1];
  expect(source.id).toBe('terrain-source');
  expect(source.elevations).toEqual([0, Number.NaN, 2, 3]);
  expect(source.noData.mask).toEqual([false, true, false, false]);
  expect(derived.elevations).toEqual(
    methodId === NEAREST_VALID_CELL_METHOD_ID ? [0, 0, 2, 3] : [0, 1.5, 2, 3],
  );
  expect(derived.noData.mask).toEqual([false, false, false, false]);
  expect(derived.provenance).toEqual({
    classification: 'Derived',
    sourceLayerIds: ['terrain-source'],
    method: {
      name: methodId,
      version: '1.0.0',
      parameters:
        methodId === NEAREST_VALID_CELL_METHOD_ID
          ? { maximumDistanceCells: null }
          : { maxIterations: 25, minimumNeighbors: 2 },
    },
    units: 'metres',
    generatedAt: INTERPOLATED_AT,
    sourceFingerprint: source.source.fingerprint,
    resultContentFingerprint:
      derived.provenance.classification === 'Derived'
        ? derived.provenance.resultContentFingerprint
        : undefined,
    changedCellCount: 1,
    unresolvedCellCount: 0,
    warnings: [],
    limitations:
      methodId === NEAREST_VALID_CELL_METHOD_ID
        ? [
            'Values repeat the nearest valid source cell by grid distance; they are not observations or a smooth surface model.',
            'Grid distance does not account for barriers or terrain processes.',
          ]
        : [
            'Values are deterministic local means, not observations or model predictions.',
            'Large or isolated regions can remain unresolved when too few neighbors are available.',
          ],
  });

  expect(actual.parcels[0].polygon).toEqual([
    [500_000, 4_100_000],
    [500_120, 4_100_000],
    [500_100, 4_100_100],
    [500_000, 4_100_100],
    [500_000, 4_100_000],
  ]);
  expect(actual.observations[0].parcelId).toBe('parcel-north');
  expect(actual.notes[0].parcelId).toBe('parcel-north');
  expect(actual.workItems[0].parcelId).toBe('parcel-north');
  expect(actual.attachments[0].linkedRecord).toEqual({ type: 'note', id: 'note-access' });
}

function expectTransientStateExcluded(
  bundle: Uint8Array,
  preview: InterpolationPreview,
  report: TerrainReport,
  restored: LandProject,
): void {
  const encodedBundle = new TextDecoder().decode(bundle);
  expect(encodedBundle).not.toContain(preview.id);
  expect(encodedBundle).not.toContain(report.reportId);
  expect(encodedBundle).not.toContain(report.capture.captureId);
  expectTransientPropertiesAbsent(restored);
}

function expectTransientPropertiesAbsent(project: LandProject): void {
  expect('interpolationPreview' in project).toBe(false);
  expect('generatedReport' in project).toBe(false);
}
