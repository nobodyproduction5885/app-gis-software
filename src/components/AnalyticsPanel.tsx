import styled from 'styled-components';
import { calculateSlopeSummary } from '../domain/analysis';
import { metadataLabel, type TerrainDataset, type UnitDefinition } from '../domain/terrain';
import { terrainStatisticsFor } from '../domain/terrainStatisticsCache';

const PanelContainer = styled.section`
  width: 100%;
  height: 100%;
  background: #171a1d;
  padding: 30px;
  overflow-y: auto;
`;

const Header = styled.h2`
  font-size: 24px;
  margin-bottom: 8px;
`;

const Introduction = styled.p`
  max-width: 850px;
  color: #b8c3cb;
  line-height: 1.55;
  margin-bottom: 24px;
`;

const EmptyState = styled.div`
  background: #24282c;
  border: 1px solid #3f474e;
  border-radius: 8px;
  color: #d4dde3;
  padding: 18px 20px;
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 16px;
`;

const Card = styled.article`
  background: #24282c;
  border: 1px solid #3f474e;
  border-top: 4px solid #4a9eff;
  border-radius: 10px;
  padding: 20px;
`;

const CardLabel = styled.h3`
  color: #aebbc5;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin-bottom: 10px;
`;

const CardValue = styled.p`
  color: #fff;
  font-size: 24px;
  font-weight: 700;
  overflow-wrap: anywhere;
`;

const CardNote = styled.p`
  color: #aebbc5;
  font-size: 12px;
  line-height: 1.45;
  margin-top: 7px;
`;

const WarningSection = styled.section`
  margin-top: 22px;
  background: #332d20;
  border: 1px solid #7b6638;
  border-radius: 8px;
  padding: 18px 20px;

  h3 {
    color: #ffe49a;
    margin-bottom: 8px;
  }

  li {
    color: #e6d8af;
    margin: 6px 0 0 18px;
  }
`;

interface AnalyticsPanelProps {
  readonly terrainData: TerrainDataset | null;
}

function formatNumber(value: number | null, unit = ''): string {
  return value === null ? 'Unavailable' : `${value.toFixed(2)}${unit}`;
}

function formatUnit(unit: UnitDefinition): string {
  return unit.label;
}

const AnalyticsPanel = ({ terrainData }: AnalyticsPanelProps) => {
  if (!terrainData) {
    return (
      <PanelContainer aria-labelledby="terrain-summary-heading">
        <Header id="terrain-summary-heading">Terrain summary</Header>
        <Introduction>
          This view reports only values supported by the active terrain layer and its spatial
          metadata.
        </Introduction>
        <EmptyState>
          No terrain is loaded. Import a dataset or load the labeled sample to see a summary.
        </EmptyState>
      </PanelContainer>
    );
  }

  const statistics = terrainStatisticsFor(terrainData);
  const slope = calculateSlopeSummary(terrainData);
  const elevationUnit = metadataLabel(terrainData.elevationUnits, formatUnit);
  const horizontalUnit = metadataLabel(terrainData.horizontalUnits, formatUnit);
  const crs = metadataLabel(terrainData.crs, (value) => value.identifier);
  const warnings = [
    ...terrainData.warnings,
    ...terrainData.unsupportedMetadata,
    ...(slope.status === 'unavailable' ? [slope.warning] : []),
  ];

  return (
    <PanelContainer aria-labelledby="terrain-summary-heading">
      <Header id="terrain-summary-heading">Terrain summary</Header>
      <Introduction>
        Active values are labeled by provenance. Calculations remain unavailable when spacing or
        compatible units cannot be established.
      </Introduction>

      <Grid>
        <Card>
          <CardLabel>Source and provenance</CardLabel>
          <CardValue>{terrainData.provenance.classification}</CardValue>
          <CardNote>
            {terrainData.source.filename} · {terrainData.source.format}
          </CardNote>
        </Card>
        <Card>
          <CardLabel>Dimensions</CardLabel>
          <CardValue>
            {terrainData.width} × {terrainData.height}
          </CardValue>
          <CardNote>{statistics.totalCellCount.toLocaleString()} total cells</CardNote>
        </Card>
        <Card>
          <CardLabel>Valid / missing cells</CardLabel>
          <CardValue>
            {statistics.validCellCount.toLocaleString()} /{' '}
            {statistics.missingCellCount.toLocaleString()}
          </CardValue>
          <CardNote>Missing cells follow the explicit no-data mask.</CardNote>
        </Card>
        <Card>
          <CardLabel>Elevation min / max</CardLabel>
          <CardValue>
            {formatNumber(statistics.minimum)} / {formatNumber(statistics.maximum)}
          </CardValue>
          <CardNote>{elevationUnit}</CardNote>
        </Card>
        <Card>
          <CardLabel>Mean elevation</CardLabel>
          <CardValue>{formatNumber(statistics.mean)}</CardValue>
          <CardNote>{elevationUnit}</CardNote>
        </Card>
        <Card>
          <CardLabel>Relief</CardLabel>
          <CardValue>{formatNumber(statistics.relief)}</CardValue>
          <CardNote>{elevationUnit}</CardNote>
        </Card>
        <Card>
          <CardLabel>CRS</CardLabel>
          <CardValue>{crs}</CardValue>
          <CardNote>Horizontal units: {horizontalUnit}</CardNote>
        </Card>
        <Card>
          <CardLabel>Mean slope</CardLabel>
          <CardValue>
            {slope.status === 'available'
              ? `${slope.value.meanDegrees.toFixed(2)}°`
              : 'Unavailable'}
          </CardValue>
          <CardNote>
            {slope.status === 'available'
              ? `${slope.value.sampleCount.toLocaleString()} interior physical-spacing samples`
              : slope.warning}
          </CardNote>
        </Card>
      </Grid>

      {warnings.length > 0 ? (
        <WarningSection>
          <h3>Warnings and limitations</h3>
          <ul>
            {[...new Set(warnings)].map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </WarningSection>
      ) : null}
    </PanelContainer>
  );
};

export default AnalyticsPanel;
