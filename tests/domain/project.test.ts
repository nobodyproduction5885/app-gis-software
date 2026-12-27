import { describe, expect, it, vi } from 'vitest';
import {
  createGapInterpolationResult,
  gapInterpolationTargetId,
  interpolateMissingElevations,
} from '../../src/domain/analysis';
import * as interpolationCore from '../../src/domain/interpolationCore';
import {
  FOUR_NEIGHBOR_MEAN_METHOD_ID,
  NEAREST_VALID_CELL_METHOD_ID,
  interpolationMethodDerivedIdentity,
  interpolationAvailability,
  normalizeInterpolationMethodRequest,
} from '../../src/domain/interpolationMethods';
import { fingerprintText } from '../../src/domain/provenance';
import {
  createEmptyLandProject,
  createLandProject,
  projectWithChanges,
} from '../../src/domain/project';
import {
  createAttachmentMetadata,
  createNote,
  createObservation,
  createWorkItem,
} from '../../src/domain/records';
import {
  cloneTerrainDataset,
  createTerrainDataset,
  type TerrainDataset,
} from '../../src/domain/terrain';
import { terrainResultContentFingerprint } from '../../src/domain/terrainContentFingerprint';
import { createProjectFixture, FIXED_TIME } from '../helpers/projectFixture';

describe('land project domain', () => {
  it('uses injected IDs and clocks and never seeds records', () => {
    const project = createEmptyLandProject('Empty property', '', {
      id: () => 'project-injected',
      clock: () => FIXED_TIME,
    });
    expect(project).toMatchObject({
      id: 'project-injected',
      schemaVersion: 6,
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
      activeTerrainLayerId: null,
      terrainLayers: [],
      parcels: [],
      operationalFeatureLayers: [],
      operationalFeatures: [],
      observations: [],
      notes: [],
      workItems: [],
      attachments: [],
    });
  });

  it('deeply copies and freezes caller-owned project records and terrain', () => {
    const fixture = createProjectFixture();
    const callerParcels = [...fixture.parcels];
    const callerSettings = { verticalExaggeration: 2, selectedParcelId: 'parcel-north' };
    const project = createLandProject({
      ...fixture,
      parcels: callerParcels,
      settings: callerSettings,
    });

    expect(() => ((project.parcels[0].polygon[0] as number[])[0] = 0)).toThrow(TypeError);
    expect(() => ((project.notes[0].tags as string[])[0] = 'changed')).toThrow(TypeError);
    expect(() => ((project.terrainLayers[0].elevations as number[])[0] = 99)).toThrow(TypeError);
    expect(() => {
      (project.settings as { verticalExaggeration: number }).verticalExaggeration = 5;
    }).toThrow(TypeError);
    expect(callerParcels).not.toBe(project.parcels);
    expect(Object.isFrozen(callerParcels)).toBe(false);
    expect(Object.isFrozen(callerSettings)).toBe(false);
    expect(callerSettings.verticalExaggeration).toBe(2);
  });

  it('rejects duplicate IDs across collections and missing record links', () => {
    const fixture = createProjectFixture();
    expect(() =>
      createLandProject({
        ...fixture,
        notes: [{ ...fixture.notes[0], id: fixture.parcels[0].id }],
      }),
    ).toThrow('Duplicate ID');
    expect(() =>
      createLandProject({
        ...fixture,
        notes: [{ ...fixture.notes[0], parcelId: 'missing-parcel' }],
      }),
    ).toThrow('links to missing parcel');
  });

  it('updates timestamps through an injected clock without mutating the source', () => {
    const source = createProjectFixture();
    const updated = projectWithChanges(
      source,
      { description: 'Updated description' },
      () => '2026-07-28T00:00:00.000Z',
    );
    expect(updated.updatedAt).toBe('2026-07-28T00:00:00.000Z');
    expect(updated.description).toBe('Updated description');
    expect(source.description).toBe('Deterministic persistence fixture');
  });

  it('structurally shares immutable terrain and unchanged collections across trusted updates', () => {
    const source = createProjectFixture();
    const sourceLayer = source.terrainLayers[0];
    const elevations = sourceLayer.elevations;
    const noDataMask = sourceLayer.noData.mask;
    const parcels = source.parcels;
    const observations = source.observations;
    let project = source;

    for (let index = 0; index < 100; index += 1) {
      project = projectWithChanges(
        project,
        {
          settings: {
            ...project.settings,
            terrainOpacity: (index % 10) / 10,
            gridVisible: index % 2 === 0,
            wireframe: index % 3 === 0,
            colorRamp: index % 2 === 0 ? 'grayscale' : 'elevation',
            viewMode: index % 2 === 0 ? 'orthographic-2d' : 'perspective-3d',
            inspectorVisible: index % 4 !== 0,
          },
        },
        () => '2026-07-28T00:00:00.000Z',
      );
    }

    expect(project.terrainLayers[0]).toBe(sourceLayer);
    expect(project.terrainLayers[0].elevations).toBe(elevations);
    expect(project.terrainLayers[0].noData.mask).toBe(noDataMask);
    expect(project.terrainLayers).toBe(source.terrainLayers);
    expect(project.parcels).toBe(parcels);
    expect(project.observations).toBe(observations);

    const selected = projectWithChanges(
      project,
      { settings: { ...project.settings, selectedParcelId: null } },
      () => '2026-07-28T00:00:01.000Z',
    );
    const active = projectWithChanges(
      selected,
      { activeTerrainLayerId: 'terrain-source' },
      () => '2026-07-28T00:00:02.000Z',
    );
    expect(selected.terrainLayers).toBe(project.terrainLayers);
    expect(active.terrainLayers).toBe(project.terrainLayers);
    expect(active.terrainLayers[0].elevations).toBe(elevations);
    expect(active.id).toBe(source.id);
    expect(active.createdAt).toBe(source.createdAt);
  });

  it('does not rerun exact interpolation for ordinary non-terrain project edits', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const derived = interpolateMissingElevations(source, {
      generatedAt: '2026-08-15T00:00:00.000Z',
    }).dataset;
    const project = projectWithTerrainLayers(base, [source, derived], derived.id);
    const core = vi.spyOn(interpolationCore, 'interpolateElevationArrays');

    const updated = projectWithChanges(
      project,
      {
        description: 'Ordinary edit',
        notes: project.notes,
        parcels: project.parcels,
        settings: {
          ...project.settings,
          selectedParcelId: null,
          viewMode: 'orthographic-2d',
        },
      },
      () => '2026-08-15T00:01:00.000Z',
    );

    expect(updated.terrainLayers).toBe(project.terrainLayers);
    expect(core).not.toHaveBeenCalled();
    core.mockRestore();
  });

  it('copies only a newly added terrain while retaining validated existing layer identities', () => {
    const source = createProjectFixture();
    const callerDerived = cloneTerrainDataset({
      ...source.terrainLayers[1],
      id: 'terrain-derived-copy',
      name: 'Caller-owned new terrain',
      source: {
        ...source.terrainLayers[1].source,
        filename: 'derived:terrain-derived-copy',
        fingerprint: 'fnv1a64:derived-copy',
      },
    });
    const updated = projectWithChanges(
      source,
      {
        terrainLayers: [...source.terrainLayers, callerDerived],
        activeTerrainLayerId: callerDerived.id,
      },
      () => '2026-07-28T00:00:00.000Z',
    );

    expect(updated.terrainLayers[0]).toBe(source.terrainLayers[0]);
    expect(updated.terrainLayers[1]).toBe(source.terrainLayers[1]);
    expect(updated.terrainLayers[2]).not.toBe(callerDerived);
    expect(updated.terrainLayers[2].elevations).not.toBe(callerDerived.elevations);
    expect(updated.terrainLayers[0].elevations).toBe(source.terrainLayers[0].elevations);
  });

  it('accepts truthful legacy Derived provenance without inventing preview evidence', () => {
    const { project } = preV05FourNeighborProject();
    const provenance = project.terrainLayers[1].provenance;
    expect(provenance.classification).toBe('Derived');
    if (provenance.classification !== 'Derived') throw new Error('Expected Derived fixture.');
    expect(provenance.method).toEqual({
      name: 'iterative-four-neighbor-mean',
      version: '1.0.0',
      parameters: { maxIterations: 25, minimumNeighbors: 2 },
    });
    expect(provenance).not.toHaveProperty('sourceFingerprint');
    expect(provenance).not.toHaveProperty('resultContentFingerprint');
    expect(provenance).not.toHaveProperty('changedCellCount');
    expect(provenance).not.toHaveProperty('unresolvedCellCount');
  });

  it('loads current and pre-v0.5 four-neighbor results at the exact work ceiling', () => {
    const current = boundedFourNeighborProject(25_000, 1_000, false);
    const legacy = boundedFourNeighborProject(25_000, 1_000, true);

    expect(current.project.terrainLayers[1]).toEqual(current.derived);
    expect(legacy.project.terrainLayers[1]).toEqual(legacy.derived);
    expect(legacy.derived.provenance).not.toHaveProperty('sourceFingerprint');
  });

  it.each([
    ['current', false],
    ['pre-v0.5', true],
  ])(
    'rejects an over-budget %s four-neighbor result before exact recomputation',
    (_label, legacy) => {
      expect(() => boundedFourNeighborProject(25_005, 1_000, legacy)).toThrow(
        /iterative-four-neighbor-mean@1\.0\.0.*25,005 cells.*1,000 maximum passes.*25,005,000 cell passes.*25,000,000/s,
      );
    },
  );

  it('returns the same over-budget decision for preview availability and project validation', () => {
    const { base, source, derived } = boundedFourNeighborLayers(25_005, 1_000, false);
    const availability = interpolationAvailability(source, FOUR_NEIGHBOR_MEAN_METHOD_ID, {
      maxIterations: 1_000,
      minimumNeighbors: 1,
    });
    let projectMessage = '';
    try {
      projectWithTerrainLayers(base, [source, derived], derived.id);
    } catch (error) {
      projectMessage = error instanceof Error ? error.message : String(error);
    }
    expect(availability.status).toBe('unavailable');
    expect(availability.reason).toBe(projectMessage);
  });

  it('rejects a raw project that relabels Derived source bytes as Imported provenance', () => {
    const base = createProjectFixture();
    const derived = base.terrainLayers[1];
    const relabeled = {
      ...derived,
      provenance: { classification: 'Imported', warnings: [], limitations: [] },
    } as TerrainDataset;
    expect(() =>
      createLandProject({
        ...base,
        terrainLayers: [base.terrainLayers[0], relabeled],
        activeTerrainLayerId: relabeled.id,
      }),
    ).toThrow('must agree on Derived identity');
  });

  it('compares known lineage CRS by normalized identifier and requires exact unit values', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const legacy = base.terrainLayers[1];
    const compatible = recreateDerived(legacy, {
      crs: {
        status: 'known',
        value: {
          identifier: ' epsg:32615 ',
          name: 'Equivalent legacy description',
          raw: { citation: 'Different non-authoritative raw metadata.' },
        },
      },
      horizontalUnits: source.horizontalUnits,
      elevationUnits: source.elevationUnits,
    });
    expect(
      projectWithTerrainLayers(base, [source, compatible], compatible.id).terrainLayers[1],
    ).toEqual(compatible);

    const wrongCrs = recreateDerived(legacy, {
      crs: { status: 'known', value: { identifier: 'EPSG:32616' } },
    });
    expect(() => projectWithTerrainLayers(base, [source, wrongCrs], wrongCrs.id)).toThrow(
      'incompatible with the project spatial reference',
    );

    const wrongUnits = recreateDerived(legacy, {
      elevationUnits: { status: 'known', value: { code: 'foot', label: 'feet' } },
    });
    expect(() => projectWithTerrainLayers(base, [source, wrongUnits], wrongUnits.id)).toThrow(
      'elevation units does not match',
    );

    const falseHorizontalLabel = recreateDerived(legacy, {
      horizontalUnits: { status: 'known', value: { code: 'metre', label: 'feet' } },
    });
    expect(() =>
      projectWithTerrainLayers(base, [source, falseHorizontalLabel], falseHorizontalLabel.id),
    ).toThrow('horizontal units does not match');

    const falseElevationLabel = recreateDerived(legacy, {
      elevationUnits: { status: 'known', value: { code: 'metre', label: 'feet' } },
    });
    expect(() =>
      projectWithTerrainLayers(base, [source, falseElevationLabel], falseElevationLabel.id),
    ).toThrow('elevation units does not match');
  });

  it.each([
    ['iterative-four-neighbor-mean', undefined],
    [NEAREST_VALID_CELL_METHOD_ID, { maximumDistanceCells: null }],
  ])('accepts complete semantically validated %s provenance', (methodId, methodParameters) => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const result = interpolateMissingElevations(source, {
      methodId: methodId as 'iterative-four-neighbor-mean' | 'nearest-valid-cell',
      ...(methodParameters ? { methodParameters } : {}),
      generatedAt: '2026-08-12T00:01:00.000Z',
    });
    const project = projectWithTerrainLayers(base, [source, result.dataset], result.dataset.id);
    expect(project.terrainLayers[1]).toEqual(result.dataset);
    const provenance = result.dataset.provenance;
    if (provenance.classification !== 'Derived') throw new Error('Expected Derived result.');
    expect(provenance.resultContentFingerprint).toBe(
      terrainResultContentFingerprint(
        result.dataset.width,
        result.dataset.height,
        result.dataset.elevations,
        result.dataset.noData.mask,
      ),
    );
  });

  it.each([
    [FOUR_NEIGHBOR_MEAN_METHOD_ID, undefined],
    [NEAREST_VALID_CELL_METHOD_ID, { maximumDistanceCells: null }],
  ])(
    'rejects %s when exactly one newly filled elevation is forged with all claims preserved',
    (methodId, methodParameters) => {
      const base = createProjectFixture();
      const source = base.terrainLayers[0];
      const derived = interpolateMissingElevations(source, {
        methodId,
        ...(methodParameters ? { methodParameters } : {}),
        generatedAt: '2026-08-12T00:01:00.000Z',
      }).dataset;
      const filledIndex = source.noData.mask.findIndex(
        (missing, index) => missing && !derived.noData.mask[index],
      );
      expect(filledIndex).toBeGreaterThanOrEqual(0);
      const hostile = recreateDerived(derived, {
        elevations: derived.elevations.map((value, index) =>
          index === filledIndex ? value + 0.25 : value,
        ),
      });

      expect(() => projectWithTerrainLayers(base, [source, hostile], hostile.id)).toThrow(
        `result elevation differs at cell ${filledIndex}`,
      );
    },
  );

  it('rejects pre-v0.5 four-neighbor when one newly filled elevation is forged', () => {
    const { base, source, derived } = preV05FourNeighborProject();
    const filledIndex = source.noData.mask.findIndex(
      (missing, index) => missing && !derived.noData.mask[index],
    );
    const hostile = recreateDerived(derived, {
      elevations: derived.elevations.map((value, index) =>
        index === filledIndex ? value - 0.5 : value,
      ),
    });
    expect(() => projectWithTerrainLayers(base, [source, hostile], hostile.id)).toThrow(
      `result elevation differs at cell ${filledIndex}`,
    );
  });

  it('rejects an altered result mask even when the stored content fingerprint is unchanged', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const derived = interpolateMissingElevations(source, {
      generatedAt: '2026-08-12T00:01:00.000Z',
    }).dataset;
    const filledIndex = source.noData.mask.findIndex(
      (missing, index) => missing && !derived.noData.mask[index],
    );
    const hostile = recreateDerived(derived, {
      elevations: derived.elevations.map((value, index) =>
        index === filledIndex ? Number.NaN : value,
      ),
      noData: {
        ...derived.noData,
        mask: derived.noData.mask.map((missing, index) => index === filledIndex || missing),
      },
    });
    expect(() => projectWithTerrainLayers(base, [source, hostile], hostile.id)).toThrow(
      'provenance counts contradict its masks',
    );
  });

  it(
    'validates an exact nearest-valid result at the one-million-cell method ceiling',
    { timeout: 30_000 },
    () => {
      const base = createProjectFixture();
      const template = base.terrainLayers[0];
      const cellCount = 1_000_000;
      const elevations = new Array<number>(cellCount).fill(10);
      const mask = new Array<boolean>(cellCount).fill(false);
      elevations[cellCount - 1] = Number.NaN;
      mask[cellCount - 1] = true;
      const source = createTerrainDataset({
        ...template,
        id: 'terrain-million-cell-source',
        name: 'Million-cell validation source',
        source: {
          ...template.source,
          fingerprint: 'fnv1a64:1000000000000000',
        },
        width: 1_000,
        height: 1_000,
        elevations,
        noData: { mask, sourceValue: -9999 },
      });
      const request = { methodId: NEAREST_VALID_CELL_METHOD_ID } as const;
      const completed = interpolationCore.interpolateElevationArrays(
        source.width,
        source.height,
        source.elevations,
        source.noData.mask,
        request,
      );
      const derived = createGapInterpolationResult(source, completed, {
        ...request,
        generatedAt: '2026-08-12T00:01:00.000Z',
      }).dataset;
      const startedAt = performance.now();
      const project = projectWithTerrainLayers(base, [source, derived], derived.id);
      const validationMilliseconds = performance.now() - startedAt;

      expect(project.terrainLayers[1].id).toBe(derived.id);
      expect(project.terrainLayers[1].elevations[cellCount - 1]).toBe(10);
      expect(validationMilliseconds).toBeLessThan(15_000);
    },
  );

  it('rejects missing Derived sources and two- or multi-layer cycles', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const missing = legacyDerivedLike(source, 'legacy-missing', ['absent-source']);
    expect(() => projectWithTerrainLayers(base, [source, missing], missing.id)).toThrow(
      'links to missing source terrain',
    );

    const cycleA = legacyDerivedLike(source, 'legacy-cycle-a', ['legacy-cycle-b']);
    const cycleB = legacyDerivedLike(source, 'legacy-cycle-b', ['legacy-cycle-a']);
    expect(() => projectWithTerrainLayers(base, [cycleA, cycleB], cycleA.id)).toThrow(
      'lineage contains a cycle',
    );

    const cycleC = legacyDerivedLike(source, 'legacy-cycle-c', ['legacy-cycle-d']);
    const cycleD = legacyDerivedLike(source, 'legacy-cycle-d', ['legacy-cycle-e']);
    const cycleE = legacyDerivedLike(source, 'legacy-cycle-e', ['legacy-cycle-c']);
    expect(() => projectWithTerrainLayers(base, [cycleC, cycleD, cycleE], cycleC.id)).toThrow(
      'lineage contains a cycle',
    );
  });

  it('rejects supported interpolation sourced from a Derived layer', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const legacy = legacyDerivedLike(source, 'legacy-intermediate', [source.id]);
    const chained = createTerrainDataset({
      ...legacy,
      id: 'supported-derived-chain',
      source: {
        ...legacy.source,
        fingerprint: 'fnv1a64:3333333333333333',
      },
      provenance: {
        classification: 'Derived',
        sourceLayerIds: [legacy.id],
        method: {
          name: 'iterative-four-neighbor-mean',
          version: '1.0.0',
          parameters: { maxIterations: 25, minimumNeighbors: 2 },
        },
        units: 'metres',
        generatedAt: '2026-08-12T00:02:00.000Z',
        warnings: [],
        limitations: [],
      },
    });
    expect(() => projectWithTerrainLayers(base, [source, legacy, chained], chained.id)).toThrow(
      'must use an Imported source terrain',
    );
  });

  it.each([
    [
      'false source fingerprint',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          provenance: completeProvenance(derived, {
            sourceFingerprint: 'fnv1a64:9999999999999999',
          }),
        }),
      'source fingerprint',
    ],
    [
      'false result-content fingerprint',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          provenance: completeProvenance(derived, {
            resultContentFingerprint: 'fnv1a64:9999999999999999',
          }),
        }),
      'result-content fingerprint',
    ],
    [
      'changed count contradicting masks',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          provenance: completeProvenance(derived, { changedCellCount: 0 }),
        }),
      'counts contradict',
    ],
    [
      'unresolved count contradicting masks',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          provenance: completeProvenance(derived, { unresolvedCellCount: 1 }),
        }),
      'counts contradict',
    ],
    [
      'modified valid source value',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          elevations: derived.elevations.map((value, index) => (index === 0 ? value + 1 : value)),
        }),
      'modified valid source cell',
    ],
    [
      'valid source cell changed to no-data',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          elevations: derived.elevations.map((value, index) => (index === 0 ? Number.NaN : value)),
          noData: {
            ...derived.noData,
            mask: derived.noData.mask.map((missing, index) => index === 0 || missing),
          },
        }),
      'changed valid source cell',
    ],
  ])('rejects complete provenance with %s', (_label, mutate, message) => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const derived = interpolateMissingElevations(source, {
      generatedAt: '2026-08-12T00:01:00.000Z',
    }).dataset;
    const hostile = mutate(derived);
    expect(() => projectWithTerrainLayers(base, [source, hostile], hostile.id)).toThrow(message);
  });

  it.each([
    [
      'a false deterministic identity fingerprint',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          source: { ...derived.source, fingerprint: 'fnv1a64:9999999999999999' },
        }),
      'identity fingerprint is false',
    ],
    [
      'a modified valid source value',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          elevations: derived.elevations.map((value, index) => (index === 0 ? value + 1 : value)),
        }),
      'modified valid source cell',
    ],
    [
      'a valid source cell changed to no-data',
      (derived: TerrainDataset) =>
        recreateDerived(derived, {
          elevations: derived.elevations.map((value, index) => (index === 0 ? Number.NaN : value)),
          noData: {
            ...derived.noData,
            mask: derived.noData.mask.map((missing, index) => index === 0 || missing),
          },
        }),
      'changed valid source cell',
    ],
  ])('rejects pre-v0.5 four-neighbor provenance with %s', (_label, mutate, message) => {
    const { base, source, derived } = preV05FourNeighborProject();
    const hostile = mutate(derived);
    expect(() => projectWithTerrainLayers(base, [source, hostile], hostile.id)).toThrow(message);
  });

  it('rejects a pre-v0.5 four-neighbor result relinked to a different source identity', () => {
    const { base, source, derived } = preV05FourNeighborProject();
    const alternateSource = createTerrainDataset({
      ...source,
      id: 'terrain-source-alternate',
    });
    const relinked = recreateDerived(derived, {
      provenance: provenanceWithoutEvidence(derived, {
        sourceLayerIds: [alternateSource.id],
      }),
    });
    expect(() => projectWithTerrainLayers(base, [alternateSource, relinked], relinked.id)).toThrow(
      'identity fingerprint is false',
    );
  });

  it('validates supplied legacy evidence without inventing absent fields', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const legacy = base.terrainLayers[1];
    const legacyWithPartialEvidence = recreateDerived(legacy, {
      provenance: completeProvenance(legacy, {
        sourceFingerprint: source.source.fingerprint,
        changedCellCount: 1,
      }),
    });
    expect(
      projectWithTerrainLayers(base, [source, legacyWithPartialEvidence], legacy.id)
        .terrainLayers[1],
    ).toEqual(legacyWithPartialEvidence);

    const falsePartialEvidence = recreateDerived(legacy, {
      provenance: completeProvenance(legacy, {
        sourceFingerprint: 'fnv1a64:9999999999999999',
      }),
    });
    expect(() => projectWithTerrainLayers(base, [source, falsePartialEvidence], legacy.id)).toThrow(
      'source fingerprint',
    );
  });

  it.each([
    'sourceFingerprint',
    'resultContentFingerprint',
    'changedCellCount',
    'unresolvedCellCount',
  ] as const)('rejects supported-method provenance missing %s', (missingField) => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const derived = interpolateMissingElevations(source, {
      generatedAt: '2026-08-12T00:01:00.000Z',
    }).dataset;
    const partialProvenance = { ...completeProvenance(derived) };
    delete partialProvenance[missingField];
    const partial = recreateDerived(derived, { provenance: partialProvenance });
    expect(() => projectWithTerrainLayers(base, [source, partial], partial.id)).toThrow(
      'requires complete v0.5 provenance evidence',
    );
  });

  it('rejects nearest-valid-cell provenance with all v0.5 evidence absent', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const current = interpolateMissingElevations(source, {
      methodId: NEAREST_VALID_CELL_METHOD_ID,
      methodParameters: { maximumDistanceCells: null },
      generatedAt: '2026-08-12T00:01:00.000Z',
    }).dataset;
    const withoutEvidence = recreateDerived(current, {
      provenance: provenanceWithoutEvidence(current),
    });
    expect(() =>
      projectWithTerrainLayers(base, [source, withoutEvidence], withoutEvidence.id),
    ).toThrow('requires complete v0.5 provenance evidence');
  });

  it.each([
    ['source fingerprint only', ['sourceFingerprint']],
    ['both fingerprints', ['sourceFingerprint', 'resultContentFingerprint']],
    ['both counts', ['changedCellCount', 'unresolvedCellCount']],
  ] as const)('rejects supported-method partial evidence containing %s', (_label, fields) => {
    const { base, source, derived } = preV05FourNeighborProject();
    const current = interpolateMissingElevations(source, {
      generatedAt: '2026-08-12T00:01:00.000Z',
    }).dataset;
    if (current.provenance.classification !== 'Derived') throw new Error('Expected Derived.');
    const partial = Object.fromEntries(
      fields.map((field) => [field, current.provenance[field]]),
    ) as Record<string, unknown>;
    const hostile = recreateDerived(derived, {
      provenance: provenanceWithoutEvidence(derived, partial),
    });
    expect(() => projectWithTerrainLayers(base, [source, hostile], hostile.id)).toThrow(
      'requires complete v0.5 provenance evidence',
    );
  });

  it('rejects non-normalized supported-method parameters', () => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const derived = interpolateMissingElevations(source, {
      generatedAt: '2026-08-12T00:01:00.000Z',
    }).dataset;

    const nonNormalized = recreateDerived(derived, {
      provenance: completeProvenance(derived, {
        method: {
          name: 'iterative-four-neighbor-mean',
          version: '1.0.0',
          parameters: { maxIterations: 25 },
        },
      }),
    });
    expect(() => projectWithTerrainLayers(base, [source, nonNormalized], nonNormalized.id)).toThrow(
      'exact normalized registry parameters',
    );
  });

  it.each([
    [
      'an unknown method',
      { name: 'invented-interpolation', version: '1.0.0' },
      'uses unsupported method',
    ],
    [
      'a future registry version',
      { name: 'iterative-four-neighbor-mean', version: '2.0.0' },
      'uses unsupported method version',
    ],
  ])('rejects supported Derived provenance with %s', (_label, methodChange, message) => {
    const base = createProjectFixture();
    const source = base.terrainLayers[0];
    const derived = interpolateMissingElevations(source, {
      generatedAt: '2026-08-12T00:01:00.000Z',
    }).dataset;
    if (derived.provenance.classification !== 'Derived') throw new Error('Expected Derived.');
    const hostile = recreateDerived(derived, {
      provenance: completeProvenance(derived, {
        method: { ...derived.provenance.method, ...methodChange },
      }),
    });
    expect(() => projectWithTerrainLayers(base, [source, hostile], hostile.id)).toThrow(message);
  });
});

function projectWithTerrainLayers(
  base: ReturnType<typeof createProjectFixture>,
  terrainLayers: readonly TerrainDataset[],
  activeTerrainLayerId: string,
) {
  return createLandProject({ ...base, terrainLayers, activeTerrainLayerId });
}

function legacyDerivedLike(
  source: TerrainDataset,
  id: string,
  sourceLayerIds: readonly string[],
): TerrainDataset {
  return createTerrainDataset({
    ...source,
    id,
    name: `Legacy ${id}`,
    source: {
      ...source.source,
      filename: `derived:${id}`,
      format: 'derived',
      fingerprint: `fnv1a64:${id.length.toString(16).padStart(16, '0')}`,
    },
    provenance: {
      classification: 'Derived',
      sourceLayerIds,
      method: {
        name: 'orthogonal-neighbor-mean',
        version: '1.0.0',
        parameters: { minimumNeighbors: 2, maxIterations: 8 },
      },
      units: 'metres',
      generatedAt: '2026-07-27T12:01:00.000Z',
      warnings: [],
      limitations: ['Legacy deterministic fixture.'],
    },
  });
}

function recreateDerived(
  terrain: TerrainDataset,
  changes: Partial<Parameters<typeof createTerrainDataset>[0]>,
): TerrainDataset {
  return createTerrainDataset({ ...terrain, ...changes });
}

function preV05FourNeighborProject() {
  const base = createProjectFixture();
  const source = base.terrainLayers[0];
  const current = interpolateMissingElevations(source, {
    generatedAt: '2026-07-27T12:01:00.000Z',
  }).dataset;
  const derived = recreateDerived(current, {
    provenance: provenanceWithoutEvidence(current),
  });
  return {
    base,
    source,
    derived,
    project: projectWithTerrainLayers(base, [source, derived], derived.id),
  };
}

function boundedFourNeighborProject(cellCount: number, maxIterations: number, legacy: boolean) {
  const layers = boundedFourNeighborLayers(cellCount, maxIterations, legacy);
  return {
    ...layers,
    project: projectWithTerrainLayers(
      layers.base,
      [layers.source, layers.derived],
      layers.derived.id,
    ),
  };
}

function boundedFourNeighborLayers(cellCount: number, maxIterations: number, legacy: boolean) {
  const base = createProjectFixture();
  const template = base.terrainLayers[0];
  const height = 5;
  const width = cellCount / height;
  if (!Number.isInteger(width)) throw new Error('Fixture cell count must be divisible by five.');
  const elevations = new Float64Array(cellCount);
  elevations.fill(10);
  elevations[cellCount - 1] = Number.NaN;
  const mask = new Uint8Array(cellCount);
  mask[cellCount - 1] = 1;
  const source = createTerrainDataset({
    ...template,
    id: `bounded-source-${cellCount}-${maxIterations}`,
    name: 'Bounded four-neighbor source',
    source: {
      ...template.source,
      fingerprint: `fnv1a64:${cellCount.toString(16).padStart(16, '0')}`,
    },
    width,
    height,
    elevations: Array.from(elevations),
    noData: { mask: Array.from(mask, Boolean), sourceValue: -9999 },
  });
  const request = normalizeInterpolationMethodRequest(FOUR_NEIGHBOR_MEAN_METHOD_ID, {
    maxIterations,
    minimumNeighbors: 1,
  });
  const completed = interpolationCore.interpolateElevationArrays(width, height, elevations, mask, {
    methodId: FOUR_NEIGHBOR_MEAN_METHOD_ID,
    maxIterations: 1,
    minimumNeighbors: 1,
  });
  const identity = interpolationMethodDerivedIdentity(source.id, request);
  const identityFingerprint = fingerprintText(`${source.source.fingerprint}:${identity}`);
  const resultContentFingerprint = terrainResultContentFingerprint(
    width,
    height,
    completed.elevations,
    completed.mask,
  );
  const fullProvenance = {
    classification: 'Derived' as const,
    sourceLayerIds: [source.id],
    method: {
      name: request.methodId,
      version: request.methodVersion,
      parameters: request.parameters,
    },
    units: 'metres',
    generatedAt: '2026-08-15T00:00:00.000Z',
    sourceFingerprint: source.source.fingerprint,
    resultContentFingerprint,
    changedCellCount: completed.changedCellCount,
    unresolvedCellCount: completed.unresolvedCellCount,
    warnings: [],
    limitations: [],
  };
  const derived = createTerrainDataset({
    ...source,
    id: gapInterpolationTargetId(source, {
      methodId: request.methodId,
      methodParameters: request.parameters,
    }),
    name: 'Bounded four-neighbor result',
    source: {
      ...source.source,
      filename: `derived:${source.id}`,
      format: 'derived',
      fingerprint: identityFingerprint,
    },
    elevations: Array.from(completed.elevations),
    noData: { mask: Array.from(completed.mask, Boolean), sourceValue: -9999 },
    provenance: legacy
      ? {
          classification: fullProvenance.classification,
          sourceLayerIds: fullProvenance.sourceLayerIds,
          method: fullProvenance.method,
          units: fullProvenance.units,
          generatedAt: fullProvenance.generatedAt,
          warnings: fullProvenance.warnings,
          limitations: fullProvenance.limitations,
        }
      : fullProvenance,
  });
  return {
    base,
    source,
    derived,
  };
}

function provenanceWithoutEvidence(
  terrain: TerrainDataset,
  changes: Record<string, unknown> = {},
): Extract<TerrainDataset['provenance'], { readonly classification: 'Derived' }> {
  if (terrain.provenance.classification !== 'Derived') {
    throw new Error('Expected Derived four-neighbor fixture.');
  }
  return {
    classification: 'Derived',
    sourceLayerIds: terrain.provenance.sourceLayerIds,
    method: terrain.provenance.method,
    units: terrain.provenance.units,
    generatedAt: terrain.provenance.generatedAt,
    warnings: terrain.provenance.warnings,
    limitations: terrain.provenance.limitations,
    ...changes,
  } as Extract<TerrainDataset['provenance'], { readonly classification: 'Derived' }>;
}

function completeProvenance(
  terrain: TerrainDataset,
  changes: Record<string, unknown> = {},
): Extract<TerrainDataset['provenance'], { readonly classification: 'Derived' }> {
  if (terrain.provenance.classification !== 'Derived') {
    throw new Error('Expected complete Derived fixture.');
  }
  return { ...terrain.provenance, ...changes } as Extract<
    TerrainDataset['provenance'],
    { readonly classification: 'Derived' }
  >;
}

describe('record validation and linkage metadata', () => {
  const factories = { id: () => 'injected-id', clock: () => FIXED_TIME };

  it('constructs deterministic notes and Observed observations', () => {
    const note = createNote(
      { title: 'Gate', content: 'Closed', occurredAt: FIXED_TIME, tags: ['field'] },
      factories,
    );
    const observation = createObservation(
      {
        observationType: 'wildlife',
        title: 'Tracks',
        content: 'Observed tracks',
        observedAt: FIXED_TIME,
        coordinates: [1, 2],
      },
      factories,
    );
    expect(note.id).toBe('injected-id');
    expect(observation.provenance).toBe('Observed');
    expect(observation.coordinates).toEqual([1, 2]);
  });

  it('enforces work-item status and completion timestamps', () => {
    expect(() =>
      createWorkItem(
        {
          title: 'Done',
          description: '',
          status: 'completed',
          priority: 'normal',
        },
        factories,
      ),
    ).toThrow('completed timestamp');
    expect(
      createWorkItem(
        {
          title: 'Done',
          description: '',
          status: 'completed',
          priority: 'normal',
          completedAt: FIXED_TIME,
        },
        factories,
      ).completedAt,
    ).toBe(FIXED_TIME);
  });

  it('stores attachment metadata without attachment bytes', () => {
    const attachment = createAttachmentMetadata(
      {
        filename: 'field.jpg',
        mediaType: 'image/jpeg',
        byteSize: 42,
        linkedRecord: { type: 'project', id: 'project-fixture' },
      },
      factories,
    );
    expect(attachment).not.toHaveProperty('bytes');
    expect(attachment.byteSize).toBe(42);
  });

  it('accepts attachment links only when declared types match actual record types', () => {
    const fixture = createProjectFixture();
    const validTargets = [
      ['project', fixture.id],
      ['parcel', fixture.parcels[0].id],
      ['note', fixture.notes[0].id],
      ['observation', fixture.observations[0].id],
      ['work-item', fixture.workItems[0].id],
    ] as const;
    expect(
      createLandProject({
        ...fixture,
        attachments: validTargets.map(([type, id], index) => ({
          id: `valid-attachment-${index}`,
          filename: `${type}.txt`,
          mediaType: 'text/plain',
          byteSize: index,
          linkedRecord: { type, id },
          createdAt: FIXED_TIME,
          updatedAt: FIXED_TIME,
        })),
      }).attachments,
    ).toHaveLength(validTargets.length);

    for (const [type, id] of [
      ['note', fixture.parcels[0].id],
      ['parcel', fixture.notes[0].id],
      ['observation', fixture.workItems[0].id],
      ['work-item', fixture.observations[0].id],
      ['project', fixture.notes[0].id],
      ['note', fixture.attachments[0].id],
      ['note', 'missing-record'],
    ] as const) {
      expect(() =>
        createLandProject({
          ...fixture,
          attachments: [
            {
              id: `mismatch-${type}`,
              filename: 'mismatch.txt',
              mediaType: 'text/plain',
              byteSize: 0,
              linkedRecord: { type, id },
              createdAt: FIXED_TIME,
              updatedAt: FIXED_TIME,
            },
          ],
        }),
      ).toThrow(/declares|missing/);
    }
  });
});
