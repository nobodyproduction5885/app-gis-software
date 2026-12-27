export interface TerrainReportPdfRequest {
  readonly html: string;
  readonly suggestedFilename: string;
}

export type TerrainReportPdfResult =
  | { readonly status: 'saved'; readonly bytes: number }
  | { readonly status: 'cancelled' }
  | { readonly status: 'failed'; readonly message: string };

declare global {
  interface Window {
    readonly landTerrain?: {
      readonly reports: {
        readonly savePdf: (request: TerrainReportPdfRequest) => Promise<TerrainReportPdfResult>;
      };
      readonly documents?: unknown;
    };
  }
}

export {};
