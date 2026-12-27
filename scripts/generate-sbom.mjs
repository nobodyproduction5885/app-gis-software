import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeProductionSbomEvidence } from './sbom-evidence.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = path.join(root, '.release-evidence');
const npmArguments = ['sbom', '--omit=dev', '--sbom-format', 'cyclonedx'];
const result = spawnSync(
  process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'npm',
  process.platform === 'win32'
    ? ['/d', '/s', '/c', `npm.cmd ${npmArguments.join(' ')}`]
    : npmArguments,
  { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
);
if (result.status !== 0) throw new Error(`npm SBOM generation failed:\n${result.stderr}`);
const { sha256 } = await writeProductionSbomEvidence(outputDirectory, result.stdout);
console.log(`Production CycloneDX SBOM generated locally; SHA-256 ${sha256}.`);
