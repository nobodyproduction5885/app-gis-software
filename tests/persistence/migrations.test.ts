import { describe, expect, it } from 'vitest';
import { createLandProject, type LandProjectInput } from '../../src/domain/project';
import {
  UnsupportedProjectVersionError,
  migrateProjectRecord,
} from '../../src/persistence/migrations';
import { createProjectFixture } from '../helpers/projectFixture';
import { createOperationalProjectFixture } from '../helpers/operationalFixture';

describe('project schema 6 migration', () => {
  it('migrates schema 5 immutably with empty operational collections and null selection', () => {
    const source = JSON.parse(JSON.stringify(createProjectFixture())) as Record<string, unknown>;
    source.schemaVersion = 5;
    delete source.operationalFeatureLayers;
    delete source.operationalFeatures;
    const settings = source.settings as Record<string, unknown>;
    delete settings.selectedOperationalLayerId;
    delete settings.selectedOperationalFeatureId;
    const before = JSON.stringify(source);

    const migrated = migrateProjectRecord(source, '2026-08-28T12:00:00.000Z');

    expect(JSON.stringify(source)).toBe(before);
    expect(migrated).toMatchObject({
      schemaVersion: 6,
      operationalFeatureLayers: [],
      operationalFeatures: [],
      settings: {
        selectedOperationalLayerId: null,
        selectedOperationalFeatureId: null,
      },
    });
    expect((migrated.migrationHistory as unknown[]).at(-1)).toEqual({
      fromVersion: 5,
      toVersion: 6,
      migratedAt: '2026-08-28T12:00:00.000Z',
    });
    const project = createLandProject(migrated as unknown as LandProjectInput);
    expect(project.schemaVersion).toBe(6);
    expect(project.terrainLayers).toHaveLength(2);
    expect(project.attachments).toHaveLength(1);
  });

  it('does not trust undeclared schema-5 operational values', () => {
    const source = JSON.parse(JSON.stringify(createProjectFixture())) as Record<string, unknown>;
    source.schemaVersion = 5;
    source.operationalFeatureLayers = [{ hostile: true }];
    source.operationalFeatures = [{ hostile: true }];
    (source.settings as Record<string, unknown>).selectedOperationalLayerId = 'hostile';
    (source.settings as Record<string, unknown>).selectedOperationalFeatureId = 'hostile';
    const migrated = migrateProjectRecord(source, '2026-08-28T12:00:00.000Z');
    expect(migrated.operationalFeatureLayers).toEqual([]);
    expect(migrated.operationalFeatures).toEqual([]);
    expect(migrated.settings).toMatchObject({
      selectedOperationalLayerId: null,
      selectedOperationalFeatureId: null,
    });
  });

  it('fails closed on future or corrupt schema versions', () => {
    expect(() => migrateProjectRecord({ schemaVersion: 7 }, '2026-08-28T12:00:00.000Z')).toThrow(
      UnsupportedProjectVersionError,
    );
    expect(() => migrateProjectRecord({ schemaVersion: '6' }, '2026-08-28T12:00:00.000Z')).toThrow(
      /must be an integer/,
    );
  });

  it('does not admit forged current-schema Imported provenance after migration dispatch', () => {
    const source = structuredClone(createOperationalProjectFixture()) as unknown as Record<
      string,
      unknown
    >;
    const feature = (source.operationalFeatures as Array<Record<string, unknown>>)[0];
    feature.provenance = {
      ...(feature.provenance as Record<string, unknown>),
      classification: 'Imported',
      sourceFeatureIndex: 0,
    };
    expect(() => migrateProjectRecord(source, '2026-08-28T12:00:00.000Z')).toThrow(
      /preserve bounded source geometry/i,
    );
  });
});
