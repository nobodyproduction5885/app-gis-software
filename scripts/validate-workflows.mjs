import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowDirectory = path.join(root, '.github', 'workflows');
const files = (await readdir(workflowDirectory)).filter((file) => /\.ya?ml$/i.test(file));
if (!files.length) throw new Error('No GitHub workflow files were found.');

const python = process.platform === 'win32' ? 'python.exe' : 'python3';
const script = [
  'import pathlib, sys, yaml',
  'for name in sys.argv[1:]:',
  '  data=yaml.safe_load(pathlib.Path(name).read_text(encoding="utf-8"))',
  '  assert isinstance(data, dict) and "jobs" in data, f"Invalid workflow: {name}"',
  'print(f"PyYAML {yaml.__version__}: parsed {len(sys.argv)-1} workflow file(s)")',
].join('\n');
const parsed = spawnSync(
  python,
  ['-c', script, ...files.map((file) => path.join(workflowDirectory, file))],
  {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  },
);
if (parsed.status !== 0) {
  throw new Error(
    `Trusted local PyYAML validation is required and failed. Install PyYAML for the local Python runtime.\n${parsed.stderr}`,
  );
}

const pins = spawnSync('git', ['grep', '-n', 'uses:', '--', '.github/workflows'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
});
if (pins.status > 1) throw new Error(pins.stderr);
const invalidPins = pins.stdout
  .split(/\r?\n/)
  .filter(Boolean)
  .filter((line) => !/@[0-9a-f]{40}(?:\s|$)/i.test(line));
if (invalidPins.length)
  throw new Error(`Workflow actions are not pinned to full SHAs:\n${invalidPins.join('\n')}`);
console.log(`${parsed.stdout.trim()}; every action reference is pinned to a full commit SHA.`);
