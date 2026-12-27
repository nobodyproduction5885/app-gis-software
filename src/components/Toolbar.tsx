import { useRef, useState, type ChangeEvent } from 'react';
import styled from 'styled-components';
import { parseTerrainFile, type TerrainImportResult } from '../domain/import';
import type { TerrainDataset } from '../domain/terrain';

const ToolbarContainer = styled.header`
  min-height: 76px;
  background: #24282c;
  display: flex;
  align-items: center;
  align-content: center;
  flex-wrap: wrap;
  padding: 10px 18px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
  z-index: 90;
  gap: 10px;
`;

const ToolbarButton = styled.button`
  min-height: 44px;
  padding: 0 16px;
  background: #2779bd;
  border: 1px solid #4a9eff;
  border-radius: 7px;
  color: white;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;

  &:hover:not(:disabled) {
    background: #348bd2;
  }

  &:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }

  &:disabled {
    background: #343a40;
    border-color: #4c535a;
    color: #929aa1;
    cursor: not-allowed;
  }
`;

const SecondaryButton = styled(ToolbarButton)`
  background: #343a40;
  border-color: #626d76;
`;

const FileInput = styled.input`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
`;

const TitleGroup = styled.div`
  margin-right: auto;
  min-width: 205px;
  flex: 1 1 205px;
`;

const Title = styled.h1`
  font-size: 18px;
  line-height: 1.2;
  color: white;
`;

const Subtitle = styled.p`
  color: #aebbc5;
  font-size: 12px;
  margin-top: 3px;
`;

const LayerSelect = styled.select`
  min-height: 44px;
  min-width: 190px;
  max-width: 280px;
  border: 1px solid #626d76;
  border-radius: 7px;
  background: #171a1d;
  color: #fff;
  padding: 0 10px;
`;

const Status = styled.div<{ $tone: 'success' | 'error' | 'working' }>`
  color: ${({ $tone }) =>
    $tone === 'error' ? '#ffb3a7' : $tone === 'working' ? '#ffe49a' : '#9be38f'};
  font-size: 12px;
  line-height: 1.25;
  max-width: 280px;
  min-width: 160px;
`;

interface ToolbarProps {
  readonly workspaceEnabled: boolean;
  readonly activeDataset: TerrainDataset | null;
  readonly layers: readonly TerrainDataset[];
  readonly canFillGaps: boolean;
  readonly fillGapsUnavailableReason: string | null;
  readonly isFillingGaps: boolean;
  readonly operationStatus: {
    readonly tone: 'success' | 'error' | 'working';
    readonly message: string;
  } | null;
  readonly onImportResult: (result: TerrainImportResult) => void;
  readonly onGenerateSample: () => void;
  readonly onOpenUsgs: () => void;
  readonly onOpenReports: () => void;
  readonly onFillGaps: () => void;
  readonly onCancelGapFilling: () => void;
  readonly onLayerChange: (layerId: string) => void;
}

const Toolbar = ({
  workspaceEnabled,
  activeDataset,
  layers,
  canFillGaps,
  fillGapsUnavailableReason,
  isFillingGaps,
  operationStatus,
  onImportResult,
  onGenerateSample,
  onOpenUsgs,
  onOpenReports,
  onFillGaps,
  onCancelGapFilling,
  onLayerChange,
}: ToolbarProps) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importState, setImportState] = useState<{
    tone: 'success' | 'error' | 'working';
    message: string;
  } | null>(null);

  const handleFileImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setImportState({ tone: 'working', message: `Validating ${file.name}…` });
    try {
      const result = await parseTerrainFile(file);
      onImportResult(result);
      setImportState({
        tone: 'success',
        message: `Loaded ${file.name}: ${result.summary.dimensions}, ${result.summary.missingCellCount.toLocaleString()} gaps.`,
      });
    } catch (error) {
      setImportState({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Could not import terrain data.',
      });
    } finally {
      event.target.value = '';
    }
  };

  const visibleStatus =
    importState?.tone === 'error' || !operationStatus ? importState : operationStatus;

  return (
    <ToolbarContainer>
      <TitleGroup>
        <Title>Land Terrain Workspace</Title>
        <Subtitle>Project-owned, source-preserving terrain</Subtitle>
      </TitleGroup>

      <ToolbarButton
        type="button"
        disabled={!workspaceEnabled}
        title={workspaceEnabled ? undefined : 'Create or open a project first.'}
        onClick={() => fileInputRef.current?.click()}
      >
        Import terrain
      </ToolbarButton>
      <FileInput
        ref={fileInputRef}
        aria-label="Choose terrain file"
        type="file"
        disabled={!workspaceEnabled}
        accept=".tif,.tiff,.geojson,.json"
        onChange={handleFileImport}
      />

      <SecondaryButton
        type="button"
        disabled={!workspaceEnabled}
        title={workspaceEnabled ? undefined : 'Create or open a project first.'}
        onClick={() => {
          setImportState(null);
          onGenerateSample();
        }}
      >
        Load sample
      </SecondaryButton>

      <ToolbarButton
        type="button"
        disabled={!workspaceEnabled}
        title={
          workspaceEnabled
            ? 'Explicitly search official USGS 3DEP services.'
            : 'Create or open a project first.'
        }
        onClick={onOpenUsgs}
      >
        Add USGS Terrain
      </ToolbarButton>

      <SecondaryButton
        type="button"
        disabled={!workspaceEnabled || !activeDataset}
        title={
          activeDataset
            ? 'Capture the visible terrain and generate a provenance-bearing report.'
            : 'Load terrain before generating a report.'
        }
        onClick={onOpenReports}
      >
        Reports
      </SecondaryButton>

      <ToolbarButton
        type="button"
        disabled={!canFillGaps}
        title={
          fillGapsUnavailableReason ??
          'Create a deterministic derived layer without changing the source.'
        }
        onClick={onFillGaps}
      >
        Fill Elevation Gaps
      </ToolbarButton>
      {isFillingGaps ? (
        <SecondaryButton type="button" onClick={onCancelGapFilling}>
          Cancel gap filling
        </SecondaryButton>
      ) : null}

      <LayerSelect
        aria-label="Active terrain layer"
        disabled={layers.length === 0}
        value={activeDataset?.id ?? ''}
        onChange={(event) => onLayerChange(event.target.value)}
      >
        {layers.length === 0 ? <option value="">No terrain loaded</option> : null}
        {layers.map((layer) => (
          <option key={layer.id} value={layer.id}>
            {layer.provenance.classification}: {layer.name}
          </option>
        ))}
      </LayerSelect>

      {visibleStatus ? (
        <Status
          $tone={visibleStatus.tone}
          role={visibleStatus.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {visibleStatus.message}
        </Status>
      ) : null}
    </ToolbarContainer>
  );
};

export default Toolbar;
