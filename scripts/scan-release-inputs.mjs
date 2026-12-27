import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanReleaseText } from './release-input-scan-core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const textExtensions = new Set([
  '.blockmap',
  '.css',
  '.html',
  '.js',
  '.json',
  '.map',
  '.md',
  '.svg',
  '.txt',
  '.yaml',
  '.yml',
]);
const files = [];
await collectTree(path.join(root, 'dist'), files);
await collectTree(path.join(root, '.release-evidence'), files, {
  excludedDirectories: new Set(['base-acceptance-artifacts']),
});
await collectTopLevel(path.join(root, 'release-artifacts'), files);
await collectTopLevel(path.join(root, 'release-artifacts-acceptance'), files);
for (const relative of [
  'build/icon-source.svg',
  'electron-builder.acceptance.cjs',
  'package.json',
]) {
  const absolute = path.join(root, relative);
  if (existsSync(absolute)) files.push(absolute);
}

const findings = [];
for (const file of files) {
  if (!textExtensions.has(path.extname(file).toLowerCase())) continue;
  const contents = await readFile(file, 'utf8');
  findings.push(...scanReleaseText(contents, path.relative(root, file).replaceAll('\\', '/')));
}

if (findings.length) {
  throw new Error(
    `Generated release input contains machine-specific or secret-shaped text:\n${findings
      .map((finding) => `${finding.pattern}: ${finding.path}`)
      .join('\n')}`,
  );
}

console.log(
  `Release inputs/evidence passed machine-path and secret-shape scanning (${files.length} text-capable files inspected).`,
);

async function collectTree(directory, output, options = {}) {
  if (!existsSync(directory)) return;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && options.excludedDirectories?.has(entry.name)) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) await collectTree(target, output, options);
    else if (entry.isFile()) output.push(target);
  }
}

async function collectTopLevel(directory, output) {
  if (!existsSync(directory)) return;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === 'builder-debug.yml') continue;
    const target = path.join(directory, entry.name);
    if ((await stat(target)).isFile()) output.push(target);
  }
}
