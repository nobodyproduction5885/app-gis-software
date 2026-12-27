import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDirectory = resolve(root, 'tests', 'fixtures', 'projects');
const headerBytes = 20;

await mkdir(fixtureDirectory, { recursive: true });

const terrain = {
  id: 'fixture-terrain',
  modelVersion: 1,
  name: 'Fixture terrain',
  source: {
    filename: 'fixture.tif',
    format: 'geotiff',
    importedAt: '2026-07-27T12:00:00.000Z',
    fingerprint: 'fnv1a64:fixture-source',
    selectedBand: 1,
    sampleType: { status: 'known', value: 'Float64' },
  },
  width: 2,
  height: 2,
  noData: { sourceValue: -9999 },
  bounds: { status: 'known', value: { west: 0, south: 0, east: 20, north: 20 } },
  georeferencing: {
    transform: { status: 'known', value: { values: [10, 0, 0, 0, -10, 20] } },
    cellSize: { status: 'known', value: { x: 10, y: 10 } },
  },
  horizontalUnits: { status: 'known', value: { code: 'metre', label: 'metres' } },
  elevationUnits: { status: 'known', value: { code: 'metre', label: 'metres' } },
  crs: { status: 'known', value: { identifier: 'EPSG:32615' } },
  warnings: [],
  unsupportedMetadata: [],
  provenance: { classification: 'Imported', warnings: [], limitations: ['Fixture only.'] },
  elevationBlockId: 'fixture-terrain:elevations',
  maskBlockId: 'fixture-terrain:no-data-mask',
};

const elevations = new Uint8Array(32);
const elevationView = new DataView(elevations.buffer);
[0, Number.NaN, 2, 3].forEach((value, index) => elevationView.setFloat64(index * 8, value, true));
const mask = Uint8Array.from([0, 1, 0, 0]);

function project(schemaVersion, name) {
  const common = {
    id: schemaVersion === 1 ? 'legacy-project' : 'committed-valid-project',
    schemaVersion,
    name,
    description: 'Compact committed bundle fixture',
    createdAt: '2026-07-27T12:00:00.000Z',
    updatedAt: '2026-07-27T12:00:00.000Z',
    activeTerrainLayerId: 'fixture-terrain',
    terrainLayers: [terrain],
    parcels: [],
    observations: [],
    notes: [],
    workItems: [],
    migrationHistory: [],
  };
  return schemaVersion === 1
    ? common
    : schemaVersion === 2
      ? {
          ...common,
          sourceSchemaVersion: 2,
          attachments: [],
          settings: { verticalExaggeration: 1, selectedParcelId: null },
        }
      : {
          ...common,
          sourceSchemaVersion: 3,
          attachments: [],
          settings: {
            verticalExaggeration: 1.75,
            selectedParcelId: null,
            viewMode: 'orthographic-2d',
            gridVisible: false,
            wireframe: true,
            parcelOverlayVisible: true,
            parcelOverlayOpacity: 0.7,
            terrainOpacity: 0.85,
            colorRamp: 'high-contrast',
            inspectorVisible: true,
          },
        };
}

function build(schemaVersion = 3, name = 'Committed valid fixture', mutateManifest) {
  const blocks = [
    {
      id: terrain.elevationBlockId,
      terrainLayerId: terrain.id,
      kind: 'elevations',
      encoding: 'float64-le',
      offset: 0,
      byteLength: elevations.length,
      fingerprint: fingerprint(elevations),
    },
    {
      id: terrain.maskBlockId,
      terrainLayerId: terrain.id,
      kind: 'no-data-mask',
      encoding: 'uint8',
      offset: elevations.length,
      byteLength: mask.length,
      fingerprint: fingerprint(mask),
    },
  ];
  const manifest = {
    format: 'land-terrain-workspace-project',
    formatVersion: 1,
    exportedAt: '2026-07-27T13:00:00.000Z',
    project: project(schemaVersion, name),
    blocks,
  };
  mutateManifest?.(manifest);
  const manifestBytes = new TextEncoder().encode(stableStringify(manifest));
  const output = new Uint8Array(
    headerBytes + manifestBytes.length + elevations.length + mask.length,
  );
  output.set(new TextEncoder().encode('LTWPROJ'), 0);
  const view = new DataView(output.buffer);
  view.setUint16(8, 1, true);
  view.setUint16(10, 0, true);
  view.setUint32(12, manifestBytes.length, true);
  view.setUint32(16, manifest.blocks.length, true);
  output.set(manifestBytes, headerBytes);
  output.set(elevations, headerBytes + manifestBytes.length);
  output.set(mask, headerBytes + manifestBytes.length + elevations.length);
  return output;
}

const valid = build();
await writeFile(resolve(fixtureDirectory, 'valid-project.ltwproj'), valid);
await writeFile(
  resolve(fixtureDirectory, 'legacy-v1-project.ltwproj'),
  build(1, 'Migrated legacy fixture'),
);
await writeFile(
  resolve(fixtureDirectory, 'legacy-v2-project.ltwproj'),
  build(2, 'Migrated schema 2 fixture'),
);

const future = valid.slice();
new DataView(future.buffer).setUint16(8, 3, true);
await writeFile(resolve(fixtureDirectory, 'future-version.ltwproj'), future);
await writeFile(
  resolve(fixtureDirectory, 'truncated.ltwproj'),
  valid.subarray(0, valid.length - 3),
);

const corrupt = valid.slice();
corrupt[corrupt.length - 1] ^= 1;
await writeFile(resolve(fixtureDirectory, 'corrupted-fingerprint.ltwproj'), corrupt);
await writeFile(
  resolve(fixtureDirectory, 'invalid-offset.ltwproj'),
  build(3, 'Invalid offset', (manifest) => {
    manifest.blocks[1].offset = Number.MAX_SAFE_INTEGER;
  }),
);
await writeFile(
  resolve(fixtureDirectory, 'oversized-block.ltwproj'),
  build(3, 'Oversized block', (manifest) => {
    manifest.blocks[0].byteLength = 600 * 1024 * 1024;
  }),
);

await writeFile(
  resolve(fixtureDirectory, 'README.md'),
  `# Project bundle fixtures

Generated deterministically by \`scripts/generate-project-bundle-fixtures.mjs\`.

- \`valid-project.ltwproj\`: supported schema 3 input requiring sequential 3→4→5 migration, with one 2×2 projected terrain, persisted viewer settings, valid zero, and one NaN/no-data cell.
- \`legacy-v1-project.ltwproj\`: schema 1 project requiring sequential 1→2→3→4→5 migration.
- \`legacy-v2-project.ltwproj\`: schema 2 project requiring sequential 2→3→4→5 migration.
- \`future-version.ltwproj\`: unsupported bundle major version 3.
- \`truncated.ltwproj\`: valid bundle with its binary payload shortened.
- \`corrupted-fingerprint.ltwproj\`: one mask byte changed after fingerprinting.
- \`invalid-offset.ltwproj\`: mask offset exceeds safe/bundle bounds.
- \`oversized-block.ltwproj\`: elevation block declares a 600 MiB length.

Tests read these bytes from disk; no fixture is downloaded at test time.
`,
);

function fingerprint(bytes) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

function stableStringify(value) {
  return JSON.stringify(sortValue(value));
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortValue(value[key])]),
  );
}
