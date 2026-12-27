const SNAP_LABELS = Object.freeze({
  'display-grid': 'Active display-grid intersections',
  'parcel-vertex': 'Existing parcel vertices',
  'selected-source-cell': 'Explicitly selected full-resolution source cell',
});

const MAX_SNAP_TOLERANCE_PIXELS = 48;
const MAX_EVIDENCE_TEXT_LENGTH = 512;
const MAX_PROJECT_COORDINATE_MAGNITUDE = 1e15;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

/**
 * Converts observed DOM and persisted-coordinate state into bounded snap evidence.
 * A checkbox or requested snap kind is deliberately insufficient: the visible
 * marker, a near-but-not-exact pointer, and the committed target must all agree.
 */
export function buildPointerSnapEvidence({
  expectedKind,
  observedCandidate,
  visibleCandidateText,
  rawPointerCoordinate,
  rawPointerClientCoordinate,
  snappedPersistedCoordinate,
  tolerancePixels,
}) {
  const expectedLabel = SNAP_LABELS[expectedKind];
  if (!expectedLabel) throw new Error('Pointer snap evidence requested an unsupported kind.');
  if (!observedCandidate || typeof observedCandidate !== 'object') {
    throw new Error('Pointer snap evidence requires an observed visible candidate marker.');
  }
  if (observedCandidate.kind !== expectedKind) {
    throw new Error(
      `Pointer snap evidence expected ${expectedKind}, but observed ${String(observedCandidate.kind)}.`,
    );
  }
  const candidateId = boundedText(observedCandidate.id, 'candidate ID');
  const candidateCoordinate = boundedCoordinate(
    observedCandidate.projectCoordinate,
    'candidate project coordinate',
  );
  const candidateClientCoordinate = boundedCoordinate(
    observedCandidate.clientCoordinate,
    'candidate client coordinate',
  );
  const rawProject = boundedCoordinate(rawPointerCoordinate, 'raw pointer project coordinate');
  const rawClient = boundedCoordinate(rawPointerClientCoordinate, 'raw pointer client coordinate');
  const persisted = boundedCoordinate(snappedPersistedCoordinate, 'snapped persisted coordinate');
  const candidateText = boundedText(visibleCandidateText, 'visible candidate text');
  if (!candidateText.includes('Snap candidate:') || !candidateText.includes(expectedLabel)) {
    throw new Error('Pointer snap evidence did not observe the expected visible candidate text.');
  }
  if (
    !Number.isFinite(tolerancePixels) ||
    tolerancePixels < 0 ||
    tolerancePixels > MAX_SNAP_TOLERANCE_PIXELS
  ) {
    throw new Error(
      `Pointer snap evidence tolerance must be between 0 and ${MAX_SNAP_TOLERANCE_PIXELS} pixels.`,
    );
  }
  const pointerDistancePixels = Math.hypot(
    candidateClientCoordinate[0] - rawClient[0],
    candidateClientCoordinate[1] - rawClient[1],
  );
  if (!(pointerDistancePixels > 0)) {
    throw new Error('Pointer snap evidence requires a near click, not an exact target click.');
  }
  if (pointerDistancePixels > tolerancePixels + Number.EPSILON * 64) {
    throw new Error('Pointer snap evidence candidate was outside the observed tolerance.');
  }
  if (sameCoordinate(rawProject, candidateCoordinate)) {
    throw new Error('Pointer snap evidence requires the raw project coordinate to change.');
  }
  if (!sameCoordinate(persisted, candidateCoordinate)) {
    throw new Error(
      'Pointer snap evidence persisted coordinate did not equal the observed target.',
    );
  }

  return Object.freeze({
    candidateTypeObserved: expectedKind,
    candidateId,
    candidateCoordinate,
    rawUnsnappedPointerCoordinate: rawProject,
    snappedPersistedCoordinate: persisted,
    tolerancePixels,
    pointerDistancePixels,
    visibleCandidateText: candidateText,
  });
}

/**
 * Binds each pointer observation to the exact closed parcel ring read back from
 * IndexedDB after Save. Draft numeric controls are deliberately not accepted as
 * persistence evidence.
 */
export function bindPointerSnapsToPersistedParcelRing({
  parcelName,
  persistedRing,
  snapObservations,
}) {
  const name = boundedText(parcelName, 'parcel name');
  if (!Array.isArray(snapObservations) || snapObservations.length < 3) {
    throw new Error(`Pointer snap evidence for ${name} requires at least three observations.`);
  }
  if (!Array.isArray(persistedRing) || persistedRing.length !== snapObservations.length + 1) {
    throw new Error(
      `Persisted parcel ring for ${name} must contain every observed vertex plus closure.`,
    );
  }
  const ring = persistedRing.map((coordinate, index) =>
    boundedCoordinate(coordinate, `${name} persisted ring coordinate ${index + 1}`),
  );
  if (!sameCoordinate(ring[0], ring.at(-1))) {
    throw new Error(`Persisted parcel ring for ${name} is not exactly closed.`);
  }

  const bound = snapObservations.map((observation, index) => {
    if (!observation || typeof observation !== 'object' || Array.isArray(observation)) {
      throw new Error(`Pointer snap observation ${index + 1} for ${name} is invalid.`);
    }
    return buildPointerSnapEvidence({
      ...observation,
      snappedPersistedCoordinate: ring[index],
    });
  });
  return Object.freeze(bound);
}

/** Fails closed unless every persistence transition retains the same parcel geometry hash. */
export function buildParcelGeometryLifecycleEvidence({
  resultingGeometrySha256,
  offlineReopenGeometrySha256,
  bundleImportGeometrySha256,
  restoredReopenGeometrySha256,
}) {
  const resulting = sha256(resultingGeometrySha256, 'resulting graphical parcel geometry');
  const transitions = Object.freeze({
    offlineReopenGeometrySha256: sha256(
      offlineReopenGeometrySha256,
      'offline reopen parcel geometry',
    ),
    bundleImportGeometrySha256: sha256(bundleImportGeometrySha256, 'bundle import parcel geometry'),
    restoredReopenGeometrySha256: sha256(
      restoredReopenGeometrySha256,
      'restored reopen parcel geometry',
    ),
  });
  for (const [stage, actual] of Object.entries(transitions)) {
    if (actual !== resulting) {
      throw new Error(
        `${stage} did not preserve graphical parcel geometry (${resulting} != ${actual}).`,
      );
    }
  }
  return Object.freeze({
    resultingGeometrySha256: resulting,
    ...transitions,
  });
}

function boundedText(value, label) {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_EVIDENCE_TEXT_LENGTH) {
    throw new Error(`Pointer snap evidence ${label} must be bounded non-empty text.`);
  }
  return value;
}

function boundedCoordinate(value, label) {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    value.some(
      (entry) => !Number.isFinite(entry) || Math.abs(entry) > MAX_PROJECT_COORDINATE_MAGNITUDE,
    )
  ) {
    throw new Error(`Pointer snap evidence ${label} must contain two bounded finite numbers.`);
  }
  return Object.freeze([value[0], value[1]]);
}

function sha256(value, label) {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

function sameCoordinate(first, second) {
  return first[0] === second[0] && first[1] === second[1];
}
