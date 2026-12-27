import type { CalculationResult, SlopeSummary } from '../domain/analysis';
import type { ParcelStatus } from '../domain/parcel';
import type { ProjectViewMode, TerrainColorRamp } from '../domain/project';
import type { ProvenanceClassification, TerrainProvenance } from '../domain/provenance';
import type { ObservationType, WorkItemPriority, WorkItemStatus } from '../domain/records';
import type {
  OperationalFeatureStatus,
  OperationalGeometryKind,
} from '../domain/operationalFeature';
import type {
  OperationalFeatureMeasurements,
  OperationalTerrainProfile,
} from '../domain/operationalMeasurements';
import type { TerrainStatistics } from '../domain/terrain';
import type { UsgsAcquisitionMode } from '../domain/usgsAcquisition';

export const TERRAIN_REPORT_SCHEMA_VERSION = 1;

export const REPORT_OUTPUT_LIMITS = Object.freeze({
  captureWidth: 1_920,
  captureHeight: 1_200,
  capturePixels: 2_304_000,
  captureEncodedBytes: 5 * 1024 * 1024,
  htmlBytes: 8 * 1024 * 1024,
  includedRecords: 500,
  operationalFeatures: 500,
  warnings: 500,
  textCharacters: 2_000_000,
});

export type TerrainReportType = 'project' | 'parcel';

export type ReportCaptureOrientation =
  'perspective' | 'orthographic-grid-up' | 'orthographic-north-up';

export type ReportValue<T> =
  | { readonly status: 'available'; readonly value: T }
  | {
      readonly status: 'unavailable';
      readonly state: 'unknown' | 'unsupported' | 'not-applicable' | 'not-calculable';
      readonly reason: string;
    };

export interface ReportCameraFraming {
  readonly viewMode: ProjectViewMode;
  readonly orientation: ReportCaptureOrientation;
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly zoom: number;
  readonly northUp: boolean;
}

export interface ReportLegend {
  readonly representedValue: string;
  readonly units: ReportValue<string>;
  readonly displayOnly: true;
  readonly noDataAppearance: string;
}

export interface TerrainReportCapture {
  readonly captureId: string;
  readonly projectId: string;
  readonly projectContentRevision: number;
  readonly projectSessionGeneration: number;
  readonly activeTerrainLayerId: string;
  readonly terrainFingerprint: string;
  readonly viewMode: ProjectViewMode;
  readonly cameraFraming: ReportCameraFraming;
  readonly colorRamp: TerrainColorRamp;
  readonly wireframe: boolean;
  readonly gridVisible: boolean;
  readonly terrainOpacity: number;
  readonly verticalExaggeration: number;
  readonly selectedParcelId: string | null;
  readonly parcelOverlayVisible: boolean;
  readonly parcelOverlayOpacity: number;
  readonly legend: ReportLegend;
  readonly capturedAt: string;
  readonly width: number;
  readonly height: number;
  readonly encodedBytes: number;
  readonly pngDataUrl: string;
  readonly alternativeText: string;
}

export type TerrainReportCaptureInput = Omit<TerrainReportCapture, 'captureId' | 'encodedBytes'>;

export interface ReportProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReportMeasurement {
  readonly value: number;
  readonly unit: string;
  readonly method: string;
  readonly warning: string;
}

export interface ReportParcelSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: ParcelStatus;
  readonly tags: readonly string[];
  readonly vertexCount: number;
  readonly coordinateBounds: {
    readonly minimumX: number;
    readonly minimumY: number;
    readonly maximumX: number;
    readonly maximumY: number;
  };
  readonly area: ReportValue<{
    readonly squareUnits: number;
    readonly squareUnitLabel: string;
    readonly acres: number;
    readonly method: 'planar-shoelace';
    readonly warning: string;
  }>;
  readonly perimeter: ReportValue<ReportMeasurement>;
}

export interface ReportAcquisitionSummary {
  readonly id: string;
  readonly provider: 'USGS';
  readonly mode: UsgsAcquisitionMode;
  readonly serviceIdentity: string;
  readonly productId: string | null;
  readonly productTitle: string | null;
  readonly productFamily: string | null;
  readonly queryAoi: {
    readonly west: number;
    readonly south: number;
    readonly east: number;
    readonly north: number;
  };
  readonly requestedCellSize: number | null;
  readonly dimensions: readonly [number, number];
  readonly requestedOutputCrs: string | null;
  readonly actualOutputCrs: string | null;
  readonly providerReportedServiceCrs: string | null;
  readonly resamplingMethod: string;
  readonly acquiredAt: string;
  readonly publicationDate: string | null;
  readonly sourceAcquisitionDate: string | null;
  readonly responseBytes: number;
  readonly finalOriginHost: string;
  readonly sourceFingerprint: string;
  readonly attribution: string;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface ReportVerificationSummary {
  readonly id: string;
  readonly terrainLayerId: string;
  readonly provenance: 'Estimated';
  readonly sourceIdentity: 'USGS Elevation Point Query Service';
  readonly queriedAt: string;
  readonly requestedCoordinate: readonly [number, number];
  readonly returnedCoordinate: readonly [number, number];
  readonly elevation: number;
  readonly units: 'metres' | 'feet';
  readonly rasterId: string | null;
  readonly resolution: number | null;
  readonly sourceDate: string | null;
  readonly sourceCell: readonly [number, number] | null;
  readonly terrainElevation: number | null;
  readonly warning: string;
}

export interface ReportTerrainSummary {
  readonly id: string;
  readonly name: string;
  readonly classification: ProvenanceClassification;
  readonly sourceName: string;
  readonly sourceFilename: string;
  readonly sourceFingerprint: string;
  readonly dimensions: readonly [number, number];
  readonly bounds: ReportValue<readonly [number, number, number, number]>;
  /** Complete affine tuple: x=a*column+b*row+c; y=d*column+e*row+f. */
  readonly transform: ReportValue<readonly [number, number, number, number, number, number]>;
  readonly cellSize: ReportValue<readonly [number, number]>;
  readonly crs: ReportValue<string>;
  readonly horizontalUnits: ReportValue<string>;
  readonly elevationUnits: ReportValue<string>;
  readonly statistics: TerrainStatistics;
  readonly slope: CalculationResult<SlopeSummary>;
  readonly provenance: TerrainProvenance;
  readonly lineage: readonly {
    readonly id: string;
    readonly name: string;
    readonly fingerprint: string;
    readonly classification: ProvenanceClassification;
  }[];
}

export interface ReportObservationSummary {
  readonly id: string;
  readonly provenance: 'Observed';
  readonly observationType: ObservationType;
  readonly title: string;
  readonly content: string;
  readonly observedAt: string;
  readonly coordinates: readonly [number, number] | null;
  readonly parcelId: string | null;
  readonly operationalFeatureId: string | null;
  readonly tags: readonly string[];
}

export interface ReportWorkItemSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: Extract<WorkItemStatus, 'planned' | 'in-progress' | 'blocked'>;
  readonly priority: WorkItemPriority;
  readonly dueAt: string | null;
  readonly parcelId: string | null;
  readonly operationalFeatureId: string | null;
  readonly tags: readonly string[];
}

export interface ReportNoteSummary {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly occurredAt: string;
  readonly parcelId: string | null;
  readonly operationalFeatureId: string | null;
  readonly tags: readonly string[];
}

export interface ReportWarning {
  readonly scope: 'project' | 'terrain' | 'parcel' | 'operational' | 'acquisition' | 'analysis';
  readonly message: string;
}

export interface ReportOperationalLayerSummary {
  readonly id: string;
  readonly name: string;
  readonly order: number;
  readonly provenance: ProvenanceClassification;
  readonly featureCount: number;
  readonly sourceCrs: string | null;
  readonly projectCrs: string | null;
  readonly transform: string | null;
  readonly layerFingerprint: string;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface ReportOperationalFeatureSummary {
  readonly id: string;
  readonly layerId: string;
  readonly name: string;
  readonly category: string;
  readonly status: OperationalFeatureStatus;
  readonly geometryType: OperationalGeometryKind;
  readonly geometryFingerprint: string;
  readonly sourceGeometryFingerprint: string | null;
  readonly provenance: ProvenanceClassification;
  readonly measurements: OperationalFeatureMeasurements;
  readonly linkedObservationIds: readonly string[];
  readonly linkedOpenWorkItemIds: readonly string[];
  readonly linkedNoteIds: readonly string[];
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface ReportOperationalProfileSummary {
  readonly status: OperationalTerrainProfile['status'];
  readonly terrainLayerId: string;
  readonly terrainSourceFingerprint: string;
  readonly geometryFingerprint: string;
  readonly method: OperationalTerrainProfile['method'];
  readonly methodVersion: OperationalTerrainProfile['methodVersion'];
  readonly horizontalUnit: OperationalTerrainProfile['horizontalUnit'];
  readonly elevationUnit: OperationalTerrainProfile['elevationUnit'];
  readonly sampleSpacing: number;
  readonly sampleCount: number;
  readonly totalDistance: number;
  readonly resolvedDistance: number;
  readonly unresolvedDistance: number;
  readonly ascent: number | null;
  readonly descent: number | null;
  readonly meanGradePercent: number | null;
  readonly maximumAbsoluteGradePercent: number | null;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface ReportOperationalContext {
  readonly overlayFingerprint: string;
  readonly visibleLayerCount: number;
  readonly visibleFeatureCount: number;
  readonly includedFeatureCount: number;
  readonly omittedFeatureCount: number;
  readonly projectCrs: string | null;
  readonly layers: readonly ReportOperationalLayerSummary[];
  readonly features: readonly ReportOperationalFeatureSummary[];
  readonly selectedFeature: ReportOperationalFeatureSummary | null;
  readonly selectedTerrainProfile:
    | ReportOperationalProfileSummary
    | { readonly status: 'unavailable'; readonly reason: string }
    | null;
  readonly limitations: readonly string[];
}

export interface TerrainReport {
  readonly schemaVersion: typeof TERRAIN_REPORT_SCHEMA_VERSION;
  readonly reportId: string;
  readonly reportType: TerrainReportType;
  readonly generatedAt: string;
  readonly applicationVersion: string;
  readonly project: ReportProjectSummary;
  readonly parcel: ReportParcelSummary | null;
  readonly terrain: ReportTerrainSummary;
  readonly capture: TerrainReportCapture;
  readonly acquisitions: readonly ReportAcquisitionSummary[];
  readonly verifications: readonly ReportVerificationSummary[];
  readonly observations: readonly ReportObservationSummary[];
  readonly openWorkItems: readonly ReportWorkItemSummary[];
  readonly notesIncluded: boolean;
  readonly notes: readonly ReportNoteSummary[];
  readonly operational: ReportOperationalContext | null;
  readonly warnings: readonly ReportWarning[];
  readonly disclaimers: readonly string[];
}

export const REQUIRED_REPORT_DISCLAIMERS = Object.freeze([
  'This report is an informational project snapshot, not a survey, engineering product, legal boundary, or environmental determination.',
  'Parcel geometry is user-entered and is not a survey or legal boundary.',
  'Elevation, coordinate, unit, and CRS claims are limited to the active terrain metadata preserved by the project.',
  'Derived elevations are deterministic estimates, not observations, and retain the warnings and limitations of their method.',
  'USGS Elevation Point Query Service values are reference-only estimates and do not replace the imported terrain source.',
  'Color ramps, mesh lighting, wireframe, grid, opacity, and vertical exaggeration are display presentation; they do not change source elevation values or constitute a scientific raster analysis.',
  'Operational features and measurements are informational project context, not survey, cadastral, engineering, routing, drainage, accessibility, or navigation evidence.',
]);
