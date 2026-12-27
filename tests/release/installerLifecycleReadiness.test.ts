import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  path.join(process.cwd(), 'scripts', 'installer-lifecycle.mjs'),
  'utf8',
);
const normalizedSource = source.replace(/\s+/gu, ' ');
const packageUsgsSource = readFileSync(
  path.join(process.cwd(), 'scripts', 'package-usgs-smoke.mjs'),
  'utf8',
);

describe('installer lifecycle readiness', () => {
  it('waits for the exact installed FileVersion after every installer run', () => {
    expect(source.match(/await waitForInstalledExecutableVersion\(/gu)).toHaveLength(3);
    expect(source).not.toContain('waitForPath(installedExecutable');
    expect(normalizedSource).toContain(
      "await waitForInstalledExecutableVersion( installedExecutable, '0.6.0-rc.1', 30_000, 'base installation', );",
    );
    expect(normalizedSource).toContain(
      "await waitForInstalledExecutableVersion( installedExecutable, packageJson.version, 30_000, 'candidate upgrade installation', );",
    );
    expect(normalizedSource).toContain(
      "await waitForInstalledExecutableVersion( installedExecutable, packageJson.version, 30_000, 'candidate reinstall installation', );",
    );

    const installerRuns = [...source.matchAll(/run\((?:base|candidate)Installer, \['\/S'\]/gu)].map(
      (match) => match.index ?? -1,
    );
    const readinessChecks = [...source.matchAll(/await waitForInstalledExecutableVersion\(/gu)].map(
      (match) => match.index ?? -1,
    );
    expect(installerRuns).toHaveLength(3);
    expect(readinessChecks).toHaveLength(3);
    installerRuns.forEach((installerRun, index) => {
      expect(readinessChecks[index]).toBeGreaterThan(installerRun);
      if (index < installerRuns.length - 1) {
        expect(readinessChecks[index]).toBeLessThan(installerRuns[index + 1]);
      }
    });
  });

  it('requires stable version and stat identity rather than path existence', () => {
    const readinessHelper = source.slice(
      source.indexOf('async function waitForInstalledExecutableVersion'),
      source.indexOf('async function waitForScopedUninstall'),
    );

    expect(readinessHelper).toContain("Get-Item -LiteralPath '${escapedTarget}'");
    expect(readinessHelper).toContain('$item.VersionInfo.FileVersion');
    expect(readinessHelper).toContain('$item.Length');
    expect(readinessHelper).toContain('$item.LastWriteTimeUtc');
    expect(readinessHelper).toContain('lastObservation.fileVersion === expectedVersion');
    expect(readinessHelper).toContain('identity === previousIdentity');
    expect(readinessHelper).toContain('stableReadCount >= 2');
    expect(readinessHelper).toContain('previousIdentity = null');
    expect(readinessHelper).toContain('Last observation: ${JSON.stringify(lastObservation)}');
  });

  it('labels inspection stages and bounds safe UI and IndexedDB failure summaries', () => {
    for (const stage of [
      'base pre-upgrade inspection',
      'candidate post-upgrade inspection',
      'candidate post-reinstall inspection',
    ]) {
      expect(source).toContain(`'${stage}'`);
    }

    const diagnosticsHelper = source.slice(
      source.indexOf('async function installedProjectFailureDiagnostics'),
      source.indexOf('function assertCompleteUpgradeFixture'),
    );
    expect(diagnosticsHelper).toContain('select[aria-label="Local projects"]');
    expect(diagnosticsHelper).toContain('.slice(0, 25)');
    expect(diagnosticsHelper).toContain('indexedDB.databases()');
    expect(diagnosticsHelper).toContain('.slice(0, 10)');
    expect(diagnosticsHelper).toContain('database.objectStoreNames.contains("projects")');
    expect(diagnosticsHelper).toContain('store.openCursor()');
    expect(diagnosticsHelper).toContain('id: clip(project?.id)');
    expect(diagnosticsHelper).toContain('name: clip(project?.name)');
    expect(diagnosticsHelper).toContain('schemaVersion: Number.isSafeInteger(project?.schemaVersion)');
    expect(diagnosticsHelper).not.toContain('getAll()');
    expect(diagnosticsHelper).not.toContain('terrainLayers');
    expect(normalizedSource).toContain(
      'Installed project inspection failed during ${stage}: ${reason} Diagnostics: ${JSON.stringify(diagnostics)}',
    );
  });

  it('records separate interpolation identity and content evidence', () => {
    expect(source).toContain('Derived identity fingerprint');
    expect(source).toContain('Result content fingerprint');
    expect(source).toContain('interpolationPreviewIdentityFingerprint');
    expect(source).toContain('interpolationPreviewContentFingerprint');
    expect(source).not.toContain('interpolationPreviewFingerprint:');
    expect(source).not.toContain('Output fingerprint');
  });

  it('binds installed PDF exports to the exact application-suggested filename', () => {
    expect(normalizedSource).toContain(
      'expectedInitialFilename: `Packaged-USGS-acceptance-${scope}-report.pdf`',
    );
  });

  it('downloads and stabilizes the prepared candidate backup before application close', () => {
    expect(normalizedSource).toContain(
      "await click(app.cdp, 'Export Project'); await clickLink(app.cdp, 'Download prepared bundle');",
    );
    expect(normalizedSource).toContain(
      'const backup = await waitForNewFile(downloadDirectory, existingBackups, /\\.ltwproj$/i, 30_000); await waitForStablePath(backup, 30_000);',
    );
  });

  it('uses the shipped legacy-reference control while seeding the upgrade fixture', () => {
    expect(packageUsgsSource).toContain("await click(cdp, 'Add Legacy Reference');");
    expect(packageUsgsSource).not.toContain("await click(cdp, 'Add Attachment Metadata');");
  });

  it('requires exact migration provenance without treating it as project-content drift', () => {
    expect(normalizedSource).toContain(
      'afterUpgrade.project.sourceSchemaVersion !== (beforeUpgrade.project.sourceSchemaVersion ?? beforeUpgrade.project.schemaVersion)',
    );
    expect(normalizedSource).toContain(
      "afterUpgrade.project.migrationHistory !== [beforeUpgrade.project.migrationHistory, '5->6'].filter(Boolean).join('|')",
    );
    const equivalenceHelper = source.slice(
      source.indexOf('function equivalentProjectStateAcrossSchemaUpgrade'),
      source.indexOf('async function launch'),
    );
    expect(equivalenceHelper).toContain('delete state.schemaVersion;');
    expect(equivalenceHelper).toContain('delete state.sourceSchemaVersion;');
    expect(equivalenceHelper).toContain('delete state.migrationHistory;');
    expect(equivalenceHelper).toContain(
      'return canonicalSerialize(normalize(before)) === canonicalSerialize(normalize(after));',
    );
    expect(equivalenceHelper).not.toContain(
      'return JSON.stringify(normalize(before)) === JSON.stringify(normalize(after));',
    );
  });
});
