import {
  createTerrainDataset,
  knownMetadata,
  unknownMetadata,
  type TerrainDataset,
} from './terrain';
import { fingerprintText } from './provenance';

const WIDTH = 50;
const HEIGHT = 50;

export function createSampleTerrainDataset(generatedAt = new Date().toISOString()): TerrainDataset {
  const elevations = Array.from({ length: WIDTH * HEIGHT }, (_, index) => {
    const x = index % WIDTH;
    const y = Math.floor(index / WIDTH);
    const distance = Math.hypot(x - WIDTH / 2, y - HEIGHT / 2);
    const ridge = Math.sin(x / 5) * 10 + Math.cos(y / 5) * 10;
    const deterministicTexture = Math.sin((x + 1) * (y + 1)) * 3;
    return Math.max(0, 20 - distance * 0.8) + ridge + deterministicTexture;
  });
  const fingerprint = fingerprintText(JSON.stringify({ version: 1, elevations }));

  return createTerrainDataset({
    name: 'Deterministic sample terrain',
    source: {
      filename: 'built-in-sample-v1',
      format: 'sample',
      importedAt: generatedAt,
      fingerprint,
      selectedBand: null,
      sampleType: knownMetadata('generated JavaScript number'),
    },
    width: WIDTH,
    height: HEIGHT,
    elevations,
    noData: {
      mask: Array<boolean>(WIDTH * HEIGHT).fill(false),
      sourceValue: null,
    },
    bounds: unknownMetadata('sample terrain has no real-world bounds'),
    georeferencing: {
      transform: unknownMetadata('sample terrain has no real-world affine transform'),
      cellSize: knownMetadata({ x: 1, y: 1 }),
    },
    horizontalUnits: unknownMetadata('sample grid uses relative display units'),
    elevationUnits: unknownMetadata('sample elevations use relative display units'),
    crs: unknownMetadata('sample terrain has no CRS'),
    warnings: [
      'Sample terrain is synthetic, uses relative units, and must not be interpreted as a real location.',
    ],
    provenance: {
      classification: 'Estimated',
      warnings: [
        'Sample terrain is synthetic, uses relative units, and must not be interpreted as a real location.',
      ],
      limitations: ['Built-in sample data is provided only to exercise the viewer.'],
    },
  });
}
