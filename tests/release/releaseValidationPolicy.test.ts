import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertExactCleanReleaseSource,
  assertSafeReleaseInvocationEnvironment,
  buildReleaseChildEnvironment,
  PACKAGE_SMOKE_OVERRIDE_VARIABLES,
} from '../../scripts/release-validation-policy.mjs';

const sha = 'a'.repeat(40);

describe('release validation policy', () => {
  it('requires the same clean exact source before and after release gates', () => {
    expect(() =>
      assertExactCleanReleaseSource({
        expectedSha: sha,
        actualSha: sha,
        status: '',
        stage: 'before release validation',
      }),
    ).not.toThrow();
    expect(() =>
      assertExactCleanReleaseSource({
        expectedSha: sha,
        actualSha: 'b'.repeat(40),
        status: '',
        stage: 'after recorded release gates',
      }),
    ).toThrow(/HEAD changed/);
    expect(() =>
      assertExactCleanReleaseSource({
        expectedSha: sha,
        actualSha: sha,
        status: ' M src/App.tsx\n',
        stage: 'after recorded release gates',
      }),
    ).toThrow(/not clean/);
    expect(() =>
      assertExactCleanReleaseSource({
        expectedSha: 'not-a-sha',
        actualSha: sha,
        status: '',
        stage: 'before release validation',
      }),
    ).toThrow(/Could not verify/);
  });

  it('rejects ambient default-profile mode before any release work starts', () => {
    expect(() =>
      assertSafeReleaseInvocationEnvironment({ LAND_TERRAIN_USE_DEFAULT_PROFILE: '1' }),
    ).toThrow(/refuses ambient default-profile/);
    expect(() => assertSafeReleaseInvocationEnvironment({})).not.toThrow();
  });

  it('removes every package-smoke override while preserving release identity and unrelated env', () => {
    const environment = Object.fromEntries(
      PACKAGE_SMOKE_OVERRIDE_VARIABLES.map((name) => [name, `unsafe-${name}`]),
    );
    const child = buildReleaseChildEnvironment(
      { ...environment, PATH: 'safe-path', LAND_TERRAIN_REAL_PROFILE_BACKUP: 'verified-backup' },
      {
        LAND_TERRAIN_RELEASE_MODE: 'all',
        LAND_TERRAIN_RELEASE_RUN_ID: 'run-id',
        LAND_TERRAIN_RELEASE_STARTED_AT: '2026-08-12T00:00:00.000Z',
      },
    );

    for (const name of PACKAGE_SMOKE_OVERRIDE_VARIABLES) expect(child[name]).toBeUndefined();
    expect(child).toMatchObject({
      PATH: 'safe-path',
      LAND_TERRAIN_REAL_PROFILE_BACKUP: 'verified-backup',
      LAND_TERRAIN_RELEASE_MODE: 'all',
      LAND_TERRAIN_RELEASE_RUN_ID: 'run-id',
      LAND_TERRAIN_RELEASE_STARTED_AT: '2026-08-12T00:00:00.000Z',
    });
  });

  it('keeps packaged persistence migration acceptance aligned to schema 6', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'scripts', 'package-persistence-smoke.mjs'),
      'utf8',
    );

    expect(source).toContain("LAND_TERRAIN_EXPECTED_PROJECT_SCHEMA ?? '6'");
    expect(source).toContain(
      "LAND_TERRAIN_EXPECTED_MIGRATION_HISTORY ?? '2->3|3->4|4->5|5->6'",
    );
    expect(source).toContain('[3, 4, 5, 6].includes(expectedProjectSchema)');
    expect(source).toContain(
      '/including [1-9][0-9,]* parcel and [0-9][0-9,]* operational overlay vertices/',
    );
  });
});
