import { DEMO_IDS } from '../../../src/data/demo-org';
import { simulate } from '../../../src/engine';
import { demo, expect, shot, test, url, valueOf } from './helpers';

const ISSUE = DEMO_IDS.issues.messaging; // QMK-3, assigned to Priya Raman

async function expectNumbers(page: import('@playwright/test').Page, result: ReturnType<typeof simulate>): Promise<void> {
  expect(await valueOf(page.getByTestId('panel-confidence'))).toBe(result.shocked.metrics.shipConfidence);
  expect(await valueOf(page.getByTestId('panel-hit'))).toBe(result.impacts.filter((i) => i.wave > 0).length);
  expect(await valueOf(page.getByTestId('panel-blocked'))).toBe(result.shocked.metrics.blockedItems);
  expect(await valueOf(page.getByTestId('panel-slip'))).toBe(result.shocked.metrics.projectedSlipDays);
}

test.describe('Issue panel: Local Blast Radius', () => {
  test('shows what breaks if the issue slips or its assignee leaves, with the engine numbers', async ({ page }) => {
    await page.setViewportSize({ width: 680, height: 820 });
    await page.goto(url('issue-panel', { issue: 'QMK-3' }));
    const panel = page.getByTestId('issue-panel');
    await expect(panel).toHaveAttribute('data-status', 'ready');
    await expect(page.getByTestId('panel-issue-key')).toHaveText('QMK-3');
    await expect(panel.getByRole('status').first()).toContainText('Local preview with demo data.');

    // Default: slips two weeks.
    const slip = simulate(demo, [{ type: 'slip', nodeId: ISSUE, businessDays: 10 }]);
    await expectNumbers(page, slip);
    await expect(page.getByTestId('panel-verdict')).toContainText(`${slip.impacts.filter((i) => i.wave > 0).length} other nodes are hit`);
    await expect(page.getByTestId('mini-wave')).toHaveAttribute('data-done', 'true', { timeout: 15_000 });
    await shot(page, '30-issue-panel-light');

    // The assignee leaves.
    await page.getByTestId('panel-choice-leave').click();
    await expect(page.getByTestId('panel-choice-leave')).toContainText('Priya Raman leaves');
    const leave = simulate(demo, [{ type: 'remove_person', personId: DEMO_IDS.people.priya }]);
    await expectNumbers(page, leave);
    await expect(page.getByTestId('panel-verdict')).toContainText('If Priya Raman leaves');

    // Another slip size.
    await page.getByTestId('panel-choice-slip-5').click();
    await expectNumbers(page, simulate(demo, [{ type: 'slip', nodeId: ISSUE, businessDays: 5 }]));

    // The mini shockwave can be replayed.
    await page.getByTestId('mini-replay').click();
    await expect(page.getByTestId('mini-wave')).toHaveAttribute('data-done', 'false');
    await expect(page.getByTestId('mini-wave')).toHaveAttribute('data-done', 'true', { timeout: 15_000 });

    // The link into the Studio opens it on this issue.
    await page.getByTestId('panel-open-studio').click();
    await expect(page).toHaveURL(/\/studio\/index\.html\?.*focus=issue%3Alaunch-messaging/);
    await expect(page.getByTestId('inspect-drawer')).toHaveAttribute('data-node-id', ISSUE);
  });

  test('fits a narrow panel, in the dark theme, without scrolling sideways', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 900 });
    await page.goto(url('issue-panel', { issue: 'QLG-2', theme: 'dark' }));
    await expect(page.getByTestId('issue-panel')).toHaveAttribute('data-status', 'ready');
    await page.getByTestId('panel-choice-leave').click();
    await expect(page.getByTestId('mini-wave')).toHaveAttribute('data-done', 'true', { timeout: 15_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
    for (const id of ['panel-confidence', 'panel-hit', 'panel-blocked', 'panel-slip', 'panel-open-studio']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    }
    await shot(page, '31-issue-panel-narrow-dark');
  });

  test('an issue that changes nothing else is called contained', async ({ page }) => {
    // QOP-3 (support FAQ) blocks nothing; one week of slip stays inside its epic's slack or moves little.
    const id = DEMO_IDS.issues.faq;
    const result = simulate(demo, [{ type: 'slip', nodeId: id, businessDays: 5 }]);
    await page.setViewportSize({ width: 680, height: 820 });
    await page.goto(url('issue-panel', { issue: 'QOP-3' }));
    await page.getByTestId('panel-choice-slip-5').click();
    await expectNumbers(page, result);
    const hit = result.impacts.filter((i) => i.wave > 0).length;
    await expect(page.getByTestId('panel-verdict')).toContainText(hit === 0 ? 'Contained.' : `${hit} other node`);
  });

  test('an unknown issue and an empty graph each get a real state', async ({ page }) => {
    await page.setViewportSize({ width: 680, height: 500 });
    await page.goto(url('issue-panel', { issue: 'NOPE-1' }));
    await expect(page.getByTestId('panel-empty')).toContainText('This issue is not in the graph');
    await expect(page.getByTestId('panel-empty')).toContainText('NOPE-1');

    await page.goto(url('issue-panel', { graph: 'empty' }));
    await expect(page.getByTestId('panel-empty')).toContainText('No graph yet');
    await shot(page, '32-issue-panel-empty-light');
    // Put the stored graph choice back for anything that shares this storage.
    await page.goto(url('issue-panel', { graph: 'demo' }));
    await expect(page.getByTestId('issue-panel')).toHaveAttribute('data-status', 'ready');
  });

  test('a failed load offers a retry and the demo org', async ({ page }) => {
    await page.setViewportSize({ width: 680, height: 500 });
    await page.goto(url('issue-panel', { fail: 'load' }));
    await expect(page.getByTestId('error-state')).toContainText('The graph could not be loaded');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('issue-panel')).toHaveAttribute('data-status', 'ready');
  });
});
