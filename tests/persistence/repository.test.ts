import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { interpolateMissingElevations } from '../../src/domain/analysis';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
  interpolationMethodDerivedIdentity,
  normalizeInterpolationMethodRequest,
  type InterpolationMethodId,
} from '../../src/domain/interpolationMethods';
import {
  copyProjectWithNewIdentity,
  createLandProject,
  LAND_PROJECT_SCHEMA_VERSION,
  projectWithChanges,
  type LandProject,
} from '../../src/domain/project';
import { fingerprintText } from '../../src/domain/provenance';
import { createTerrainDataset, type TerrainDataset } from '../../src/domain/terrain';
import {
  IndexedDbProjectRepository,
  PROJECT_DATABASE_VERSION,
  PROJECT_OBJECT_STORE,
} from '../../src/persistence/indexedDbProjectRepository';
import { MemoryProjectRepository } from '../../src/persistence/memoryProjectRepository';
import { exportProjectBundle } from '../../src/persistence/projectBundle';
import {
  ProjectRepositoryError,
  type ProjectRepository,
} from '../../src/persistence/projectRepository';
import { createProjectFixture } from '../helpers/projectFixture';

describe('memory project repository', () => {
  it('creates, lists, loads, saves, saves-as, and deletes isolated copies', async () => {
    const repository = new MemoryProjectRepository();
    const project = createProjectFixture();
    await repository.create(project);
    expect(await repository.list()).toEqual([
      expect.objectContaining({ id: project.id, terrainLayerCount: 2, parcelCount: 1 }),
    ]);
    const loaded = await repository.load(project.id);
    expect(loaded).toEqual(project);
    expect(loaded).not.toBe(project);

    const updated = projectWithChanges(
      loaded,
      { description: 'Saved update' },
      () => '2026-07-28T00:00:00.000Z',
    );
    await repository.save(updated);
    expect((await repository.load(project.id)).description).toBe('Saved update');

    const copy = await repository.saveAs(updated, 'Copied project', {
      id: () => 'project-copy',
      clock: () => '2026-07-29T00:00:00.000Z',
    });
    expect(copy.id).toBe('project-copy');
    expect(copy.terrainLayers.map((layer) => layer.id)).toEqual([
      'terrain-source',
      'terrain-derived',
    ]);
    await repository.delete(project.id);
    await expect(repository.load(project.id)).rejects.toMatchObject({ code: 'not-found' });
  });

  it('does not alter stored state when a write fails', async () => {
    let fail = false;
    const repository = new MemoryProjectRepository({
      beforeWrite(operation) {
        if (fail && operation === 'save') throw new Error('disk full');
      },
    });
    const source = createProjectFixture();
    await repository.create(source);
    fail = true;
    const changed = projectWithChanges(
      source,
      { name: 'Unsaved name' },
      () => '2026-07-28T00:00:00.000Z',
    );
    await expect(repository.save(changed)).rejects.toThrow('disk full');
    expect((await repository.load(source.id)).name).toBe(source.name);
  });

  it('rejects over-budget create, save, and Save As without a repository write', async () => {
    const writes: string[] = [];
    const repository = new MemoryProjectRepository({
      beforeWrite: (operation) => writes.push(operation),
    });
    const { valid, hostile } = overBudgetInterpolationProjects(false);

    const empty = new MemoryProjectRepository({
      beforeWrite: (operation) => writes.push(`empty:${operation}`),
    });
    await expect(empty.create(hostile)).rejects.toThrow('estimated work of 25,005,000 cell passes');
    expect(await empty.list()).toEqual([]);
    expect(writes).not.toContain('empty:create');

    await repository.create(valid);
    writes.length = 0;
    await expect(repository.save(hostile)).rejects.toThrow(
      'estimated work of 25,005,000 cell passes',
    );
    await expect(
      repository.saveAs(hostile, 'Unsupported work copy', {
        id: () => 'unsupported-work-copy',
        clock: () => '2026-08-15T00:01:00.000Z',
      }),
    ).rejects.toThrow('estimated work of 25,005,000 cell passes');
    expect(writes).toEqual([]);
    expect(await repository.load(valid.id)).toEqual(valid);
    expect((await repository.list()).map(({ id }) => id)).toEqual([valid.id]);
  });

  it.each([
    ['current four-neighbor', FOUR_NEIGHBOR_MEAN_METHOD_ID, false],
    ['current nearest-valid', NEAREST_VALID_CELL_METHOD_ID, false],
    ['pre-v0.5 four-neighbor', FOUR_NEIGHBOR_MEAN_METHOD_ID, true],
  ] as const)(
    'rejects a forged filled cell for %s before Memory create, save, or Save As storage',
    async (_label, methodId, legacy) => {
      const writes: string[] = [];
      const repository = new MemoryProjectRepository({
        beforeWrite: (operation) => writes.push(operation),
      });
      const { valid, hostile } = hostileFilledInterpolationProject(methodId, legacy);

      const emptyRepository = new MemoryProjectRepository({
        beforeWrite: (operation) => writes.push(`empty:${operation}`),
      });
      await expect(emptyRepository.create(hostile)).rejects.toThrow('result elevation differs');
      expect(await emptyRepository.list()).toEqual([]);
      expect(writes).not.toContain('empty:create');

      await repository.create(valid);
      writes.length = 0;
      await expect(repository.save(hostile)).rejects.toThrow('result elevation differs');
      await expect(
        repository.saveAs(hostile, 'Hostile copy', {
          id: () => 'hostile-save-as-copy',
          clock: () => '2026-08-12T13:00:00.000Z',
        }),
      ).rejects.toThrow('result elevation differs');
      expect(writes).toEqual([]);
      expect(await repository.load(valid.id)).toEqual(valid);
      expect((await repository.list()).map((summary) => summary.id)).toEqual([valid.id]);
    },
  );

  it('returns not-found when save and delete targets disappear before their atomic checks', async () => {
    const source = createProjectFixture();
    let removeBefore: 'save' | 'delete' | null = null;
    const repository = new MemoryProjectRepository({
      beforeWrite(operation) {
        if (operation !== removeBefore) return;
        removeBefore = null;
        void repository.delete(source.id);
      },
    });

    await repository.create(source);
    removeBefore = 'save';
    await expect(repository.save(source)).rejects.toMatchObject({ code: 'not-found' });

    await repository.create(source);
    removeBefore = 'delete';
    await expect(repository.delete(source.id)).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('IndexedDB project repository', () => {
  it.each([
    ['current', false],
    ['pre-v0.5', true],
  ])('does not rewrite an over-budget raw schema-4 %s record', async (_label, legacy) => {
    const indexedDb = new IDBFactory();
    const databaseName = `over-budget-four-neighbor-${legacy}`;
    const { hostile } = overBudgetInterpolationProjects(legacy);
    await seedStoredRecord(indexedDb, databaseName, hostile as unknown as Record<string, unknown>);
    const before = await readStoredRecord(indexedDb, databaseName, hostile.id);
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName);

    await expect(repository.load(hostile.id)).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('estimated work of 25,005,000 cell passes'),
    });
    expect(await repository.list()).toEqual([
      expect.objectContaining({
        id: hostile.id,
        entryState: expect.objectContaining({
          status: 'corrupt',
          reason: expect.stringContaining('25,005,000 cell passes'),
        }),
      }),
    ]);
    expect(await readStoredRecord(indexedDb, databaseName, hostile.id)).toEqual(before);
  });

  it('persists equivalent projects across repository instances', async () => {
    const indexedDb = new IDBFactory();
    const first = new IndexedDbProjectRepository(indexedDb, 'test-projects');
    const project = createProjectFixture();
    await first.create(project);
    const second = new IndexedDbProjectRepository(indexedDb, 'test-projects');
    const restored = await second.load(project.id);
    expect(restored).toEqual(project);
    expect(restored.activeTerrainLayerId).toBe('terrain-derived');
    expect(restored.spatialReference).toEqual(project.spatialReference);
    expect(Number.isNaN(restored.terrainLayers[0].elevations[1])).toBe(true);
  });

  it('lists, atomically migrates, and reopens the exact schema-2 stored project shape', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'schema-2-upgrade';
    const migrationTimestamp = '2026-07-29T15:00:00.000Z';
    const source = createProjectFixture();
    const schema2 = schema2StoredRecord(source);
    await seedStoredRecord(indexedDb, databaseName, schema2);
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName, {
      migrationClock: () => migrationTimestamp,
    });

    expect(await repository.list()).toEqual([
      expect.objectContaining({
        id: source.id,
        name: source.name,
        terrainLayerCount: 2,
      }),
    ]);
    expect((await readStoredRecord(indexedDb, databaseName, source.id)).schemaVersion).toBe(2);

    const migrated = await repository.load(source.id);
    expect(migrated.schemaVersion).toBe(LAND_PROJECT_SCHEMA_VERSION);
    expect(migrated.sourceSchemaVersion).toBe(2);
    expect(migrated.migrationHistory).toEqual([
      { fromVersion: 2, toVersion: 3, migratedAt: migrationTimestamp },
      { fromVersion: 3, toVersion: 4, migratedAt: migrationTimestamp },
      { fromVersion: 4, toVersion: 5, migratedAt: migrationTimestamp },
      { fromVersion: 5, toVersion: 6, migratedAt: migrationTimestamp },
    ]);
    expect(migrated.settings).toEqual({
      verticalExaggeration: source.settings.verticalExaggeration,
      selectedParcelId: source.settings.selectedParcelId,
      selectedOperationalLayerId: null,
      selectedOperationalFeatureId: null,
      viewMode: 'perspective-3d',
      gridVisible: true,
      wireframe: false,
      parcelOverlayVisible: true,
      parcelOverlayOpacity: 0.9,
      terrainOpacity: 1,
      colorRamp: 'elevation',
      inspectorVisible: true,
    });
    expect(migrated.id).toBe(source.id);
    expect(migrated.createdAt).toBe(source.createdAt);
    expect(migrated.updatedAt).toBe(source.updatedAt);
    expect(migrated.activeTerrainLayerId).toBe(source.activeTerrainLayerId);
    expect(migrated.spatialReference).toEqual(source.spatialReference);
    expect(migrated.parcels).toEqual(source.parcels);
    expect(migrated.observations).toEqual(source.observations);
    expect(migrated.notes).toEqual(source.notes);
    expect(migrated.workItems).toEqual(source.workItems);
    expect(migrated.attachments).toEqual(source.attachments);
    expect(migrated.terrainLayers.map((layer) => layer.id)).toEqual(
      source.terrainLayers.map((layer) => layer.id),
    );
    for (const [index, layer] of migrated.terrainLayers.entries()) {
      expect(layer.elevations).toEqual(source.terrainLayers[index].elevations);
      expect(layer.noData.mask).toEqual(source.terrainLayers[index].noData.mask);
      expect(layer.provenance).toEqual(source.terrainLayers[index].provenance);
    }

    const writtenBack = await readStoredRecord(indexedDb, databaseName, source.id);
    expect(writtenBack.schemaVersion).toBe(6);
    expect(writtenBack.migrationHistory).toEqual(migrated.migrationHistory);

    const reopened = new IndexedDbProjectRepository(indexedDb, databaseName, {
      migrationClock: () => {
        throw new Error('A schema-6 record must not migrate again.');
      },
    });
    expect(await reopened.load(source.id)).toEqual(migrated);
  });

  it('leaves a schema-2 record untouched when migrated domain validation fails', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'schema-2-invalid';
    const source = createProjectFixture();
    const schema2 = {
      ...schema2StoredRecord(source),
      settings: {
        verticalExaggeration: 1.5,
        selectedParcelId: 'missing-parcel',
      },
    };
    await seedStoredRecord(indexedDb, databaseName, schema2);
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName, {
      migrationClock: () => '2026-07-29T15:00:00.000Z',
    });

    await expect(repository.load(source.id)).rejects.toMatchObject({ code: 'validation' });
    expect(await readStoredRecord(indexedDb, databaseName, source.id)).toEqual(schema2);
    expect(await repository.list()).toEqual([
      expect.objectContaining({
        id: source.id,
        entryState: expect.objectContaining({ status: 'corrupt' }),
      }),
    ]);
  });

  it('classifies future stored versions as unsupported and malformed schema-2 as corrupt', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'schema-version-classification';
    const source = createProjectFixture();
    await seedStoredRecord(indexedDb, databaseName, source);
    const futureRecord = {
      ...source,
      id: 'future-project',
      name: 'Future project',
      schemaVersion: LAND_PROJECT_SCHEMA_VERSION + 1,
    };
    await seedStoredRecord(indexedDb, databaseName, futureRecord);
    await seedStoredRecord(indexedDb, databaseName, {
      ...schema2StoredRecord(source),
      id: 'malformed-schema-2',
      name: 'Malformed project',
      updatedAt: '2020-01-01T00:00:00.000Z',
      terrainLayers: [],
      activeTerrainLayerId: source.activeTerrainLayerId,
    });
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName, {
      migrationClock: () => '2026-07-29T15:00:00.000Z',
    });

    await expect(repository.load('future-project')).rejects.toMatchObject({
      code: 'unsupported-version',
    });
    await expect(repository.load('malformed-schema-2')).rejects.toMatchObject({
      code: 'validation',
    });
    const summaries = await repository.list();
    expect(summaries.map((summary) => summary.id)).toEqual([
      'future-project',
      source.id,
      'malformed-schema-2',
    ]);
    expect(summaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: source.id,
          entryState: { status: 'available' },
        }),
        expect.objectContaining({
          id: 'future-project',
          name: 'Future project',
          entryState: {
            status: 'unsupported',
            reason: expect.stringContaining('not supported'),
            schemaVersion: LAND_PROJECT_SCHEMA_VERSION + 1,
          },
        }),
        expect.objectContaining({
          id: 'malformed-schema-2',
          entryState: {
            status: 'corrupt',
            reason: expect.stringContaining('Stored project is corrupt'),
          },
        }),
      ]),
    );
    expect(await readStoredRecord(indexedDb, databaseName, 'future-project')).toEqual(futureRecord);
  });

  it('serializes concurrent schema-2 migration across repository instances', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'concurrent-schema-2-upgrade';
    const source = createProjectFixture();
    await seedStoredRecord(indexedDb, databaseName, schema2StoredRecord(source));
    let firstClockCalls = 0;
    let secondClockCalls = 0;
    const first = new IndexedDbProjectRepository(indexedDb, databaseName, {
      migrationClock: () => {
        firstClockCalls += 1;
        return '2026-07-29T15:00:00.000Z';
      },
    });
    const second = new IndexedDbProjectRepository(indexedDb, databaseName, {
      migrationClock: () => {
        secondClockCalls += 1;
        return '2026-07-29T15:00:00.000Z';
      },
    });

    const [firstResult, secondResult] = await Promise.all([
      first.load(source.id),
      second.load(source.id),
    ]);
    expect(firstResult).toEqual(secondResult);
    expect(firstClockCalls + secondClockCalls).toBe(1);
    const stored = await readStoredRecord(indexedDb, databaseName, source.id);
    expect(stored.schemaVersion).toBe(6);
    expect(stored.migrationHistory).toEqual([
      {
        fromVersion: 2,
        toVersion: 3,
        migratedAt: '2026-07-29T15:00:00.000Z',
      },
      {
        fromVersion: 3,
        toVersion: 4,
        migratedAt: '2026-07-29T15:00:00.000Z',
      },
      {
        fromVersion: 4,
        toVersion: 5,
        migratedAt: '2026-07-29T15:00:00.000Z',
      },
      {
        fromVersion: 5,
        toVersion: 6,
        migratedAt: '2026-07-29T15:00:00.000Z',
      },
    ]);
  });

  it('rejects malformed stored records without returning a partial project', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'corrupt-projects';
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName);
    await expect(repository.load('missing')).rejects.toMatchObject({ code: 'not-found' });
    const request = indexedDb.open(databaseName, PROJECT_DATABASE_VERSION);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(PROJECT_OBJECT_STORE, 'readwrite');
    transaction.objectStore(PROJECT_OBJECT_STORE).put({ id: 'corrupt', name: '' });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });

    await expect(repository.load('corrupt')).rejects.toEqual(
      expect.objectContaining<ProjectRepositoryError>({ code: 'validation' }),
    );
    expect(await repository.list()).toEqual([
      expect.objectContaining({
        id: 'corrupt',
        entryState: {
          status: 'corrupt',
          reason: expect.stringContaining('Stored project is corrupt'),
        },
      }),
    ]);
    await repository.delete('corrupt');
    expect(await repository.list()).toEqual([]);
  });

  it.each([
    ['current four-neighbor', FOUR_NEIGHBOR_MEAN_METHOD_ID, false],
    ['current nearest-valid', NEAREST_VALID_CELL_METHOD_ID, false],
    ['pre-v0.5 four-neighbor', FOUR_NEIGHBOR_MEAN_METHOD_ID, true],
  ] as const)(
    'rejects a raw schema-4 %s record with one forged filled cell without rewriting it',
    async (_label, methodId, legacy) => {
      const indexedDb = new IDBFactory();
      const databaseName = `hostile-derived-content-${methodId}-${legacy}`;
      const { hostile } = hostileFilledInterpolationProject(methodId, legacy);
      await seedStoredRecord(
        indexedDb,
        databaseName,
        hostile as unknown as Record<string, unknown>,
      );
      const before = await readStoredRecord(indexedDb, databaseName, hostile.id);
      const repository = new IndexedDbProjectRepository(indexedDb, databaseName);

      await expect(repository.load(hostile.id)).rejects.toMatchObject({ code: 'validation' });
      expect(await repository.list()).toEqual([
        expect.objectContaining({
          id: hostile.id,
          entryState: expect.objectContaining({ status: 'corrupt' }),
        }),
      ]);
      expect(await readStoredRecord(indexedDb, databaseName, hostile.id)).toEqual(before);
    },
  );

  it('lists and loads a raw schema-4 pre-v0.5 four-neighbor project without rewriting evidence', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'pre-v05-four-neighbor';
    const legacy = preV05FourNeighborProject();
    await seedStoredRecord(indexedDb, databaseName, legacy as unknown as Record<string, unknown>);
    const before = await readStoredRecord(indexedDb, databaseName, legacy.id);
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName);

    expect(await repository.list()).toEqual([
      expect.objectContaining({
        id: legacy.id,
        name: legacy.name,
        entryState: { status: 'available' },
      }),
    ]);
    const loaded = await repository.load(legacy.id);
    expect(loaded).toEqual(legacy);
    const provenance = loaded.terrainLayers[1].provenance;
    expect(provenance.classification).toBe('Derived');
    if (provenance.classification !== 'Derived') throw new Error('Expected Derived fixture.');
    expect(provenance.method).toEqual({
      name: 'iterative-four-neighbor-mean',
      version: '1.0.0',
      parameters: { maxIterations: 25, minimumNeighbors: 2 },
    });
    expect(provenance).not.toHaveProperty('sourceFingerprint');
    expect(provenance).not.toHaveProperty('resultContentFingerprint');
    expect(provenance).not.toHaveProperty('changedCellCount');
    expect(provenance).not.toHaveProperty('unresolvedCellCount');
    expect(await readStoredRecord(indexedDb, databaseName, legacy.id)).toEqual(before);
  });

  it.each([
    [
      'source IDs',
      'sourceLayerIds',
      'Derived provenance source layer IDs must be a dense ordinary JSON array',
    ],
    [
      'warning messages',
      'warnings',
      'Derived provenance warnings must be a dense ordinary JSON array',
    ],
    [
      'limitation messages',
      'limitations',
      'Derived provenance limitations must be a dense ordinary JSON array',
    ],
  ] as const)(
    'rejects sparse raw schema-4 Derived %s without changing stored bytes',
    async (_label, field, expectedMessage) => {
      const indexedDb = new IDBFactory();
      const databaseName = `hostile-derived-sparse-${field}`;
      const { valid } = hostileCompleteInterpolationProject();
      const derived = valid.terrainLayers[1];
      if (derived.provenance.classification !== 'Derived') {
        throw new Error('Expected Derived persistence fixture.');
      }
      const hostile = {
        ...valid,
        terrainLayers: [
          valid.terrainLayers[0],
          {
            ...derived,
            provenance: {
              ...derived.provenance,
              [field]: new Array<string>(1),
            },
          },
        ],
      } as unknown as Record<string, unknown>;
      await seedStoredRecord(indexedDb, databaseName, hostile);
      const before = await readStoredRecord(indexedDb, databaseName, valid.id);
      const beforeBytes = storedRecordJsonBytes(before);
      const beforeSparseArray = storedDerivedProvenanceArray(before, field);
      expect(beforeSparseArray).toHaveLength(1);
      expect(Object.prototype.hasOwnProperty.call(beforeSparseArray, 0)).toBe(false);
      const repository = new IndexedDbProjectRepository(indexedDb, databaseName);

      await expect(repository.load(valid.id)).rejects.toMatchObject({
        code: 'validation',
        message: expect.stringContaining(expectedMessage),
      });
      expect(await repository.list()).toEqual([
        expect.objectContaining({
          id: valid.id,
          entryState: expect.objectContaining({ status: 'corrupt' }),
        }),
      ]);
      const after = await readStoredRecord(indexedDb, databaseName, valid.id);
      expect(storedRecordJsonBytes(after)).toEqual(beforeBytes);
      expect(after).toEqual(before);
      const afterSparseArray = storedDerivedProvenanceArray(after, field);
      expect(afterSparseArray).toHaveLength(1);
      expect(Object.prototype.hasOwnProperty.call(afterSparseArray, 0)).toBe(false);
    },
  );

  it('rejects a raw schema-4 record that relabels Derived source bytes as Imported', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'hostile-derived-relabel';
    const { valid } = hostileCompleteInterpolationProject();
    const derived = valid.terrainLayers[1];
    const relabeled = {
      ...valid,
      terrainLayers: [
        valid.terrainLayers[0],
        {
          ...derived,
          provenance: { classification: 'Imported', warnings: [], limitations: [] },
        },
      ],
    } as unknown as Record<string, unknown>;
    await seedStoredRecord(indexedDb, databaseName, relabeled);
    const before = await readStoredRecord(indexedDb, databaseName, valid.id);
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName);

    await expect(repository.load(valid.id)).rejects.toMatchObject({ code: 'validation' });
    expect(await readStoredRecord(indexedDb, databaseName, valid.id)).toEqual(before);
  });

  it('uses atomic add semantics for duplicate IDs', async () => {
    const indexedDb = new IDBFactory();
    const repository = new IndexedDbProjectRepository(indexedDb, 'atomic-duplicate');
    const first = createProjectFixture();
    const second = projectWithChanges(
      first,
      { name: 'Must not replace the first project' },
      () => '2026-07-28T00:00:00.000Z',
    );

    await repository.create(first);
    await expect(repository.create(second)).rejects.toMatchObject({ code: 'duplicate-id' });
    expect(await repository.load(first.id)).toEqual(first);
  });

  it('allows exactly one of two concurrent creates for the same ID', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'concurrent-create';
    const firstRepository = new IndexedDbProjectRepository(indexedDb, databaseName);
    const secondRepository = new IndexedDbProjectRepository(indexedDb, databaseName);
    const first = createProjectFixture();
    const second = projectWithChanges(
      first,
      { name: 'Concurrent second project' },
      () => '2026-07-28T00:00:00.000Z',
    );

    const results = await Promise.allSettled([
      firstRepository.create(first),
      secondRepository.create(second),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejection = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejection?.reason).toMatchObject({ code: 'duplicate-id' });
    const stored = await firstRepository.load(first.id);
    expect([first.name, second.name]).toContain(stored.name);
  });

  it('returns not-found when save and delete targets disappear before their transactions', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'disappearing-targets';
    const repository = new IndexedDbProjectRepository(indexedDb, databaseName);
    const source = createProjectFixture();

    await repository.create(source);
    const saveDeletion = await beginDelete(indexedDb, databaseName, source.id);
    const saveResult = repository.save(source);
    await transactionDone(saveDeletion);
    await expect(saveResult).rejects.toMatchObject({ code: 'not-found' });

    await repository.create(source);
    const deleteDeletion = await beginDelete(indexedDb, databaseName, source.id);
    const deleteResult = repository.delete(source.id);
    await transactionDone(deleteDeletion);
    await expect(deleteResult).rejects.toMatchObject({ code: 'not-found' });
  });

  it('classifies IndexedDB connection failures as storage errors', async () => {
    const unavailable = {
      open() {
        throw new Error('IndexedDB denied');
      },
    } as unknown as IDBFactory;
    const repository = new IndexedDbProjectRepository(unavailable, 'unavailable');
    await expect(repository.list()).rejects.toMatchObject({ code: 'storage' });
  });

  it('shows no hidden project after a guarded Import rejection and repository reopen', async () => {
    const indexedDb = new IDBFactory();
    const databaseName = 'guarded-import-reopen';
    const incoming = copyProjectWithNewIdentity(
      createProjectFixture(),
      'Cancelled incoming project',
      {
        id: () => 'cancelled-incoming-project',
        clock: () => '2026-07-28T00:00:00.000Z',
      },
    );
    const first = new IndexedDbProjectRepository(indexedDb, databaseName);

    await expect(
      first.import(exportProjectBundle(incoming, '2026-07-28T01:00:00.000Z'), {
        collisionStrategy: 'reject',
        importedAt: '2026-07-28T01:00:00.000Z',
        commitGuard: () => false,
      }),
    ).rejects.toMatchObject({ code: 'stale-operation' });

    const reopened = new IndexedDbProjectRepository(indexedDb, databaseName);
    expect(await reopened.list()).toEqual([]);
    await expect(reopened.load(incoming.id)).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe.each([
  {
    name: 'memory',
    createRepository: (): ProjectRepository => new MemoryProjectRepository(),
  },
  {
    name: 'IndexedDB',
    createRepository: (): ProjectRepository =>
      new IndexedDbProjectRepository(new IDBFactory(), crypto.randomUUID()),
  },
])('$name repository collision contract', ({ createRepository }) => {
  it('does not create a project when the final Import commit guard rejects', async () => {
    const repository = createRepository();
    const source = createProjectFixture();
    const incoming = copyProjectWithNewIdentity(source, 'Guarded incoming project', {
      id: () => 'guarded-incoming',
      clock: () => '2026-07-28T00:00:00.000Z',
    });

    await expect(
      repository.import(exportProjectBundle(incoming, '2026-07-28T01:00:00.000Z'), {
        collisionStrategy: 'reject',
        importedAt: '2026-07-28T01:00:00.000Z',
        commitGuard: () => false,
      }),
    ).rejects.toMatchObject({ code: 'stale-operation' });

    expect(await repository.list()).toEqual([]);
    await expect(repository.load(incoming.id)).rejects.toMatchObject({ code: 'not-found' });
  });

  it('does not replace a project when the final Import commit guard rejects', async () => {
    const repository = createRepository();
    const source = createProjectFixture();
    const replacement = projectWithChanges(
      source,
      { name: 'Must never be committed' },
      () => '2026-07-28T01:00:00.000Z',
    );
    await repository.create(source);

    await expect(
      repository.import(exportProjectBundle(replacement, '2026-07-28T02:00:00.000Z'), {
        collisionStrategy: 'replace',
        importedAt: '2026-07-28T02:00:00.000Z',
        commitGuard: () => false,
      }),
    ).rejects.toMatchObject({ code: 'stale-operation' });

    expect(await repository.load(source.id)).toEqual(source);
    expect(await repository.list()).toEqual([expect.objectContaining({ name: source.name })]);
  });

  it('rejects a generated copy ID collision without changing the existing project', async () => {
    const repository = createRepository();
    const source = createProjectFixture();
    const existingCopy = copyProjectWithNewIdentity(source, 'Existing generated copy', {
      id: () => 'generated-copy-id',
      clock: () => '2026-07-28T00:00:00.000Z',
    });
    await repository.create(source);
    await repository.create(existingCopy);
    const exportedAt = '2026-07-28T01:00:00.000Z';
    const before = await repository.export(existingCopy.id, exportedAt);

    await expect(
      repository.import(exportProjectBundle(source, exportedAt), {
        collisionStrategy: 'copy',
        importedAt: exportedAt,
        factories: {
          id: () => existingCopy.id,
          clock: () => '2026-07-28T02:00:00.000Z',
        },
      }),
    ).rejects.toMatchObject({ code: 'duplicate-id' });

    expect(await repository.load(existingCopy.id)).toEqual(existingCopy);
    expect(await repository.export(existingCopy.id, exportedAt)).toEqual(before);
  });

  it('reject import leaves the colliding project unchanged and reports bounded metadata', async () => {
    const repository = createRepository();
    const source = createProjectFixture();
    await repository.create(source);
    const before = await repository.export(source.id, '2026-07-28T01:00:00.000Z');
    await expect(
      repository.import(before, {
        collisionStrategy: 'reject',
        importedAt: '2026-07-28T02:00:00.000Z',
      }),
    ).rejects.toMatchObject({
      code: 'duplicate-id',
      duplicateProject: {
        projectId: source.id,
        projectName: source.name,
        schemaVersion: source.schemaVersion,
      },
    });
    expect(await repository.export(source.id, '2026-07-28T01:00:00.000Z')).toEqual(before);
  });

  it('replace changes only the explicitly imported original ID', async () => {
    const repository = createRepository();
    const source = createProjectFixture();
    const unrelated = copyProjectWithNewIdentity(source, 'Unrelated local project', {
      id: () => 'unrelated-project',
      clock: () => '2026-07-28T00:00:00.000Z',
    });
    const replacement = projectWithChanges(
      source,
      { name: 'Explicit replacement' },
      () => '2026-07-28T01:00:00.000Z',
    );
    await repository.create(source);
    await repository.create(unrelated);

    await repository.import(exportProjectBundle(replacement, '2026-07-28T02:00:00.000Z'), {
      collisionStrategy: 'replace',
      importedAt: '2026-07-28T02:00:00.000Z',
    });

    expect((await repository.load(source.id)).name).toBe('Explicit replacement');
    expect(await repository.load(unrelated.id)).toEqual(unrelated);
  });

  it('relinks project-linked attachment metadata for Save As and Import as Copy', async () => {
    const repository = createRepository();
    const fixture = createProjectFixture();
    const source = createLandProject({
      ...fixture,
      attachments: [
        {
          id: 'project-attachment',
          filename: 'project.txt',
          mediaType: 'text/plain',
          byteSize: 1,
          linkedRecord: { type: 'project', id: fixture.id },
          createdAt: '2026-07-27T12:00:00.000Z',
          updatedAt: '2026-07-27T12:00:00.000Z',
        },
      ],
    });
    await repository.create(source);
    const savedCopy = await repository.saveAs(source, 'Saved project copy', {
      id: () => 'saved-copy',
      clock: () => '2026-07-28T00:00:00.000Z',
    });
    expect(savedCopy.attachments[0].linkedRecord).toEqual({
      type: 'project',
      id: 'saved-copy',
    });

    const importedCopy = await repository.import(
      exportProjectBundle(source, '2026-07-28T01:00:00.000Z'),
      {
        collisionStrategy: 'copy',
        importedAt: '2026-07-28T01:00:00.000Z',
        factories: {
          id: () => 'imported-copy',
          clock: () => '2026-07-28T01:00:00.000Z',
        },
      },
    );
    expect(importedCopy.attachments[0].linkedRecord).toEqual({
      type: 'project',
      id: 'imported-copy',
    });
  });
});

async function beginDelete(
  indexedDb: IDBFactory,
  databaseName: string,
  id: string,
): Promise<IDBTransaction> {
  const request = indexedDb.open(databaseName, PROJECT_DATABASE_VERSION);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = database.transaction(PROJECT_OBJECT_STORE, 'readwrite');
  transaction.objectStore(PROJECT_OBJECT_STORE).delete(id);
  return transaction;
}

function hostileCompleteInterpolationProject(): {
  readonly valid: LandProject;
  readonly hostile: LandProject;
} {
  const base = createProjectFixture();
  const source = base.terrainLayers[0];
  const derived = interpolateMissingElevations(source, {
    generatedAt: '2026-08-12T12:01:00.000Z',
  }).dataset;
  const valid = createLandProject({
    ...base,
    terrainLayers: [source, derived],
    activeTerrainLayerId: derived.id,
  });
  if (derived.provenance.classification !== 'Derived') {
    throw new Error('Expected Derived persistence fixture.');
  }
  const hostile = {
    ...valid,
    terrainLayers: [
      source,
      {
        ...derived,
        provenance: {
          ...derived.provenance,
          sourceFingerprint: 'fnv1a64:9999999999999999',
        },
      },
    ],
  } as LandProject;
  return { valid, hostile };
}

function hostileFilledInterpolationProject(
  methodId: InterpolationMethodId,
  legacy: boolean,
): { readonly valid: LandProject; readonly hostile: LandProject } {
  const base = createProjectFixture();
  const source = base.terrainLayers[0];
  const current = interpolateMissingElevations(source, {
    methodId,
    ...(methodId === NEAREST_VALID_CELL_METHOD_ID
      ? { methodParameters: { maximumDistanceCells: null } }
      : {}),
    generatedAt: '2026-08-12T12:01:00.000Z',
  }).dataset;
  if (current.provenance.classification !== 'Derived') {
    throw new Error('Expected Derived persistence fixture.');
  }
  const derived = legacy
    ? createTerrainDataset({
        ...current,
        provenance: {
          classification: 'Derived',
          sourceLayerIds: current.provenance.sourceLayerIds,
          method: current.provenance.method,
          units: current.provenance.units,
          generatedAt: current.provenance.generatedAt,
          warnings: current.provenance.warnings,
          limitations: current.provenance.limitations,
        },
      })
    : current;
  const valid = createLandProject({
    ...base,
    terrainLayers: [source, derived],
    activeTerrainLayerId: derived.id,
  });
  const filledIndex = source.noData.mask.findIndex(
    (missing, index) => missing && !derived.noData.mask[index],
  );
  const hostileDerived = {
    ...derived,
    elevations: derived.elevations.map((value, index) =>
      index === filledIndex ? value + 0.25 : value,
    ),
  } as TerrainDataset;
  return {
    valid,
    hostile: {
      ...valid,
      terrainLayers: [source, hostileDerived],
    } as LandProject,
  };
}

function overBudgetInterpolationProjects(legacy: boolean): {
  readonly valid: LandProject;
  readonly hostile: LandProject;
} {
  const base = createProjectFixture();
  const template = base.terrainLayers[0];
  const cellCount = 25_005;
  const elevations = new Array<number>(cellCount).fill(10);
  const mask = new Array<boolean>(cellCount).fill(false);
  elevations[cellCount - 1] = Number.NaN;
  mask[cellCount - 1] = true;
  const source = createTerrainDataset({
    ...template,
    id: 'repository-work-budget-source',
    source: { ...template.source, fingerprint: 'fnv1a64:2500500000000001' },
    width: 5_001,
    height: 5,
    elevations,
    noData: { mask, sourceValue: -9999 },
  });
  const derived = interpolateMissingElevations(source, {
    maxIterations: 1,
    minimumNeighbors: 1,
    generatedAt: '2026-08-15T00:00:00.000Z',
  }).dataset;
  const valid = createLandProject({
    ...base,
    terrainLayers: [source, derived],
    activeTerrainLayerId: derived.id,
  });
  if (derived.provenance.classification !== 'Derived') {
    throw new Error('Expected Derived work-budget fixture.');
  }
  const request = normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID, {
    maxIterations: 1_000,
    minimumNeighbors: 1,
  });
  const fullProvenance = {
    ...derived.provenance,
    method: {
      name: request.methodId,
      version: request.methodVersion,
      parameters: request.parameters,
    },
  };
  const hostileDerived = {
    ...derived,
    source: {
      ...derived.source,
      fingerprint: fingerprintText(
        `${source.source.fingerprint}:${interpolationMethodDerivedIdentity(source.id, request)}`,
      ),
    },
    provenance: legacy
      ? {
          classification: fullProvenance.classification,
          sourceLayerIds: fullProvenance.sourceLayerIds,
          method: fullProvenance.method,
          units: fullProvenance.units,
          generatedAt: fullProvenance.generatedAt,
          warnings: fullProvenance.warnings,
          limitations: fullProvenance.limitations,
        }
      : fullProvenance,
  } as TerrainDataset;
  return {
    valid,
    hostile: {
      ...valid,
      terrainLayers: [source, hostileDerived],
      activeTerrainLayerId: hostileDerived.id,
    } as LandProject,
  };
}

function preV05FourNeighborProject(): LandProject {
  const base = createProjectFixture();
  const source = base.terrainLayers[0];
  const current = interpolateMissingElevations(source, {
    generatedAt: '2026-07-27T12:01:00.000Z',
  }).dataset;
  if (current.provenance.classification !== 'Derived') {
    throw new Error('Expected Derived persistence fixture.');
  }
  const derived = createTerrainDataset({
    ...current,
    provenance: {
      classification: 'Derived',
      sourceLayerIds: current.provenance.sourceLayerIds,
      method: current.provenance.method,
      units: current.provenance.units,
      generatedAt: current.provenance.generatedAt,
      warnings: current.provenance.warnings,
      limitations: current.provenance.limitations,
    },
  });
  return createLandProject({
    ...base,
    terrainLayers: [source, derived],
    activeTerrainLayerId: derived.id,
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function schema2StoredRecord(project: LandProject): Record<string, unknown> {
  return {
    ...project,
    schemaVersion: 2,
    sourceSchemaVersion: 2,
    settings: {
      verticalExaggeration: project.settings.verticalExaggeration,
      selectedParcelId: project.settings.selectedParcelId,
    },
    migrationHistory: [],
  };
}

async function seedStoredRecord(
  indexedDb: IDBFactory,
  databaseName: string,
  record: Record<string, unknown>,
): Promise<void> {
  const request = indexedDb.open(databaseName, PROJECT_DATABASE_VERSION);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(PROJECT_OBJECT_STORE)) {
        request.result.createObjectStore(PROJECT_OBJECT_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = database.transaction(PROJECT_OBJECT_STORE, 'readwrite');
  transaction.objectStore(PROJECT_OBJECT_STORE).put(record);
  await transactionDone(transaction);
  database.close();
}

async function readStoredRecord(
  indexedDb: IDBFactory,
  databaseName: string,
  id: string,
): Promise<Record<string, unknown>> {
  const request = indexedDb.open(databaseName, PROJECT_DATABASE_VERSION);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = database.transaction(PROJECT_OBJECT_STORE, 'readonly');
  const storedRequest = transaction.objectStore(PROJECT_OBJECT_STORE).get(id);
  const record = await new Promise<Record<string, unknown>>((resolve, reject) => {
    storedRequest.onsuccess = () => resolve(storedRequest.result as Record<string, unknown>);
    storedRequest.onerror = () => reject(storedRequest.error);
  });
  await transactionDone(transaction);
  database.close();
  return record;
}

function storedDerivedProvenanceArray(
  record: Record<string, unknown>,
  field: 'sourceLayerIds' | 'warnings' | 'limitations',
): unknown[] {
  const terrainLayers = record.terrainLayers as Array<Record<string, unknown>>;
  const provenance = terrainLayers[1].provenance as Record<string, unknown>;
  return provenance[field] as unknown[];
}

function storedRecordJsonBytes(record: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(record));
}
