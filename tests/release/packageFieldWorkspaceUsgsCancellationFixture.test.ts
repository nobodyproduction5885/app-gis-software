import { describe, expect, it } from 'vitest';
import { parseGeoTiffTerrain } from '../../src/domain/import';
import { buildUsgsCancellationFixture } from '../../scripts/usgs-cancellation-fixture.mjs';

describe('packaged USGS cancellation fixture', () => {
  it('builds a bounded official-route Float32 terrain with a deterministic interior gap', async () => {
    const fixture = buildUsgsCancellationFixture({
      width: 401,
      height: 279,
      cellSizeMetres: 0.2,
    });
    const imported = await parseGeoTiffTerrain(Uint8Array.from(fixture.tiff).buffer, {
      filename: 'official-cancellation-fixture.tif',
      importedAt: '2026-08-12T00:00:00.000Z',
    });

    expect(imported.dataset).toMatchObject({ width: 401, height: 279 });
    expect(imported.dataset.source.sampleType).toEqual({
      status: 'known',
      value: '32-bit floating point',
    });
    expect(imported.dataset.noData.sourceValue).toBe(-9_999);
    expect(imported.dataset.elevations[402]).toBe(Number.NaN);
    expect(imported.dataset.noData.mask.filter((missing) => missing)).toHaveLength(
      fixture.missingCellCount,
    );
    expect(imported.dataset.elevations[0]).toBe(100);
    expect(imported.dataset.noData.mask[402]).toBe(true);
    expect(fixture.exportResponse.extent).toEqual({
      xmin: 500_000,
      ymin: 4_499_944.2,
      xmax: 500_080.2,
      ymax: 4_500_000,
      spatialReference: { wkid: 32615 },
    });
  });

  it('rejects unsafe dimensions and spacing', () => {
    expect(() =>
      buildUsgsCancellationFixture({ width: 2, height: 279, cellSizeMetres: 0.2 }),
    ).toThrow(/safe bound/);
    expect(() =>
      buildUsgsCancellationFixture({ width: 2_000, height: 2_000, cellSizeMetres: 0.2 }),
    ).toThrow(/safe bound/);
  });
});
