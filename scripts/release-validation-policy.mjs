export const PACKAGE_SMOKE_OVERRIDE_VARIABLES = Object.freeze([
  'LAND_TERRAIN_ALLOW_LIVE_USGS',
  'LAND_TERRAIN_EXPECTED_DEFAULT_PROFILE',
  'LAND_TERRAIN_EXPECTED_MIGRATION_HISTORY',
  'LAND_TERRAIN_EXPECTED_PROJECT_SCHEMA',
  'LAND_TERRAIN_PACKAGED_EXECUTABLE',
  'LAND_TERRAIN_PACKAGED_PROFILE',
  'LAND_TERRAIN_PACKAGE_USGS_MODE',
  'LAND_TERRAIN_PRESERVE_PROFILE',
  'LAND_TERRAIN_SEED_COMPLETE_PROJECT',
  'LAND_TERRAIN_USE_DEFAULT_PROFILE',
]);

export function assertSafeReleaseInvocationEnvironment(environment) {
  if (environment.LAND_TERRAIN_USE_DEFAULT_PROFILE === '1') {
    throw new Error(
      'Release validation refuses ambient default-profile package smoke mode. The release gate must use run-owned isolated profiles; installer lifecycle acceptance selects its synthetic default profile explicitly.',
    );
  }
}

export function buildReleaseChildEnvironment(environment, releaseIdentity) {
  const childEnvironment = { ...environment };
  for (const name of PACKAGE_SMOKE_OVERRIDE_VARIABLES) delete childEnvironment[name];
  return { ...childEnvironment, ...releaseIdentity };
}

export function assertExactCleanReleaseSource({ expectedSha, actualSha, status, stage }) {
  if (!/^[0-9a-f]{40}$/iu.test(expectedSha) || !/^[0-9a-f]{40}$/iu.test(actualSha)) {
    throw new Error(`Could not verify the exact release source at ${stage}.`);
  }
  if (actualSha !== expectedSha) {
    throw new Error(
      `Release source HEAD changed during validation at ${stage} (${expectedSha} -> ${actualSha}).`,
    );
  }
  if (status.trim()) {
    throw new Error(
      `Release source is not clean at ${stage}; commit or remove tracked/unignored changes before validation.`,
    );
  }
}
