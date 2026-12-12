import AxeBuilder from '@axe-core/playwright';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCREENSHOTS, expect, openStudio, test, url, wavesLanded } from './helpers';

/**
 * Accessibility (axe: WCAG 2.1 A and AA, which includes text contrast) on every
 * surface in both themes, and the frame rate of the shockwave.
 */

async function audit(page: import('@playwright/test').Page, where: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const found = results.violations.map((v) => `${where}: ${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes[0]?.html.slice(0, 140)} :: ${v.nodes[0]?.failureSummary?.split('\n').slice(0, 3).join(' ')}`);
  expect(found, 'axe violations').toEqual([]);
}

test.describe('accessibility', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`Studio passes axe in every main state (${theme})`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openStudio(page, { theme });
      await audit(page, 'fragility');
      await page.getByTestId('preset-lose-launch-lead').click();
      await wavesLanded(page);
      await audit(page, 'impact');
      await page.getByTestId('impact-goal:pro-ga').click();
      await expect(page.getByTestId('inspect-drawer')).toBeVisible();
      await audit(page, 'inspect');
      await page.getByTestId('inspect-close').click();
      await page.getByTestId('view-healed').click();
      await expect(page.getByTestId('plan-tab')).toBeVisible();
      await page.locator('.br-more summary').first().click();
      await audit(page, 'rescue plan');
      await page.getByTestId('apply-handover').getByRole('button').click();
      await audit(page, 'apply dialog');
      await page.getByTestId('apply-confirm-yes').click();
      await expect(page.getByTestId('apply-handover')).toHaveAttribute('data-status', 'done');
      await audit(page, 'apply result');
      await page.getByTestId('open-scenarios').click();
      await page.getByTestId('scenario-save').click();
      await audit(page, 'scenarios');
      await page.keyboard.press('Escape');
      await page.getByTestId('ask-rebalance').click();
      await audit(page, 'rebalance chat');
    });

    test(`issue panel, macro and empty states pass axe (${theme})`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 680, height: 860 });
      await page.goto(url('issue-panel', { theme }));
      await expect(page.getByTestId('issue-panel')).toHaveAttribute('data-status', 'ready');
      await audit(page, 'issue panel');
      await page.setViewportSize({ width: 960, height: 900 });
      await page.goto(url('macro', { theme }));
      await expect(page.getByTestId('macro')).toHaveAttribute('data-status', 'ready');
      await audit(page, 'macro');
      await page.setViewportSize({ width: 1440, height: 860 });
      await page.goto(url('studio', { theme, graph: 'empty' }));
      await expect(page.getByTestId('empty-state')).toBeVisible();
      await audit(page, 'empty studio');
      await page.getByTestId('empty-seed').click();
      await audit(page, 'seed dialog');
      await page.keyboard.press('Escape');
      await page.goto(url('studio', { theme, graph: 'demo', fail: 'load' }));
      await expect(page.getByTestId('error-state')).toBeVisible();
      await audit(page, 'error state');
    });
  }
});

test.describe('performance', () => {
  // Alone in its own file-level group so the other worker's tests are the only competition.
  test('the shockwave plays at a steady frame rate on the demo org', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openStudio(page);
    await page.waitForTimeout(500);
    // Count the frames the browser actually produced while the three waves play.
    await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __stop: boolean; __blastradius: { resetPerf(): void } };
      w.__frames = [];
      w.__stop = false;
      w.__blastradius.resetPerf();
      const tick = (t: number): void => {
        w.__frames.push(t);
        if (!w.__stop) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.getByTestId('preset-lose-launch-lead').click();
    await wavesLanded(page);
    const stats = await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __stop: boolean; __blastradius: { perf(): { frames: number; meanDrawMs: number; maxDrawMs: number; fps: number } } };
      w.__stop = true;
      const frames = w.__frames;
      const span = frames[frames.length - 1]! - frames[0]!;
      const gaps = frames.slice(1).map((t, i) => t - frames[i]!);
      const sorted = [...gaps].sort((a, b) => a - b);
      return {
        fps: ((frames.length - 1) * 1000) / span,
        seconds: span / 1000,
        p95FrameMs: sorted[Math.floor(sorted.length * 0.95)]!,
        worstFrameMs: sorted[sorted.length - 1]!,
        longFrames: gaps.filter((g) => g > 34).length,
        canvas: w.__blastradius.perf(),
      };
    });
    const report = {
      measuredAt: new Date().toISOString(),
      environment: 'Playwright Chromium headless shell, software rendering, 1920 x 1080, device scale factor 1',
      scenario: 'Lose the launch lead on the Quillpond demo org (46 nodes, 130 edges), full three-wave playback',
      framesPerSecond: Math.round(stats.fps * 10) / 10,
      playbackSeconds: Math.round(stats.seconds * 100) / 100,
      p95FrameMs: Math.round(stats.p95FrameMs * 10) / 10,
      worstFrameMs: Math.round(stats.worstFrameMs * 10) / 10,
      framesOver34Ms: stats.longFrames,
      canvasDrawMeanMs: Math.round(stats.canvas.meanDrawMs * 100) / 100,
      canvasDrawMaxMs: Math.round(stats.canvas.maxDrawMs * 100) / 100,
      canvasFramesDrawn: stats.canvas.frames,
    };
    writeFileSync(join(SCREENSHOTS, 'perf.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\n  shockwave playback: ${report.framesPerSecond} fps over ${report.playbackSeconds}s, canvas draw mean ${report.canvasDrawMeanMs} ms (max ${report.canvasDrawMaxMs} ms)\n`);
    // The budget is 16.7 ms a frame. Drawing must leave most of it free, and the page must keep up.
    expect(stats.canvas.meanDrawMs).toBeLessThan(8);
    expect(stats.fps).toBeGreaterThan(50);
  });
});
