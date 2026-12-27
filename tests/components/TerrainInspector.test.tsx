import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import TerrainInspector from '../../src/components/TerrainInspector';
import { createProjectFixture } from '../helpers/projectFixture';

describe('accessible terrain inspector', () => {
  it('renders locked source-cell values outside the canvas and clears explicitly', async () => {
    const user = userEvent.setup();
    const dataset = createProjectFixture().terrainLayers[0];
    const onClear = vi.fn();
    render(
      <TerrainInspector
        dataset={dataset}
        locked
        displaySampled
        onClear={onClear}
        probe={{
          cell: { row: 1, column: 0, index: 2 },
          projectCoordinate: { x: 500_000, y: 4_099_990 },
          elevation: 2,
          noData: false,
          slopeDegrees: { status: 'available', value: 5.5 },
          aspectDegrees: { status: 'available', value: 225 },
          warnings: ['Fixture warning'],
        }}
      />,
    );

    expect(
      screen.getByRole('complementary', { name: 'Terrain coordinate inspector' }),
    ).toHaveAttribute('tabindex', '0');
    expect(screen.getByText(/row 1, column 0/)).toBeVisible();
    expect(screen.getByText(/nearest full-resolution source cell/)).toBeVisible();
    expect(screen.getByText(/225.0° clockwise from north/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear locked cell' }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('reports no-data and unavailable calculations without fabricated values', () => {
    const dataset = createProjectFixture().terrainLayers[0];
    render(
      <TerrainInspector
        dataset={dataset}
        locked={false}
        displaySampled={false}
        onClear={vi.fn()}
        probe={{
          cell: { row: 0, column: 1, index: 1 },
          projectCoordinate: { x: 500_010, y: 4_100_000 },
          elevation: null,
          noData: true,
          slopeDegrees: { status: 'unavailable', warning: 'No-data neighbor.' },
          aspectDegrees: { status: 'unavailable', warning: 'No-data neighbor.' },
          warnings: [],
        }}
      />,
    );

    expect(screen.getByText('No-data')).toBeVisible();
    expect(screen.getAllByText(/Unavailable — No-data neighbor/)).toHaveLength(2);
  });
});
