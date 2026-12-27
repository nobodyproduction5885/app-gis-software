import styled from 'styled-components';
import type { TerrainDataset } from '../domain/terrain';
import type { TerrainProbeResult } from '../rendering/terrainProbe';

const Panel = styled.aside`
  position: absolute;
  top: 14px;
  right: 14px;
  width: min(340px, calc(100% - 28px));
  max-height: calc(100% - 28px);
  overflow: auto;
  padding: 13px 15px;
  border: 1px solid rgba(190, 220, 235, 0.45);
  border-radius: 8px;
  background: rgba(12, 18, 23, 0.92);
  color: #eef5f8;
  z-index: 6;

  h2 {
    font-size: 16px;
    margin-bottom: 4px;
  }

  p {
    margin: 5px 0;
    font-size: 12px;
    line-height: 1.4;
  }

  ul {
    margin: 8px 0 0 18px;
    color: #ffe0a6;
    font-size: 12px;
  }

  button {
    min-width: 0;
    min-height: 34px;
    margin-top: 8px;
    padding: 4px 9px;
    border: 1px solid #6b7780;
    border-radius: 5px;
    background: #303940;
    color: white;
  }
`;

interface TerrainInspectorProps {
  readonly dataset: TerrainDataset;
  readonly probe: TerrainProbeResult | null;
  readonly locked: boolean;
  readonly displaySampled: boolean;
  readonly onClear: () => void;
}

export default function TerrainInspector({
  dataset,
  probe,
  locked,
  displaySampled,
  onClear,
}: TerrainInspectorProps) {
  const elevationUnits =
    dataset.elevationUnits.status === 'known'
      ? dataset.elevationUnits.value.label
      : 'unknown units';
  const horizontalUnits =
    dataset.horizontalUnits.status === 'known'
      ? dataset.horizontalUnits.value.label
      : 'unknown units';

  return (
    <Panel aria-label="Terrain coordinate inspector" tabIndex={0}>
      <h2>{locked ? 'Locked terrain cell' : 'Terrain inspector'}</h2>
      <p>
        <strong>Layer:</strong> {dataset.name} ({dataset.provenance.classification})
      </p>
      {displaySampled ? (
        <p>
          The mesh is display-sampled. Inspection maps to the nearest full-resolution source cell.
        </p>
      ) : (
        <p>Inspection reports the nearest full-resolution source cell.</p>
      )}

      {probe ? (
        <>
          <p>
            <strong>Source cell:</strong> row {probe.cell.row}, column {probe.cell.column}
          </p>
          <p>
            <strong>Project coordinate:</strong>{' '}
            {probe.projectCoordinate
              ? `${probe.projectCoordinate.x.toFixed(3)}, ${probe.projectCoordinate.y.toFixed(3)} ${horizontalUnits}`
              : 'Unavailable'}
          </p>
          <p>
            <strong>Elevation:</strong>{' '}
            {probe.noData || probe.elevation === null
              ? 'No-data'
              : `${probe.elevation.toFixed(3)} ${elevationUnits}`}
          </p>
          <p>
            <strong>Slope:</strong>{' '}
            {probe.slopeDegrees.status === 'available'
              ? `${probe.slopeDegrees.value.toFixed(2)}°`
              : `Unavailable — ${probe.slopeDegrees.warning}`}
          </p>
          <p>
            <strong>Aspect:</strong>{' '}
            {probe.aspectDegrees.status === 'available'
              ? `${probe.aspectDegrees.value.toFixed(1)}° clockwise from north`
              : `Unavailable — ${probe.aspectDegrees.warning}`}
          </p>
          {probe.warnings.length > 0 ? (
            <ul>
              {probe.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          {locked ? (
            <button type="button" onClick={onClear}>
              Clear locked cell
            </button>
          ) : (
            <p>Hover to inspect. Click the terrain to lock a cell.</p>
          )}
        </>
      ) : (
        <p>Move the pointer over the terrain, or focus the canvas and use a pointer to inspect.</p>
      )}
    </Panel>
  );
}
