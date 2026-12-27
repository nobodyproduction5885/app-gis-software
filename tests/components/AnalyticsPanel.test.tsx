import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import AnalyticsPanel from '../../src/components/AnalyticsPanel';
import { createTerrainDataset, knownMetadata, unknownMetadata } from '../../src/domain/terrain';

const dataset = createTerrainDataset({
  name: 'Projected fixture',
  source: {
    filename: 'projected.tif',
    format: 'geotiff',
    importedAt: '2026-07-26T00:00:00.000Z',
    fingerprint: 'fnv1a64:ui',
    selectedBand: 1,
    sampleType: knownMetadata('32-bit floating point'),
  },
  width: 3,
  height: 3,
  elevations: [0, 10, 20, 0, 10, 20, 0, 10, 20],
  noData: { mask: Array(9).fill(false), sourceValue: null },
  bounds: unknownMetadata('fixture'),
  georeferencing: {
    transform: knownMetadata({ values: [10, 0, 0, 0, -10, 20] }),
    cellSize: knownMetadata({ x: 10, y: 10 }),
  },
  horizontalUnits: knownMetadata({ code: 'metre', label: 'metres' }),
  elevationUnits: knownMetadata({ code: 'metre', label: 'metres' }),
  crs: knownMetadata({ identifier: 'EPSG:32615' }),
  warnings: ['Synthetic fixture only.'],
  provenance: { classification: 'Imported', warnings: [], limitations: [] },
});

describe('Terrain summary UI', () => {
  it('shows supported terrain facts, units, provenance, and calculable slope', () => {
    render(<AnalyticsPanel terrainData={dataset} />);

    expect(screen.getByRole('heading', { name: 'Terrain summary' })).toBeInTheDocument();
    expect(screen.getByText('Imported')).toBeInTheDocument();
    expect(screen.getByText('EPSG:32615')).toBeInTheDocument();
    expect(screen.getByText('45.00°')).toBeInTheDocument();
    expect(screen.getByText('Synthetic fixture only.')).toBeInTheDocument();
  });

  it('does not present unsupported environmental claims', () => {
    const { container } = render(<AnalyticsPanel terrainData={dataset} />);
    const text = container.textContent ?? '';

    expect(text).not.toMatch(/soil composition/i);
    expect(text).not.toMatch(/ecosystem distribution/i);
    expect(text).not.toMatch(/biodiversity/i);
    expect(text).not.toMatch(/carbon sequestration/i);
    expect(text).not.toMatch(/moisture|suitability/i);
  });
});
