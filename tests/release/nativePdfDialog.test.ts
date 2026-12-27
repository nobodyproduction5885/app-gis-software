import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildNativePdfDialogScript,
  nativePdfDialogProcessTimeout,
  parseNativePdfDialogEvidence,
  validateNativePdfDestination,
} from '../../scripts/native-pdf-dialog.mjs';

describe('native PDF dialog ownership', () => {
  const script = buildNativePdfDialogScript({
    destination: 'C:\\Acceptance\\reports\\report.pdf',
    outputRoot: 'C:\\Acceptance\\reports',
    expectedFilename: 'report.pdf',
    expectedInitialFilename: 'project-report.pdf',
    rootPid: 4321,
    executable: 'C:\\Candidate\\Land Terrain Workspace.exe',
    timeoutMs: 5_000,
  });

  it('binds discovery and all controls to the exact owned process tree', () => {
    expect(script).toContain('[void]$ids.Add([uint32]4321)');
    expect(script).toContain('ParentProcessId');
    expect(script).toContain("$rootProcess.ExecutablePath -ne 'C:\\Candidate\\Land Terrain Workspace.exe'");
    expect(script).toContain('FindOwnedDialogs([uint32[]]@($ownedIds)');
    expect(script).toContain('!owned.Contains(pid)');
    expect(script).toContain('function Assert-OwnedHandle($element)');
    expect(script).toContain('$validatedWindowHandle = Assert-OwnedHandle $window');
    expect(script).toContain('$fileNameHandle = Assert-OwnedHandle $fileName');
    expect(script).toContain('$saveHandle = Assert-OwnedHandle $save');
    expect(script).toContain('GetDlgCtrlID(fileName) == 1001');
    expect(script).toContain('GetDlgCtrlID(button) == 1');
    expect(script).toContain('String.Equals(fileNameClass.ToString(), "Edit"');
    expect(script).toContain('String.Equals(buttonClass.ToString(), "Button"');
  });

  it('rejects multiple matching owned dialogs', () => {
    expect(script).toContain('if ($dialogHandles.Count -gt 1) { exit 3 }');
    expect(script).toContain(
      'if ($dialogHandles.Count -eq 1) { $windowHandle = [IntPtr]$dialogHandles[0]; break }',
    );
    expect(script).not.toContain('FindFirst');
  });

  it('keeps supported ValuePattern mandatory and permits no fallback after route failure', () => {
    expect(script).toContain('Add-Type -AssemblyName UIAutomationClientsideProviders');
    expect(script).toContain('$currentFileName.TryGetCurrentPattern(');
    expect(script).toContain('[System.Windows.Automation.ValuePattern]::Pattern');
    expect(script).toContain('$readOnly = $valuePattern.Current.IsReadOnly');
    expect(script).toContain('$valuePattern.SetValue($expectedDestination)');
    expect(script).toContain('$readback = $valuePattern.Current.Value');
    expect(script).toContain("$mechanism = 'uia-value-pattern'");
    expect(script).toContain('if ($valuePatternAvailable) {');
    expect(script).toContain('} else {');
    const valueRoute = script.indexOf("$mechanism = 'uia-value-pattern'");
    const fallbackRoute = script.indexOf("$mechanism = 'wm-settext-owned-hwnd'");
    expect(valueRoute).toBeGreaterThan(0);
    expect(fallbackRoute).toBeGreaterThan(valueRoute);
    expect(script.slice(valueRoute, fallbackRoute)).not.toContain('SetOwnedFilenameText(');
    expect(script).not.toContain('0x0102');
    expect(script).not.toContain('0x00B8');
  });

  it('uses the bounded owned-HWND fallback only after all 20 probes report unsupported', () => {
    expect(script).toContain('for ($probe = 1; $probe -le 20; $probe++)');
    expect(script).toContain("$valuePatternProbeResult = if ($valuePatternAvailable) { 'supported' } else { 'unsupported' }");
    expect(script).toContain('if ($valuePatternProbeAttempts -ne 20)');
    expect(script).toContain('public static int SetOwnedFilenameText(');
    expect(script).toContain('SendMessageTimeoutString(fileName, 0x000C');
    expect(script).toContain('SendMessageTimeoutBuffer(fileName, 0x000D');
    expect(script).toContain('SendMessageTimeout(fileName, 0x000E');
    expect(script).toContain('const uint flags = 0x0023;');
    expect(script).toContain('String.Equals(before.ToString(), expectedExistingText, StringComparison.Ordinal)');
    expect(script).toContain('String.Equals(after.ToString(), expectedDestination, StringComparison.Ordinal)');
    expect(script).toContain('rawAfterLength != (ulong)expectedDestination.Length');
    expect(script).toContain("$expectedInitialText = 'project-report'");
    expect(script).toContain('UIntPtr changeCommand = (UIntPtr)(((uint)0x0300 << 16) | 1001U)');
    expect(script).toContain('TryGetOwnedFilenameParent(');
    expect(script).toContain('IntPtr candidate = GetAncestor(fileName, 1)');
    expect(script).toContain('GetAncestor(candidate, 2) != dialog');
    expect(script).toContain('MatchesOwnedActiveControl(dialog, fileName, expectedPid)');
    expect(script).toContain('GetForegroundWindow() == dialog');
    expect(script).toContain(
      'SendMessageTimeout(fileNameParent, 0x0111, changeCommand, fileName, flags',
    );
  });

  it('classifies and sanitizes every filename-entry boundary', () => {
    expect(script).toContain('function Fail-FilenameEntry(');
    expect(script).toContain('NATIVE_PDF_DIALOG: filename-entry substage=$substage');
    expect(script).toContain('class=Edit controlId=1001');
    expect(script).toContain('beforeLength=$beforeLength afterLength=$afterLength');
    expect(script).toContain('valuePattern=$valuePatternAvailable');
    expect(script).toContain('owned=$owned foregroundOwned=$foregroundOwned');
    expect(script).toContain('deadlineExpired=$deadlineExpired');
    expect(script).toContain('valuePatternProbeResult=$probeResult');
    expect(script).toContain('failureDialogCloseSubstage=$failureDialogCloseSubstage');
    for (const substage of [201, 202, 203, 204, 205, 220, 221, 222, 300]) {
      expect(script).toContain(`Fail-FilenameEntry ${substage}`);
    }
    for (let substage = 301; substage <= 329; substage += 1) {
      expect(script).toContain(`return ${substage}`);
    }
    expect(script).not.toContain('NATIVE_PDF_DIALOG: filename-entry substage=$substage value=');
    expect(script).toContain('NATIVE_PDF_DIALOG: powershell-exception type=$exceptionType');
    expect(script).toContain('errorId=$errorId hresult=$errorHresult line=$errorLine');
    expect(script).not.toContain('$_.Exception.Message');
  });

  it('validates canonical Windows destination, root, filename, and extension', () => {
    expect(
      validateNativePdfDestination({
        destination: 'C:\\Acceptance\\reports\\Report.PDF',
        outputRoot: 'c:\\acceptance\\reports',
      expectedFilename: 'report.pdf',
        expectedInitialFilename: 'project-report.pdf',
      }),
    ).toEqual({
      destination: 'C:\\Acceptance\\reports\\Report.PDF',
      outputRoot: 'c:\\acceptance\\reports',
      expectedFilename: 'report.pdf',
      expectedInitialFilename: 'project-report.pdf',
    });
    expect(() =>
      validateNativePdfDestination({
        destination: 'C:\\Acceptance\\other\\report.pdf',
        outputRoot: 'C:\\Acceptance\\reports',
        expectedFilename: 'report.pdf',
      }),
    ).toThrow(/exact isolated output root/);
    expect(() =>
      validateNativePdfDestination({
        destination: 'C:\\Acceptance\\reports\\other.pdf',
        outputRoot: 'C:\\Acceptance\\reports',
        expectedFilename: 'report.pdf',
      }),
    ).toThrow(/exact isolated output root/);
    expect(() =>
      validateNativePdfDestination({
        destination: 'C:\\Acceptance\\reports\\report.txt',
        outputRoot: 'C:\\Acceptance\\reports',
        expectedFilename: 'report.txt',
      }),
    ).toThrow(/\.pdf extension/);
    expect(() =>
      validateNativePdfDestination({
        destination: 'C:\\Acceptance\\reports\\report.pdf',
        outputRoot: 'C:\\Acceptance\\reports',
        expectedFilename: '..\\report.pdf',
      }),
    ).toThrow(/traversal/);
    expect(script).toContain('function Test-CanonicalDestination');
    expect(script).toContain('[System.IO.Path]::GetFullPath($candidate)');
    expect(script).toContain(
      '[string]::Equals($value, $expectedDestination, [StringComparison]::Ordinal)',
    );
    expect(script).not.toContain('[StringComparison]::OrdinalIgnoreCase');
    expect(() =>
      validateNativePdfDestination({
        destination: 'C:\\Acceptance\\reports\\report.pdf',
        outputRoot: 'C:\\Acceptance\\reports',
        expectedFilename: 'report.pdf',
        expectedInitialFilename: '..\\project-report.pdf',
      }),
    ).toThrow(/initial report filename/);
  });

  it('preserves exact active, focus, bounded synchronous Save command, and cleanup checks', () => {
    expect(script).toContain('public static int ActivateOwnedFilename');
    expect(script).toContain('public static int InvokeOwnedSave');
    expect(script).toContain('AttachThreadInput(currentThread, targetThread, true)');
    expect(script).toContain('SetForegroundWindow(dialog)');
    expect(script).toContain('SetActiveWindow(dialog)');
    expect(script).toContain('SetFocus(fileName)');
    expect(script).toContain('SetFocus(button)');
    expect(script).toContain('GetGUIThreadInfo(targetThread, ref info)');
    expect(script).toContain(
      "$saveInvocationMechanism = 'sendmessage-timeout-owned-dialog-wm-command'",
    );
    expect(script).toContain('uint commandTimeout = RemainingTimeout(actionDeadline, 10000)');
    expect(script).toContain(
      'SendMessageTimeout(dialog, 0x0111, (UIntPtr)1U, button, 0x0023, commandTimeout',
    );
    expect(script).not.toContain('PostMessage(');
    expect(script).not.toContain('SendMessageTimeout(button, 0x00F5');
    expect(script).toContain('if (!detachedTarget || !detachedForeground) return 110');
    expect(script).toContain('if (!detachedTarget || !detachedForeground) return 115');
    expect(script).toContain('public static int CancelOwnedDialog');
    expect(script).toContain('GetDlgItem(dialog, 2)');
    expect(script).toContain('String.Equals(cancelText.ToString(), "Cancel"');
    expect(script).toContain('SendMessageTimeout(cancel, 0x00F5');
    expect(script).toContain('SendMessageTimeout(dialog, 0x0010');
  });

  it('uses no global keyboard, clipboard, or pointer injection', () => {
    for (const forbidden of [
      'SendKeys',
      'AppActivate',
      'mouse_event',
      'SetCursorPos',
      'SendInput',
      'Clipboard',
      '0x0201',
      '0x0202',
    ]) {
      expect(script).not.toContain(forbidden);
    }
  });

  it('budgets discovery, two bounded action phases, and cleanup slack', () => {
    expect(nativePdfDialogProcessTimeout(5_000)).toBe(35_000);
    expect(script).toContain('DateTime actionDeadline = DateTime.UtcNow.AddMilliseconds(timeout)');
    expect(script).toContain('$entryDeadline = [DateTime]::UtcNow.AddMilliseconds(10000)');
  });

  it('feeds the generated helper over bounded stdin instead of the Windows command line', () => {
    const source = readFileSync('scripts/native-pdf-dialog.mjs', 'utf8');
    expect(source).toContain("'$input | Out-String | Invoke-Expression'");
    expect(source).toContain('input: script');
    expect(source).toContain('timeout: nativePdfDialogProcessTimeout(timeoutMs)');
    expect(source).not.toContain("['-NoProfile', '-Command', script]");
  });

  it.each([
    ['uia-value-pattern', 'supported', 1],
    ['wm-settext-owned-hwnd', 'unsupported', 20],
  ] as const)(
    'validates bounded success evidence for %s',
    (filenameEntryMechanism, valuePatternProbeResult, valuePatternProbeAttempts) => {
      expect(
        parseNativePdfDialogEvidence(
          JSON.stringify({
          schemaVersion: 1,
          ownedDialogPid: 4321,
          ownedDialogThreadId: 8765,
          matchCount: 1,
          filenameControlMatchCount: 1,
          saveControlMatchCount: 1,
          saveInvocationMechanism: 'sendmessage-timeout-owned-dialog-wm-command',
          filenameEntryMechanism,
          filenameEntrySubstage: 0,
          valuePatternProbeResult,
          valuePatternProbeAttempts,
          closed: true,
          remainingMatchCount: 0,
          redactedExpectedFilename: '<isolated-output>/report-1.pdf',
          }),
        ),
      ).toMatchObject({ filenameEntryMechanism, ownedDialogPid: 4321 });
    },
  );

  it('rejects route/probe inconsistencies and private diagnostics', () => {
    expect(() => parseNativePdfDialogEvidence('')).toThrow(/no evidence/);
    expect(() => parseNativePdfDialogEvidence('{')).toThrow(/malformed/);
    expect(() =>
      parseNativePdfDialogEvidence(
        JSON.stringify({
          schemaVersion: 1,
          ownedDialogPid: 4321,
          ownedDialogThreadId: 8765,
          matchCount: 1,
          filenameControlMatchCount: 1,
          saveControlMatchCount: 1,
          saveInvocationMechanism: 'sendmessage-timeout-owned-dialog-wm-command',
          filenameEntryMechanism: 'global-input',
          filenameEntrySubstage: 0,
          valuePatternProbeResult: 'supported',
          valuePatternProbeAttempts: 1,
          closed: true,
          remainingMatchCount: 0,
          redactedExpectedFilename: 'C:\\Samples\\Demo\\report.pdf',
        }),
      ),
    ).toThrow(/failed validation/);
  });

  it('rejects invalid tracked process identities before automation', () => {
    expect(() =>
      buildNativePdfDialogScript({
        destination: 'C:\\Acceptance\\report.pdf',
        outputRoot: 'C:\\Acceptance',
        expectedFilename: 'report.pdf',
        rootPid: 0,
        executable: 'C:\\Candidate\\Land Terrain Workspace.exe',
      }),
    ).toThrow(/PID is invalid/);
  });
});
