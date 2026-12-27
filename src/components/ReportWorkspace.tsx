import { useEffect, useMemo, useState } from 'react';
import styled from 'styled-components';
import type { LandProject } from '../domain/project';
import {
  buildTerrainReport,
  renderTerrainReportHtml,
  type TerrainReport,
  type TerrainReportCaptureInput,
  type TerrainReportType,
} from '../reporting';
import '../reporting/reportBridge';

const Backdrop = styled.div`
  position: absolute;
  inset: 0;
  z-index: 180;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(6, 11, 15, 0.76);
`;

const Dialog = styled.section`
  width: min(780px, calc(100vw - 48px));
  max-height: calc(100vh - 48px);
  overflow: auto;
  border: 1px solid #6b7d88;
  border-radius: 10px;
  background: #1b2227;
  color: #edf4f7;
  padding: 22px;
  box-shadow: 0 20px 70px rgba(0, 0, 0, 0.55);

  h2,
  h3 {
    margin: 0 0 8px;
  }

  p {
    color: #c6d1d7;
    line-height: 1.45;
    margin: 7px 0;
  }
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin: 18px 0;

  @media (max-width: 700px) {
    grid-template-columns: 1fr;
  }
`;

const Control = styled.label`
  display: grid;
  gap: 6px;
  color: #dce6eb;

  select {
    min-height: 42px;
    border: 1px solid #687680;
    border-radius: 6px;
    background: #10171b;
    color: white;
    padding: 6px 9px;
  }
`;

const Check = styled.label`
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0;

  input {
    width: 20px;
    height: 20px;
  }
`;

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
`;

const Button = styled.button`
  min-height: 42px;
  padding: 7px 13px;
  border: 1px solid #6a7b85;
  border-radius: 6px;
  background: #343f46;
  color: white;

  &:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }

  &:disabled {
    color: #929da4;
    cursor: not-allowed;
  }
`;

const PrimaryButton = styled(Button)`
  background: #2779bd;
  border-color: #5bb4f5;
`;

const Result = styled.div`
  margin-top: 16px;
  padding: 13px;
  border: 1px solid #54636c;
  border-radius: 7px;
  background: #11191d;
`;

export interface ReportWorkspaceProps {
  readonly project: LandProject;
  readonly projectContentRevision: number;
  readonly projectSessionGeneration: number;
  readonly applicationVersion: string;
  readonly onCapture: (selectedParcelId: string | null) => TerrainReportCaptureInput;
  readonly onClose: () => void;
}

type Status = { readonly tone: 'success' | 'error' | 'working'; readonly message: string } | null;

export default function ReportWorkspace({
  project,
  projectContentRevision,
  projectSessionGeneration,
  applicationVersion,
  onCapture,
  onClose,
}: ReportWorkspaceProps) {
  const [reportType, setReportType] = useState<TerrainReportType>(
    project.settings.selectedParcelId ? 'parcel' : 'project',
  );
  const [parcelId, setParcelId] = useState(project.settings.selectedParcelId ?? '');
  const [includeNotes, setIncludeNotes] = useState(false);
  const [includeOperationalContext, setIncludeOperationalContext] = useState(
    project.operationalFeatureLayers.length > 0,
  );
  const [report, setReport] = useState<TerrainReport | null>(null);
  const [renderedHtml, setRenderedHtml] = useState<string | null>(null);
  const [generatedInputKey, setGeneratedInputKey] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [pdfExporting, setPdfExporting] = useState(false);
  const selectedParcel = useMemo(
    () => project.parcels.find((parcel) => parcel.id === parcelId) ?? null,
    [parcelId, project.parcels],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !pdfExporting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, pdfExporting]);

  const inputKey = [
    project.id,
    projectContentRevision,
    projectSessionGeneration,
    reportType,
    parcelId,
    includeNotes ? 'notes' : 'no-notes',
    includeOperationalContext ? 'operational' : 'no-operational',
  ].join('|');
  const currentReport = generatedInputKey === inputKey ? report : null;
  const currentRenderedHtml = generatedInputKey === inputKey ? renderedHtml : null;

  const generate = () => {
    setStatus({
      tone: 'working',
      message: 'Capturing the visible terrain and validating report provenance…',
    });
    try {
      const capture = onCapture(
        reportType === 'parcel' ? parcelId : project.settings.selectedParcelId,
      );
      const generated = buildTerrainReport({
        project,
        reportType,
        ...(reportType === 'parcel' ? { parcelId } : {}),
        includeNotes,
        includeOperationalContext,
        projectContentRevision,
        projectSessionGeneration,
        capture,
        applicationVersion,
        clock: () => new Date().toISOString(),
      });
      const rendered = renderTerrainReportHtml(generated);
      setReport(generated);
      setRenderedHtml(rendered.html);
      setGeneratedInputKey(inputKey);
      setStatus({
        tone: 'success',
        message: `Report ${generated.reportId} is ready (${rendered.utf8Bytes.toLocaleString()} HTML bytes). Generating it did not change the project.`,
      });
    } catch (error) {
      setReport(null);
      setRenderedHtml(null);
      setGeneratedInputKey(null);
      setStatus({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Report generation failed.',
      });
    }
  };

  const saveHtml = () => {
    if (!currentReport || !currentRenderedHtml) return;
    const blob = new Blob([currentRenderedHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    try {
      anchor.href = url;
      anchor.download = reportFilename(currentReport, 'html');
      anchor.rel = 'noopener';
      anchor.click();
      setStatus({ tone: 'success', message: 'Self-contained HTML report export started.' });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const savePdf = async () => {
    if (!currentReport || !currentRenderedHtml || pdfExporting) return;
    const bridge = window.landTerrain?.reports;
    if (!bridge) {
      setStatus({
        tone: 'error',
        message:
          'PDF export is available in the packaged Windows application. Export HTML here for browser printing.',
      });
      return;
    }
    setStatus({ tone: 'working', message: 'Preparing a sandboxed printable PDF…' });
    setPdfExporting(true);
    const suggestedFilename = reportFilename(currentReport, 'pdf');
    try {
      const result = await bridge.savePdf({
        html: currentRenderedHtml,
        suggestedFilename,
      });
      setStatus(
        result.status === 'saved'
          ? {
              tone: 'success',
              message: `Saved ${suggestedFilename} (${result.bytes.toLocaleString()} bytes).`,
            }
          : result.status === 'cancelled'
            ? { tone: 'success', message: 'PDF export cancelled; no report file was written.' }
            : { tone: 'error', message: result.message },
      );
    } catch (error) {
      setStatus({
        tone: 'error',
        message: `PDF export failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setPdfExporting(false);
    }
  };

  return (
    <Backdrop role="presentation">
      <Dialog
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-heading"
        aria-busy={pdfExporting}
      >
        <h2 id="report-heading">Provenance-bearing report</h2>
        <p>
          Capture the terrain exactly as currently presented, then export a self-contained report.
          Reports are not project backups and generating one never marks the project dirty.
        </p>
        <Grid>
          <Control>
            <span>Report scope</span>
            <select
              aria-label="Report scope"
              value={reportType}
              onChange={(event) => setReportType(event.target.value as TerrainReportType)}
            >
              <option value="project">Whole project</option>
              <option value="parcel" disabled={project.parcels.length === 0}>
                Selected parcel
              </option>
            </select>
          </Control>
          <Control>
            <span>Parcel</span>
            <select
              aria-label="Report parcel"
              disabled={reportType !== 'parcel'}
              value={parcelId}
              onChange={(event) => setParcelId(event.target.value)}
            >
              <option value="">Choose a parcel</option>
              {project.parcels.map((parcel) => (
                <option key={parcel.id} value={parcel.id}>
                  {parcel.name}
                </option>
              ))}
            </select>
          </Control>
        </Grid>
        <Check>
          <input
            aria-label="Include project notes"
            type="checkbox"
            checked={includeNotes}
            onChange={(event) => setIncludeNotes(event.target.checked)}
          />
          Include notes explicitly (observations and open work items are included automatically)
        </Check>
        <Check>
          <input
            aria-label="Include operational map context"
            type="checkbox"
            checked={includeOperationalContext}
            onChange={(event) => setIncludeOperationalContext(event.target.checked)}
          />
          Include visible operational layers, bounded feature summaries, linked records, and
          defensible measurements
        </Check>
        <p>
          Terrain: {project.activeTerrainLayerId ?? 'none'} · Parcel:{' '}
          {reportType === 'parcel' ? (selectedParcel?.name ?? 'not selected') : 'whole project'}
        </p>
        <Actions>
          <PrimaryButton
            type="button"
            onClick={generate}
            disabled={
              project.activeTerrainLayerId === null ||
              (reportType === 'parcel' && selectedParcel === null)
            }
            title={
              project.activeTerrainLayerId === null
                ? 'Load terrain before generating a report.'
                : reportType === 'parcel' && selectedParcel === null
                  ? 'Choose a parcel for the parcel report.'
                  : 'Capture and generate the report.'
            }
          >
            Capture and generate
          </PrimaryButton>
          <Button type="button" disabled={!currentRenderedHtml} onClick={saveHtml}>
            Export HTML
          </Button>
          <Button
            type="button"
            disabled={!currentRenderedHtml || pdfExporting}
            onClick={() => void savePdf()}
          >
            Export PDF
          </Button>
          <Button
            type="button"
            disabled={pdfExporting}
            title={pdfExporting ? 'Wait for the active PDF export to finish.' : 'Close Reports.'}
            onClick={onClose}
          >
            Close
          </Button>
        </Actions>
        {status ? (
          <Result role={status.tone === 'error' ? 'alert' : 'status'} aria-live="polite">
            {status.message}
          </Result>
        ) : null}
        {currentReport ? (
          <Result>
            <h3>Report contents</h3>
            <p>
              {currentReport.terrain.classification} terrain · {currentReport.observations.length}{' '}
              observations · {currentReport.openWorkItems.length} open work items ·{' '}
              {currentReport.operational?.includedFeatureCount ?? 0} operational features ·{' '}
              {currentReport.warnings.length} warnings · {currentReport.disclaimers.length} required
              limitations.
            </p>
          </Result>
        ) : null}
      </Dialog>
    </Backdrop>
  );
}

function reportFilename(report: TerrainReport, extension: 'html' | 'pdf'): string {
  const projectName = report.project.name
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${projectName || 'land-project'}-${report.reportType}-report.${extension}`;
}
