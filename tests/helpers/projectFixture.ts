import { createLandProject, type LandProject } from '../../src/domain/project';
import { createTerrainDataset, knownMetadata } from '../../src/domain/terrain';

export const FIXED_TIME = '2026-07-27T12:00:00.000Z';

export function createProjectFixture(): LandProject {
  const source = createTerrainDataset({
    id: 'terrain-source',
    name: 'Projected source',
    source: {
      filename: 'projected-real.tif',
      format: 'geotiff',
      importedAt: FIXED_TIME,
      fingerprint: 'fnv1a64:1111111111111111',
      selectedBand: 1,
      sampleType: knownMetadata('Float64'),
    },
    width: 2,
    height: 2,
    elevations: [0, Number.NaN, 2, 3],
    noData: { mask: [false, true, false, false], sourceValue: -9999 },
    bounds: knownMetadata({ west: 500_000, south: 4_099_980, east: 500_020, north: 4_100_000 }),
    georeferencing: {
      transform: knownMetadata({ values: [10, 0, 500_000, 0, -10, 4_100_000] }),
      cellSize: knownMetadata({ x: 10, y: 10 }),
    },
    horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
    crs: knownMetadata({ identifier: 'EPSG:32615', raw: { ProjectedCSTypeGeoKey: 32615 } }),
    warnings: ['Compact test source.'],
    unsupportedMetadata: [],
    provenance: {
      classification: 'Imported',
      warnings: [],
      limitations: ['Test fixture only.'],
    },
  });
  const derived = createTerrainDataset({
    ...source,
    id: 'terrain-derived',
    name: 'Projected source — Filled gaps',
    source: {
      ...source.source,
      format: 'derived',
      filename: 'derived:terrain-source',
      fingerprint: 'fnv1a64:2222222222222222',
    },
    elevations: [0, 1, 2, 3],
    noData: { mask: [false, false, false, false], sourceValue: -9999 },
    provenance: {
      classification: 'Derived',
      sourceLayerIds: ['terrain-source'],
      method: {
        name: 'orthogonal-neighbor-mean',
        version: '1.0.0',
        parameters: { minimumNeighbors: 2, maxIterations: 8 },
      },
      units: 'metres',
      generatedAt: '2026-07-27T12:01:00.000Z',
      warnings: [],
      limitations: ['Interpolated values are not observations.'],
    },
  });

  return createLandProject({
    id: 'project-fixture',
    name: 'North property',
    description: 'Deterministic persistence fixture',
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
    terrainLayers: [source, derived],
    activeTerrainLayerId: derived.id,
    parcels: [
      {
        id: 'parcel-north',
        name: 'North field',
        polygon: [
          [500_000, 4_100_000],
          [500_100, 4_100_000],
          [500_100, 4_100_100],
          [500_000, 4_100_100],
          [500_000, 4_100_000],
        ],
        description: 'Primary work area',
        tags: ['north', 'field'],
        status: 'active',
        soilObservations: ['Dark topsoil was observed near the west edge.'],
        ecosystemObservations: ['Native grasses were observed in the buffer.'],
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      },
    ],
    observations: [
      {
        id: 'observation-soil',
        observationType: 'soil',
        title: 'Topsoil check',
        content: 'User-observed dark topsoil.',
        observedAt: FIXED_TIME,
        coordinates: [500_010, 4_100_010],
        parcelId: 'parcel-north',
        tags: ['soil'],
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      },
    ],
    notes: [
      {
        id: 'note-access',
        title: 'Access note',
        content: 'Use the north gate.',
        occurredAt: FIXED_TIME,
        parcelId: 'parcel-north',
        tags: ['access'],
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      },
    ],
    workItems: [
      {
        id: 'work-fence',
        title: 'Inspect fence',
        description: 'Walk the north boundary.',
        status: 'planned',
        priority: 'high',
        dueAt: '2026-08-01T12:00:00.000Z',
        parcelId: 'parcel-north',
        tags: ['fence'],
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      },
    ],
    attachments: [
      {
        id: 'attachment-photo',
        filename: 'north-gate.jpg',
        mediaType: 'image/jpeg',
        byteSize: 1234,
        description: 'Metadata only; bytes are not persisted.',
        linkedRecord: { type: 'note', id: 'note-access' },
        referenceLocation: 'camera-roll:north-gate.jpg',
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      },
    ],
    settings: {
      verticalExaggeration: 1.5,
      selectedParcelId: 'parcel-north',
      viewMode: 'orthographic-2d',
      gridVisible: false,
      wireframe: true,
      parcelOverlayVisible: true,
      parcelOverlayOpacity: 0.65,
      terrainOpacity: 0.8,
      colorRamp: 'high-contrast',
      inspectorVisible: true,
    },
  });
}
