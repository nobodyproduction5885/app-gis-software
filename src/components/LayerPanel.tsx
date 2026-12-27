import { useMemo } from 'react';
import styled from 'styled-components';
import type { ProjectSettings } from '../domain/project';
import type { TerrainProcessingState } from '../state/terrainProcessing';
import { metadataLabel, type TerrainDataset, type UnitDefinition } from '../domain/terrain';
import { terrainStatisticsFor } from '../domain/terrainStatisticsCache';
import type { TerrainAcquisitionRecord } from '../domain/usgsAcquisition';

const Panel = styled.aside`
  width: 310px;
  min-width: 260px;
  max-width: 34vw;
  overflow-y: auto;
  border-right: 1px solid #3f4b54;
  background: #171c20;
  color: #eef4f7;
  padding: 14px;

  h2 {
    font-size: 17px;
    margin-bottom: 4px;
  }

  h3 {
    font-size: 14px;
    margin: 18px 0 8px;
    color: #c9e4f2;
  }

  @media (max-width: 1024px) {
    width: 260px;
    max-width: 36vw;
    padding: 10px;
  }
`;

const Help = styled.p`
  color: #aebbc5;
  font-size: 12px;
  line-height: 1.4;
  margin-bottom: 10px;
`;

const LayerCard = styled.article<{ $active: boolean }>`
  border: 1px solid ${({ $active }) => ($active ? '#59b9ef' : '#46525a')};
  border-radius: 7px;
  padding: 10px;
  margin: 8px 0;
  background: ${({ $active }) => ($active ? '#1e3948' : '#22292e')};

  p {
    margin: 4px 0;
    color: #c8d1d7;
    font-size: 12px;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }
`;

const Badge = styled.span<{ $kind: string }>`
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  background: ${({ $kind }) =>
    $kind === 'Derived'
      ? '#674f91'
      : $kind === 'Observed'
        ? '#245e73'
        : $kind === 'Estimated'
          ? '#755823'
          : '#28604c'};
  font-size: 11px;
  font-weight: 700;
`;

const ButtonRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
`;

const Button = styled.button`
  min-width: 0;
  min-height: 36px;
  padding: 5px 9px;
  border: 1px solid #65727b;
  border-radius: 5px;
  background: #323b42;
  color: white;
  font-size: 12px;

  &:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }

  &:disabled {
    color: #8d969d;
    cursor: not-allowed;
  }
`;

const ActiveButton = styled(Button)`
  border-color: #65c8ff;
  background: #27658a;
`;

const Control = styled.label`
  display: grid;
  gap: 5px;
  margin: 10px 0;
  color: #d7e2e7;
  font-size: 12px;

  input,
  select {
    width: 100%;
    min-height: 38px;
    accent-color: #55baf2;
  }

  input[type='checkbox'] {
    width: 20px;
    min-height: 20px;
  }
`;

const InlineControl = styled(Control)`
  grid-template-columns: 1fr auto;
  align-items: center;
`;

interface LayerPanelProps {
  readonly layers: readonly TerrainDataset[];
  readonly activeLayerId: string | null;
  readonly settings: ProjectSettings;
  readonly processingState: TerrainProcessingState;
  readonly acquisitions?: readonly TerrainAcquisitionRecord[];
  readonly onSelectLayer: (id: string) => void;
  readonly onRemoveDerived: (id: string) => void;
  readonly onRecomputeDerived: (id: string) => void;
  readonly onSettingsChange: (changes: Partial<ProjectSettings>) => void;
  readonly onFitTerrain: () => void;
  readonly onResetView: () => void;
  readonly onNorthUp: () => void;
}

export default function LayerPanel({
  layers,
  activeLayerId,
  settings,
  processingState,
  acquisitions = [],
  onSelectLayer,
  onRemoveDerived,
  onRecomputeDerived,
  onSettingsChange,
  onFitTerrain,
  onResetView,
  onNorthUp,
}: LayerPanelProps) {
  const activeLayer = layers.find((layer) => layer.id === activeLayerId) ?? layers[0] ?? null;
  const elevationUnits = activeLayer
    ? metadataLabel(activeLayer.elevationUnits, (unit) => unit.label)
    : 'unknown';
  const layerStatistics = useMemo(
    () => new Map(layers.map((layer) => [layer, terrainStatisticsFor(layer)])),
    [layers],
  );

  return (
    <Panel aria-label="Terrain layers and view controls">
      <h2>Terrain workspace</h2>
      <Help>
        One active base surface is rendered. Presentation controls never alter source values.
      </Help>

      <ButtonRow aria-label="Camera controls">
        <Button type="button" onClick={onResetView} disabled={!activeLayer}>
          Reset View
        </Button>
        <Button type="button" onClick={onFitTerrain} disabled={!activeLayer}>
          Fit Terrain
        </Button>
        <Button type="button" onClick={onNorthUp} disabled={!activeLayer}>
          North Up
        </Button>
      </ButtonRow>

      <ButtonRow aria-label="View mode">
        {settings.viewMode === 'perspective-3d' ? (
          <ActiveButton type="button" aria-pressed="true">
            Perspective 3D
          </ActiveButton>
        ) : (
          <Button
            type="button"
            aria-pressed="false"
            onClick={() => onSettingsChange({ viewMode: 'perspective-3d' })}
          >
            Perspective 3D
          </Button>
        )}
        {settings.viewMode === 'orthographic-2d' ? (
          <ActiveButton type="button" aria-pressed="true">
            Orthographic 2D
          </ActiveButton>
        ) : (
          <Button
            type="button"
            aria-pressed="false"
            onClick={() => onSettingsChange({ viewMode: 'orthographic-2d' })}
          >
            Orthographic 2D
          </Button>
        )}
      </ButtonRow>

      <h3>Presentation</h3>
      <Control>
        <span>Vertical exaggeration: {settings.verticalExaggeration.toFixed(2)}×</span>
        <input
          aria-label="Vertical exaggeration"
          type="range"
          min="0.25"
          max="10"
          step="0.25"
          value={settings.verticalExaggeration}
          onChange={(event) =>
            onSettingsChange({ verticalExaggeration: Number(event.target.value) })
          }
        />
      </Control>
      <Control>
        <span>Color ramp</span>
        <select
          aria-label="Terrain color ramp"
          value={settings.colorRamp}
          onChange={(event) =>
            onSettingsChange({
              colorRamp: event.target.value as ProjectSettings['colorRamp'],
            })
          }
        >
          <option value="elevation">Elevation color</option>
          <option value="grayscale">Grayscale</option>
          <option value="high-contrast">High contrast</option>
          <option value="lit">Lit terrain</option>
        </select>
      </Control>
      <Control>
        <span>Terrain opacity: {Math.round(settings.terrainOpacity * 100)}%</span>
        <input
          aria-label="Terrain opacity"
          type="range"
          min="0.1"
          max="1"
          step="0.05"
          value={settings.terrainOpacity}
          onChange={(event) => onSettingsChange({ terrainOpacity: Number(event.target.value) })}
        />
      </Control>
      <InlineControl>
        <span>Wireframe</span>
        <input
          aria-label="Wireframe"
          type="checkbox"
          checked={settings.wireframe}
          onChange={(event) => onSettingsChange({ wireframe: event.target.checked })}
        />
      </InlineControl>
      <InlineControl>
        <span>Grid</span>
        <input
          aria-label="Grid visibility"
          type="checkbox"
          checked={settings.gridVisible}
          onChange={(event) => onSettingsChange({ gridVisible: event.target.checked })}
        />
      </InlineControl>
      <InlineControl>
        <span>Parcel overlay</span>
        <input
          aria-label="Parcel overlay visibility"
          type="checkbox"
          checked={settings.parcelOverlayVisible}
          onChange={(event) => onSettingsChange({ parcelOverlayVisible: event.target.checked })}
        />
      </InlineControl>
      <Control>
        <span>Parcel opacity: {Math.round(settings.parcelOverlayOpacity * 100)}%</span>
        <input
          aria-label="Parcel overlay opacity"
          type="range"
          min="0.1"
          max="1"
          step="0.05"
          value={settings.parcelOverlayOpacity}
          onChange={(event) =>
            onSettingsChange({ parcelOverlayOpacity: Number(event.target.value) })
          }
        />
      </Control>
      <InlineControl>
        <span>Coordinate inspector</span>
        <input
          aria-label="Inspector visibility"
          type="checkbox"
          checked={settings.inspectorVisible}
          onChange={(event) => onSettingsChange({ inspectorVisible: event.target.checked })}
        />
      </InlineControl>

      <h3>Base terrain layers</h3>
      {layers.length === 0 ? <Help>No terrain layers are loaded.</Help> : null}
      {layers.map((layer) => {
        const statistics = layerStatistics.get(layer);
        const sourceLineage =
          layer.provenance.classification === 'Derived'
            ? layer.provenance.sourceLayerIds
                .map((id) => layers.find((source) => source.id === id)?.name ?? id)
                .join(', ')
            : layer.source.filename;
        const crs = metadataLabel(layer.crs, (value) => value.identifier);
        const units = metadataLabel(layer.horizontalUnits, formatUnit);
        const limitations =
          layer.provenance.classification === 'Derived'
            ? layer.provenance.limitations
            : layer.provenance.limitations;
        const active = (activeLayerId ?? layers[0]?.id) === layer.id;
        const recomputable =
          layer.provenance.classification === 'Derived' &&
          (layer.provenance.method.name === 'iterative-four-neighbor-mean' ||
            layer.provenance.method.name === 'nearest-valid-cell');
        const acquisition = acquisitions.find((record) => record.terrainLayerId === layer.id);
        return (
          <LayerCard key={layer.id} $active={active} aria-label={`${layer.name} terrain layer`}>
            <strong>{layer.name}</strong>{' '}
            <Badge $kind={layer.provenance.classification}>{layer.provenance.classification}</Badge>
            <p>
              {layer.width.toLocaleString()} × {layer.height.toLocaleString()} cells
            </p>
            <p>Lineage: {sourceLineage}</p>
            <p>
              CRS/units: {crs} · {units}
            </p>
            <p>{(statistics?.missingCellCount ?? 0).toLocaleString()} missing cells</p>
            {acquisition ? (
              <>
                <p>
                  <strong>USGS</strong> ·{' '}
                  {acquisition.mode === 'bounded-3dep-extract'
                    ? 'bounded service extract'
                    : 'published product'}
                </p>
                <p>Service/product: {acquisition.productTitle ?? acquisition.serviceIdentity}</p>
                <p>
                  Confirmed dimensions: {acquisition.dimensions[0]} × {acquisition.dimensions[1]}
                </p>
                {acquisition.mode === 'bounded-3dep-extract' ? (
                  <p>
                    Requested output CRS: {acquisition.requestedOutputCrs} · actual terrain CRS:{' '}
                    {acquisition.actualOutputCrs ?? 'unknown'} · provider-reported service CRS:{' '}
                    {acquisition.request.kind === 'bounded-3dep-extract'
                      ? acquisition.request.reportedServiceCrs
                      : 'unavailable'}{' '}
                    · target {acquisition.requestedCellSize} m cells
                  </p>
                ) : (
                  <p>
                    Original published-product CRS: {acquisition.actualOutputCrs ?? 'unknown'}; no
                    output CRS or reprojection was requested.
                  </p>
                )}
                <p>Acquired: {acquisition.acquiredAt}</p>
                <p>Byte fingerprint: {acquisition.sourceFingerprint}</p>
                <p>Attribution: {acquisition.attribution}</p>
                {acquisition.warnings.map((warning) => (
                  <p key={warning}>Acquisition warning: {warning}</p>
                ))}
                {acquisition.limitations.map((limitation) => (
                  <p key={limitation}>Acquisition limitation: {limitation}</p>
                ))}
              </>
            ) : null}
            {layer.warnings.map((warning) => (
              <p key={warning}>Warning: {warning}</p>
            ))}
            {limitations.map((limitation) => (
              <p key={limitation}>Limitation: {limitation}</p>
            ))}
            <ButtonRow>
              <Button
                type="button"
                aria-pressed={active}
                disabled={active || processingState !== null}
                title={
                  processingState
                    ? 'Layer switching is unavailable while terrain processing is active.'
                    : undefined
                }
                onClick={() => onSelectLayer(layer.id)}
              >
                {active ? 'Active base surface' : 'Use as base surface'}
              </Button>
              {layer.provenance.classification === 'Derived' ? (
                <>
                  <Button
                    type="button"
                    disabled={!recomputable || processingState !== null}
                    title={
                      recomputable
                        ? 'Recompute from the immutable source using the recorded method.'
                        : 'This derived method is not supported for recomputation.'
                    }
                    onClick={() => onRecomputeDerived(layer.id)}
                  >
                    {processingState?.targetDerivedLayerId === layer.id
                      ? processingState.kind === 'recompute'
                        ? 'Recomputing…'
                        : 'Filling…'
                      : 'Recompute'}
                  </Button>
                  <Button
                    type="button"
                    disabled={
                      processingState !== null && processingState.targetDerivedLayerId !== layer.id
                    }
                    title={
                      processingState?.targetDerivedLayerId === layer.id
                        ? 'Removing this layer cancels the in-flight result so it cannot reappear.'
                        : processingState
                          ? 'Another terrain operation is active.'
                          : undefined
                    }
                    onClick={() => onRemoveDerived(layer.id)}
                  >
                    Remove Derived
                  </Button>
                </>
              ) : null}
            </ButtonRow>
          </LayerCard>
        );
      })}

      {activeLayer ? (
        <>
          <h3>Legend</h3>
          <Help>
            Represents elevation in {elevationUnits}. “{settings.colorRamp}” is display-only for{' '}
            {activeLayer.name}; no-data cells appear as dark holes.
          </Help>
        </>
      ) : null}
    </Panel>
  );
}

function formatUnit(unit: UnitDefinition): string {
  return unit.label;
}
