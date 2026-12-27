import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { buildNativePdfDialogScript } from './native-pdf-dialog.mjs';

export function saveNativeProjectDialog({
  destination,
  outputRoot = path.dirname(destination),
  expectedInitialFilename,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const { script, expectedFilename } = buildNativeProjectDialogScript({
    destination,
    outputRoot,
    expectedInitialFilename,
    rootPid,
    executable,
    timeoutMs,
  });
  runOwnedDialog(script, timeoutMs, 'native project');
  return Object.freeze({ status: 'saved', filename: expectedFilename });
}

export function openNativeAttachmentDialog({
  source,
  outputRoot,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const script = buildNativeAttachmentDialogScript({
    target: source,
    outputRoot,
    expectedInitialFilename: '',
    title: 'Add one attachment',
    action: 'Open',
    rootPid,
    executable,
    timeoutMs,
  });
  runOwnedDialog(script, timeoutMs, 'native attachment open');
  return Object.freeze({ status: 'opened', filename: path.win32.basename(source) });
}

export function openNativeProjectDialog({
  source,
  outputRoot = path.dirname(source),
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const script = buildNativeAttachmentDialogScript({
    target: source,
    outputRoot,
    expectedInitialFilename: '',
    title: 'Open Land Terrain Workspace document',
    action: 'Open',
    rootPid,
    executable,
    timeoutMs,
  });
  runOwnedDialog(script, timeoutMs, 'native project open');
  return Object.freeze({ status: 'opened', filename: path.win32.basename(source) });
}

export function saveNativeAttachmentExportDialog({
  destination,
  outputRoot,
  expectedInitialFilename,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const script = buildNativeAttachmentDialogScript({
    target: destination,
    outputRoot,
    expectedInitialFilename,
    title: 'Export one attachment',
    action: 'Save',
    rootPid,
    executable,
    timeoutMs,
  });
  runOwnedDialog(script, timeoutMs, 'native attachment export');
  return Object.freeze({ status: 'saved', filename: path.win32.basename(destination) });
}

export function openNativeOperationalGeoJsonDialog({
  source,
  outputRoot = path.dirname(source),
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const script = buildNativeAttachmentDialogScript({
    target: source,
    outputRoot,
    expectedInitialFilename: '',
    title: 'Import one operational GeoJSON file',
    action: 'Open',
    rootPid,
    executable,
    timeoutMs,
  });
  runOwnedDialog(script, timeoutMs, 'native operational GeoJSON open');
  return Object.freeze({ status: 'opened', filename: path.win32.basename(source) });
}

export function saveNativeOperationalGeoJsonDialog({
  destination,
  outputRoot = path.dirname(destination),
  expectedInitialFilename,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const script = buildNativeAttachmentDialogScript({
    target: destination,
    outputRoot,
    expectedInitialFilename,
    title: 'Export operational GeoJSON',
    action: 'Save',
    rootPid,
    executable,
    timeoutMs,
  });
  runOwnedDialog(script, timeoutMs, 'native operational GeoJSON export');
  return Object.freeze({ status: 'saved', filename: path.win32.basename(destination) });
}

function runOwnedDialog(script, timeoutMs, label) {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '$input | Out-String | Invoke-Expression'],
    { encoding: 'utf8', input: script, windowsHide: true, timeout: timeoutMs + 10_000 },
  );
  if (result.error || result.status !== 0) {
    const marker = 'NATIVE_PDF_DIALOG:';
    const raw = String(result.stderr ?? '');
    const index = raw.lastIndexOf(marker);
    const diagnostic =
      index >= 0
        ? raw.slice(index).split(/\r?\n/u, 1)[0].trim()
        : `owned dialog helper failed at sanitized stage ${String(result.status ?? 'unknown')}`;
    throw new Error(`Could not complete the owned ${label} dialog: ${diagnostic}`);
  }
}

export function buildNativeProjectDialogScript({
  destination,
  outputRoot = path.dirname(destination),
  expectedInitialFilename,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const canonicalRoot = path.win32.resolve(outputRoot);
  const canonicalDestination = path.win32.resolve(destination);
  const expectedFilename = path.win32.basename(canonicalDestination);
  if (
    path.win32.extname(expectedFilename).toLowerCase() !== '.ltwproj' ||
    path.win32.dirname(canonicalDestination).toLowerCase() !== canonicalRoot.toLowerCase()
  ) {
    throw new Error('Native project destination must be one .ltwproj file in the run-owned root.');
  }
  if (
    path.win32.basename(expectedInitialFilename) !== expectedInitialFilename ||
    path.win32.extname(expectedInitialFilename).toLowerCase() !== '.ltwproj'
  ) {
    throw new Error('Expected native project filename is invalid.');
  }
  const shadowDestination = canonicalDestination.replace(/\.ltwproj$/iu, '.pdf');
  const shadowInitial = expectedInitialFilename.replace(/\.ltwproj$/iu, '.pdf');
  let script = buildNativePdfDialogScript({
    destination: shadowDestination,
    outputRoot: canonicalRoot,
    expectedFilename: path.win32.basename(shadowDestination),
    expectedInitialFilename: shadowInitial,
    rootPid,
    executable,
    timeoutMs,
  });
  script = script
    .replaceAll('.pdf', '.ltwproj')
    .replaceAll('Save terrain report PDF', 'Save Land Terrain Workspace document')
    .replaceAll("Current.Name -eq 'Save report'", "Current.Name -eq 'Save'");
  return Object.freeze({ script: exactOwnedControlMode(script), expectedFilename });
}

export function buildNativeAttachmentDialogScript({
  target,
  outputRoot = path.dirname(target),
  expectedInitialFilename,
  title,
  action,
  rootPid,
  executable,
  timeoutMs = 30_000,
}) {
  const canonicalRoot = path.win32.resolve(outputRoot);
  const canonicalTarget = path.win32.resolve(target);
  const expectedFilename = path.win32.basename(canonicalTarget);
  const extension = path.win32.extname(expectedFilename).toLowerCase();
  if (
    !/^\.[a-z0-9]{1,16}$/u.test(extension) ||
    path.win32.dirname(canonicalTarget).toLowerCase() !== canonicalRoot.toLowerCase()
  ) {
    throw new Error(
      'Native attachment target must be one bounded-extension file in the run-owned root.',
    );
  }
  if (
    !['Open', 'Save'].includes(action) ||
    ![
      'Add one attachment',
      'Export one attachment',
      'Open Land Terrain Workspace document',
      'Import one operational GeoJSON file',
      'Export operational GeoJSON',
    ].includes(title)
  ) {
    throw new Error('Native attachment dialog specialization is invalid.');
  }
  if (
    expectedInitialFilename &&
    (path.win32.basename(expectedInitialFilename) !== expectedInitialFilename ||
      path.win32.extname(expectedInitialFilename).toLowerCase() !== extension)
  ) {
    throw new Error('Expected native attachment filename is invalid.');
  }
  const shadowTarget = canonicalTarget.slice(0, -extension.length) + '.pdf';
  const shadowInitial = expectedInitialFilename
    ? expectedInitialFilename.slice(0, -extension.length) + '.pdf'
    : 'attachment-placeholder.pdf';
  let script = buildNativePdfDialogScript({
    destination: shadowTarget,
    outputRoot: canonicalRoot,
    expectedFilename: path.win32.basename(shadowTarget),
    expectedInitialFilename: shadowInitial,
    rootPid,
    executable,
    timeoutMs,
  });
  script = script
    .replaceAll('.pdf', extension)
    .replaceAll('Save terrain report PDF', title)
    .replaceAll("Current.Name -eq 'Save report'", `Current.Name -eq '${action}'`);
  if (action === 'Open') script = script.replaceAll('1001', '1148');
  if (!expectedInitialFilename) {
    script = script.replace(
      "$expectedInitialText = 'attachment-placeholder'",
      "$expectedInitialText = ''",
    );
  }
  return exactOwnedControlMode(script);
}

function exactOwnedControlMode(script) {
  const directActivation = `if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 101;
    if (timeout > 0 && MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 0;`;
  const directAction = `if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 201;
    DateTime directDeadline = DateTime.UtcNow.AddMilliseconds(timeout);
    uint directTimeout = RemainingTimeout(directDeadline, 10000);
    if (directTimeout == 0) return 118;
    UIntPtr directResult;
    if (SendMessageTimeout(dialog, 0x0111, (UIntPtr)1U, button, 0x0023, directTimeout, out directResult) == IntPtr.Zero) return 119;
    while (DateTime.UtcNow < directDeadline && IsWindow(dialog) && IsWindowVisible(dialog)) System.Threading.Thread.Sleep(25);
    if (!IsWindow(dialog) || !IsWindowVisible(dialog)) return 0;
    if (DateTime.UtcNow.Ticks >= 0) return 125;`;
  return script
    .replace(
      'if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 101;',
      directActivation,
    )
    .replace(
      'if (!MatchesOwnedDialog(dialog, fileName, button, expectedPid)) return 201;',
      directAction,
    )
    .replaceAll('if (!MatchesOwnedActiveControl(dialog, fileName, expectedPid)) return 327;', '')
    .replaceAll('if (!MatchesOwnedActiveControl(dialog, fileName, expectedPid)) return 328;', '')
    .replaceAll('if (!MatchesOwnedActiveControl(dialog, fileName, expectedPid)) return 329;', '');
}
