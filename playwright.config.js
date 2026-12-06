import { defineConfig, devices } from '@playwright/test';
import { readFileSync } from 'node:fs';

// The dev shell provides browsers built for one Playwright version and pins @playwright/test to match.
// Fail clearly if they have drifted, rather than with Playwright's "Executable doesn't exist" error.
const wanted = process.env.PLAYWRIGHT_DRIVER_VERSION;
const installed = JSON.parse(readFileSync(new URL('./node_modules/@playwright/test/package.json', import.meta.url), 'utf8')).version;
if (wanted && installed !== wanted) {
  throw new Error(`@playwright/test ${installed} is installed, but the browsers from nixpkgs are for ${wanted}. Re-enter the dev shell (nix develop) to re-pin it.`);
}

// Each spec file starts its own viewer on a scratch copy of examples/specs, so there is no webServer here.
export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'github' : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
