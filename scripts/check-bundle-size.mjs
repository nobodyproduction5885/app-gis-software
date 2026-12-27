import { gzipSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const manifest = JSON.parse(await readFile(path.join(dist, '.vite', 'manifest.json'), 'utf8'));
const jsEntries = Object.entries(manifest).filter(([, entry]) => entry.file?.endsWith('.js'));

const measurements = {};
for (const [key, entry] of jsEntries) {
  const bytes = await readFile(path.join(dist, entry.file));
  measurements[key] = {
    file: entry.file,
    rawBytes: bytes.length,
    gzipBytes: gzipSync(bytes, { level: 9 }).length,
    isEntry: Boolean(entry.isEntry),
    isDynamicEntry: Boolean(entry.isDynamicEntry),
  };
}

const initialKey = jsEntries.find(([, entry]) => entry.isEntry)?.[0];
const terrainKey = jsEntries.find(([key]) => key.endsWith('src/components/TerrainViewer.tsx'))?.[0];
const usgsKey = jsEntries.find(([key]) =>
  key.endsWith('src/components/UsgsTerrainAcquisition.tsx'),
)?.[0];
const reportKey = jsEntries.find(([key]) =>
  key.endsWith('src/components/ReportWorkspace.tsx'),
)?.[0];
const parcelEditorKey = jsEntries.find(([key]) =>
  key.endsWith('src/components/ParcelGraphicalEditor.tsx'),
)?.[0];
const interpolationKey = jsEntries.find(([key]) =>
  key.endsWith('src/components/InterpolationPreviewWorkspace.tsx'),
)?.[0];
const operationalKey = jsEntries.find(([key]) =>
  key.endsWith('src/components/OperationalMappingPanel.tsx'),
)?.[0];
if (
  !initialKey ||
  !terrainKey ||
  !usgsKey ||
  !reportKey ||
  !parcelEditorKey ||
  !interpolationKey ||
  !operationalKey
) {
  throw new Error(
    'Vite manifest is missing an expected initial, terrain, USGS, report, parcel-editor, interpolation-preview, or operational-mapping entry.',
  );
}

const aggregate = (rootKey, includeDynamicImports = false) => {
  const visited = new Set();
  const visit = (key) => {
    if (visited.has(key) || !manifest[key]) return;
    visited.add(key);
    for (const dependency of manifest[key].imports ?? []) visit(dependency);
    // Shared imports may point back at the application entry. Its unrelated lazy
    // routes are not dependencies of this focused feature and must not be charged
    // to the feature aggregate.
    if (includeDynamicImports && key !== initialKey) {
      for (const dependency of manifest[key].dynamicImports ?? []) visit(dependency);
    }
  };
  visit(rootKey);
  return {
    keys: [...visited].sort(),
    rawBytes: [...visited].reduce((total, key) => total + measurements[key].rawBytes, 0),
    gzipBytes: [...visited].reduce((total, key) => total + measurements[key].gzipBytes, 0),
  };
};

const report = {
  schemaVersion: 1,
  budgets: {
    initial: { rawBytes: 460 * 1024, gzipBytes: 145 * 1024 },
    lazyTerrainWorkspace: { rawBytes: 680 * 1024, gzipBytes: 205 * 1024 },
    lazyUsgsAcquisition: { rawBytes: 340 * 1024, gzipBytes: 125 * 1024 },
    lazyReportWorkspace: { rawBytes: 64 * 1024, gzipBytes: 22 * 1024 },
    lazyParcelEditor: { rawBytes: 160 * 1024, gzipBytes: 50 * 1024 },
    lazyInterpolationPreview: { rawBytes: 32 * 1024, gzipBytes: 12 * 1024 },
    lazyOperationalMapping: { rawBytes: 96 * 1024, gzipBytes: 32 * 1024 },
    individualVendor: { rawBytes: 620 * 1024, gzipBytes: 180 * 1024 },
  },
  initial: aggregate(initialKey),
  lazyTerrainWorkspace: aggregate(terrainKey),
  lazyUsgsAcquisition: aggregate(usgsKey, true),
  lazyReportWorkspace: aggregate(reportKey),
  lazyParcelEditor: aggregate(parcelEditorKey),
  lazyInterpolationPreview: aggregate(interpolationKey),
  lazyOperationalMapping: aggregate(operationalKey, true),
  chunks: measurements,
};
const initialKeys = new Set(report.initial.keys);
for (const lazyReport of [
  report.lazyTerrainWorkspace,
  report.lazyUsgsAcquisition,
  report.lazyReportWorkspace,
  report.lazyParcelEditor,
  report.lazyInterpolationPreview,
  report.lazyOperationalMapping,
]) {
  lazyReport.keys = lazyReport.keys.filter((key) => !initialKeys.has(key));
  lazyReport.rawBytes = lazyReport.keys.reduce(
    (total, key) => total + measurements[key].rawBytes,
    0,
  );
  lazyReport.gzipBytes = lazyReport.keys.reduce(
    (total, key) => total + measurements[key].gzipBytes,
    0,
  );
}

const violations = [];
for (const metric of ['rawBytes', 'gzipBytes']) {
  if (report.initial[metric] > report.budgets.initial[metric])
    violations.push(
      `initial ${metric} ${report.initial[metric]} > ${report.budgets.initial[metric]}`,
    );
  if (report.lazyTerrainWorkspace[metric] > report.budgets.lazyTerrainWorkspace[metric])
    violations.push(
      `lazy terrain ${metric} ${report.lazyTerrainWorkspace[metric]} > ${report.budgets.lazyTerrainWorkspace[metric]}`,
    );
  if (report.lazyUsgsAcquisition[metric] > report.budgets.lazyUsgsAcquisition[metric])
    violations.push(
      `lazy USGS ${metric} ${report.lazyUsgsAcquisition[metric]} > ${report.budgets.lazyUsgsAcquisition[metric]}`,
    );
  for (const [label, measurement, budget] of [
    ['lazy report', report.lazyReportWorkspace, report.budgets.lazyReportWorkspace],
    ['lazy parcel editor', report.lazyParcelEditor, report.budgets.lazyParcelEditor],
    [
      'lazy interpolation preview',
      report.lazyInterpolationPreview,
      report.budgets.lazyInterpolationPreview,
    ],
    [
      'lazy operational mapping',
      report.lazyOperationalMapping,
      report.budgets.lazyOperationalMapping,
    ],
  ]) {
    if (measurement[metric] > budget[metric])
      violations.push(`${label} ${metric} ${measurement[metric]} > ${budget[metric]}`);
  }
}
for (const [key, measurement] of Object.entries(measurements)) {
  if (!measurement.file.includes('vendor-')) continue;
  for (const metric of ['rawBytes', 'gzipBytes']) {
    if (measurement[metric] > report.budgets.individualVendor[metric])
      violations.push(
        `${key} ${metric} ${measurement[metric]} > ${report.budgets.individualVendor[metric]}`,
      );
  }
}

await mkdir(path.join(root, '.release-evidence'), { recursive: true });
await writeFile(
  path.join(root, '.release-evidence', 'bundle-sizes.json'),
  `${JSON.stringify(report, null, 2)}\n`,
);
console.log(
  `Bundle budgets: initial ${format(report.initial.rawBytes)} raw/${format(report.initial.gzipBytes)} gzip; ` +
    `lazy terrain ${format(report.lazyTerrainWorkspace.rawBytes)} raw/${format(report.lazyTerrainWorkspace.gzipBytes)} gzip; ` +
    `lazy USGS ${format(report.lazyUsgsAcquisition.rawBytes)} raw/${format(report.lazyUsgsAcquisition.gzipBytes)} gzip; ` +
    `lazy report ${format(report.lazyReportWorkspace.rawBytes)} raw/${format(report.lazyReportWorkspace.gzipBytes)} gzip; ` +
    `lazy parcel editor ${format(report.lazyParcelEditor.rawBytes)} raw/${format(report.lazyParcelEditor.gzipBytes)} gzip; ` +
    `lazy interpolation ${format(report.lazyInterpolationPreview.rawBytes)} raw/${format(report.lazyInterpolationPreview.gzipBytes)} gzip; ` +
    `lazy operational mapping ${format(report.lazyOperationalMapping.rawBytes)} raw/${format(report.lazyOperationalMapping.gzipBytes)} gzip.`,
);
if (violations.length) throw new Error(`Bundle budget exceeded:\n- ${violations.join('\n- ')}`);

function format(bytes) {
  return `${(bytes / 1024).toFixed(2)} KiB`;
}
