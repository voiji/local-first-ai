import { defineConfig, devices } from '@playwright/test';
import { DEFAULT_PORT } from './scripts/app-identity.mjs';

const PORT = Number(process.env.E2E_PORT || DEFAULT_PORT);

export default defineConfig({
  testDir: './playwright/tests',
  testMatch: '**/*.pwtest.ts',
  fullyParallel: false,
  reporter: [['list']],
  globalSetup: './tests/e2e/global-setup.ts',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'on-first-retry',
  },
  webServer: {
    // Build the bundle first: every path that starts this server (e2e-full.sh, a
    // leased `playwright test`, record-red-arm) then tests the current src/, never a stale bundle.
    command:
      'bun build playwright/bundle-entry.ts --target=browser --format=esm --outfile=playwright-dist/local-first-ai.js && bun run playwright/serve.ts',
    port: PORT,
    reuseExistingServer: true,
    stdout: 'pipe',
    stderr: 'pipe',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
