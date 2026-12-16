import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const PACKAGE_FLOOR = { lines: 90, statements: 90, functions: 90, branches: 90 };

// Per-package coverage floors. Raise them as coverage grows; never lower one to get green.
const packageFloors: Record<string, typeof PACKAGE_FLOOR> = {
  commands: PACKAGE_FLOOR,
  io: PACKAGE_FLOOR,
  model: PACKAGE_FLOOR,
  platform: PACKAGE_FLOOR,
  render: PACKAGE_FLOOR,
  ui: { ...PACKAGE_FLOOR, branches: 85 },
};

// Guard: Vitest ignores a threshold glob that matches no files, so a renamed or new
// package would silently lose its gate. Every package (a dir in packages/ with a package.json) needs a floor and vice versa.
const packagesDir = path.join(import.meta.dirname, 'packages');
const dirs = readdirSync(packagesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(packagesDir, d.name, 'package.json')))
  .map((d) => d.name);
const missing = dirs.filter((d) => !(d in packageFloors));
const stale = Object.keys(packageFloors).filter((p) => !dirs.includes(p));
if (missing.length || stale.length) {
  throw new Error(
    `Coverage floors out of sync with packages/ (vitest.config.ts): ` +
      `missing floor for [${missing.join(', ')}], floor without package [${stale.join(', ')}]. ` +
      `Fix: in packageFloors in vitest.config.ts, add an entry (start at PACKAGE_FLOOR) for each ` +
      `missing package, or remove the entry for a package that no longer exists.`,
  );
}

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/*'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.{ts,tsx}', 'apps/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.*', '**/*.bench.ts', '**/index.ts', 'apps/*/src/main.tsx'],
      reporter: ['text', 'html', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: {
        ...PACKAGE_FLOOR,
        ...Object.fromEntries(Object.entries(packageFloors).map(([p, f]) => [`packages/${p}/src/**`, f])),
      },
    },
  },
});
