import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const acceptance = require('../../electron-builder.acceptance.cjs');
const packageJson = require('../../package.json');

describe('acceptance package identity', () => {
  it('uses a packaged name and default profile distinct from the real application', () => {
    expect(packageJson.name).toBe('app-gis-software');
    expect(acceptance.extraMetadata.name).toBe('land-terrain-workspace-acceptance');
    expect(acceptance.extraMetadata.name).not.toBe(packageJson.name);
    expect(acceptance.appId).toBe('com.nobodyworld.landterrainworkspace.acceptance');
    expect(acceptance.productName).toBe('Land Terrain Workspace Acceptance');
  });
});
