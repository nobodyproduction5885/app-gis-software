import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import type { LandProject } from '../domain/project';
import type { TerrainAcquisitionInput, TerrainVerificationInput } from '../domain/usgsAcquisition';
import { normalizeUsgsAoi, proposeUtmCrs } from '../integrations/usgs/aoi';
import { createUsgsExtractIntent } from '../integrations/usgs/acquisitionPlan';
import {
  stablePublishedProductLocator,
  USGS_EPQS_ENDPOINT,
  USGS_IMAGE_SERVICE,
  USGS_TNM_API,
} from '../integrations/usgs/constants';
import { verifyPointWithEpqs } from '../integrations/usgs/epqs';
import {
  acquirePreparedUsgsExtract,
  fetchImageServiceMetadata,
  prepareUsgsExtract,
} from '../integrations/usgs/imageService';
import {
  acquirePublishedProduct,
  preflightPublishedProduct,
  type UsgsProductPreflight,
} from '../integrations/usgs/productPreflight';
import { searchUsgsProducts } from '../integrations/usgs/tnmAccess';
import type {
  UsgsExtractIntent,
  UsgsPreparedExtract,
  UsgsImageServiceMetadata,
  UsgsProduct,
  Wgs84BoundingBox,
} from '../integrations/usgs/types';
import type { TerrainDataset } from '../domain/terrain';
import type { UsgsTerrainReplacementIntent } from '../state/ProjectContext';
import {
  isUsgsOperationSnapshotCurrent,
  nextUsgsIntentRevision,
} from '../integrations/usgs/operationState';

const Backdrop = styled.div`
  position: fixed;
  inset: 0;
  z-index: 300;
  background: rgba(4, 9, 12, 0.78);
  display: grid;
  place-items: center;
  padding: 18px;
`;
const Dialog = styled.section`
  width: min(920px, 100%);
  max-height: calc(100vh - 36px);
  overflow: auto;
  background: #182128;
  color: #eef5f8;
  border: 1px solid #5d7482;
  border-radius: 10px;
  padding: 20px;
  h2,
  h3 {
    margin: 0 0 10px;
  }
  p {
    line-height: 1.45;
  }
  label {
    display: grid;
    gap: 5px;
    font-size: 13px;
  }
  input {
    min-height: 40px;
    background: #0e1418;
    border: 1px solid #657781;
    border-radius: 5px;
    color: white;
    padding: 7px;
  }
  button {
    min-height: 40px;
    border: 1px solid #65bfee;
    border-radius: 6px;
    background: #246b91;
    color: white;
    padding: 7px 12px;
    font-weight: 600;
  }
  button:disabled {
    background: #343d42;
    color: #98a4aa;
    border-color: #536169;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 3px solid #f2c14e;
    outline-offset: 2px;
  }
`;
const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(4, minmax(120px, 1fr));
  gap: 10px;
  @media (max-width: 720px) {
    grid-template-columns: repeat(2, 1fr);
  }
`;
const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
  margin: 14px 0;
`;
const Notice = styled.div<{ $error?: boolean }>`
  padding: 10px;
  border-left: 4px solid ${({ $error }) => ($error ? '#ff8e7c' : '#5bc0eb')};
  background: #222d34;
  margin: 10px 0;
  overflow-wrap: anywhere;
`;
const ProductCard = styled.article`
  border: 1px solid #536570;
  border-radius: 6px;
  padding: 10px;
  margin: 8px 0;
  p {
    margin: 4px 0;
    font-size: 13px;
  }
`;

type WorkflowState =
  | 'idle'
  | 'searching'
  | 'results'
  | 'planning'
  | 'awaiting-confirmation'
  | 'downloading'
  | 'validating-geotiff'
  | 'committing'
  | 'succeeded'
  | 'failed'
  | 'cancelling';

interface Props {
  readonly project: LandProject;
  readonly projectRevision: number;
  readonly projectSessionGeneration: number;
  readonly onClose: () => void;
  readonly onCommitTerrain: (
    dataset: TerrainDataset,
    acquisition: TerrainAcquisitionInput,
    replacementIntent: UsgsTerrainReplacementIntent,
  ) => boolean;
  readonly onCommitVerification: (verification: TerrainVerificationInput) => boolean;
  readonly services?: {
    readonly searchProducts?: typeof searchUsgsProducts;
    readonly fetchMetadata?: typeof fetchImageServiceMetadata;
    readonly prepareExtract?: typeof prepareUsgsExtract;
    readonly acquireExtract?: typeof acquirePreparedUsgsExtract;
    readonly verifyPoint?: typeof verifyPointWithEpqs;
    readonly preflightProduct?: typeof preflightPublishedProduct;
    readonly acquireProduct?: typeof acquirePublishedProduct;
  };
}

type UsgsOperationKind =
  | 'catalog-search'
  | 'published-product-preflight'
  | 'bounded-extract-prepare'
  | 'bounded-extract-download'
  | 'published-product-download'
  | 'epqs-verification';

interface UsgsOperation {
  readonly id: number;
  readonly kind: UsgsOperationKind;
  readonly controller: AbortController;
  readonly projectId: string;
  readonly projectRevision: number;
  readonly projectSessionGeneration: number;
  readonly intentRevision: number;
  readonly candidateId?: string;
  readonly planId?: string;
  readonly productId?: string;
}

type UsgsCandidate =
  | null
  | {
      readonly kind: 'product-preflight';
      readonly product: UsgsProduct;
      readonly preflight: UsgsProductPreflight;
    }
  | { readonly kind: 'extract-intent'; readonly intent: UsgsExtractIntent }
  | { readonly kind: 'prepared-extract'; readonly prepared: UsgsPreparedExtract };

export default function UsgsTerrainAcquisition({
  project,
  projectRevision,
  projectSessionGeneration,
  onClose,
  onCommitTerrain,
  onCommitVerification,
  services,
}: Props) {
  const [bounds, setBounds] = useState({
    west: '-110.751',
    south: '43.749',
    east: '-110.749',
    north: '43.751',
  });
  const [cellSize, setCellSize] = useState('10');
  const [advancedMaximum, setAdvancedMaximum] = useState(false);
  const [state, setState] = useState<WorkflowState>('idle');
  const [status, setStatus] = useState(
    'No network request has been made. Coordinates are sent only after you choose Search.',
  );
  const [products, setProducts] = useState<readonly UsgsProduct[]>([]);
  const [service, setService] = useState<UsgsImageServiceMetadata | null>(null);
  const [aoi, setAoi] = useState<Wgs84BoundingBox | null>(null);
  const [candidate, setCandidate] = useState<UsgsCandidate>(null);
  const [intentRevision, setIntentRevision] = useState(0);
  const [transferred, setTransferred] = useState(0);
  const [activeOperation, setActiveOperation] = useState<UsgsOperation | null>(null);
  const [epqs, setEpqs] = useState({ longitude: '-110.75', latitude: '43.75' });
  const [acknowledgedReplacementKey, setAcknowledgedReplacementKey] = useState<string | null>(null);
  const operationRef = useRef<UsgsOperation | null>(null);
  const operationIdRef = useRef(0);
  const intentRevisionRef = useRef(0);
  const candidateRef = useRef<UsgsCandidate>(null);
  const projectIdRef = useRef(project.id);
  const projectSessionRef = useRef(projectSessionGeneration);
  const projectRef = useRef(project);
  const projectRevisionRef = useRef(projectRevision);
  const dialogRef = useRef<HTMLElement | null>(null);

  const replaceCandidate = useCallback((next: UsgsCandidate) => {
    candidateRef.current = next;
    setCandidate(next);
  }, []);

  const acceptIntentChange = useCallback((label: string) => {
    const active = operationRef.current;
    const next = nextUsgsIntentRevision(intentRevisionRef.current, Boolean(active));
    if (next === null) {
      setStatus(
        `${label} is locked while ${operationLabel(active!.kind)} is active. Cancel or wait for it to finish.`,
      );
      return false;
    }
    intentRevisionRef.current = next;
    setIntentRevision(next);
    return true;
  }, []);

  const abortActiveOperation = useCallback((reason: string) => {
    const active = operationRef.current;
    if (!active) return false;
    active.controller.abort(new DOMException(reason, 'AbortError'));
    setState('cancelling');
    setStatus(`${reason} Waiting for the active transfer to stop…`);
    return true;
  }, []);

  const closeDialog = useCallback(() => {
    abortActiveOperation('Closing the USGS workflow cancelled the active operation.');
    onClose();
  }, [abortActiveOperation, onClose]);

  useEffect(
    () => () => {
      operationRef.current?.controller.abort(
        new DOMException('USGS workflow unmounted.', 'AbortError'),
      );
    },
    [],
  );
  useEffect(() => {
    projectRef.current = project;
    projectRevisionRef.current = projectRevision;
  }, [project, projectRevision]);
  useEffect(() => {
    if (
      projectSessionRef.current !== projectSessionGeneration ||
      projectIdRef.current !== project.id
    ) {
      projectSessionRef.current = projectSessionGeneration;
      projectIdRef.current = project.id;
      abortActiveOperation('Project replacement cancelled the active USGS operation.');
      replaceCandidate(null);
      setAcknowledgedReplacementKey(null);
      onClose();
    }
  }, [abortActiveOperation, onClose, project.id, projectSessionGeneration, replaceCandidate]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDialog();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    dialogRef.current?.focus();
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [closeDialog]);
  const proposal = useMemo(() => (aoi ? proposeUtmCrs(aoi) : null), [aoi]);
  const intent =
    candidate?.kind === 'extract-intent'
      ? candidate.intent
      : candidate?.kind === 'prepared-extract'
        ? candidate.prepared.intent
        : null;
  const prepared = candidate?.kind === 'prepared-extract' ? candidate.prepared : null;
  const publishedSelection = candidate?.kind === 'product-preflight' ? candidate : null;
  const replacementCandidateId =
    prepared?.id ?? intent?.id ?? publishedSelection?.product.id ?? null;
  const replacementKey = replacementCandidateId
    ? `${project.id}:${projectRevision}:${replacementCandidateId}`
    : null;
  const replacementAcknowledged =
    replacementKey !== null && acknowledgedReplacementKey === replacementKey;
  const importedSource = useMemo(() => {
    const active = project.terrainLayers.find((layer) => layer.id === project.activeTerrainLayerId);
    if (active?.provenance.classification === 'Imported') return active;
    if (active?.provenance.classification === 'Derived') {
      const source = active.provenance.sourceLayerIds
        .map((id) => project.terrainLayers.find((layer) => layer.id === id))
        .find((layer) => layer?.provenance.classification === 'Imported');
      if (source) return source;
    }
    return project.terrainLayers.find((layer) => layer.provenance.classification === 'Imported');
  }, [project.activeTerrainLayerId, project.terrainLayers]);

  const beginOperation = (
    kind: UsgsOperationKind,
    identity: {
      readonly planId?: string;
      readonly productId?: string;
      readonly candidateId?: string;
    } = {},
  ): UsgsOperation | null => {
    if (operationRef.current) {
      setStatus(
        `Cannot start ${operationLabel(kind)} while ${operationLabel(operationRef.current.kind)} is active. Cancel or wait for it to finish.`,
      );
      return null;
    }
    const operation: UsgsOperation = {
      id: ++operationIdRef.current,
      kind,
      controller: new AbortController(),
      projectId: projectRef.current.id,
      projectRevision: projectRevisionRef.current,
      projectSessionGeneration: projectSessionRef.current,
      intentRevision: intentRevisionRef.current,
      ...identity,
    };
    operationRef.current = operation;
    setActiveOperation(operation);
    return operation;
  };

  const ownsOperation = (operation: UsgsOperation) => operationRef.current?.id === operation.id;
  const operationIsCurrent = (operation: UsgsOperation) =>
    ownsOperation(operation) &&
    isUsgsOperationSnapshotCurrent(operation, {
      projectId: projectIdRef.current,
      projectSessionGeneration: projectSessionRef.current,
      intentRevision: intentRevisionRef.current,
      candidateId: candidateIdentifier(candidateRef.current),
    });
  const finishOperation = (operation: UsgsOperation) => {
    if (!ownsOperation(operation)) return;
    operationRef.current = null;
    setActiveOperation(null);
  };

  const search = async () => {
    const operation = beginOperation('catalog-search');
    if (!operation) return;
    try {
      const normalized = normalizeUsgsAoi({
        mode: 'bbox',
        west: Number(bounds.west),
        south: Number(bounds.south),
        east: Number(bounds.east),
        north: Number(bounds.north),
      });
      setAoi(normalized);
      replaceCandidate(null);
      setAcknowledgedReplacementKey(null);
      setState('searching');
      setStatus('Searching official TNMAccess and reading 3DEP ImageServer limits…');
      const [found, metadata] = await Promise.all([
        (services?.searchProducts ?? searchUsgsProducts)(normalized, {
          signal: operation.controller.signal,
        }),
        (services?.fetchMetadata ?? fetchImageServiceMetadata)({
          signal: operation.controller.signal,
        }),
      ]);
      if (!operationIsCurrent(operation) || operation.controller.signal.aborted) return;
      setProducts(found);
      setService(metadata);
      setState('results');
      setStatus(
        `Found ${found.length.toLocaleString()} official elevation products. No product was selected or downloaded.`,
      );
    } catch (error) {
      if (!ownsOperation(operation)) return;
      setState('failed');
      setStatus(
        operation.controller.signal.aborted
          ? 'USGS catalog search cancelled. No download or project mutation occurred.'
          : message(error),
      );
    } finally {
      finishOperation(operation);
    }
  };

  const preflightProduct = async (product: UsgsProduct) => {
    const operation = beginOperation('published-product-preflight', { productId: product.id });
    if (!operation) return;
    try {
      replaceCandidate(null);
      setAcknowledgedReplacementKey(null);
      setState('planning');
      setStatus(
        'Inspecting the remote GeoTIFF header and declared length without allocating the complete product…',
      );
      const preflight = await (services?.preflightProduct ?? preflightPublishedProduct)(product, {
        signal: operation.controller.signal,
      });
      if (!operationIsCurrent(operation) || operation.controller.signal.aborted) return;
      replaceCandidate({ kind: 'product-preflight', product, preflight });
      setState('awaiting-confirmation');
      setStatus(
        'The published GeoTIFF passed byte and dimension preflight. Review the immutable values and explicitly confirm the full download.',
      );
    } catch (error) {
      if (!ownsOperation(operation)) return;
      setState('failed');
      setStatus(`${message(error)} The bounded project-area extract remains the recommended path.`);
    } finally {
      finishOperation(operation);
    }
  };

  const acquireProduct = async () => {
    if (!publishedSelection) return;
    const { product, preflight } = publishedSelection;
    const operation = beginOperation('published-product-download', {
      productId: product.id,
      candidateId: product.id,
    });
    if (!operation) return;
    const targetProjectId = operation.projectId,
      targetRevision = operation.projectRevision;
    try {
      setState('downloading');
      setTransferred(0);
      setStatus(
        'Downloading the explicitly confirmed published GeoTIFF. Cancel remains available.',
      );
      const acquiredAt = new Date().toISOString();
      const acquired = await (services?.acquireProduct ?? acquirePublishedProduct)(
        product,
        preflight,
        {
          signal: operation.controller.signal,
          importedAt: acquiredAt,
          onProgress: (progress) => {
            if (operationIsCurrent(operation)) setTransferred(progress.transferredBytes);
          },
        },
      );
      if (
        !operationIsCurrent(operation) ||
        operation.controller.signal.aborted ||
        projectIdRef.current !== targetProjectId
      )
        return;
      setState('validating-geotiff');
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const dataset = acquired.result.dataset;
      const actualCrs = dataset.crs.status === 'known' ? dataset.crs.value.identifier : null;
      const locator = stablePublishedProductLocator(product.downloadUrl);
      const acquisition: TerrainAcquisitionInput = {
        terrainLayerId: dataset.id,
        mode: 'published-product',
        endpoint: USGS_TNM_API,
        serviceIdentity: product.source,
        productId: product.id,
        productTitle: product.title,
        productFamily: product.family,
        sourceFootprint: product.boundingBox,
        queryAoi: aoi ?? product.boundingBox!,
        requestedCellSize: null,
        dimensions: [dataset.width, dataset.height],
        requestedOutputCrs: null,
        actualOutputCrs: actualCrs,
        resamplingMethod: 'none',
        acquiredAt,
        publicationDate: product.publicationDate,
        sourceAcquisitionDate: product.acquisitionDate,
        responseBytes: acquired.responseBytes,
        finalOrigin: acquired.finalOrigin,
        sourceFingerprint: dataset.source.fingerprint,
        attribution: product.attribution,
        warnings: [...product.warnings, ...dataset.warnings],
        limitations: [
          'Complete single published GeoTIFF; no archive extraction, mosaic, or hidden reprojection was performed.',
          'No survey, legal-boundary, or engineering accuracy is claimed.',
        ],
        request: {
          kind: 'published-product',
          productId: product.id,
          origin: locator.origin,
          pathname: locator.pathname,
          declaredBytes: preflight.declaredBytes,
          width: preflight.width,
          height: preflight.height,
        },
      };
      const current = projectRef.current;
      if (current.id !== targetProjectId || projectRevisionRef.current !== targetRevision)
        throw new Error(
          'The project changed after confirmation; the stale acquisition was not committed.',
        );
      setState('committing');
      if (
        !onCommitTerrain(dataset, acquisition, {
          projectId: targetProjectId,
          projectRevision: targetRevision,
          candidateId: product.id,
          acknowledged: project.terrainLayers.length === 0 || replacementAcknowledged,
        })
      )
        throw new Error('The validated terrain could not be committed to this project.');
      setState('succeeded');
      setStatus(
        `Imported the complete ${dataset.width} × ${dataset.height} published GeoTIFF with fingerprint ${dataset.source.fingerprint}.`,
      );
    } catch (error) {
      if (!ownsOperation(operation)) return;
      setState('failed');
      setStatus(
        operation.controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
          ? 'USGS acquisition cancelled. No terrain or provenance record was created.'
          : message(error),
      );
    } finally {
      finishOperation(operation);
    }
  };

  const createIntent = () => {
    if (!aoi || !service) return;
    if (operationRef.current) {
      setStatus(
        `Cannot create a bounded plan while ${operationLabel(operationRef.current.kind)} is active.`,
      );
      return;
    }
    try {
      const proposed = proposeUtmCrs(aoi);
      if (proposed.status !== 'supported' || !proposed.epsg)
        throw new Error(proposed.warning ?? 'A projected output CRS is unavailable.');
      setState('planning');
      const next = createUsgsExtractIntent({
        aoi,
        outputCrs: proposed.epsg,
        requestedCellSizeMetres: Number(cellSize),
        service,
        advancedMaximum,
      });
      setAcknowledgedReplacementKey(null);
      replaceCandidate({ kind: 'extract-intent', intent: next });
      setState('awaiting-confirmation');
      setStatus(
        'Review the target intent, then approve the metadata-only export preparation request. TIFF bytes will not be downloaded yet.',
      );
    } catch (error) {
      setState('failed');
      setStatus(message(error));
    }
  };

  const prepareIntent = async () => {
    if (!intent || candidate?.kind !== 'extract-intent') return;
    const operation = beginOperation('bounded-extract-prepare', {
      planId: intent.id,
      candidateId: intent.id,
    });
    if (!operation) return;
    try {
      setState('planning');
      setStatus(
        'Requesting only the ImageServer export description. No TIFF bytes are being downloaded.',
      );
      const next = await (services?.prepareExtract ?? prepareUsgsExtract)(intent, {
        signal: operation.controller.signal,
      });
      if (!operationIsCurrent(operation) || operation.controller.signal.aborted) return;
      replaceCandidate({ kind: 'prepared-extract', prepared: next });
      setAcknowledgedReplacementKey(null);
      setState('awaiting-confirmation');
      setStatus(
        'The provider-normalized extent and actual x/y spacing are ready. Confirm this prepared contract to download the TIFF.',
      );
    } catch (error) {
      if (!ownsOperation(operation)) return;
      setState('failed');
      setStatus(
        operation.controller.signal.aborted
          ? 'Export preparation cancelled. No TIFF was downloaded.'
          : message(error),
      );
    } finally {
      finishOperation(operation);
    }
  };

  const acquire = async () => {
    if (!prepared) return;
    const plan = prepared.intent;
    const operation = beginOperation('bounded-extract-download', {
      planId: prepared.id,
      candidateId: prepared.id,
    });
    if (!operation) return;
    const targetProjectId = operation.projectId,
      targetRevision = operation.projectRevision;
    try {
      setState('downloading');
      setTransferred(0);
      setStatus('Downloading the confirmed bounded extract. Cancel remains available.');
      const acquiredAt = new Date().toISOString();
      const acquired = await (services?.acquireExtract ?? acquirePreparedUsgsExtract)(prepared, {
        signal: operation.controller.signal,
        importedAt: acquiredAt,
        onProgress: (progress) => {
          if (operationIsCurrent(operation)) setTransferred(progress.transferredBytes);
        },
      });
      if (
        !operationIsCurrent(operation) ||
        operation.controller.signal.aborted ||
        projectIdRef.current !== targetProjectId
      )
        return;
      setState('validating-geotiff');
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const dataset = acquired.result.dataset;
      const actualCrs = dataset.crs.status === 'known' ? dataset.crs.value.identifier : null;
      if (!service?.spatialReferenceWkid)
        throw new Error(
          'The validated ImageServer metadata did not report a usable service EPSG CRS.',
        );
      const acquisition: TerrainAcquisitionInput = {
        terrainLayerId: dataset.id,
        mode: 'bounded-3dep-extract',
        endpoint: USGS_IMAGE_SERVICE,
        serviceIdentity: service?.name ?? '3DEPElevation',
        productId: null,
        productTitle: null,
        productFamily: '3DEP dynamic bare-earth service',
        sourceFootprint: null,
        queryAoi: plan.aoi,
        requestedCellSize: plan.requestedCellSizeMetres,
        dimensions: [dataset.width, dataset.height],
        requestedOutputCrs: plan.outputCrs,
        actualOutputCrs: actualCrs,
        resamplingMethod: plan.resamplingMethod,
        acquiredAt,
        publicationDate: null,
        sourceAcquisitionDate: null,
        responseBytes: acquired.responseBytes,
        finalOrigin: acquired.finalOrigin,
        sourceFingerprint: dataset.source.fingerprint,
        attribution: service?.attribution ?? 'U.S. Geological Survey 3D Elevation Program (3DEP)',
        warnings: [...prepared.warnings, ...(acquired.contractWarnings ?? []), ...dataset.warnings],
        limitations: [
          'Server-generated project-area extract; not an untouched published product tile.',
          'No survey, legal-boundary, or engineering accuracy is claimed.',
        ],
        request: {
          kind: 'bounded-3dep-extract',
          planId: plan.id,
          bbox: [plan.aoi.west, plan.aoi.south, plan.aoi.east, plan.aoi.north],
          outputCrs: plan.outputCrs,
          reportedServiceCrs: `EPSG:${service.spatialReferenceWkid}`,
          width: prepared.width,
          height: prepared.height,
          cellSizeMetres: plan.requestedCellSizeMetres,
          resampling: plan.resamplingMethod,
        },
      };
      const current = projectRef.current;
      if (current.id !== targetProjectId || projectRevisionRef.current !== targetRevision)
        throw new Error(
          'The project changed after confirmation; the stale acquisition was not committed.',
        );
      setState('committing');
      if (
        !onCommitTerrain(dataset, acquisition, {
          projectId: targetProjectId,
          projectRevision: targetRevision,
          candidateId: plan.id,
          acknowledged: project.terrainLayers.length === 0 || replacementAcknowledged,
        })
      )
        throw new Error('The validated terrain could not be committed to this project.');
      setState('succeeded');
      setStatus(
        `Imported ${dataset.width} × ${dataset.height} cells with fingerprint ${dataset.source.fingerprint}. The project is now dirty and remains usable offline.`,
      );
    } catch (error) {
      if (!ownsOperation(operation)) return;
      setState('failed');
      setStatus(
        operation.controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
          ? 'USGS acquisition cancelled. No terrain or provenance record was created.'
          : message(error),
      );
    } finally {
      finishOperation(operation);
    }
  };

  const verify = async () => {
    if (!importedSource) {
      setStatus('No Imported terrain source is available for retaining an EPQS verification.');
      return;
    }
    const operation = beginOperation('epqs-verification');
    if (!operation) return;
    try {
      setStatus(
        `Requesting one interpolated EPQS reference elevation linked to Imported source ${importedSource.name}…`,
      );
      const result = await (services?.verifyPoint ?? verifyPointWithEpqs)(
        Number(epqs.longitude),
        Number(epqs.latitude),
        {
          signal: operation.controller.signal,
        },
      );
      if (!operationIsCurrent(operation) || operation.controller.signal.aborted) return;
      if (
        projectRef.current.id !== operation.projectId ||
        projectRevisionRef.current !== operation.projectRevision
      )
        throw new Error('The project changed during EPQS verification; the result was not saved.');
      const queriedAt = new Date().toISOString();
      if (
        !onCommitVerification({
          terrainLayerId: importedSource.id,
          endpoint: USGS_EPQS_ENDPOINT,
          queriedAt,
          longitude: Number(epqs.longitude),
          latitude: Number(epqs.latitude),
          returnedLongitude: result.longitude,
          returnedLatitude: result.latitude,
          elevation: result.value,
          units: result.units,
          rasterId: result.rasterId,
          resolution: result.resolution,
          sourceDate: result.sourceDate,
          sourceCell: null,
          terrainElevation: null,
        })
      )
        throw new Error('EPQS result could not be saved.');
      setStatus(
        `${result.value.toFixed(3)} ${result.units}; linked Imported source ${importedSource.name}; raster ${result.rasterId ?? 'unknown'}, resolution ${result.resolution ?? 'unknown'}. ${result.warning}`,
      );
    } catch (error) {
      if (ownsOperation(operation))
        setStatus(
          operation.controller.signal.aborted
            ? 'USGS EPQS verification cancelled. No verification record was saved.'
            : message(error),
        );
    } finally {
      finishOperation(operation);
    }
  };

  const cancel = () => {
    if (!abortActiveOperation('Cancelling the active USGS operation.'))
      setStatus('No USGS network operation is active.');
  };

  const changeAoiInput = (key: keyof typeof bounds, value: string) => {
    if (!acceptIntentChange('AOI editing')) return;
    setBounds((current) => ({ ...current, [key]: value }));
    setAoi(null);
    setProducts([]);
    setService(null);
    replaceCandidate(null);
    setAcknowledgedReplacementKey(null);
    setTransferred(0);
    setState('idle');
    setStatus('AOI changed. Search again before preparing or downloading terrain.');
  };

  const changeCellSize = (value: string) => {
    if (!acceptIntentChange('Target-resolution editing')) return;
    setCellSize(value);
    if (
      candidateRef.current?.kind === 'extract-intent' ||
      candidateRef.current?.kind === 'prepared-extract'
    )
      replaceCandidate(null);
    setAcknowledgedReplacementKey(null);
    setState('results');
    setStatus('Target resolution changed. Create a new extract intent.');
  };

  const changeAdvancedMaximum = (checked: boolean) => {
    if (!acceptIntentChange('Maximum-cell policy editing')) return;
    setAdvancedMaximum(checked);
    if (
      candidateRef.current?.kind === 'extract-intent' ||
      candidateRef.current?.kind === 'prepared-extract'
    )
      replaceCandidate(null);
    setAcknowledgedReplacementKey(null);
    setState('results');
    setStatus('Maximum-cell policy changed. Create a new extract intent.');
  };

  const changeEpqsInput = (key: keyof typeof epqs, value: string) => {
    if (!acceptIntentChange('EPQS coordinate editing')) return;
    setEpqs((current) => ({ ...current, [key]: value }));
  };

  const lockTitle = activeOperation
    ? `Locked while ${operationLabel(activeOperation.kind)} is active. Cancel or wait for it to finish.`
    : undefined;

  return (
    <Backdrop>
      <Dialog
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="usgs-title"
        data-intent-revision={intentRevision}
      >
        <h2 id="usgs-title">Add official USGS 3DEP terrain</h2>
        <Notice>
          Online operation: only the WGS84 AOI and requested acquisition parameters are sent to the
          listed official USGS services. Project IDs, parcels, notes, records, attachments, and
          filenames are never sent. Nothing runs on mount, open, or save.
        </Notice>
        <Grid>
          {(['west', 'south', 'east', 'north'] as const).map((key) => (
            <label key={key}>
              {key[0].toUpperCase() + key.slice(1)} (WGS84 degrees)
              <input
                value={bounds[key]}
                disabled={Boolean(activeOperation)}
                title={lockTitle}
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onChange={(event) => changeAoiInput(key, event.target.value)}
              />
            </label>
          ))}
        </Grid>
        <Row>
          <button
            type="button"
            disabled={Boolean(activeOperation)}
            title={
              activeOperation
                ? `Wait for ${operationLabel(activeOperation.kind)} or cancel it first.`
                : undefined
            }
            onClick={() => void search()}
          >
            Search official products
          </button>
          <button type="button" onClick={closeDialog}>
            Close
          </button>
          {activeOperation ? (
            <button type="button" onClick={cancel}>
              Cancel network operation
            </button>
          ) : null}
        </Row>
        <Notice
          id="usgs-operation-lock"
          $error={state === 'failed'}
          role={state === 'failed' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {status}
          {activeOperation ? ` Active operation: ${operationLabel(activeOperation.kind)}.` : ''}
          {transferred ? ` ${transferred.toLocaleString()} bytes transferred.` : ''}
        </Notice>
        {aoi ? (
          <p>
            Normalized AOI: {aoi.west}, {aoi.south}, {aoi.east}, {aoi.north}. Proposed CRS:{' '}
            {proposal?.epsg ?? 'unavailable'} {proposal?.warning}
          </p>
        ) : null}
        {products.length ? (
          <>
            <h3>Published products (ranked, never auto-selected)</h3>
            {products.slice(0, 10).map((product) => (
              <ProductCard key={product.id}>
                <strong>{product.title}</strong>
                <p>
                  {product.family}; nominal {product.nominalResolutionMetres ?? 'unknown'} m;{' '}
                  {product.format}; {product.byteSize?.toLocaleString() ?? 'unknown'} bytes
                </p>
                <p>{product.rankExplanation}</p>
                <p>Direct import: {product.directImport.reason}</p>
                <p>{product.warnings.join(' ')}</p>
                {product.directImport.status === 'eligible-for-preflight' ? (
                  <button
                    type="button"
                    disabled={Boolean(activeOperation)}
                    title={
                      activeOperation
                        ? `Wait for ${operationLabel(activeOperation.kind)} or cancel it first.`
                        : undefined
                    }
                    onClick={() => void preflightProduct(product)}
                  >
                    Preflight complete product
                  </button>
                ) : (
                  <p>
                    Use the bounded extract below. The official URL can be copied for external
                    handling: {product.downloadUrl}
                  </p>
                )}
              </ProductCard>
            ))}
          </>
        ) : null}
        {service && aoi ? (
          <>
            <h3>Preferred bounded project-area extract</h3>
            <label>
              Requested output cell size (metres)
              <input
                type="number"
                min="0.1"
                step="0.1"
                value={cellSize}
                disabled={Boolean(activeOperation)}
                title={lockTitle}
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onChange={(event) => changeCellSize(event.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={advancedMaximum}
                disabled={Boolean(activeOperation)}
                title={lockTitle}
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onChange={(event) => changeAdvancedMaximum(event.target.checked)}
              />
              Permit an explicitly confirmed plan up to the 4,000,000-cell import ceiling
            </label>
            <Row>
              <button
                type="button"
                disabled={Boolean(activeOperation)}
                title={lockTitle}
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onClick={createIntent}
              >
                Create extract intent
              </button>
            </Row>
          </>
        ) : null}
        {intent ? (
          <Notice>
            <strong>
              {prepared
                ? 'Prepared extract confirmation required.'
                : 'Export preparation approval required.'}
            </strong>{' '}
            Original AOI {intent.aoi.west}, {intent.aoi.south}, {intent.aoi.east},{' '}
            {intent.aoi.north}; output {intent.outputCrs}; target {intent.requestedCellSizeMetres}{' '}
            m; requested maximum {intent.width} × {intent.height}; response cap{' '}
            {intent.maximumResponseBytes.toLocaleString()} bytes; bilinear server-side
            projection/resampling.
            {prepared ? (
              <>
                {' '}
                Server-normalized extent {prepared.extent.west}, {prepared.extent.south},{' '}
                {prepared.extent.east}, {prepared.extent.north}; actual spacing{' '}
                {prepared.actualCellSize[0].toPrecision(10)} ×{' '}
                {prepared.actualCellSize[1].toPrecision(10)} m; actual {prepared.width} ×{' '}
                {prepared.height} = {prepared.totalCells.toLocaleString()} cells; scale{' '}
                {prepared.scale ?? 'not applicable'}. {prepared.warnings.join(' ')}
              </>
            ) : (
              <> No TIFF request will occur until a prepared contract is displayed and confirmed.</>
            )}
          </Notice>
        ) : null}
        {publishedSelection ? (
          <Notice>
            <strong>Complete-product confirmation required.</strong>{' '}
            {publishedSelection.product.title}; {publishedSelection.preflight.width} ×{' '}
            {publishedSelection.preflight.height} ={' '}
            {publishedSelection.preflight.totalCells.toLocaleString()} cells;{' '}
            {publishedSelection.preflight.declaredBytes.toLocaleString()} declared bytes; approved
            final origin {publishedSelection.preflight.finalOrigin}. No reprojection, resampling,
            archive extraction, or mosaic will occur.
          </Notice>
        ) : null}
        {candidate && project.terrainLayers.length > 0 ? (
          <Notice>
            <strong>Existing-terrain replacement acknowledgement required.</strong> This replaces{' '}
            {
              project.terrainLayers.filter(
                (layer) => layer.provenance.classification === 'Imported',
              ).length
            }{' '}
            Imported and{' '}
            {
              project.terrainLayers.filter((layer) => layer.provenance.classification === 'Derived')
                .length
            }{' '}
            Derived terrain layers, {project.terrainAcquisitions.length} acquisition records, and{' '}
            {project.terrainVerifications.length} verification records. Active layer:{' '}
            {project.terrainLayers.find((layer) => layer.id === project.activeTerrainLayerId)
              ?.name ?? 'none'}
            . Parcels, observations, notes, work items, and attachment metadata remain. Existing
            coordinates must be spatially compatible.
            <label>
              <input
                type="checkbox"
                checked={replacementAcknowledged}
                disabled={Boolean(activeOperation)}
                title={lockTitle}
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onChange={(event) => {
                  if (operationRef.current) {
                    setStatus(
                      `Replacement acknowledgement is locked while ${operationLabel(operationRef.current.kind)} is active. Cancel or wait for it to finish.`,
                    );
                    return;
                  }
                  setAcknowledgedReplacementKey(event.target.checked ? replacementKey : null);
                }}
              />
              I explicitly approve replacing the listed terrain and linked USGS history for this
              exact project revision and acquisition candidate.
            </label>
          </Notice>
        ) : null}
        {candidate ? (
          <Row>
            {publishedSelection ? (
              <button
                type="button"
                disabled={
                  Boolean(activeOperation) ||
                  (project.terrainLayers.length > 0 && !replacementAcknowledged)
                }
                title={
                  activeOperation
                    ? lockTitle
                    : project.terrainLayers.length > 0 && !replacementAcknowledged
                      ? 'Acknowledge the exact existing-terrain replacement impact first.'
                      : undefined
                }
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onClick={() => void acquireProduct()}
              >
                Confirm complete published GeoTIFF
              </button>
            ) : candidate.kind === 'extract-intent' ? (
              <button
                type="button"
                disabled={Boolean(activeOperation)}
                title={lockTitle}
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onClick={() => void prepareIntent()}
              >
                Approve export preparation
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  Boolean(activeOperation) ||
                  (project.terrainLayers.length > 0 && !replacementAcknowledged)
                }
                title={
                  activeOperation
                    ? lockTitle
                    : project.terrainLayers.length > 0 && !replacementAcknowledged
                      ? 'Acknowledge the exact existing-terrain replacement impact first.'
                      : undefined
                }
                aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
                onClick={() => void acquire()}
              >
                Confirm prepared extract and download TIFF
              </button>
            )}
          </Row>
        ) : null}
        <h3>Optional EPQS point verification</h3>
        <p>EPQS is an interpolated reference only. It never changes terrain or fills cells.</p>
        <p>
          Retained verification source:{' '}
          {importedSource ? `Imported: ${importedSource.name}` : 'Unavailable — no Imported source'}
          .
        </p>
        <Grid>
          <label>
            Longitude
            <input
              value={epqs.longitude}
              disabled={Boolean(activeOperation)}
              title={lockTitle}
              aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
              onChange={(event) => changeEpqsInput('longitude', event.target.value)}
            />
          </label>
          <label>
            Latitude
            <input
              value={epqs.latitude}
              disabled={Boolean(activeOperation)}
              title={lockTitle}
              aria-describedby={activeOperation ? 'usgs-operation-lock' : undefined}
              onChange={(event) => changeEpqsInput('latitude', event.target.value)}
            />
          </label>
        </Grid>
        <Row>
          <button
            type="button"
            disabled={!importedSource || Boolean(activeOperation)}
            title={
              !importedSource
                ? 'An Imported terrain source is required.'
                : activeOperation
                  ? `Wait for ${operationLabel(activeOperation.kind)} or cancel it first.`
                  : undefined
            }
            onClick={() => void verify()}
          >
            Verify point with USGS
          </button>
        </Row>
      </Dialog>
    </Backdrop>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'USGS operation failed.';
}

function candidateIdentifier(candidate: UsgsCandidate): string | null {
  if (!candidate) return null;
  if (candidate.kind === 'product-preflight') return candidate.product.id;
  if (candidate.kind === 'extract-intent') return candidate.intent.id;
  return candidate.prepared.id;
}

function operationLabel(kind: UsgsOperationKind): string {
  return (
    {
      'catalog-search': 'catalog search',
      'published-product-preflight': 'published-product preflight',
      'bounded-extract-prepare': 'bounded-extract preparation',
      'bounded-extract-download': 'bounded-extract download',
      'published-product-download': 'published-product download',
      'epqs-verification': 'EPQS verification',
    } as const
  )[kind];
}
