import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    // moved test setup to top-level tests/ to follow repository layout
    setupFiles: './tests/setup.ts',
    // Only run tests from the top-level tests/ folder to enforce layout
    include: ['tests/**/*.test.{ts,tsx}'],
    // Avoid fork/thread startup timeouts on some Windows environments.
    pool: 'vmThreads',
    fileParallelism: false,
    maxWorkers: 1,
    // Instrumented jsdom interaction tests can exceed 30 s on slower Windows package hosts.
    testTimeout: 60_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'src/domain/analysis.ts',
        'src/domain/immutable.ts',
        'src/domain/import.ts',
        'src/domain/interpolationCore.ts',
        'src/domain/interpolationMethods.ts',
        'src/domain/interpolationPreview.ts',
        'src/domain/parcel.ts',
        'src/domain/project.ts',
        'src/domain/projectDocument.ts',
        'src/domain/provenance.ts',
        'src/domain/records.ts',
        'src/domain/sha256.ts',
        'src/domain/spatialReference.ts',
        'src/domain/terrain.ts',
        'src/domain/usgsAcquisition.ts',
        'src/integrations/usgs/*.ts',
        'src/persistence/*.ts',
        'src/rendering/terrainDisplay.ts',
        'src/services/interpolationWorkerClient.ts',
      ],
      thresholds: {
        statements: 80,
        branches: 70,
        functions: 80,
        lines: 80,
      },
    },
  },
});
