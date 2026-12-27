import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ReportWorkspace from '../../src/components/ReportWorkspace';
import { projectWithChanges, type LandProject } from '../../src/domain/project';
import type { TerrainReportCaptureInput } from '../../src/reporting';
import { createProjectFixture } from '../helpers/projectFixture';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=';

afterEach(() => {
  delete window.landTerrain;
});

describe('ReportWorkspace', () => {
  it('captures and generates a parcel report without mutating project or terrain state', async () => {
    const user = userEvent.setup();
    const project = createProjectFixture();
    const sourceTerrain = project.terrainLayers[0];
    const projectSnapshot = structuredClone(project);
    const capture = vi.fn((selectedParcelId: string | null) =>
      captureInput(project, selectedParcelId),
    );
    render(
      <ReportWorkspace
        project={project}
        projectContentRevision={7}
        projectSessionGeneration={3}
        applicationVersion="0.5.0-rc.1"
        onCapture={capture}
        onClose={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByLabelText('Report scope'), 'parcel');
    await user.click(screen.getByRole('button', { name: 'Capture and generate' }));

    expect(capture).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledWith(project.settings.selectedParcelId);
    expect(screen.getByText(/Report contents/)).toBeVisible();
    expect(screen.getByText(/Derived terrain · 1 observations/)).toBeVisible();
    expect(project).toEqual(projectSnapshot);
    expect(project.terrainLayers[0]).toBe(sourceTerrain);
  });

  it('captures the parcel chosen for the report even when the viewer has no selected parcel', async () => {
    const user = userEvent.setup();
    const fixture = createProjectFixture();
    const project = projectWithChanges(
      fixture,
      { settings: { ...fixture.settings, selectedParcelId: null } },
      () => '2026-08-12T00:00:00.000Z',
    );
    const requestedParcel = project.parcels[0];
    const capture = vi.fn((selectedParcelId: string | null) =>
      captureInput(project, selectedParcelId),
    );
    render(
      <ReportWorkspace
        project={project}
        projectContentRevision={7}
        projectSessionGeneration={3}
        applicationVersion="0.5.0-rc.1"
        onCapture={capture}
        onClose={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByLabelText('Report scope'), 'parcel');
    await user.selectOptions(screen.getByLabelText('Report parcel'), requestedParcel.id);
    await user.click(screen.getByRole('button', { name: 'Capture and generate' }));

    expect(capture).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledWith(requestedParcel.id);
    expect(screen.getByText(/Report contents/)).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(project.settings.selectedParcelId).toBeNull();
  });

  it('uses only the narrow packaged PDF bridge with bounded generated HTML', async () => {
    const user = userEvent.setup();
    const project = createProjectFixture();
    const savePdf = vi.fn().mockResolvedValue({
      status: 'saved',
      bytes: 1_024,
    });
    Object.defineProperty(window, 'landTerrain', {
      configurable: true,
      value: Object.freeze({ reports: Object.freeze({ savePdf }) }),
    });
    render(
      <ReportWorkspace
        project={project}
        projectContentRevision={7}
        projectSessionGeneration={3}
        applicationVersion="0.5.0-rc.1"
        onCapture={() => captureInput(project)}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Capture and generate' }));
    await user.click(screen.getByRole('button', { name: 'Export PDF' }));

    expect(savePdf).toHaveBeenCalledOnce();
    const request = savePdf.mock.calls[0][0] as { html: string; suggestedFilename: string };
    expect(request.suggestedFilename).toMatch(/\.pdf$/);
    expect(request.html).toContain('data-land-terrain-report-schema="1"');
    expect(request.html).not.toContain('<script');
    expect(request.html).not.toMatch(/https?:\/\//);
    expect(await screen.findByText(/Saved .+-report\.pdf/i)).toBeVisible();
  });

  it('retains report ownership until an active PDF export settles', async () => {
    const user = userEvent.setup();
    const project = createProjectFixture();
    const onClose = vi.fn();
    let resolvePdf!: (result: { readonly status: 'saved'; readonly bytes: number }) => void;
    const pdfResult = new Promise<{ readonly status: 'saved'; readonly bytes: number }>(
      (resolve) => {
        resolvePdf = resolve;
      },
    );
    Object.defineProperty(window, 'landTerrain', {
      configurable: true,
      value: Object.freeze({
        reports: Object.freeze({ savePdf: vi.fn(() => pdfResult) }),
      }),
    });
    render(
      <ReportWorkspace
        project={project}
        projectContentRevision={7}
        projectSessionGeneration={3}
        applicationVersion="0.5.0-rc.1"
        onCapture={() => captureInput(project)}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Capture and generate' }));
    await user.click(screen.getByRole('button', { name: 'Export PDF' }));

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => resolvePdf({ status: 'saved', bytes: 1_024 }));

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('invalidates a generated artifact after its bound project revision changes', async () => {
    const user = userEvent.setup();
    const project = createProjectFixture();
    const view = render(
      <ReportWorkspace
        project={project}
        projectContentRevision={7}
        projectSessionGeneration={3}
        applicationVersion="0.5.0-rc.1"
        onCapture={() => captureInput(project)}
        onClose={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Capture and generate' }));
    expect(screen.getByRole('button', { name: 'Export HTML' })).toBeEnabled();

    view.rerender(
      <ReportWorkspace
        project={project}
        projectContentRevision={8}
        projectSessionGeneration={3}
        applicationVersion="0.5.0-rc.1"
        onCapture={() => ({ ...captureInput(project), projectContentRevision: 8 })}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Export HTML' })).toBeDisabled();
    expect(screen.queryByText(/Report contents/)).not.toBeInTheDocument();
  });

  it('supports Escape and truthfully withholds PDF when the packaged bridge is absent', async () => {
    const user = userEvent.setup();
    const project = createProjectFixture();
    const onClose = vi.fn();
    render(
      <ReportWorkspace
        project={project}
        projectContentRevision={7}
        projectSessionGeneration={3}
        applicationVersion="0.5.0-rc.1"
        onCapture={() => captureInput(project)}
        onClose={onClose}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Capture and generate' }));
    await user.click(screen.getByRole('button', { name: 'Export PDF' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/packaged Windows application/);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });
});

function captureInput(
  project: LandProject,
  selectedParcelId = project.settings.selectedParcelId,
): TerrainReportCaptureInput {
  const terrain = project.terrainLayers.find((layer) => layer.id === project.activeTerrainLayerId)!;
  return {
    projectId: project.id,
    projectContentRevision: 7,
    projectSessionGeneration: 3,
    activeTerrainLayerId: terrain.id,
    terrainFingerprint: terrain.source.fingerprint,
    viewMode: project.settings.viewMode,
    cameraFraming: {
      viewMode: project.settings.viewMode,
      orientation:
        project.settings.viewMode === 'orthographic-2d' ? 'orthographic-north-up' : 'perspective',
      position: [10, 20, 30],
      target: [0, 0, 0],
      zoom: 1,
      northUp: project.settings.viewMode === 'orthographic-2d',
    },
    colorRamp: project.settings.colorRamp,
    wireframe: project.settings.wireframe,
    gridVisible: project.settings.gridVisible,
    terrainOpacity: project.settings.terrainOpacity,
    verticalExaggeration: project.settings.verticalExaggeration,
    selectedParcelId,
    parcelOverlayVisible: project.settings.parcelOverlayVisible,
    parcelOverlayOpacity: project.settings.parcelOverlayOpacity,
    legend: {
      representedValue: `Elevation presentation for ${terrain.name}`,
      units:
        terrain.elevationUnits.status === 'known'
          ? { status: 'available', value: terrain.elevationUnits.value.label }
          : {
              status: 'unavailable',
              state: terrain.elevationUnits.status,
              reason: 'Elevation units are unavailable.',
            },
      displayOnly: true,
      noDataAppearance: 'Dark holes without fabricated elevation values',
    },
    capturedAt: '2026-08-12T00:00:00.000Z',
    width: 1,
    height: 1,
    pngDataUrl: PNG_DATA_URL,
    alternativeText: 'Terrain report fixture.',
  };
}
