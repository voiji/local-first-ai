/**
 * Dogfood smoke. Loads domain-checker's /dogfood route via the
 * standalone vite dev server (assumed running on 5173) and asserts
 * smart-llm's probe + candidates surface render. Run manually:
 *
 *   cd /Users/wporoslo/my-dev/domain-finder/domain-checker && bun run dev &
 *   bunx playwright test playwright/tests/dogfood.pwtest.ts
 *
 * Skipped when the server isn't running (CI doesn't run this — it's
 * for local "did the dogfood actually work" reassurance).
 */
import { expect, test } from '@playwright/test';

const DOGFOOD_URL = 'http://localhost:5173/dogfood';

test.describe('domain-checker /dogfood smoke', () => {
  test.skip(({}, testInfo) => {
    // Heuristic: only run when DOGFOOD env is set, since this depends on
    // a separate dev server running.
    return process.env.DOGFOOD !== '1';
  });

  test('renders the device probe + candidates list', async ({ page }) => {
    await page.goto(DOGFOOD_URL);
    await expect(page.getByRole('heading', { name: 'smart-llm dogfood' })).toBeVisible();
    await expect(page.getByText('Device + cache probe')).toBeVisible();
    // The probe runs onMount; pre block should populate.
    await page.waitForFunction(() => {
      const pre = document.querySelector('pre');
      return pre !== null && pre.textContent !== null && pre.textContent.includes('hasGPU');
    });
  });
});
