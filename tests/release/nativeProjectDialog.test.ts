import { describe, expect, it } from 'vitest';
import {
  buildNativeAttachmentDialogScript,
  buildNativeProjectDialogScript,
} from '../../scripts/native-project-dialog.mjs';

describe('owned native project Save As dialog helper', () => {
  it('retains exact process ownership while specializing the native dialog and extension', () => {
    const result = buildNativeProjectDialogScript({
      destination: String.raw`C:\synthetic-output\project.ltwproj`,
      outputRoot: String.raw`C:\synthetic-output`,
      expectedInitialFilename: 'Native document acceptance.ltwproj',
      rootPid: 1234,
      executable: String.raw`C:\candidate\Land Terrain Workspace.exe`,
    });
    expect(result.expectedFilename).toBe('project.ltwproj');
    expect(result.script).toContain('Save Land Terrain Workspace document');
    expect(result.script).toContain("Current.Name -eq 'Save'");
    expect(result.script).toContain("[string]::Equals($extension, '.ltwproj'");
    expect(result.script).toContain('GetWindowThreadProcessId(hWnd, out pid)');
    expect(result.script).toContain('!owned.Contains(pid)');
    expect(result.script).not.toContain('AutomationElement]::RootElement');
    expect(result.script).not.toContain('.pdf');
  });

  it('rejects destinations outside the exact run-owned root', () => {
    expect(() =>
      buildNativeProjectDialogScript({
        destination: String.raw`C:\other\project.ltwproj`,
        outputRoot: String.raw`C:\synthetic-output`,
        expectedInitialFilename: 'project.ltwproj',
        rootPid: 1234,
        executable: String.raw`C:\candidate\Land Terrain Workspace.exe`,
      }),
    ).toThrow(/run-owned root/i);
  });

  it('specializes exact owned attachment open and export dialogs without directory enumeration', () => {
    const common = {
      outputRoot: String.raw`C:\synthetic-output`,
      rootPid: 1234,
      executable: String.raw`C:\candidate\Land Terrain Workspace.exe`,
    };
    const open = buildNativeAttachmentDialogScript({
      ...common,
      target: String.raw`C:\synthetic-output\attachment.bin`,
      expectedInitialFilename: '',
      title: 'Add one attachment',
      action: 'Open',
    });
    const save = buildNativeAttachmentDialogScript({
      ...common,
      target: String.raw`C:\synthetic-output\attachment-export.bin`,
      expectedInitialFilename: 'attachment.bin',
      title: 'Export one attachment',
      action: 'Save',
    });
    expect(open).toContain("FindOwnedDialogs([uint32[]]@($ownedIds), 'Add one attachment')");
    expect(open).toContain("Current.Name -eq 'Open'");
    expect(open).toContain("$expectedInitialText = ''");
    expect(open).toContain("AutomationId -eq '1148'");
    expect(save).toContain("Current.Name -eq 'Save'");
    expect(save).toContain("[string]::Equals($extension, '.bin'");
    expect(`${open}\n${save}`).not.toContain('Get-ChildItem');
  });

  it('specializes an exact owned native-project open dialog', () => {
    const open = buildNativeAttachmentDialogScript({
      target: String.raw`C:\synthetic-input\legacy.ltwproj`,
      outputRoot: String.raw`C:\synthetic-input`,
      expectedInitialFilename: '',
      title: 'Open Land Terrain Workspace document',
      action: 'Open',
      rootPid: 1234,
      executable: String.raw`C:\candidate\Land Terrain Workspace.exe`,
    });
    expect(open).toContain(
      "FindOwnedDialogs([uint32[]]@($ownedIds), 'Open Land Terrain Workspace document')",
    );
    expect(open).toContain("[string]::Equals($extension, '.ltwproj'");
    expect(open).toContain("Current.Name -eq 'Open'");
    expect(open).not.toContain('Get-ChildItem');
  });
});
