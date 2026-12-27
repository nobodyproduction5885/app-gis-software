import { describe, expect, it } from 'vitest';
import {
  createTerrainDataset,
  TERRAIN_SURFACE_DIMENSIONS_ERROR,
  type TerrainDatasetInput,
} from '../../src/domain/terrain';
import { terrainResultContentFingerprint } from '../../src/domain/terrainContentFingerprint';

function expectMutationRejected(mutation: () => void): void {
  expect(mutation).toThrow(TypeError);
}

describe('terrain runtime immutability', () => {
  it('fingerprints canonical result content deterministically with intentional zero and mask semantics', () => {
    const positiveZero = terrainResultContentFingerprint(
      2,
      2,
      [0, 4, Number.NaN, 8],
      [false, false, true, false],
    );
    expect(
      terrainResultContentFingerprint(2, 2, [0, 4, 12345, 8], [false, false, true, false]),
    ).toBe(positiveZero);
    expect(
      terrainResultContentFingerprint(2, 2, [0, 4, Number.NaN, 8], [false, false, true, false]),
    ).toBe(positiveZero);
    expect(
      terrainResultContentFingerprint(2, 2, [-0, 4, Number.NaN, 8], [false, false, true, false]),
    ).not.toBe(positiveZero);
    expect(
      terrainResultContentFingerprint(2, 2, [0, 4, Number.NaN, 8], [false, true, true, false]),
    ).not.toBe(positiveZero);
    expect(() =>
      terrainResultContentFingerprint(
        2,
        2,
        [0, Number.POSITIVE_INFINITY, 3, 4],
        [false, false, false, false],
      ),
    ).toThrow('must be finite or marked no-data');
    expect(() =>
      terrainResultContentFingerprint(2, 2, [0, 2, 3, 4], [false, 2, false, false]),
    ).toThrow('must be boolean or Uint8 0/1');
  });

  it('fingerprints one million canonical cells within the supported interpolation bound', () => {
    const elevations = new Float64Array(1_000_000);
    const mask = new Uint8Array(1_000_000);
    mask[999_999] = 1;
    expect(terrainResultContentFingerprint(1_000, 1_000, elevations, mask)).toMatch(
      /^fnv1a64:[0-9a-f]{16}$/,
    );
  });
  it('defensively copies and deeply freezes every supported nested value', () => {
    const transformValues = [10, 0, 500_000, 0, -10, 4_500_000] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const boundsValue = { west: 500_000, south: 4_499_980, east: 500_020, north: 4_500_000 };
    const cellSizeValue = { x: 10, y: 10 };
    const horizontalUnit = { code: 'metre' as const, label: 'metres' };
    const elevationUnit = { code: 'foot' as const, label: 'feet' };
    const crsRaw = { citation: { authority: 'EPSG', revision: 1 } };
    const crsValue = { identifier: 'EPSG:32615', raw: crsRaw };
    const sampleRaw = { vendor: { encoding: 'signed' } };
    const parameters = { maxIterations: 5, minimumNeighbors: 2 };
    const sourceLayerIds = ['source-1'];
    const provenanceWarnings = ['Derived values are interpolated.'];
    const limitations = ['Not an observation.'];
    const warnings = ['Source warning'];
    const unsupported = ['Vendor tag was not interpreted.'];
    const elevations = [0, 5, 10, 15];
    const mask = [false, false, false, false];
    const source = {
      filename: 'immutable.tif',
      format: 'derived' as const,
      importedAt: '2026-07-26T00:00:00.000Z',
      fingerprint: 'fnv1a64:immutable',
      selectedBand: 1,
      sampleType: {
        status: 'unsupported' as const,
        reason: 'Vendor sample metadata retained.',
        raw: sampleRaw,
      },
    };
    const input: TerrainDatasetInput = {
      id: 'immutable-terrain',
      name: 'Immutable terrain',
      source,
      width: 2,
      height: 2,
      elevations,
      noData: { mask, sourceValue: -9999 },
      bounds: { status: 'known', value: boundsValue },
      georeferencing: {
        transform: { status: 'known', value: { values: transformValues } },
        cellSize: { status: 'known', value: cellSizeValue },
      },
      horizontalUnits: { status: 'known', value: horizontalUnit },
      elevationUnits: { status: 'known', value: elevationUnit },
      crs: { status: 'known', value: crsValue },
      warnings,
      unsupportedMetadata: unsupported,
      provenance: {
        classification: 'Derived',
        sourceLayerIds,
        method: {
          name: 'test-method',
          version: '1.0.0',
          parameters,
        },
        units: 'feet',
        generatedAt: '2026-07-26T00:00:01.000Z',
        warnings: provenanceWarnings,
        limitations,
      },
    };

    const dataset = createTerrainDataset(input);

    expectMutationRejected(() => ((dataset.elevations as number[])[0] = 999));
    expectMutationRejected(() => ((dataset.noData.mask as boolean[])[0] = true));
    expectMutationRejected(
      () =>
        ((dataset.georeferencing.transform as { value: { values: number[] } }).value.values[0] = 1),
    );
    expectMutationRejected(
      () => ((dataset.georeferencing.cellSize as { value: { x: number } }).value.x = 1),
    );
    expectMutationRejected(
      () => ((dataset.crs as { value: { identifier: string } }).value.identifier = 'EPSG:4326'),
    );
    expectMutationRejected(
      () =>
        ((
          dataset.crs as { value: { raw: { citation: { revision: number } } } }
        ).value.raw.citation.revision = 2),
    );
    expectMutationRejected(
      () =>
        ((
          dataset.source.sampleType as { raw: { vendor: { encoding: string } } }
        ).raw.vendor.encoding = 'float'),
    );
    expectMutationRejected(
      () =>
        ((
          dataset.provenance as { method: { parameters: Record<string, number> } }
        ).method.parameters.maxIterations = 99),
    );
    expectMutationRejected(() => ((dataset.warnings as string[])[0] = 'changed'));
    expectMutationRejected(
      () => ((dataset.provenance.limitations as string[])[0] = 'changed limitation'),
    );

    expect(dataset).toMatchObject({
      elevations: [0, 5, 10, 15],
      noData: { mask: [false, false, false, false] },
      warnings: ['Source warning'],
      unsupportedMetadata: ['Vendor tag was not interpreted.'],
    });
    expect(dataset.georeferencing.transform).toMatchObject({
      value: { values: [10, 0, 500_000, 0, -10, 4_500_000] },
    });
    expect(dataset.crs).toMatchObject({
      value: {
        identifier: 'EPSG:32615',
        raw: { citation: { authority: 'EPSG', revision: 1 } },
      },
    });
    expect(dataset.provenance).toMatchObject({
      method: { parameters: { maxIterations: 5, minimumNeighbors: 2 } },
      warnings: ['Derived values are interpolated.'],
      limitations: ['Not an observation.'],
    });

    expect(Object.isFrozen(elevations)).toBe(false);
    expect(Object.isFrozen(mask)).toBe(false);
    expect(Object.isFrozen(transformValues)).toBe(false);
    expect(Object.isFrozen(boundsValue)).toBe(false);
    expect(Object.isFrozen(cellSizeValue)).toBe(false);
    expect(Object.isFrozen(crsValue)).toBe(false);
    expect(Object.isFrozen(crsRaw.citation)).toBe(false);
    expect(Object.isFrozen(sampleRaw.vendor)).toBe(false);
    expect(Object.isFrozen(source)).toBe(false);
    expect(Object.isFrozen(parameters)).toBe(false);
    expect(Object.isFrozen(sourceLayerIds)).toBe(false);
    expect(Object.isFrozen(warnings)).toBe(false);
    expect(Object.isFrozen(limitations)).toBe(false);
  });

  it.each([
    [
      'an empty source list',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).sourceLayerIds = [];
      },
      'at least one source layer ID',
    ],
    [
      'duplicate source IDs',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).sourceLayerIds = [
          'terrain-source',
          'terrain-source',
        ];
      },
      'must be unique',
    ],
    [
      'a self reference',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).sourceLayerIds = ['terrain-derived-hostile'];
      },
      'cannot reference itself',
    ],
    [
      'an unknown provenance field',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).trusted = true;
      },
      'unsupported field',
    ],
    [
      'an array method-parameter object',
      (input: Record<string, unknown>) => {
        (
          (input.provenance as Record<string, unknown>).method as Record<string, unknown>
        ).parameters = [];
      },
      'parameters must be a plain object',
    ],
    [
      'an inherited provenance classification',
      (input: Record<string, unknown>) => {
        const provenance = input.provenance as Record<string, unknown>;
        const inherited = Object.assign(Object.create({ classification: 'Derived' }), provenance);
        delete inherited.classification;
        input.provenance = inherited;
      },
      'must be a plain object',
    ],
    [
      'an inherited method-parameter prototype',
      (input: Record<string, unknown>) => {
        const parameters = Object.assign(Object.create({ injected: true }), {
          maxIterations: 25,
          minimumNeighbors: 2,
        });
        (
          (input.provenance as Record<string, unknown>).method as Record<string, unknown>
        ).parameters = parameters;
      },
      'parameters must be a plain object',
    ],
    [
      'a nested method parameter',
      (input: Record<string, unknown>) => {
        (
          (input.provenance as Record<string, unknown>).method as Record<string, unknown>
        ).parameters = {
          maxIterations: { value: 25 },
        };
      },
      'supported scalar value',
    ],
    [
      'an invalid generation timestamp',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).generatedAt = 'yesterday';
      },
      'valid ISO date/time',
    ],
    [
      'an impossible calendar date',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).generatedAt = '2026-02-31T12:00:00Z';
      },
      'valid ISO date/time',
    ],
    [
      'an invalid time-zone offset',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).generatedAt = '2026-08-12T12:00:00+24:00';
      },
      'valid ISO date/time',
    ],
    [
      'a malformed source fingerprint',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).sourceFingerprint = 'fnv1a64:not-a-hash';
      },
      'canonical fnv1a64',
    ],
    [
      'a negative changed count',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).changedCellCount = -1;
      },
      'non-negative safe integer',
    ],
    [
      'a negative unresolved count',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).unresolvedCellCount = -1;
      },
      'non-negative safe integer',
    ],
    [
      'a changed count above the cell count',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).changedCellCount = 5;
      },
      'no greater than 4',
    ],
    [
      'an unresolved count above the cell count',
      (input: Record<string, unknown>) => {
        (input.provenance as Record<string, unknown>).unresolvedCellCount = 5;
      },
      'no greater than 4',
    ],
  ])('rejects Derived provenance with %s', (_label, mutate, message) => {
    const input = hostileDerivedTerrainInput() as unknown as Record<string, unknown>;
    mutate(input);
    expect(() => createTerrainDataset(input as unknown as TerrainDatasetInput)).toThrow(message);
  });

  it.each([
    [
      'sparse source layer IDs',
      (provenance: Record<string, unknown>) => {
        provenance.sourceLayerIds = new Array<string>(1);
      },
      'source layer IDs must be a dense ordinary JSON array',
    ],
    [
      'sparse warning messages',
      (provenance: Record<string, unknown>) => {
        provenance.warnings = new Array<string>(1);
      },
      'warnings must be a dense ordinary JSON array',
    ],
    [
      'sparse limitation messages',
      (provenance: Record<string, unknown>) => {
        provenance.limitations = new Array<string>(1);
      },
      'limitations must be a dense ordinary JSON array',
    ],
    [
      'an accessor source layer ID',
      (provenance: Record<string, unknown>) => {
        const sourceLayerIds: string[] = [];
        Object.defineProperty(sourceLayerIds, '0', {
          configurable: true,
          enumerable: true,
          get: () => 'terrain-source',
        });
        provenance.sourceLayerIds = sourceLayerIds;
      },
      'source layer IDs entry 1 must be an ordinary JSON array value',
    ],
    [
      'an extra enumerable warning key',
      (provenance: Record<string, unknown>) => {
        const warnings = ['Ordinary message'] as string[] & { injected?: string };
        warnings.injected = 'not an array entry';
        provenance.warnings = warnings;
      },
      'warnings contains unsupported enumerable array key injected',
    ],
    [
      'a forbidden limitation key',
      (provenance: Record<string, unknown>) => {
        const limitations = ['Ordinary message'];
        Object.defineProperty(limitations, 'constructor', {
          configurable: true,
          value: 'caller-controlled',
        });
        provenance.limitations = limitations;
      },
      'limitations contains forbidden array key constructor',
    ],
    [
      'a custom source-list prototype',
      (provenance: Record<string, unknown>) => {
        const sourceLayerIds = ['terrain-source'];
        Object.setPrototypeOf(sourceLayerIds, Object.create(Array.prototype));
        provenance.sourceLayerIds = sourceLayerIds;
      },
      'source layer IDs must be a dense ordinary JSON array',
    ],
  ])('rejects Derived provenance with %s', (_label, mutate, message) => {
    const input = hostileDerivedTerrainInput();
    mutate(input.provenance as unknown as Record<string, unknown>);
    expect(() => createTerrainDataset(input)).toThrow(message);
  });

  it('accepts dense ordinary provenance arrays created in another realm', () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    try {
      const foreignGlobal = frame.contentWindow as (Window & typeof globalThis) | null;
      if (!foreignGlobal) throw new Error('Expected an iframe realm.');
      const sourceLayerIds = foreignGlobal.Array.of('terrain-source') as string[];
      const warnings = foreignGlobal.Array.of('Foreign warning') as string[];
      const limitations = foreignGlobal.Array.of('Foreign limitation') as string[];
      expect(Object.getPrototypeOf(sourceLayerIds)).not.toBe(Array.prototype);

      const input = hostileDerivedTerrainInput();
      const dataset = createTerrainDataset({
        ...input,
        provenance: {
          ...input.provenance,
          sourceLayerIds,
          warnings,
          limitations,
        },
      });

      expect(dataset.provenance).toMatchObject({
        sourceLayerIds: ['terrain-source'],
        warnings: ['Foreign warning'],
        limitations: ['Foreign limitation'],
      });
    } finally {
      frame.remove();
    }
  });

  it('retains a semantically valid ISO generation timestamp with an offset', () => {
    const input = hostileDerivedTerrainInput();
    const dataset = createTerrainDataset({
      ...input,
      provenance: {
        ...input.provenance,
        generatedAt: '2024-02-29T06:30:45.125-05:30',
      },
    });
    expect(dataset.provenance).toMatchObject({
      generatedAt: '2024-02-29T06:30:45.125-05:30',
    });
  });

  it('rejects a finite value hidden beneath a Derived result no-data mask', () => {
    const input = hostileDerivedTerrainInput();
    expect(() =>
      createTerrainDataset({
        ...input,
        elevations: [1, 999, 3, 4],
        noData: { mask: [false, true, false, false], sourceValue: -9999 },
      }),
    ).toThrow('cannot retain a fabricated finite value');
  });

  it('rejects relabeling between Derived provenance and source format', () => {
    const derived = hostileDerivedTerrainInput();
    expect(() =>
      createTerrainDataset({
        ...derived,
        provenance: { classification: 'Imported', warnings: [], limitations: [] },
      }),
    ).toThrow('must agree on Derived identity');
    expect(() =>
      createTerrainDataset({
        ...derived,
        source: { ...derived.source, format: 'custom-json' },
      }),
    ).toThrow('must agree on Derived identity');
  });

  it('rejects cyclic and non-plain retained metadata', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    const base = {
      name: 'Invalid metadata',
      source: {
        filename: 'invalid.json',
        format: 'custom-json' as const,
        importedAt: '2026-07-26T00:00:00.000Z',
        fingerprint: 'fnv1a64:invalid',
        selectedBand: null,
        sampleType: { status: 'unknown' as const, reason: 'test' },
      },
      width: 2,
      height: 2,
      elevations: [1, 1, 1, 1],
      noData: { mask: [false, false, false, false] },
      bounds: { status: 'unknown' as const, reason: 'test' },
      georeferencing: {
        transform: { status: 'unknown' as const, reason: 'test' },
        cellSize: { status: 'unknown' as const, reason: 'test' },
      },
      horizontalUnits: { status: 'unknown' as const, reason: 'test' },
      elevationUnits: { status: 'unknown' as const, reason: 'test' },
      warnings: [],
      unsupportedMetadata: [],
      provenance: { classification: 'Imported' as const, warnings: [], limitations: [] },
    };

    expect(() =>
      createTerrainDataset({
        ...base,
        crs: { status: 'known', value: { identifier: 'LOCAL', raw: cyclic } },
      }),
    ).toThrow('cyclic metadata');

    expect(() =>
      createTerrainDataset({
        ...base,
        crs: {
          status: 'known',
          value: { identifier: 'LOCAL', raw: { created: new Date() } },
        },
      }),
    ).toThrow('non-plain metadata');
  });

  it.each([
    ['one point', 1, 1],
    ['one row', 4, 1],
    ['one column', 1, 4],
  ])('rejects %s data as a terrain surface', (_label, width, height) => {
    expect(() =>
      createTerrainDataset({
        name: 'Unsupported profile',
        source: {
          filename: 'profile.json',
          format: 'custom-json',
          importedAt: '2026-07-26T00:00:00.000Z',
          fingerprint: 'fnv1a64:profile',
          selectedBand: null,
          sampleType: { status: 'known', value: 'number' },
        },
        width,
        height,
        elevations: Array(width * height).fill(1),
        noData: { mask: Array(width * height).fill(false) },
        bounds: { status: 'unknown', reason: 'profile fixture' },
        georeferencing: {
          transform: { status: 'unknown', reason: 'profile fixture' },
          cellSize: { status: 'unknown', reason: 'profile fixture' },
        },
        horizontalUnits: { status: 'unknown', reason: 'profile fixture' },
        elevationUnits: { status: 'unknown', reason: 'profile fixture' },
        crs: { status: 'unknown', reason: 'profile fixture' },
        warnings: [],
        provenance: { classification: 'Imported', warnings: [], limitations: [] },
      }),
    ).toThrow(TERRAIN_SURFACE_DIMENSIONS_ERROR);
  });
});

function hostileDerivedTerrainInput(): TerrainDatasetInput {
  return {
    id: 'terrain-derived-hostile',
    name: 'Hostile Derived terrain',
    source: {
      filename: 'derived:terrain-source',
      format: 'derived',
      importedAt: '2026-08-12T00:00:00.000Z',
      fingerprint: 'fnv1a64:2222222222222222',
      selectedBand: 1,
      sampleType: { status: 'known', value: 'Float64' },
    },
    width: 2,
    height: 2,
    elevations: [1, 2, 3, 4],
    noData: { mask: [false, false, false, false], sourceValue: -9999 },
    bounds: { status: 'unknown', reason: 'Hostile fixture.' },
    georeferencing: {
      transform: { status: 'unknown', reason: 'Hostile fixture.' },
      cellSize: { status: 'unknown', reason: 'Hostile fixture.' },
    },
    horizontalUnits: { status: 'unknown', reason: 'Hostile fixture.' },
    elevationUnits: { status: 'unknown', reason: 'Hostile fixture.' },
    crs: { status: 'unknown', reason: 'Hostile fixture.' },
    warnings: [],
    unsupportedMetadata: [],
    provenance: {
      classification: 'Derived',
      sourceLayerIds: ['terrain-source'],
      method: {
        name: 'iterative-four-neighbor-mean',
        version: '1.0.0',
        parameters: { maxIterations: 25, minimumNeighbors: 2 },
      },
      units: 'metres',
      generatedAt: '2026-08-12T00:01:00.000Z',
      sourceFingerprint: 'fnv1a64:1111111111111111',
      resultContentFingerprint: 'fnv1a64:2222222222222222',
      changedCellCount: 0,
      unresolvedCellCount: 0,
      warnings: [],
      limitations: [],
    },
  };
}
