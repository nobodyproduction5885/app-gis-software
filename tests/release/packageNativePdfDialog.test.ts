import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  NATIVE_PDF_DIALOG_CYCLES,
  assertNativePdfDirectoryTransition,
  buildNativePdfRunIdentity,
  validateNativePdfArtifact,
  validateNativePdfDialogEvidence,
} from '../../scripts/native-pdf-dialog-evidence.mjs';
import {
  buildNativePdfDialogScript,
  parseNativePdfDialogEvidence,
} from '../../scripts/native-pdf-dialog.mjs';
import {
  boundedExactExecutableProcessCensus,
  finalizeNativePdfApplicationClose,
  nativeArtifactWaitFailureMetadata,
  nativeDialogFailureMetadata,
  nativeProcessCensusFailureMetadata,
} from '../../scripts/package-native-pdf-dialog.mjs';

const expected = {
  sourceSha: 'a'.repeat(40),
  version: '0.7.0-rc.1',
  releaseMode: 'all',
  runId: 'current-run',
  runStartedAt: '2026-08-22T12:00:00.000Z',
};

describe('seven-cycle packaged native PDF dialog gate', () => {
  it('binds discovery to exact owned Win32 dialogs without desktop UI Automation enumeration', () => {
    const script = nativeScript();
    expect(script).toContain('FindOwnedDialogs([uint32[]]@($ownedIds)');
    expect(script).toContain('GetWindowThreadProcessId(hWnd, out pid)');
    expect(script).toContain('!owned.Contains(pid)');
    expect(script).toContain('String.Equals(className.ToString(), "#32770"');
    expect(script).toContain('String.Equals(title.ToString(), expectedTitle');
    expect(script).toContain("$rootProcess.ExecutablePath -ne 'C:\\Candidate\\Land Terrain Workspace.exe'");
    expect(script).toContain('$dialogHandles.Count -gt 1');
    expect(script).toContain('$dialogHandles.Count -eq 1');
    expect(script).toContain('AutomationElement]::FromHandle($windowHandle)');
    expect(script).not.toContain('AutomationElement]::RootElement');
  });

  it('requires exactly one owned filename control and Save control', () => {
    const script = nativeScript();
    expect(script).toContain("AutomationId -eq '1001'");
    expect(script).toContain("AutomationId -eq '1'");
    expect(script).toContain("Current.Name -eq 'Save report'");
    expect(script).toContain('$fileNames.Count -ne 1 -or $saves.Count -ne 1');
    expect(script).toContain('GetDlgCtrlID(fileName) == 1001');
    expect(script).toContain('GetDlgCtrlID(button) == 1');
    expect(script).toContain('GetAncestor(fileName, 2) == dialog');
    expect(script).toContain('GetAncestor(button, 2) == dialog');
  });

  it('uses ValuePattern when supported and the exact owned HWND only when unsupported', () => {
    const script = nativeScript();
    expect(script).toContain('[System.Windows.Automation.ValuePattern]::Pattern');
    expect(script).toContain('if ($valuePatternAvailable) {');
    expect(script).toContain('$valuePattern.Current.IsReadOnly');
    expect(script).toContain('$valuePattern.SetValue($expectedDestination)');
    expect(script).toContain('$readback = $valuePattern.Current.Value');
    expect(script).toContain('Test-CanonicalDestination $readback');
    expect(script).toContain("$mechanism = 'wm-settext-owned-hwnd'");
    expect(script).toContain('if ($valuePatternProbeAttempts -ne 20)');
    expect(script).toContain('SetOwnedFilenameText(');
    expect(script).toContain('SendMessageTimeoutString(fileName, 0x000C');
    expect(script).toContain('StringComparison.Ordinal)');
  });

  it('bounds and reports every exact-control ValuePattern availability probe', () => {
    const script = nativeScript();
    expect(script).toContain('for ($probe = 1; $probe -le 20; $probe++)');
    expect(script).toContain(
      '$currentFileName = [System.Windows.Automation.AutomationElement]::FromHandle($fileNameHandle)',
    );
    expect(script).toContain('$currentFileName.Current.ProcessId -ne $ownedDialogPid');
    expect(script).toContain('[IntPtr]$currentFileName.Current.NativeWindowHandle -ne $fileNameHandle');
    expect(script).toContain('Fail-FilenameEntry 223');
    expect(script).toContain('Fail-FilenameEntry 224');
    expect(script).toContain('probeAttempts=$probeAttempts');
    expect(script).toContain('supportedPatternIds=$supportedPatternIds');
    expect(script).toContain('$relatedControls.Count -ge 16');
    expect(script).toContain('relatedControls=$($relatedControls -join');
    expect(script).toContain('valuePatternProbeAttempts = $valuePatternProbeAttempts');
    expect(script).toContain('valuePatternProbeResult = $valuePatternProbeResult');
  });

  it('revalidates ownership around filename entry and exact Save invocation', () => {
    const script = nativeScript();
    expect(script.match(/MatchesOwnedDialog\(/gu)?.length).toBeGreaterThanOrEqual(10);
    expect(script).toContain('public static int ActivateOwnedFilename');
    expect(script).toContain('public static int InvokeOwnedSave');
    expect(script).toContain(
      'SendMessageTimeout(dialog, 0x0111, (UIntPtr)1U, button, 0x0023, commandTimeout',
    );
    expect(script).toContain("saveInvocationMechanism = $saveInvocationMechanism");
    expect(script).toContain('GetForegroundWindow() != dialog');
    expect(script).toContain('MatchesActiveDialog(targetThread, dialog, button)');
    expect(script).toContain('$remainingDialogs.Count -ne 0');
    expect(script).toContain('remainingMatchCount = 0');
  });

  it('uses no global keyboard, clipboard, pointer, or broad activation mechanism', () => {
    const script = nativeScript();
    for (const forbidden of [
      'SendKeys',
      'AppActivate',
      'Clipboard',
      'SendInput',
      'mouse_event',
      'SetCursorPos',
      'System.Windows.Forms',
    ]) {
      expect(script).not.toContain(forbidden);
    }
  });

  it('accepts only sanitized exact-owned helper evidence', () => {
    const value = dialogEvidence();
    expect(parseNativePdfDialogEvidence(JSON.stringify(value))).toEqual(value);
    expect(() =>
      parseNativePdfDialogEvidence(
        JSON.stringify({
          ...value,
          redactedExpectedFilename: 'C:\\Samples\\Demo\\private.pdf',
        }),
      ),
    ).toThrow(/failed validation/);
    expect(
      parseNativePdfDialogEvidence(
        JSON.stringify({
          ...value,
          filenameEntryMechanism: 'uia-value-pattern',
          valuePatternProbeResult: 'supported',
          valuePatternProbeAttempts: 2,
        }),
      ),
    ).toMatchObject({ filenameEntryMechanism: 'uia-value-pattern' });
    expect(() =>
      parseNativePdfDialogEvidence(
        JSON.stringify({ ...value, filenameEntryMechanism: 'global-input' }),
      ),
    ).toThrow(/failed validation/);
  });

  it('requires exactly seven complete passing cycles', () => {
    expect(validateNativePdfDialogEvidence(validEvidence(), expected).cycles).toHaveLength(7);
    const incomplete = validEvidence();
    incomplete.cyclesCompleted = 6;
    incomplete.cycles.pop();
    expect(() => validateNativePdfDialogEvidence(incomplete, expected)).toThrow(/seven passing/);
    const failed = validEvidence();
    failed.cycles[3].outcome = 'failed';
    expect(() => validateNativePdfDialogEvidence(failed, expected)).toThrow(/cycle 4/);
  });

  it('records bounded incomplete census retries before a complete exact-path result', async () => {
    const incomplete = Object.assign(new Error('incomplete census'), {
      code: 'ERR_INCOMPLETE_PROCESS_CENSUS',
    });
    const processCount = vi
      .fn()
      .mockImplementationOnce(() => {
        throw incomplete;
      })
      .mockReturnValueOnce(5);
    const wait = vi.fn(async () => undefined);
    await expect(
      boundedExactExecutableProcessCensus('C:\\Candidate\\Land Terrain Workspace.exe', {
        label: 'cycle census',
        processCount,
        wait,
      }),
    ).resolves.toEqual({
      status: 'passed',
      maxAttempts: 5,
      retryDelayMs: 250,
      retryCount: 1,
      attempts: [
        { ordinal: 1, status: 'incomplete-unreadable-path' },
        { ordinal: 2, status: 'passed', count: 5 },
      ],
      count: 5,
    });
    expect(wait).toHaveBeenCalledExactlyOnceWith(250);
  });

  it('accepts only a fully classified process-census retry sequence', () => {
    const retried = validEvidence();
    retried.cycles[0].processCensus = {
      status: 'passed',
      maxAttempts: 5,
      retryDelayMs: 250,
      retryCount: 1,
      attempts: [
        { ordinal: 1, status: 'incomplete-unreadable-path' },
        { ordinal: 2, status: 'passed', count: 4 },
      ],
      count: 4,
    };
    expect(validateNativePdfDialogEvidence(retried, expected).cycles[0].processCensus).toEqual(
      retried.cycles[0].processCensus,
    );

    const unclassified = validEvidence();
    unclassified.cycles[0].processCensus.attempts.unshift({
      ordinal: 1,
      status: 'unknown-retry',
    });
    unclassified.cycles[0].processCensus.retryCount = 1;
    expect(() => validateNativePdfDialogEvidence(unclassified, expected)).toThrow(
      /process census retry/,
    );
  });

  it('records an exhausted incomplete census without retrying other failures', async () => {
    const incomplete = () =>
      Object.assign(new Error('incomplete census'), { code: 'ERR_INCOMPLETE_PROCESS_CENSUS' });
    let exhausted: unknown;
    try {
      await boundedExactExecutableProcessCensus('C:\\Candidate\\Land Terrain Workspace.exe', {
        label: 'cycle census',
        maxAttempts: 2,
        retryDelayMs: 0,
        processCount: () => {
          throw incomplete();
        },
        wait: async () => undefined,
      });
    } catch (error) {
      exhausted = error;
    }
    expect(nativeProcessCensusFailureMetadata(exhausted)).toEqual({
      processCensus: {
        status: 'failed',
        maxAttempts: 2,
        retryDelayMs: 0,
        retryCount: 1,
        attempts: [
          { ordinal: 1, status: 'incomplete-unreadable-path' },
          { ordinal: 2, status: 'incomplete-unreadable-path' },
        ],
      },
    });
    const wait = vi.fn(async () => undefined);
    await expect(
      boundedExactExecutableProcessCensus('C:\\Candidate\\Land Terrain Workspace.exe', {
        label: 'cycle census',
        processCount: () => {
          throw new Error('query failed');
        },
        wait,
      }),
    ).rejects.toThrow(/query failed/);
    expect(wait).not.toHaveBeenCalled();
  });

  it('rejects stale, duplicate, changed, and unexpected artifact transitions', () => {
    const prior = { bytes: 9, sha256: 'a'.repeat(64) };
    const added = { bytes: 10, sha256: 'b'.repeat(64) };
    expect(
      assertNativePdfDirectoryTransition({
        before: new Map([['cycle-01.pdf', prior]]),
        after: new Map([
          ['cycle-01.pdf', prior],
          ['cycle-02.pdf', added],
        ]),
        expectedFilename: 'cycle-02.pdf',
      }),
    ).toMatchObject({ newArtifactCount: 1, preexistingArtifactsUnchanged: true });
    expect(() =>
      assertNativePdfDirectoryTransition({
        before: new Map([['cycle-02.pdf', prior]]),
        after: new Map([['cycle-02.pdf', added]]),
        expectedFilename: 'cycle-02.pdf',
      }),
    ).toThrow(/already existed/);
    expect(() =>
      assertNativePdfDirectoryTransition({
        before: new Map([['cycle-01.pdf', prior]]),
        after: new Map([
          ['cycle-01.pdf', added],
          ['cycle-02.pdf', added],
          ['cycle-02 (1).pdf', added],
        ]),
        expectedFilename: 'cycle-02.pdf',
      }),
    ).toThrow(/stale, duplicate, changed, or unexpected/);
  });

  it('rejects malformed PDF framing', () => {
    expect(validateNativePdfArtifact(Buffer.from('%PDF-1.7\nbody\n%%EOF'))).toEqual({
      headerValid: true,
      trailerValid: true,
    });
    expect(() => validateNativePdfArtifact(Buffer.from('not a PDF'))).toThrow(/signature/);
    expect(() => validateNativePdfArtifact(Buffer.from('%PDF-1.7\nbody'))).toThrow(/EOF/);
  });

  it.each([
    ['source SHA', 'sourceSha', 'b'.repeat(40)],
    ['run ID', 'runId', 'prior-run'],
    ['run start', 'runStartedAt', '2026-08-22T11:00:00.000Z'],
    ['version', 'version', '0.5.0-rc.0'],
  ] as const)('rejects a %s mismatch', (_label, field, value) => {
    const actual = validEvidence();
    Reflect.set(actual, field, value);
    expect(() => validateNativePdfDialogEvidence(actual, expected)).toThrow(/does not match/);
  });

  it('excludes portable mode and requires a complete release identity', () => {
    expect(() =>
      buildNativePdfRunIdentity(
        {
          LAND_TERRAIN_RELEASE_MODE: 'portable',
          LAND_TERRAIN_RELEASE_RUN_ID: 'run',
          LAND_TERRAIN_RELEASE_STARTED_AT: expected.runStartedAt,
        },
        { now: () => expected.runStartedAt, randomId: () => 'id' },
      ),
    ).toThrow(/Windows or all/);
    expect(() =>
      buildNativePdfRunIdentity(
        { LAND_TERRAIN_RELEASE_MODE: 'all' },
        { now: () => expected.runStartedAt, randomId: () => 'id' },
      ),
    ).toThrow(/complete set/);
    expect(
      buildNativePdfRunIdentity({}, { now: () => expected.runStartedAt, randomId: () => 'id' }),
    ).toEqual({
      releaseMode: 'standalone',
      runId: 'standalone-id',
      runStartedAt: expected.runStartedAt,
    });
  });

  it('rejects residual processes, changed protected scope, incomplete cleanup, and private paths', () => {
    const residual = validEvidence();
    residual.finalResidualProcessCount = 1;
    expect(() => validateNativePdfDialogEvidence(residual, expected)).toThrow(/residual/);

    const changed = validEvidence();
    changed.protectedScope.after.bytes = 2;
    expect(() => validateNativePdfDialogEvidence(changed, expected)).toThrow(/protected-scope/);

    const dirtyCleanup = validEvidence();
    dirtyCleanup.cleanup.outputRemoved = false;
    expect(() => validateNativePdfDialogEvidence(dirtyCleanup, expected)).toThrow(/cleanup/);

    const privatePath = validEvidence();
    privatePath.cycles[0].artifact.identity = 'C:\\Samples\\Demo\\private.pdf';
    expect(() => validateNativePdfDialogEvidence(privatePath, expected)).toThrow(
      /absolute private path/,
    );
  });

  it('registers the exact command and Windows gate in the required order only', () => {
    const packageJson = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'));
    const releaseValidate = readFileSync(path.resolve('scripts/release-validate.mjs'), 'utf8');
    const portableStart = releaseValidate.indexOf('const portable = [');
    const windowsStart = releaseValidate.indexOf('const windows = [');
    const fieldGate = releaseValidate.indexOf('Integrated packaged field-workspace smoke');
    const nativeGate = releaseValidate.indexOf('Seven-cycle packaged native PDF dialog smoke');
    const installerGate = releaseValidate.indexOf('Installer upgrade/uninstall lifecycle');

    expect(packageJson.scripts['test:package-native-pdf-dialog']).toBe(
      'node scripts/package-native-pdf-dialog.mjs',
    );
    expect(nativeGate).toBeGreaterThan(windowsStart);
    expect(nativeGate).toBeGreaterThan(fieldGate);
    expect(nativeGate).toBeLessThan(installerGate);
    expect(releaseValidate.slice(portableStart, windowsStart)).not.toContain(
      'test:package-native-pdf-dialog',
    );
    expect(releaseValidate).not.toMatch(/passed\s+(?:29|30)\/\d+|results\.length\s*===\s*(?:29|30)/u);
  });

  it('makes current-run native PDF evidence mandatory for Windows/all release evidence', () => {
    const generator = readFileSync(path.resolve('scripts/generate-release-evidence.mjs'), 'utf8');
    expect(generator).toContain("requiredJson('package-native-pdf-dialog.json')");
    expect(generator).toContain("releaseMode === 'windows' || releaseMode === 'all'");
    expect(generator).toContain('validateNativePdfDialogEvidence');
    expect(generator).toContain('nativePdfDialog,');
  });

  it('uses exact text or aria-label identity for packaged navigation buttons', () => {
    const runner = readFileSync(path.resolve('scripts/package-native-pdf-dialog.mjs'), 'utf8');
    expect(runner).toContain('button.getAttribute("aria-label") === ${expected}');
    expect(runner).toContain('if(matches.length!==1||matches[0].disabled)');
  });

  it('canonicalizes intentional non-finite terrain sentinels for state comparison', () => {
    const runner = readFileSync(path.resolve('scripts/package-native-pdf-dialog.mjs'), 'utf8');
    expect(runner).toContain('if (Number.isNaN(value)) return { number: "NaN" }');
    expect(runner).toContain('if (value === Infinity) return { number: "+Infinity" }');
    expect(runner).toContain('if (Object.is(value, -0)) return { number: "-0" }');
  });

  it('records every bounded ValuePattern probe on a failed cycle', () => {
    expect(
      nativeDialogFailureMetadata(
        new Error(
          'NATIVE_PDF_DIALOG: filename-entry substage=308 mechanism=wm-settext-owned-hwnd probeAttempts=20 valuePatternProbeResult=unsupported failureDialogCloseSubstage=0',
        ),
      ),
    ).toEqual({
      filenameEntrySubstage: 308,
      valuePatternProbeAttempts: 20,
      valuePatternProbeResult: 'unsupported',
      failureDialogCloseSubstage: 0,
    });
    expect(nativeDialogFailureMetadata(new Error('unrelated failure'))).toEqual({});
  });

  it('retains only constrained run-output artifact diagnostics', () => {
    const error = new Error('wait failed');
    Object.defineProperty(error, 'nativePdfArtifactWaitDiagnostic', {
      value: {
        outputFileCount: 1,
        outputArtifacts: [
          {
            identity: '<run-output>/unexpected.pdf',
            bytes: 12,
            sha256: 'a'.repeat(64),
          },
        ],
        rendererStatus: 'saved',
      },
    });
    expect(nativeArtifactWaitFailureMetadata(error)).toMatchObject({
      artifactWaitDiagnostic: { outputFileCount: 1, rendererStatus: 'saved' },
    });
    Reflect.get(error, 'nativePdfArtifactWaitDiagnostic').outputArtifacts[0].identity =
      'C:\\Samples\\Demo\\private.pdf';
    expect(nativeArtifactWaitFailureMetadata(error)).toEqual({});
  });

  it('records graceful close without invoking scoped termination', async () => {
    const calls = [];
    const outcome = await finalizeNativePdfApplicationClose({
      requestPageClose: async () => calls.push('page'),
      closeTransport: async () => calls.push('transport'),
      waitForExit: async () => calls.push('wait'),
      terminate: async () => calls.push('terminate'),
    });
    expect(calls).toEqual(['page', 'transport', 'wait']);
    expect(outcome).toEqual({
      pageCloseRequested: true,
      transportClosed: true,
      gracefulClose: true,
      scopedTerminationUsed: false,
      scopedTerminationSucceeded: false,
    });
  });

  it('uses scoped termination last and exposes both close outcomes on failure', async () => {
    const calls = [];
    const failure = await finalizeNativePdfApplicationClose({
      requestPageClose: async () => calls.push('page'),
      closeTransport: async () => calls.push('transport'),
      waitForExit: async () => {
        calls.push('wait');
        throw new Error('still running');
      },
      terminate: async () => calls.push('terminate'),
    }).catch((error) => error);
    expect(calls).toEqual(['page', 'transport', 'wait', 'terminate']);
    expect(failure.closeOutcome).toEqual({
      pageCloseRequested: true,
      transportClosed: true,
      gracefulClose: false,
      scopedTerminationUsed: true,
      scopedTerminationSucceeded: true,
    });
    expect(failure.message).toMatch(/did not exit gracefully/);
  });
});

function nativeScript() {
  return buildNativePdfDialogScript({
    destination: 'C:\\Acceptance\\reports\\report.pdf',
    outputRoot: 'C:\\Acceptance\\reports',
    expectedFilename: 'report.pdf',
    rootPid: 4321,
    executable: 'C:\\Candidate\\Land Terrain Workspace.exe',
    timeoutMs: 5_000,
  });
}

function dialogEvidence() {
  return {
    schemaVersion: 1,
    ownedDialogPid: 4321,
    ownedDialogThreadId: 8765,
    matchCount: 1,
    filenameControlMatchCount: 1,
    saveControlMatchCount: 1,
    saveInvocationMechanism: 'sendmessage-timeout-owned-dialog-wm-command',
    filenameEntryMechanism: 'wm-settext-owned-hwnd',
    filenameEntrySubstage: 0,
    valuePatternProbeResult: 'unsupported',
    valuePatternProbeAttempts: 20,
    closed: true,
    remainingMatchCount: 0,
    redactedExpectedFilename: '<isolated-output>/report.pdf',
  };
}

function validEvidence() {
  const fingerprint = {
    present: true,
    files: 1,
    directories: 1,
    bytes: 1,
    manifestSha256: 'f'.repeat(64),
  };
  return {
    schemaVersion: 1,
    ...expected,
    command: 'test:package-native-pdf-dialog',
    status: 'passed',
    completedAt: '2026-08-22T12:10:00.000Z',
    cyclesExpected: NATIVE_PDF_DIALOG_CYCLES,
    cyclesCompleted: NATIVE_PDF_DIALOG_CYCLES,
    cycles: Array.from({ length: NATIVE_PDF_DIALOG_CYCLES }, (_, index) => ({
      ordinal: index + 1,
      outcome: 'passed',
      diagnosticStage: 'success',
      elapsedMs: 100,
      artifact: {
        identity: `<run-output>/native-pdf-dialog-cycle-${String(index + 1).padStart(2, '0')}.pdf`,
        bytes: 100,
        sha256: String(index + 1).repeat(64).slice(0, 64),
        headerValid: true,
        trailerValid: true,
      },
      staleDuplicateProtection: {
        destinationAbsent: true,
        newArtifactCount: 1,
        unexpectedArtifactCount: 0,
        preexistingArtifactsUnchanged: true,
      },
      dialog: {
        ...dialogEvidence(),
        redactedExpectedFilename: `<isolated-output>/native-pdf-dialog-cycle-${String(index + 1).padStart(2, '0')}.pdf`,
      },
      trackedExecutableProcessCount: 4,
      processCensus: {
        status: 'passed',
        maxAttempts: 5,
        retryDelayMs: 250,
        retryCount: 0,
        attempts: [{ ordinal: 1, status: 'passed', count: 4 }],
        count: 4,
      },
      network: { status: 'passed', unexpectedRequestCount: 0 },
      responsiveness: { status: 'passed', roundTripMs: 2 },
      projectState: {
        unchanged: true,
        beforeSha256: 'e'.repeat(64),
        afterSha256: 'e'.repeat(64),
      },
    })),
    finalResidualProcessCount: 0,
    protectedScope: {
      definition: 'aggregate fingerprint',
      before: { ...fingerprint },
      after: { ...fingerprint },
      unchanged: true,
    },
    cleanup: {
      status: 'passed',
      applicationClosed: true,
      application: {
        pageCloseRequested: true,
        transportClosed: true,
        gracefulClose: true,
        scopedTerminationUsed: false,
        scopedTerminationSucceeded: false,
      },
      profileRemoved: true,
      outputRemoved: true,
    },
  };
}
