import { DEMO_PRESETS } from '../../../src/data/demo-org';
import { analyzeFragility, proposeRebalance, simulate } from '../../../src/engine';
import { HEADLINE, demo, expect, openStudio, shot, test, url, valueOf, wavesLanded } from './helpers';

const report = analyzeFragility(demo);

test.describe('Confluence macro: Impact Snapshot', () => {
  test('gives the verdict, Ship Confidence and top fragilities without any interaction', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 900 });
    await page.goto(url('macro'));
    const macro = page.getByTestId('macro');
    await expect(macro).toHaveAttribute('data-status', 'ready');
    expect(await valueOf(page.getByTestId('macro-confidence'))).toBe(report.metrics.shipConfidence);
    await expect(page.getByTestId('macro-verdict')).toHaveText(report.metrics.shipConfidence >= 75 ? 'On track' : report.metrics.shipConfidence >= 50 ? 'At risk' : 'Critical');
    expect(await valueOf(page.getByTestId('macro-spof'))).toBe(report.metrics.spofCount);
    for (const goal of report.goals) {
      await expect(page.getByTestId(`macro-goal-${goal.goalId}`).locator('[data-value]')).toHaveAttribute('data-value', String(goal.confidence.score));
    }
    const top = [...report.spofs].sort((a, b) => b.criticality - a.criticality).slice(0, 3);
    for (const spof of top) for (const hold of spof.holds) await expect(page.getByTestId('macro-fragilities')).toContainText(hold.reason);
    for (const d of report.divergences.slice(0, 2)) await expect(page.getByTestId('macro-fragilities')).toContainText(d.reason);
    await expect(page.getByTestId('macro-date')).toHaveText('as of 9 Dec 2026');
    await expect(page.getByTestId('macro-no-scenario')).toBeVisible();
    await expect(macro.getByRole('status').first()).toContainText('Quillpond is an invented company');
    await shot(page, '40-macro-light');
  });

  test('shows the diff of the last scenario saved in the Studio', async ({ page }) => {
    test.setTimeout(90_000);
    const preset = DEMO_PRESETS[2]!; // Marketing capacity cut 50%
    const result = simulate(demo, preset.shocks);
    const plan = proposeRebalance(demo, result);

    // Save a scenario with its full plan approved, in the Studio.
    await openStudio(page);
    await page.getByTestId('preset-marketing-capacity-cut').click();
    await wavesLanded(page);
    await page.getByTestId('view-healed').click();
    await expect(page.getByTestId('plan-tab')).toBeVisible();
    await page.getByTestId('open-scenarios').click();
    await page.getByTestId('scenario-save').click();
    await expect(page.getByTestId('scenario-saved')).toBeVisible();

    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 960, height: 1180 });
      await page.goto(url('macro', { theme }));
      await expect(page.getByTestId('macro')).toHaveAttribute('data-status', 'ready');
      await expect(page.getByTestId('macro-scenario-name')).toHaveText(preset.name);
      for (const key of HEADLINE) {
        const row = page.getByTestId(`macro-row-${key}`);
        expect(await valueOf(row.getByTestId('macro-shocked'))).toBe((result.shocked.metrics as unknown as Record<string, number>)[key]);
        expect(await valueOf(row.getByTestId('macro-healed'))).toBe((plan.metrics.healed as unknown as Record<string, number>)[key]);
      }
      await shot(page, `41-macro-with-scenario-${theme}`);
    }
  });

  test('stays readable in a narrow column', async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 1400 });
    await page.goto(url('macro'));
    await expect(page.getByTestId('macro')).toHaveAttribute('data-status', 'ready');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
    await shot(page, '42-macro-narrow-light');
  });

  test('an empty graph and a failed load each get a real state', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 420 });
    await page.goto(url('macro', { graph: 'empty' }));
    await expect(page.getByTestId('macro-empty')).toContainText('Nothing to report yet');
    await shot(page, '43-macro-empty-light');
    await page.goto(url('macro', { graph: 'demo', fail: 'load' }));
    await expect(page.getByTestId('error-state')).toContainText('The snapshot could not be loaded');
    await page.getByRole('button', { name: 'Show the demo org' }).click();
    await expect(page.getByTestId('macro')).toHaveAttribute('data-status', 'ready');
    await expect(page.getByTestId('provenance-banner')).toHaveAttribute('data-origin', 'fallback');
  });
});
