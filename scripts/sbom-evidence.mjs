import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function writeProductionSbomEvidence(outputDirectory, stdout) {
  const serialized = `${stdout.trim()}\n`;
  JSON.parse(serialized);

  await mkdir(outputDirectory, { recursive: true });
  const sbomPath = path.join(outputDirectory, 'production-sbom.cdx.json');
  await writeFile(sbomPath, serialized);
  const sha256 = createHash('sha256')
    .update(await readFile(sbomPath))
    .digest('hex');
  const checksumPath = path.join(outputDirectory, 'production-sbom.sha256');
  await writeFile(checksumPath, `${sha256}  production-sbom.cdx.json\n`);

  return Object.freeze({ sbomPath, checksumPath, sha256 });
}
