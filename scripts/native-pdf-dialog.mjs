import { spawnSync } from 'node:child_process';
import path from 'node:path';

const dialogTitle = 'Save terrain report PDF';
const dialogActionTimeoutMs = 10_000;
const dialogProcessSlackMs = 10_000;

export function saveNativePdfDialog({
  destination,
  outputRoot = path.dirname(destination),
  expectedFilename = path.basename(destination),
  expectedInitialFilename = expectedFilename,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const validated = validateNativePdfDestination({
    destination,
    outputRoot,
    expectedFilename,
    expectedInitialFilename,
  });
  const script = buildNativePdfDialogScript({
    ...validated,
    rootPid,
    executable,
    timeoutMs,
  });
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '$input | Out-String | Invoke-Expression'],
    {
      encoding: 'utf8',
      input: script,
      windowsHide: true,
      timeout: nativePdfDialogProcessTimeout(timeoutMs),
    },
  );
  if (result.error) {
    throw new Error('Owned native PDF dialog helper could not be executed safely.');
  }
  if (result.status !== 0) {
    const marker = 'NATIVE_PDF_DIALOG:';
    const rawDiagnostic = String(result.stderr ?? '');
    const markerIndex = rawDiagnostic.lastIndexOf(marker);
    const diagnostic =
      markerIndex >= 0
        ? rawDiagnostic.slice(markerIndex).split(/\r?\n/, 1)[0].trim()
        : 'NATIVE_PDF_DIALOG: helper failed without a sanitized diagnostic.';
    throw new Error(
      `Could not complete the owned native report PDF dialog (stage ${result.status}): ${diagnostic}`,
    );
  }
  return parseNativePdfDialogEvidence(result.stdout);
}

export function validateNativePdfDestination({
  destination,
  outputRoot,
  expectedFilename,
  expectedInitialFilename = expectedFilename,
}) {
  for (const [label, value] of Object.entries({
    destination,
    outputRoot,
    expectedFilename,
    expectedInitialFilename,
  })) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`PDF ${label} is required.`);
    }
  }
  if (!path.win32.isAbsolute(destination) || !path.win32.isAbsolute(outputRoot)) {
    throw new Error('PDF destination and isolated output root must be absolute Windows paths.');
  }
  if (
    path.win32.basename(expectedFilename) !== expectedFilename ||
    expectedFilename.includes('..')
  ) {
    throw new Error('Expected PDF filename must not contain path traversal.');
  }
  if (path.win32.extname(expectedFilename).toLowerCase() !== '.pdf') {
    throw new Error('Expected report filename must use the .pdf extension.');
  }
  if (
    path.win32.basename(expectedInitialFilename) !== expectedInitialFilename ||
    expectedInitialFilename.includes('..') ||
    path.win32.extname(expectedInitialFilename).toLowerCase() !== '.pdf'
  ) {
    throw new Error('Expected initial report filename must be one exact PDF leaf name.');
  }
  const canonicalRoot = path.win32.resolve(outputRoot);
  const canonicalDestination = path.win32.resolve(destination);
  const expectedDestination = path.win32.join(canonicalRoot, expectedFilename);
  if (canonicalDestination.toLowerCase() !== expectedDestination.toLowerCase()) {
    throw new Error('PDF destination must match the exact isolated output root and filename.');
  }
  return Object.freeze({
    destination: canonicalDestination,
    outputRoot: canonicalRoot,
    expectedFilename,
    expectedInitialFilename,
  });
}

export function parseNativePdfDialogEvidence(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) throw new Error('Owned native PDF dialog returned no evidence.');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Owned native PDF dialog returned malformed evidence.');
  }
  if (
    value?.schemaVersion !== 1 ||
    !Number.isSafeInteger(value.ownedDialogPid) ||
    value.ownedDialogPid <= 0 ||
    !Number.isSafeInteger(value.ownedDialogThreadId) ||
    value.ownedDialogThreadId <= 0 ||
    value.matchCount !== 1 ||
    value.filenameControlMatchCount !== 1 ||
    value.saveControlMatchCount !== 1 ||
    value.saveInvocationMechanism !== 'sendmessage-timeout-owned-dialog-wm-command' ||
    !['uia-value-pattern', 'wm-settext-owned-hwnd'].includes(value.filenameEntryMechanism) ||
    value.filenameEntrySubstage !== 0 ||
    !['supported', 'unsupported'].includes(value.valuePatternProbeResult) ||
    !Number.isSafeInteger(value.valuePatternProbeAttempts) ||
    value.valuePatternProbeAttempts < 1 ||
    value.valuePatternProbeAttempts > 20 ||
    (value.filenameEntryMechanism === 'uia-value-pattern' &&
      value.valuePatternProbeResult !== 'supported') ||
    (value.filenameEntryMechanism === 'wm-settext-owned-hwnd' &&
      (value.valuePatternProbeResult !== 'unsupported' ||
        value.valuePatternProbeAttempts !== 20)) ||
    value.closed !== true ||
    value.remainingMatchCount !== 0 ||
    typeof value.redactedExpectedFilename !== 'string' ||
    !/^<isolated-output>\/[A-Za-z0-9._-]+\.pdf$/i.test(value.redactedExpectedFilename)
  ) {
    throw new Error('Owned native PDF dialog evidence failed validation.');
  }
  return Object.freeze({ ...value });
}

export function nativePdfDialogProcessTimeout(discoveryTimeoutMs) {
  return discoveryTimeoutMs + dialogActionTimeoutMs * 2 + dialogProcessSlackMs;
}

export function buildNativePdfDialogScript({
  destination,
  outputRoot = path.dirname(destination),
  expectedFilename = path.basename(destination),
  expectedInitialFilename = expectedFilename,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
    throw new Error('Tracked application PID is invalid.');
  }
  const validated = validateNativePdfDestination({
    destination,
    outputRoot,
    expectedFilename,
    expectedInitialFilename,
  });
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
    throw new Error('PDF dialog timeout is invalid.');
  }
  const escapedDestination = escapePowerShellLiteral(validated.destination);
  const escapedOutputRoot = escapePowerShellLiteral(validated.outputRoot);
  const escapedExpectedFilename = escapePowerShellLiteral(validated.expectedFilename);
  const escapedExpectedInitialText = escapePowerShellLiteral(
    path.win32.basename(
      validated.expectedInitialFilename,
      path.win32.extname(validated.expectedInitialFilename),
    ),
  );
  const escapedExecutable = escapePowerShellLiteral(path.resolve(executable));
  const escapedTitle = escapePowerShellLiteral(dialogTitle);

  return `$ErrorActionPreference = 'Stop'
trap {
  $exceptionType = $_.Exception.GetType().FullName -replace '[^A-Za-z0-9._-]', '_'
  $errorCategory = [string]$_.CategoryInfo.Category -replace '[^A-Za-z0-9._-]', '_'
  $errorId = [string]$_.FullyQualifiedErrorId -replace '[^A-Za-z0-9._-]', '_'
  $unsignedHresult = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$_.Exception.HResult), 0)
  $errorHresult = '{0:X8}' -f $unsignedHresult
  $errorLine = [int]$_.InvocationInfo.ScriptLineNumber
  [Console]::Error.WriteLine(
    "NATIVE_PDF_DIALOG: powershell-exception type=$exceptionType category=$errorCategory " +
    "errorId=$errorId hresult=$errorHresult line=$errorLine"
  )
  exit 13
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName UIAutomationClientsideProviders
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class OwnedDialogNativeMethods {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr SendMessageTimeoutString(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr SendMessageTimeoutBuffer(IntPtr hWnd, uint msg, UIntPtr wParam, StringBuilder lParam, uint flags, uint timeout, out UIntPtr result);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", SetLastError = true)] public static extern bool AttachThreadInput(uint sourceThreadId, uint targetThreadId, bool attach);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetActiveWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetFocus(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool ShowWindowAsync(IntPtr hWnd, int command);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", SetLastError = true)] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool IsWindowEnabled(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool IsChild(IntPtr parent, IntPtr child);
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll", SetLastError = true)] public static extern int GetDlgCtrlID(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr GetDlgItem(IntPtr hWnd, int controlId);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool GetGUIThreadInfo(uint threadId, ref GUIThreadInfo info);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr state);
  private delegate bool EnumWindowsCallback(IntPtr hWnd, IntPtr state);

  [StructLayout(LayoutKind.Sequential)]
  public struct Rect {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct GUIThreadInfo {
    public uint Size;
    public uint Flags;
    public IntPtr ActiveWindow;
    public IntPtr FocusWindow;
    public IntPtr CaptureWindow;
    public IntPtr MenuOwnerWindow;
    public IntPtr MoveSizeWindow;
    public IntPtr CaretWindow;
    public Rect CaretRect;
  }

  private static uint RemainingTimeout(DateTime deadline, uint maximum) {
    double remaining = (deadline - DateTime.UtcNow).TotalMilliseconds;
    if (remaining <= 0) return 0;
    return (uint)Math.Min(maximum, Math.Ceiling(remaining));
  }

  public static IntPtr[] FindOwnedDialogs(uint[] ownedPids, string expectedTitle) {
    HashSet<uint> owned = new HashSet<uint>(ownedPids);
    List<IntPtr> matches = new List<IntPtr>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr state) {
      if (!IsWindow(hWnd) || !IsWindowVisible(hWnd) || !IsWindowEnabled(hWnd)) return true;
      uint pid;
      if (GetWindowThreadProcessId(hWnd, out pid) == 0 || !owned.Contains(pid)) return true;
      StringBuilder className = new StringBuilder(64);
      StringBuilder title = new StringBuilder(256);
      if (GetClassName(hWnd, className, className.Capacity) <= 0 ||
          !String.Equals(className.ToString(), "#32770", StringComparison.Ordinal)) return true;
      if (GetWindowText(hWnd, title, title.Capacity) <= 0 ||
          !String.Equals(title.ToString(), expectedTitle, StringComparison.Ordinal)) return true;
      matches.Add(hWnd);
      return true;
    }, IntPtr.Zero);
    return matches.ToArray();
  }

  public static bool MatchesOwnedDialog(IntPtr dialog, IntPtr fileName, IntPtr button, uint expectedPid) {
    if (!IsWindow(dialog) || !IsWindowVisible(dialog) || !IsWindowEnabled(dialog)) return false;
    if (!IsWindow(fileName) || !IsWindowVisible(fileName) || !IsWindowEnabled(fileName)) return false;
    if (!IsWindow(button) || !IsWindowVisible(button) || !IsWindowEnabled(button)) return false;
    uint dialogPid;
    uint fileNamePid;
    uint buttonPid;
    uint dialogThread = GetWindowThreadProcessId(dialog, out dialogPid);
    uint fileNameThread = GetWindowThreadProcessId(fileName, out fileNamePid);
    uint buttonThread = GetWindowThreadProcessId(button, out buttonPid);
    StringBuilder dialogClass = new StringBuilder(64);
    StringBuilder fileNameClass = new StringBuilder(64);
    StringBuilder buttonClass = new StringBuilder(64);
    return dialogThread != 0 && dialogThread == fileNameThread && dialogThread == buttonThread &&
      dialogPid == expectedPid && fileNamePid == expectedPid && buttonPid == expectedPid &&
      GetClassName(dialog, dialogClass, dialogClass.Capacity) > 0 &&
      String.Equals(dialogClass.ToString(), "#32770", StringComparison.Ordinal) &&
      GetAncestor(fileName, 2) == dialog && IsChild(dialog, fileName) && GetDlgCtrlID(fileName) == 1001 &&
      GetClassName(fileName, fileNameClass, fileNameClass.Capacity) > 0 &&
      String.Equals(fileNameClass.ToString(), "Edit", StringComparison.Ordinal) &&
      GetAncestor(button, 2) == dialog && IsChild(dialog, button) && GetDlgCtrlID(button) == 1 &&
      GetClassName(button, buttonClass, buttonClass.Capacity) > 0 &&
      String.Equals(buttonClass.ToString(), "Button", StringComparison.Ordinal);
  }

  private static bool TryGetOwnedFilenameParent(
    IntPtr dialog,
    IntPtr fileName,
    IntPtr button,
    uint expectedPid,
    out IntPtr fileNameParent
  ) {
    fileNameParent = IntPtr.Zero;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return false;
    IntPtr candidate = GetAncestor(fileName, 1);
    if (candidate == IntPtr.Zero || !IsWindow(candidate) || !IsWindowVisible(candidate) || !IsWindowEnabled(candidate)) return false;
    uint dialogPid;
    uint parentPid;
    uint dialogThread = GetWindowThreadProcessId(dialog, out dialogPid);
    uint parentThread = GetWindowThreadProcessId(candidate, out parentPid);
    if (dialogThread == 0 || parentThread != dialogThread || dialogPid != expectedPid || parentPid != expectedPid) return false;
    if (candidate != dialog && (GetAncestor(candidate, 2) != dialog || !IsChild(dialog, candidate))) return false;
    fileNameParent = candidate;
    return true;
  }

  private static bool MatchesOwnedActiveControl(IntPtr dialog, IntPtr control, uint expectedPid) {
    uint dialogPid;
    uint dialogThread = GetWindowThreadProcessId(dialog, out dialogPid);
    return dialogThread != 0 && dialogPid == expectedPid && GetForegroundWindow() == dialog &&
      MatchesActiveDialog(dialogThread, dialog, control);
  }

  private static bool TryGetOwnedCancel(IntPtr dialog, IntPtr fileName, IntPtr button, uint expectedPid, out IntPtr cancel) {
    cancel = IntPtr.Zero;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return false;
    IntPtr candidate = GetDlgItem(dialog, 2);
    if (candidate == IntPtr.Zero || !IsWindow(candidate) || !IsWindowVisible(candidate) || !IsWindowEnabled(candidate)) return false;
    uint dialogPid;
    uint cancelPid;
    uint dialogThread = GetWindowThreadProcessId(dialog, out dialogPid);
    uint cancelThread = GetWindowThreadProcessId(candidate, out cancelPid);
    StringBuilder cancelClass = new StringBuilder(64);
    StringBuilder cancelText = new StringBuilder(64);
    if (dialogThread == 0 || cancelThread != dialogThread || dialogPid != expectedPid || cancelPid != expectedPid ||
        GetAncestor(candidate, 2) != dialog || !IsChild(dialog, candidate) || GetDlgCtrlID(candidate) != 2 ||
        GetClassName(candidate, cancelClass, cancelClass.Capacity) <= 0 ||
        !String.Equals(cancelClass.ToString(), "Button", StringComparison.Ordinal) ||
        GetWindowText(candidate, cancelText, cancelText.Capacity) <= 0 ||
        !String.Equals(cancelText.ToString(), "Cancel", StringComparison.Ordinal)) return false;
    cancel = candidate;
    return true;
  }

  public static int SetOwnedFilenameText(
    IntPtr dialog,
    IntPtr fileName,
    IntPtr button,
    uint expectedPid,
    string expectedExistingText,
    string expectedDestination,
    uint timeout,
    out int beforeLength,
    out int afterLength
  ) {
    const uint flags = 0x0023;
    beforeLength = -1;
    afterLength = -1;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 301;
    if (!MatchesOwnedActiveControl(dialog, fileName, expectedPid)) return 327;
    IntPtr fileNameParent;
    if (!TryGetOwnedFilenameParent(dialog, fileName, button, expectedPid, out fileNameParent)) return 324;
    DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeout);
    uint remaining = RemainingTimeout(deadline, 2000);
    if (remaining == 0) return 302;
    UIntPtr lengthResult;
    if (SendMessageTimeout(fileName, 0x000E, UIntPtr.Zero, IntPtr.Zero, flags, remaining, out lengthResult) == IntPtr.Zero) return 303;
    ulong rawBeforeLength = lengthResult.ToUInt64();
    if (rawBeforeLength > 32767) return 304;
    beforeLength = (int)rawBeforeLength;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 305;
    remaining = RemainingTimeout(deadline, 2000);
    if (remaining == 0) return 306;
    StringBuilder before = new StringBuilder(beforeLength + 1);
    UIntPtr beforeResult;
    if (SendMessageTimeoutBuffer(fileName, 0x000D, (UIntPtr)(uint)(beforeLength + 1), before, flags, remaining, out beforeResult) == IntPtr.Zero) return 307;
    if (beforeResult.ToUInt64() != (ulong)beforeLength || before.Length != beforeLength ||
        !String.Equals(before.ToString(), expectedExistingText, StringComparison.Ordinal)) return 308;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 309;
    if (!MatchesOwnedActiveControl(dialog, fileName, expectedPid)) return 328;
    remaining = RemainingTimeout(deadline, 2000);
    if (remaining == 0) return 310;
    UIntPtr setResult;
    if (SendMessageTimeoutString(fileName, 0x000C, UIntPtr.Zero, expectedDestination, flags, remaining, out setResult) == IntPtr.Zero ||
        setResult == UIntPtr.Zero) return 311;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 312;
    if (!TryGetOwnedFilenameParent(dialog, fileName, button, expectedPid, out fileNameParent)) return 325;
    remaining = RemainingTimeout(deadline, 2000);
    if (remaining == 0) return 321;
    UIntPtr changeResult;
    UIntPtr changeCommand = (UIntPtr)(((uint)0x0300 << 16) | 1001U);
    if (SendMessageTimeout(fileNameParent, 0x0111, changeCommand, fileName, flags, remaining, out changeResult) == IntPtr.Zero) return 322;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 323;
    if (!TryGetOwnedFilenameParent(dialog, fileName, button, expectedPid, out fileNameParent)) return 326;
    remaining = RemainingTimeout(deadline, 2000);
    if (remaining == 0) return 313;
    UIntPtr afterLengthResult;
    if (SendMessageTimeout(fileName, 0x000E, UIntPtr.Zero, IntPtr.Zero, flags, remaining, out afterLengthResult) == IntPtr.Zero) return 314;
    ulong rawAfterLength = afterLengthResult.ToUInt64();
    if (rawAfterLength > 32767 || rawAfterLength != (ulong)expectedDestination.Length) return 315;
    afterLength = (int)rawAfterLength;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 316;
    remaining = RemainingTimeout(deadline, 2000);
    if (remaining == 0) return 317;
    StringBuilder after = new StringBuilder(afterLength + 1);
    UIntPtr afterResult;
    if (SendMessageTimeoutBuffer(fileName, 0x000D, (UIntPtr)(uint)(afterLength + 1), after, flags, remaining, out afterResult) == IntPtr.Zero) return 318;
    if (afterResult.ToUInt64() != (ulong)afterLength || after.Length != afterLength ||
        !String.Equals(after.ToString(), expectedDestination, StringComparison.Ordinal)) return 319;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 320;
    if (!MatchesOwnedActiveControl(dialog, fileName, expectedPid)) return 329;
    return 0;
  }

  public static int CancelOwnedDialog(IntPtr dialog, IntPtr fileName, IntPtr button, uint expectedPid, uint timeout) {
    const uint flags = 0x0023;
    IntPtr cancel;
    if (!TryGetOwnedCancel(dialog, fileName, button, expectedPid, out cancel)) return 401;
    DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeout);
    uint remaining = RemainingTimeout(deadline, 1000);
    if (remaining == 0) return 402;
    UIntPtr clickResult;
    if (SendMessageTimeout(cancel, 0x00F5, UIntPtr.Zero, IntPtr.Zero, flags, remaining, out clickResult) == IntPtr.Zero) return 403;
    while (DateTime.UtcNow < deadline && IsWindow(dialog) && IsWindowVisible(dialog)) System.Threading.Thread.Sleep(25);
    if (!IsWindow(dialog) || !IsWindowVisible(dialog)) return 0;
    if (!TryGetOwnedCancel(dialog, fileName, button, expectedPid, out cancel)) return 404;
    remaining = RemainingTimeout(deadline, 1000);
    if (remaining == 0) return 405;
    UIntPtr closeResult;
    if (SendMessageTimeout(dialog, 0x0010, UIntPtr.Zero, IntPtr.Zero, flags, remaining, out closeResult) == IntPtr.Zero) return 406;
    while (DateTime.UtcNow < deadline && IsWindow(dialog) && IsWindowVisible(dialog)) System.Threading.Thread.Sleep(25);
    return !IsWindow(dialog) || !IsWindowVisible(dialog) ? 0 : 407;
  }

  public static bool MatchesActiveDialog(uint targetThread, IntPtr dialog, IntPtr button) {
    GUIThreadInfo info = new GUIThreadInfo();
    info.Size = (uint)Marshal.SizeOf(typeof(GUIThreadInfo));
    if (!GetGUIThreadInfo(targetThread, ref info) || info.ActiveWindow != dialog) return false;
    return info.FocusWindow == button;
  }

  public static int ActivateOwnedFilename(IntPtr dialog, IntPtr fileName, IntPtr button, uint expectedPid, uint timeout) {
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 101;
    DateTime actionDeadline = DateTime.UtcNow.AddMilliseconds(timeout);
    uint currentThread = GetCurrentThreadId();
    uint targetPid;
    uint targetThread = GetWindowThreadProcessId(dialog, out targetPid);
    if (targetThread == 0 || targetPid != expectedPid) return 102;
    IntPtr foreground = GetForegroundWindow();
    uint foregroundPid;
    uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, out foregroundPid);
    bool attachedForeground = false;
    bool attachedTarget = false;
    bool detachedForeground = true;
    bool detachedTarget = true;
    int activationFailure = 0;
    try {
      if (foregroundThread != 0 && foregroundThread != currentThread && foregroundThread != targetThread) {
        attachedForeground = AttachThreadInput(currentThread, foregroundThread, true);
        if (!attachedForeground) activationFailure = 103;
      }
      if (activationFailure == 0 && targetThread != currentThread) {
        attachedTarget = AttachThreadInput(currentThread, targetThread, true);
        if (!attachedTarget) activationFailure = 104;
      }
      if (activationFailure == 0) {
        ShowWindowAsync(dialog, 9);
        BringWindowToTop(dialog);
        SetForegroundWindow(dialog);
        SetActiveWindow(dialog);
        SetFocus(fileName);
        while (DateTime.UtcNow < actionDeadline &&
          (GetForegroundWindow() != dialog || !MatchesActiveDialog(targetThread, dialog, fileName))) {
          System.Threading.Thread.Sleep(25);
        }
        if (GetForegroundWindow() != dialog || !MatchesActiveDialog(targetThread, dialog, fileName)) {
          activationFailure = 105;
        } else if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) {
          activationFailure = 106;
        }
      }
    } finally {
      if (attachedTarget) detachedTarget = AttachThreadInput(currentThread, targetThread, false);
      if (attachedForeground) detachedForeground = AttachThreadInput(currentThread, foregroundThread, false);
    }

    if (!detachedTarget || !detachedForeground) return 110;
    if (activationFailure != 0) return activationFailure;
    if (GetForegroundWindow() != dialog || !MatchesActiveDialog(targetThread, dialog, fileName)) return 107;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 108;
    return 0;
  }

  public static int InvokeOwnedSave(IntPtr dialog, IntPtr fileName, IntPtr button, uint expectedPid, uint timeout) {
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 201;
    DateTime actionDeadline = DateTime.UtcNow.AddMilliseconds(timeout);
    uint currentThread = GetCurrentThreadId();
    uint targetPid;
    uint targetThread = GetWindowThreadProcessId(dialog, out targetPid);
    if (targetThread == 0 || targetPid != expectedPid) return 202;
    IntPtr foreground = GetForegroundWindow();
    uint foregroundPid;
    uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, out foregroundPid);
    bool attachedForeground = false;
    bool attachedTarget = false;
    bool detachedForeground = true;
    bool detachedTarget = true;
    int focusFailure = 0;
    try {
      if (foregroundThread != 0 && foregroundThread != currentThread && foregroundThread != targetThread) {
        attachedForeground = AttachThreadInput(currentThread, foregroundThread, true);
        if (!attachedForeground) focusFailure = 111;
      }
      if (focusFailure == 0 && targetThread != currentThread) {
        attachedTarget = AttachThreadInput(currentThread, targetThread, true);
        if (!attachedTarget) focusFailure = 112;
      }
      if (focusFailure == 0) {
        ShowWindowAsync(dialog, 9);
        BringWindowToTop(dialog);
        SetForegroundWindow(dialog);
        SetActiveWindow(dialog);
        SetFocus(button);
        while (DateTime.UtcNow < actionDeadline &&
          (GetForegroundWindow() != dialog || !MatchesActiveDialog(targetThread, dialog, button))) {
          System.Threading.Thread.Sleep(25);
        }
        if (GetForegroundWindow() != dialog || !MatchesActiveDialog(targetThread, dialog, button)) {
          focusFailure = 113;
        } else if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) {
          focusFailure = 114;
        }
      }
    } finally {
      if (attachedTarget) detachedTarget = AttachThreadInput(currentThread, targetThread, false);
      if (attachedForeground) detachedForeground = AttachThreadInput(currentThread, foregroundThread, false);
    }

    if (!detachedTarget || !detachedForeground) return 115;
    if (focusFailure != 0) return focusFailure;
    if (GetForegroundWindow() != dialog || !MatchesActiveDialog(targetThread, dialog, button)) return 116;
    if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 117;
    uint commandTimeout = RemainingTimeout(actionDeadline, 10000);
    if (commandTimeout == 0) return 118;
    UIntPtr commandResult;
    if (SendMessageTimeout(dialog, 0x0111, (UIntPtr)1U, button, 0x0023, commandTimeout, out commandResult) == IntPtr.Zero) return 119;
    while (DateTime.UtcNow < actionDeadline && IsWindow(dialog) && IsWindowVisible(dialog)) System.Threading.Thread.Sleep(25);
    if (!IsWindow(dialog) || !IsWindowVisible(dialog)) return 0;
    return 125;
  }
}
'@
$all = @(Get-CimInstance Win32_Process -ErrorAction Stop)
$ids = [System.Collections.Generic.HashSet[uint32]]::new()
[void]$ids.Add([uint32]${rootPid})
do {
  $added = $false
  foreach ($item in $all) {
    if ($ids.Contains([uint32]$item.ParentProcessId) -and $ids.Add([uint32]$item.ProcessId)) { $added = $true }
  }
} while ($added)
$rootProcess = $all | Where-Object { $_.ProcessId -eq ${rootPid} } | Select-Object -First 1
if (-not $rootProcess -or $rootProcess.ExecutablePath -ne '${escapedExecutable}') { exit 2 }
$ownedIds = [System.Collections.Generic.HashSet[uint32]]::new()
@($all | Where-Object { $ids.Contains([uint32]$_.ProcessId) -and $_.ExecutablePath -eq '${escapedExecutable}' }) | ForEach-Object { [void]$ownedIds.Add([uint32]$_.ProcessId) }
$windowHandle = [IntPtr]::Zero
$deadline = [DateTime]::UtcNow.AddMilliseconds(${timeoutMs})
do {
  $dialogHandles = @([OwnedDialogNativeMethods]::FindOwnedDialogs([uint32[]]@($ownedIds), '${escapedTitle}'))
  if ($dialogHandles.Count -gt 1) { exit 3 }
  if ($dialogHandles.Count -eq 1) { $windowHandle = [IntPtr]$dialogHandles[0]; break }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
if ($windowHandle -eq [IntPtr]::Zero) { exit 4 }
$window = [System.Windows.Automation.AutomationElement]::FromHandle($windowHandle)
if (-not $ownedIds.Contains([uint32]$window.Current.ProcessId)) { exit 5 }
$fileNames = @()
$saves = @()
$actionCandidates = @()
$filenameCandidates = @()
$controls = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
for ($index = 0; $index -lt $controls.Count; $index++) {
  $element = $controls.Item($index)
  if ($element.Current.ProcessId -ne $window.Current.ProcessId) { continue }
  if ($element.Current.ClassName -in @('Edit', 'ComboBox')) {
    $safeFilenameClass = $element.Current.ClassName -replace '[^A-Za-z0-9._-]', '_'
    $safeFilenameId = $element.Current.AutomationId -replace '[^A-Za-z0-9._-]', '_'
    $safeFilenameName = $element.Current.Name -replace '[^A-Za-z0-9._ -]', '_'
    $filenameCandidates += "class=$safeFilenameClass,id=$safeFilenameId,name=$safeFilenameName"
  }
  if ($element.Current.ClassName -eq 'Edit' -and $element.Current.AutomationId -eq '1001') { $fileNames += $element }
  if ($element.Current.ClassName -eq 'Button') {
    $safeActionName = $element.Current.Name -replace '[^A-Za-z0-9._ -]', '_'
    $safeActionId = $element.Current.AutomationId -replace '[^A-Za-z0-9._-]', '_'
    $actionCandidates += "id=$safeActionId,name=$safeActionName"
  }
  if ($element.Current.ClassName -eq 'Button' -and $element.Current.AutomationId -eq '1' -and $element.Current.Name -eq 'Save report') { $saves += $element }
}
if ($fileNames.Count -ne 1 -or $saves.Count -ne 1) {
  [Console]::Error.WriteLine(
    "NATIVE_PDF_DIALOG: control-match filenameCount=$($fileNames.Count) actionCount=$($saves.Count) " +
    "filenameCandidates=$($filenameCandidates -join '|') actionCandidates=$($actionCandidates -join '|')"
  )
  exit 6
}
$fileName = $fileNames[0]
$save = $saves[0]
function Assert-OwnedHandle($element) {
  if (-not $ownedIds.Contains([uint32]$element.Current.ProcessId)) { exit 7 }
  $handle = [IntPtr]$element.Current.NativeWindowHandle
  if ($handle -eq [IntPtr]::Zero) { exit 8 }
  [uint32]$actualPid = 0
  [void][OwnedDialogNativeMethods]::GetWindowThreadProcessId($handle, [ref]$actualPid)
  if ($actualPid -ne [uint32]$element.Current.ProcessId -or -not $ownedIds.Contains($actualPid)) { exit 9 }
  return $handle
}
$validatedWindowHandle = Assert-OwnedHandle $window
if ($validatedWindowHandle -ne $windowHandle) { exit 10 }
$fileNameHandle = Assert-OwnedHandle $fileName
$saveHandle = Assert-OwnedHandle $save
[uint32]$dialogPid = 0
$dialogThread = [OwnedDialogNativeMethods]::GetWindowThreadProcessId($windowHandle, [ref]$dialogPid)
if ($dialogThread -eq 0 -or $dialogPid -ne [uint32]$window.Current.ProcessId) { exit 10 }
$ownedDialogPid = [int]$dialogPid
$expectedDestination = '${escapedDestination}'
$isolatedOutputRoot = '${escapedOutputRoot}'
$expectedFilename = '${escapedExpectedFilename}'
$expectedInitialText = '${escapedExpectedInitialText}'
function Close-OwnedDialogAfterFailure {
  try {
    return [OwnedDialogNativeMethods]::CancelOwnedDialog(
      $windowHandle,
      $fileNameHandle,
      $saveHandle,
      [uint32]$ownedDialogPid,
      3000
    )
  } catch {
    return 499
  }
}
function Fail-FilenameEntry(
  [int]$substage,
  [string]$mechanism,
  [int]$beforeLength,
  [int]$afterLength,
  [bool]$valuePatternAvailable,
  [bool]$readOnly,
  [bool]$deadlineExpired,
  [int]$probeAttempts
) {
  [uint32]$controlPid = 0
  $controlThread = [OwnedDialogNativeMethods]::GetWindowThreadProcessId($fileNameHandle, [ref]$controlPid)
  $owned = [OwnedDialogNativeMethods]::MatchesOwnedDialog(
    $windowHandle,
    $fileNameHandle,
    $saveHandle,
    [uint32]$ownedDialogPid
  )
  $foregroundOwned = [OwnedDialogNativeMethods]::GetForegroundWindow() -eq $windowHandle
  $activeAndFocused = [OwnedDialogNativeMethods]::MatchesActiveDialog(
    $controlThread,
    $windowHandle,
    $fileNameHandle
  )
  $supportedPatternIds = 'unavailable'
  try {
    $supportedPatternIds = @(
      ([System.Windows.Automation.AutomationElement]::FromHandle($fileNameHandle)).GetSupportedPatterns() |
        ForEach-Object { $_.Id }
    ) -join ','
  } catch {}
  $relatedControls = @()
  try {
    $diagnosticWindow = [System.Windows.Automation.AutomationElement]::FromHandle($windowHandle)
    $diagnosticControls = $diagnosticWindow.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      [System.Windows.Automation.Condition]::TrueCondition
    )
    for ($diagnosticIndex = 0; $diagnosticIndex -lt $diagnosticControls.Count; $diagnosticIndex++) {
      $diagnosticControl = $diagnosticControls.Item($diagnosticIndex)
      if ($diagnosticControl.Current.ClassName -notin @('Edit', 'ComboBox') -and
          $diagnosticControl.Current.AutomationId -ne '1001') { continue }
      $diagnosticPatternIds = @($diagnosticControl.GetSupportedPatterns() | ForEach-Object { $_.Id }) -join ','
      $relatedControls += "class=$($diagnosticControl.Current.ClassName),id=$($diagnosticControl.Current.AutomationId)," +
        "type=$($diagnosticControl.Current.ControlType.Id),handle=$($diagnosticControl.Current.NativeWindowHandle)," +
        "patterns=$diagnosticPatternIds"
      if ($relatedControls.Count -ge 16) { break }
    }
  } catch { $relatedControls = @('unavailable') }
  $probeResult = if ($valuePatternAvailable) {
    'supported'
  } elseif ($probeAttempts -eq 20) {
    'unsupported'
  } else {
    'incomplete'
  }
  $failureDialogCloseSubstage = Close-OwnedDialogAfterFailure
  [Console]::Error.WriteLine(
    "NATIVE_PDF_DIALOG: filename-entry substage=$substage mechanism=$mechanism class=Edit controlId=1001 " +
    "pid=$controlPid thread=$controlThread beforeLength=$beforeLength afterLength=$afterLength " +
    "enabled=$([OwnedDialogNativeMethods]::IsWindowEnabled($fileNameHandle)) readOnly=$readOnly valuePattern=$valuePatternAvailable " +
    "owned=$owned foregroundOwned=$foregroundOwned activeAndFocused=$activeAndFocused " +
    "deadlineExpired=$deadlineExpired probeAttempts=$probeAttempts valuePatternProbeResult=$probeResult " +
    "failureDialogCloseSubstage=$failureDialogCloseSubstage supportedPatternIds=$supportedPatternIds " +
    "relatedControls=$($relatedControls -join '|')"
  )
  exit 11
}
function Test-CanonicalDestination([string]$value) {
  if ($null -eq $value -or
      -not [string]::Equals($value, $expectedDestination, [StringComparison]::Ordinal)) { return $false }
  $candidate = $value
  if ($candidate.Contains('"') -or -not [System.IO.Path]::IsPathRooted($candidate)) { return $false }
  try {
    $canonical = [System.IO.Path]::GetFullPath($candidate)
    $parent = [System.IO.Path]::GetDirectoryName($canonical)
    $filename = [System.IO.Path]::GetFileName($canonical)
    $extension = [System.IO.Path]::GetExtension($canonical)
  } catch { return $false }
  return [string]::Equals($canonical, $expectedDestination, [StringComparison]::Ordinal) -and
    [string]::Equals($parent, $isolatedOutputRoot, [StringComparison]::Ordinal) -and
    [string]::Equals($filename, $expectedFilename, [StringComparison]::Ordinal) -and
    [string]::Equals($extension, '.pdf', [StringComparison]::Ordinal)
}
$activationResult = [OwnedDialogNativeMethods]::ActivateOwnedFilename(
  $windowHandle,
  $fileNameHandle,
  $saveHandle,
  [uint32]$ownedDialogPid,
  ${dialogActionTimeoutMs}
)
if ($activationResult -ne 0) {
  $failureDialogCloseSubstage = Close-OwnedDialogAfterFailure
  [Console]::Error.WriteLine(
    "NATIVE_PDF_DIALOG: filename-activation substage=$activationResult failureDialogCloseSubstage=$failureDialogCloseSubstage"
  )
  exit 11
}
$entryDeadline = [DateTime]::UtcNow.AddMilliseconds(${dialogActionTimeoutMs})
if (-not [OwnedDialogNativeMethods]::MatchesOwnedDialog($windowHandle, $fileNameHandle, $saveHandle, [uint32]$ownedDialogPid)) {
  Fail-FilenameEntry 201 'none' -1 -1 $false $false $false 0
}
if (-not [OwnedDialogNativeMethods]::IsWindowEnabled($fileNameHandle)) {
  Fail-FilenameEntry 202 'none' -1 -1 $false $false $false 0
}
$patternObject = $null
$valuePatternAvailable = $false
$valuePatternProbeAttempts = 0
for ($probe = 1; $probe -le 20; $probe++) {
  $valuePatternProbeAttempts = $probe
  if (-not [OwnedDialogNativeMethods]::MatchesOwnedDialog($windowHandle, $fileNameHandle, $saveHandle, [uint32]$ownedDialogPid)) {
    Fail-FilenameEntry 223 'uia-value-pattern' -1 -1 $false $false $false $valuePatternProbeAttempts
  }
  try {
    $currentFileName = [System.Windows.Automation.AutomationElement]::FromHandle($fileNameHandle)
    if ($null -eq $currentFileName -or
        $currentFileName.Current.ProcessId -ne $ownedDialogPid -or
        $currentFileName.Current.ClassName -ne 'Edit' -or
        $currentFileName.Current.AutomationId -ne '1001' -or
        [IntPtr]$currentFileName.Current.NativeWindowHandle -ne $fileNameHandle) {
      Fail-FilenameEntry 224 'uia-value-pattern' -1 -1 $false $false $false $valuePatternProbeAttempts
    }
  } catch {
    Fail-FilenameEntry 224 'uia-value-pattern' -1 -1 $false $false $false $valuePatternProbeAttempts
  }
  $patternObject = $null
  $valuePatternAvailable = $currentFileName.TryGetCurrentPattern(
    [System.Windows.Automation.ValuePattern]::Pattern,
    [ref]$patternObject
  )
  if ($valuePatternAvailable) { $fileName = $currentFileName; break }
  if ($probe -lt 20) { Start-Sleep -Milliseconds 100 }
}
$beforeLength = -1
$afterLength = -1
$readOnly = $false
$readback = $null
$valuePatternProbeResult = if ($valuePatternAvailable) { 'supported' } else { 'unsupported' }
if ($valuePatternAvailable) {
  $mechanism = 'uia-value-pattern'
  $valuePattern = [System.Windows.Automation.ValuePattern]$patternObject
  try { $readOnly = $valuePattern.Current.IsReadOnly } catch {
    Fail-FilenameEntry 207 $mechanism -1 -1 $true $false ([DateTime]::UtcNow -ge $entryDeadline) $valuePatternProbeAttempts
  }
  if ($readOnly) { Fail-FilenameEntry 204 $mechanism -1 -1 $true $true $false $valuePatternProbeAttempts }
  try {
    $beforeLength = $valuePattern.Current.Value.Length
    $valuePattern.SetValue($expectedDestination)
  } catch {
    Fail-FilenameEntry 205 $mechanism $beforeLength -1 $true $false ([DateTime]::UtcNow -ge $entryDeadline) $valuePatternProbeAttempts
  }
  try { $readback = $valuePattern.Current.Value } catch {
    Fail-FilenameEntry 206 $mechanism $beforeLength -1 $true $false ([DateTime]::UtcNow -ge $entryDeadline) $valuePatternProbeAttempts
  }
  $afterLength = $readback.Length
  if ([DateTime]::UtcNow -ge $entryDeadline) {
    Fail-FilenameEntry 220 $mechanism $beforeLength $afterLength $true $readOnly $true $valuePatternProbeAttempts
  }
  if (-not (Test-CanonicalDestination $readback)) {
    Fail-FilenameEntry 221 $mechanism $beforeLength $afterLength $true $readOnly $false $valuePatternProbeAttempts
  }
} else {
  $mechanism = 'wm-settext-owned-hwnd'
  if ($valuePatternProbeAttempts -ne 20) {
    Fail-FilenameEntry 203 $mechanism -1 -1 $false $false $false $valuePatternProbeAttempts
  }
  $entryRemaining = [Math]::Floor(($entryDeadline - [DateTime]::UtcNow).TotalMilliseconds)
  if ($entryRemaining -le 0) {
    Fail-FilenameEntry 300 $mechanism -1 -1 $false $false $true $valuePatternProbeAttempts
  }
  $reactivationResult = [OwnedDialogNativeMethods]::ActivateOwnedFilename(
    $windowHandle,
    $fileNameHandle,
    $saveHandle,
    [uint32]$ownedDialogPid,
    [uint32]$entryRemaining
  )
  if ($reactivationResult -ne 0) {
    Fail-FilenameEntry 225 $mechanism -1 -1 $false $false ([DateTime]::UtcNow -ge $entryDeadline) $valuePatternProbeAttempts
  }
  $entryRemaining = [Math]::Floor(($entryDeadline - [DateTime]::UtcNow).TotalMilliseconds)
  if ($entryRemaining -le 0) {
    Fail-FilenameEntry 300 $mechanism -1 -1 $false $false $true $valuePatternProbeAttempts
  }
  $wmResult = [OwnedDialogNativeMethods]::SetOwnedFilenameText(
    $windowHandle,
    $fileNameHandle,
    $saveHandle,
    [uint32]$ownedDialogPid,
    $expectedInitialText,
    $expectedDestination,
    [uint32]$entryRemaining,
    [ref]$beforeLength,
    [ref]$afterLength
  )
  if ($wmResult -ne 0) {
    Fail-FilenameEntry $wmResult $mechanism $beforeLength $afterLength $false $false ([DateTime]::UtcNow -ge $entryDeadline) $valuePatternProbeAttempts
  }
}
if (-not [OwnedDialogNativeMethods]::MatchesOwnedDialog($windowHandle, $fileNameHandle, $saveHandle, [uint32]$ownedDialogPid)) {
  Fail-FilenameEntry 222 $mechanism $beforeLength $afterLength $valuePatternAvailable $readOnly $false $valuePatternProbeAttempts
}
$saveInvocationMechanism = 'sendmessage-timeout-owned-dialog-wm-command'
$saveResult = [OwnedDialogNativeMethods]::InvokeOwnedSave(
  $windowHandle,
  $fileNameHandle,
  $saveHandle,
  [uint32]$ownedDialogPid,
  ${dialogActionTimeoutMs}
)
if ($saveResult -ne 0) {
  $failureDialogCloseSubstage = Close-OwnedDialogAfterFailure
  [Console]::Error.WriteLine(
    "NATIVE_PDF_DIALOG: save-button substage=$saveResult mechanism=$mechanism " +
    "saveInvocationMechanism=$saveInvocationMechanism failureDialogCloseSubstage=$failureDialogCloseSubstage"
  )
  exit 11
}
$remainingDialogs = @([OwnedDialogNativeMethods]::FindOwnedDialogs([uint32[]]@($ownedIds), '${escapedTitle}'))
if ($remainingDialogs.Count -ne 0) {
  $failureDialogCloseSubstage = Close-OwnedDialogAfterFailure
  [Console]::Error.WriteLine(
    "NATIVE_PDF_DIALOG: dialog-close remainingMatches=$($remainingDialogs.Count) failureDialogCloseSubstage=$failureDialogCloseSubstage"
  )
  exit 12
}
[pscustomobject]@{
  schemaVersion = 1
  ownedDialogPid = $ownedDialogPid
  ownedDialogThreadId = [int]$dialogThread
  matchCount = 1
  filenameControlMatchCount = 1
  saveControlMatchCount = 1
  saveInvocationMechanism = $saveInvocationMechanism
  filenameEntryMechanism = $mechanism
  filenameEntrySubstage = 0
  valuePatternProbeResult = $valuePatternProbeResult
  valuePatternProbeAttempts = $valuePatternProbeAttempts
  closed = $true
  remainingMatchCount = 0
  redactedExpectedFilename = "<isolated-output>/$expectedFilename"
} | ConvertTo-Json -Compress
exit 0`;
}

function escapePowerShellLiteral(value) {
  return value.replaceAll("'", "''");
}
