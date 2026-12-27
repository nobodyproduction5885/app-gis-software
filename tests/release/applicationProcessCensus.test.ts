import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildExactExecutableProcessCensusScript,
  exactExecutableProcessCount,
  isIncompleteExecutableProcessCensusError,
} from '../../scripts/application-process-census.mjs';

const consumers = [
  {
    name: 'installer lifecycle',
    label: 'Installer lifecycle real-application process census',
    source: 'scripts/installer-lifecycle.mjs',
  },
  {
    name: 'packaged field workspace',
    label: 'Packaged field-workspace residual-process census',
    source: 'scripts/package-field-workspace-smoke.mjs',
  },
] as const;

describe('fail-closed application process census', () => {
  it('uses a terminating CIM query and rejects unreadable same-name process paths', () => {
    const script = buildExactExecutableProcessCensusScript(
      'C:\\Candidate\\Land Terrain Workspace.exe',
    );
    expect(script).toContain("$ErrorActionPreference = 'Stop'");
    expect(script).toContain('Get-CimInstance Win32_Process -ErrorAction Stop');
    expect(script).toContain('$_.Name -eq $targetName');
    expect(script).toContain('[string]::IsNullOrWhiteSpace');
    expect(script).toContain('exit 7');
    expect(script).toContain('[System.StringComparer]::OrdinalIgnoreCase.Equals');
    expect(script).not.toContain('SilentlyContinue');
  });

  it.each(consumers)('keeps the $name consumer wired to the strict census', ({ source, label }) => {
    const contents = readFileSync(path.resolve(source), 'utf8');
    expect(contents).toContain("from './application-process-census.mjs'");
    expect(contents).toContain(`label: '${label}'`);
    expect(contents).not.toContain('applicationProcessCount');
    expect(contents).not.toContain('Get-Process -ErrorAction SilentlyContinue');
  });

  describe.each(consumers)('$name consumer failures', ({ label }) => {
    it('accepts only a successful strict integer result', () => {
      const spawnProcess = vi.fn(() => result({ stdout: '2\r\n' }));
      expect(
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess,
        }),
      ).toBe(2);
      expect(spawnProcess).toHaveBeenCalledWith(
        'powershell.exe',
        expect.arrayContaining(['-NoProfile', '-NonInteractive', '-Command']),
        expect.objectContaining({ encoding: 'utf8', timeout: 30_000, windowsHide: true }),
      );
    });

    it('rejects a child-process launch error', () => {
      const cause = new Error('spawn failed');
      expect(() =>
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess: () => result({ status: null, error: cause }),
        }),
      ).toThrow(/could not start PowerShell/);
    });

    it('rejects a nonzero child status', () => {
      expect(() =>
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess: () => result({ status: 1, stderr: 'query failed\r\n' }),
        }),
      ).toThrow(/PowerShell query failed/);
    });

    it('rejects empty stdout instead of treating it as zero', () => {
      expect(() =>
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess: () => result({ stdout: ' \r\n' }),
        }),
      ).toThrow(/empty or malformed/);
    });

    it('rejects malformed or partially numeric stdout', () => {
      expect(() =>
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess: () => result({ stdout: '0 processes\r\n' }),
        }),
      ).toThrow(/empty or malformed/);
    });

    it('rejects an incomplete same-name process-path inspection', () => {
      let caught: unknown;
      expect(() =>
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess: () =>
            result({
              status: 7,
              stderr: 'Application process census was incomplete.\r\n',
            }),
        }),
      ).toThrow(/incomplete/);
      try {
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess: () => result({ status: 7 }),
        });
      } catch (error) {
        caught = error;
      }
      expect(isIncompleteExecutableProcessCensusError(caught)).toBe(true);
    });

    it('rejects diagnostics even when the child status is zero', () => {
      expect(() =>
        exactExecutableProcessCount('C:\\Candidate\\Land Terrain Workspace.exe', {
          label,
          spawnProcess: () => result({ stdout: '0\r\n', stderr: 'partial query warning\r\n' }),
        }),
      ).toThrow(/diagnostics/);
    });
  });
});

function result(overrides: Record<string, unknown> = {}) {
  return {
    status: 0,
    signal: null,
    error: undefined,
    stdout: '0\r\n',
    stderr: '',
    ...overrides,
  };
}
