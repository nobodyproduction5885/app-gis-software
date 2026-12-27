import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeProductionSbomEvidence } from '../../scripts/sbom-evidence.mjs';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('production SBOM evidence', () => {
  it('writes a sidecar checksum that hashes the exact SBOM bytes on disk', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'ltw-sbom-evidence-'));
    temporaryDirectories.push(directory);
    const source = `\n${JSON.stringify(
      {
        bomFormat: 'CycloneDX',
        specVersion: '1.5',
        version: 1,
        components: [],
      },
      null,
      2,
    )}\n\n`;

    const generated = await writeProductionSbomEvidence(directory, source);
    const writtenBytes = await readFile(generated.sbomPath);
    const actualSha256 = createHash('sha256').update(writtenBytes).digest('hex');
    const sidecar = await readFile(generated.checksumPath, 'utf8');

    expect(writtenBytes.at(-1)).toBe('\n'.charCodeAt(0));
    expect(generated.sha256).toBe(actualSha256);
    expect(sidecar).toBe(`${actualSha256}  production-sbom.cdx.json\n`);
  });
});
