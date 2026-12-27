import type { JsonValue } from '../../domain/immutable';

export interface Wgs84BoundingBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export type UsgsAoiInput =
  | ({ readonly mode: 'bbox' } & Wgs84BoundingBox)
  | {
      readonly mode: 'center-size';
      readonly longitude: number;
      readonly latitude: number;
      readonly widthMetres: number;
      readonly heightMetres: number;
    }
  | {
      readonly mode: 'point-radius';
      readonly longitude: number;
      readonly latitude: number;
      readonly radiusMetres: number;
    };

export interface UsgsOutputCrsProposal {
  readonly status: 'supported' | 'unsupported-zone-boundary' | 'outside-utm';
  readonly epsg: string | null;
  readonly zone: number | null;
  readonly hemisphere: 'north' | 'south' | null;
  readonly warning: string | null;
}

export interface UsgsProduct {
  readonly id: string;
  readonly title: string;
  readonly family: 'one-metre' | 'ten-metre' | 'thirty-metre' | 'other-dem';
  readonly nominalResolutionMetres: number | null;
  readonly format: string;
  readonly boundingBox: Wgs84BoundingBox | null;
  readonly publicationDate: string | null;
  readonly acquisitionDate: string | null;
  readonly downloadUrl: string;
  readonly metadataUrl: string | null;
  readonly thumbnailUrl: string | null;
  readonly byteSize: number | null;
  readonly source: string;
  readonly attribution: string;
  readonly warnings: readonly string[];
  readonly providerMetadata: Readonly<Record<string, JsonValue>>;
  readonly rank: number;
  readonly rankExplanation: string;
  readonly directImport: {
    readonly status: 'eligible-for-preflight' | 'unavailable';
    readonly reason: string;
  };
}

export interface UsgsImageServiceMetadata {
  readonly name: string;
  readonly currentVersion: number;
  readonly capabilities: readonly string[];
  readonly maxImageWidth: number;
  readonly maxImageHeight: number;
  readonly pixelType: string;
  readonly spatialReferenceWkid: number | null;
  readonly description: string;
  readonly attribution: string;
  readonly defaultResamplingMethod: string | null;
}

export interface UsgsExtractIntent {
  readonly id: string;
  readonly aoi: Wgs84BoundingBox;
  readonly outputCrs: string;
  readonly requestedCellSizeMetres: number;
  readonly width: number;
  readonly height: number;
  readonly totalCells: number;
  readonly estimatedFloat32Bytes: number;
  readonly maximumResponseBytes: number;
  readonly maximumTerrainCells: number;
  readonly serverMaxWidth: number;
  readonly serverMaxHeight: number;
  readonly format: 'tiff';
  readonly pixelType: 'F32';
  readonly resamplingMethod: 'bilinear';
  readonly noDataBehavior: 'preserve-service-nodata';
  readonly sourceService: string;
  readonly warnings: readonly string[];
}

export interface UsgsExportResponse {
  readonly href: string;
  readonly width: number;
  readonly height: number;
  readonly extent: {
    readonly xmin: number;
    readonly ymin: number;
    readonly xmax: number;
    readonly ymax: number;
    readonly spatialReferenceWkid: number;
  };
  readonly scale: number | null;
}

export interface UsgsPreparedExtract {
  readonly id: string;
  readonly intent: UsgsExtractIntent;
  /** Temporary provider URL. This object is UI-session memory only and is never persisted. */
  readonly downloadUrl: string;
  readonly exportResponseId: string;
  readonly extent: {
    readonly west: number;
    readonly south: number;
    readonly east: number;
    readonly north: number;
  };
  readonly width: number;
  readonly height: number;
  readonly totalCells: number;
  readonly actualCellSize: readonly [number, number];
  readonly outputCrs: string;
  readonly scale: number | null;
  readonly expectedOrigin: string;
  readonly preparedAt: string;
  readonly expiresAt: string;
  readonly warnings: readonly string[];
}

export interface UsgsDownloadProgress {
  readonly transferredBytes: number;
  readonly totalBytes: number | null;
}
export interface UsgsEpqsResult {
  readonly longitude: number;
  readonly latitude: number;
  readonly value: number;
  readonly units: 'metres' | 'feet';
  readonly rasterId: string | null;
  readonly resolution: number | null;
  readonly sourceDate: string | null;
  readonly warning: string;
}
export interface UsgsTransport {
  readonly request: (url: URL, options: UsgsTransportOptions) => Promise<Response>;
}
export interface UsgsTransportOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMilliseconds: number;
  readonly maximumBytes: number;
  readonly acceptedContentTypes: readonly string[];
  readonly onProgress?: (progress: UsgsDownloadProgress) => void;
}
