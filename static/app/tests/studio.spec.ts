import { DEMO_IDS, DEMO_PRESETS } from '../../../src/data/demo-org';
import { analyzeFragility, evaluatePlan, explainImpact, proposeRebalance, simulate } from '../../../src/engine';
import type { Shock } from '../../../src/engine';
import { sparseOrg } from '../data/fixtures';
import { HEADLINE, REF, barColumn, demo, expect, openStudio, pick, shot, snap, test, url, valueOf, wavesLanded } from './helpers';

const lead = DEMO_PRESETS[0]!;
const legal = DEMO_PRESETS[1]!;
const fragility = analyzeFragility(demo);

test.describe('Studio: the judge flow', () => {
  test('fragility, shock, three waves, inspect, rescue plan, approve a subset, save and compare', async ({ page }) => {
    test.setTimeout(120_000);
    await openStudio(page);

    // ----- 1. Load: honest about what the data is.
    await expect(page.getByTestId('provenance-banner')).toContainText('Quillpond is an invented company');
    await expect(page.getByTestId('provenance-banner')).toHaveAttribute('data-origin', 'demo-local');
    await expect(page.getByTestId('source-badges').locator('[data-source="demo"]')).toContainText('Demo data');
    await expect(page.getByTestId('provenance')).toContainText(`${demo.nodes.length} nodes`);
    await expect(page.getByTestId('provenance')).toContainText(`${demo.edges.length} edges`);

    // ----- 2. Fragility overlay: the numbers are the engine's.
    await expect(page.getByTestId('overall-confidence')).toHaveText(String(fragility.metrics.shipConfidence));
    for (const goal of fragility.goals) {
      expect(await valueOf(page.getByTestId(`goal-${goal.goalId}`).getByTestId('goal-score'))).toBe(goal.confidence.score);
    }
    await expect(page.getByTestId('spof-people')).toHaveText(String(fragility.spofs.length));
    for (const spof of fragility.spofs) {
      for (const hold of spof.holds) await expect(page.getByTestId('overview-tab')).toContainText(hold.reason);
    }
    for (const divergence of fragility.divergences) await expect(page.getByTestId('overview-tab')).toContainText(divergence.reason);
    expect(await barColumn(page, 'before')).toEqual(pick(fragility.metrics, HEADLINE));
    await shot(page, '01-studio-fragility-light');

    // ----- 3. Lose the launch lead: three waves, in order.
    const result = simulate(demo, lead.shocks);
    await page.getByTestId('preset-lose-launch-lead').click();
    const stepper = page.getByTestId('wave-stepper');
    await expect(stepper).toHaveAttribute('data-wave', '1');
    await expect(page.getByTestId('wave-2')).toContainText('Not reached yet');
    await page.waitForTimeout(450);
    await snap(page, '02-studio-wave1-light');
    await expect(stepper).toHaveAttribute('data-wave', '2');
    await page.waitForTimeout(450);
    await snap(page, '03-studio-wave2-light');
    await expect(stepper).toHaveAttribute('data-wave', '3');
    await wavesLanded(page);
    await expect(page.getByTestId('playback-status')).toHaveText('All waves have landed.');

    expect(await barColumn(page, 'shocked')).toEqual(pick(result.shocked.metrics, HEADLINE));
    expect(await barColumn(page, 'before')).toEqual(pick(result.baseline.metrics, HEADLINE));
    expect(await valueOf(page.getByTestId('impact-count'))).toBe(result.impacts.filter((i) => i.wave > 0).length);
    expect(result.waves).toHaveLength(4);
    for (const wave of result.waves) {
      await expect(page.getByTestId(`wave-${wave.wave}`).locator('.br-impact')).toHaveCount(wave.nodeIds.length);
    }
    await shot(page, '04-studio-shocked-light');

    // ----- 4. Monte Carlo: the same 500 seeded runs as the engine.
    const mc = simulate(demo, lead.shocks, { monteCarlo: { runs: 500, seed: 7 } }).monteCarlo!;
    await expect(page.getByTestId('monte-carlo')).toHaveAttribute('data-status', 'ready');
    for (const goal of mc.goals) {
      await expect(page.getByTestId(`mc-${goal.goalId}`).getByTestId('mc-shocked')).toHaveText(`${goal.shocked.p50} / ${goal.shocked.p80} / ${goal.shocked.p95}`);
      await expect(page.getByTestId(`mc-${goal.goalId}`)).toContainText(`${Math.round(goal.shocked.missProbability * 100)}%`);
    }

    // ----- 5. Inspect: the engine's exact causal chain, sentence for sentence.
    const target = DEMO_IDS.goals.launch;
    await page.getByTestId(`impact-${target}`).click();
    const drawer = page.getByTestId('inspect-drawer');
    await expect(drawer).toHaveAttribute('data-node-id', target);
    await expect(drawer.getByRole('heading', { name: 'Why is this node impacted?' })).toBeVisible();
    const chain = explainImpact(result, target);
    expect(chain.length).toBeGreaterThanOrEqual(3);
    await expect(drawer.getByTestId('causal-chain').locator('li')).toHaveCount(chain.length);
    for (let i = 0; i < chain.length; i++) {
      await expect(drawer.getByTestId('causal-chain').locator('li').nth(i)).toContainText(chain[i]!);
    }
    expect(await valueOf(drawer.getByTestId('inspect-slip'))).toBe(result.impacts.find((i) => i.nodeId === target)!.slipDays);
    await shot(page, '05-studio-inspect-light');
    await page.getByTestId('inspect-close').click();
    await expect(drawer).toBeHidden();

    // ----- 6. Rescue plan: healed numbers are measured by the engine.
    const plan = proposeRebalance(demo, result);
    await page.getByTestId('tab-plan').click();
    await page.getByTestId('propose-plan').click();
    await expect(page.getByTestId('plan-tab')).toBeVisible();
    expect(await valueOf(page.getByTestId('plan-confidence'))).toBe(plan.recovery.shipConfidence.healed);
    expect(await valueOf(page.getByTestId('plan-slip'))).toBe(plan.recovery.projectedSlipDays.healed);
    expect(await barColumn(page, 'healed')).toEqual(pick(plan.metrics.healed, HEADLINE));
    await expect(page.locator('[data-testid^="action-"]')).toHaveCount(plan.actions.filter((a) => a.dependsOn.length === 0).length);
    for (const action of plan.actions) await expect(page.getByTestId('plan-tab')).toContainText(action.summary);
    const first = plan.actions.find((a) => a.type === 'reassign_issue')!;
    if (first.type === 'reassign_issue') await expect(page.getByTestId('plan-tab')).toContainText(first.candidate.rationale);
    await shot(page, '06-studio-rescue-plan-light');

    // ----- 7. A human approves a subset: the Healed column re-evaluates.
    const mains = plan.actions.filter((a) => a.dependsOn.length === 0);
    const declined = [mains[1]!.id, mains[2]!.id];
    for (const id of declined) await page.getByTestId(`approve-${id}`).uncheck();
    const approved = plan.actions.filter((a) => !declined.includes(a.id) && a.dependsOn.every((d) => !declined.includes(d))).map((a) => a.id);
    const subset = evaluatePlan(demo, result, plan, approved);
    expect(subset.healed.metrics.shipConfidence).not.toBe(plan.metrics.healed.shipConfidence);
    await expect(page.getByTestId('metric-shipConfidence-healed')).toHaveAttribute('data-value', String(subset.healed.metrics.shipConfidence));
    expect(await barColumn(page, 'healed')).toEqual(pick(subset.healed.metrics, HEADLINE));
    expect(await valueOf(page.getByTestId('plan-confidence'))).toBe(subset.healed.metrics.shipConfidence);
    await expect(page.getByTestId('plan-tab')).toContainText(`${approved.length} of ${plan.actions.length} actions approved`);
    await shot(page, '07-studio-approved-subset-light');

    // ----- 8. Apply: a confirmation first, then a result that says plainly nothing was written.
    await page.getByTestId('apply-reassign').getByRole('button').click();
    const confirm = page.getByTestId('apply-confirm');
    await expect(confirm).toContainText('Local preview: nothing will be written');
    await expect(page.getByTestId('apply-reassign')).toHaveAttribute('data-status', 'idle');
    await shot(page, '08-studio-apply-confirm-light');
    await page.getByTestId('apply-confirm-yes').click();
    await expect(page.getByTestId('apply-reassign')).toHaveAttribute('data-status', 'done');
    await expect(page.getByTestId('apply-reassign')).toContainText('Nothing was written to Jira or Confluence');
    await page.getByTestId('apply-brief').getByRole('button').click();
    await expect(page.getByTestId('apply-confirm')).toContainText('BlastRadius Executive Recovery Brief: Lose the launch lead');
    await page.getByTestId('apply-confirm-yes').click();
    await expect(page.getByTestId('apply-brief')).toHaveAttribute('data-status', 'done');

    // ----- 9. Save this scenario, run and save another, compare the two.
    await page.getByTestId('open-scenarios').click();
    const dialog = page.getByTestId('scenario-dialog');
    await expect(dialog.getByTestId('scenario-empty')).toBeVisible();
    await expect(dialog.getByTestId('scenario-name')).toHaveValue('Lose the launch lead');
    await dialog.getByTestId('scenario-save').click();
    await expect(dialog.getByTestId('scenario-saved')).toBeVisible();
    await expect(dialog.getByTestId('scenario-item')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    const second = simulate(demo, legal.shocks);
    await page.getByTestId('preset-legal-review-slips').click();
    await wavesLanded(page);
    expect(await barColumn(page, 'shocked')).toEqual(pick(second.shocked.metrics, HEADLINE));
    await page.getByTestId('open-scenarios').click();
    await dialog.getByTestId('scenario-name').fill('Legal slips, no plan');
    await dialog.getByTestId('scenario-save').click();
    await expect(dialog.getByTestId('scenario-item')).toHaveCount(2);
    for (const box of await dialog.getByTestId('scenario-compare').all()) await box.check();
    const comparison = dialog.getByTestId('scenario-comparison');
    await expect(comparison).toBeVisible();
    // Newest first: A is the legal slip, B the launch lead.
    for (const key of HEADLINE) {
      expect(await valueOf(comparison.getByTestId(`compare-${key}-a-shocked`))).toBe((second.shocked.metrics as unknown as Record<string, number>)[key]);
      expect(await valueOf(comparison.getByTestId(`compare-${key}-b-shocked`))).toBe((result.shocked.metrics as unknown as Record<string, number>)[key]);
    }
    await comparison.scrollIntoViewIfNeeded();
    await shot(page, '09-studio-compare-scenarios-light');

    // ----- 10. Load the first one back: its shocks and its approved subset return.
    await dialog.getByTestId('scenario-item').nth(1).getByTestId('scenario-load').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('plan-tab')).toBeVisible();
    expect(await barColumn(page, 'healed')).toEqual(pick(subset.healed.metrics, HEADLINE));

    // ----- 11. Delete asks first, then removes.
    await page.getByTestId('open-scenarios').click();
    await dialog.getByTestId('scenario-item').first().getByTestId('scenario-delete').click();
    await dialog.getByTestId('scenario-delete-yes').click();
    await expect(dialog.getByTestId('scenario-item')).toHaveCount(1);
  });

  test('the same flow reads well in the dark theme', async ({ page }) => {
    await openStudio(page, { theme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-color-mode', 'dark');
    await shot(page, '10-studio-fragility-dark');
    const result = simulate(demo, lead.shocks);
    await page.getByTestId('preset-lose-launch-lead').click();
    await expect(page.getByTestId('wave-stepper')).toHaveAttribute('data-wave', '2');
    await page.waitForTimeout(500);
    await snap(page, '11-studio-wave2-dark');
    await wavesLanded(page);
    expect(await barColumn(page, 'shocked')).toEqual(pick(result.shocked.metrics, HEADLINE));
    await shot(page, '12-studio-shocked-dark');
    await page.getByTestId(`impact-${DEMO_IDS.goals.launch}`).click();
    await shot(page, '13-studio-inspect-dark');
    await page.getByTestId('inspect-close').click();
    await page.getByTestId('view-healed').click();
    await expect(page.getByTestId('plan-tab')).toBeVisible();
    expect(await barColumn(page, 'healed')).toEqual(pick(proposeRebalance(demo, result).metrics.healed, HEADLINE));
    await shot(page, '14-studio-healed-dark');
    // The theme switch is a local-preview control; it flips the attribute the canvas listens to.
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-mode', 'light');
  });
});

test.describe('Studio: chaos controls', () => {
  test('every shock type, compounded, equals the engine; clear resets', async ({ page }) => {
    await openStudio(page);
    const shocks: Shock[] = [];
    const expectShocked = async (): Promise<void> => {
      await wavesLanded(page);
      const result = simulate(demo, shocks);
      expect(await barColumn(page, 'shocked')).toEqual(pick(result.shocked.metrics, HEADLINE));
      expect(await valueOf(page.getByTestId('impact-count'))).toBe(result.impacts.filter((i) => i.wave > 0).length);
    };

    await page.getByLabel('An epic or issue slips').selectOption(DEMO_IDS.epics.legal);
    await page.getByTestId('shock-slip-20').click();
    shocks.push({ type: 'slip', nodeId: DEMO_IDS.epics.legal, businessDays: 20 });
    await expectShocked();

    await page.getByLabel('A team loses capacity').selectOption(DEMO_IDS.teams.ops);
    await page.getByTestId('shock-cut-75').click();
    shocks.push({ type: 'cut_capacity', teamId: DEMO_IDS.teams.ops, percent: 75 });
    await expectShocked();

    await page.getByLabel('A person is gone').selectOption(DEMO_IDS.people.yuki);
    await page.getByTestId('shock-ooo-10').click();
    shocks.push({ type: 'remove_person', personId: DEMO_IDS.people.yuki, outOfOfficeDays: 10 });
    await expectShocked();

    await page.getByLabel('A person is gone').selectOption(DEMO_IDS.people.helena);
    await page.getByTestId('shock-remove').click();
    shocks.push({ type: 'remove_person', personId: DEMO_IDS.people.helena });
    await expectShocked();
    await expect(page.locator('.br-shock')).toHaveCount(4);
    await shot(page, '15-studio-compound-shocks-light');

    // A second shock on the same target replaces the first.
    await page.getByLabel('An epic or issue slips').selectOption(DEMO_IDS.epics.legal);
    await page.getByTestId('shock-slip-5').click();
    shocks[0] = { type: 'slip', nodeId: DEMO_IDS.epics.legal, businessDays: 5 };
    await expect(page.locator('.br-shock')).toHaveCount(4);
    await wavesLanded(page);
    expect(await barColumn(page, 'shocked')).toEqual(pick(simulate(demo, [shocks[1]!, shocks[2]!, shocks[3]!, shocks[0]!]).shocked.metrics, HEADLINE));

    await page.getByTestId('shock-clear').click();
    await expect(page.locator('.br-shock')).toHaveCount(0);
    await expect(page.getByTestId('metric-shipConfidence-shocked')).toHaveAttribute('data-value', '');
    await expect(page.getByTestId('view-shocked')).toBeDisabled();
  });

  test('dragging a person into the Blast Zone removes them', async ({ page }) => {
    await openStudio(page);
    const id = DEMO_IDS.people.tomas;
    const canvas = await page.getByTestId('graph-canvas').boundingBox();
    const at = await page.evaluate((nodeId) => (window as unknown as { __blastradius: { point(id: string): { x: number; y: number } } }).__blastradius.point(nodeId), id);
    const zone = await page.getByTestId('blast-zone').boundingBox();
    expect(canvas && zone && at).toBeTruthy();
    await page.mouse.move(canvas!.x + at.x, canvas!.y + at.y);
    await page.mouse.down();
    await page.mouse.move(canvas!.x + at.x + 30, canvas!.y + at.y + 40, { steps: 4 });
    await expect(page.getByTestId('blast-zone')).toHaveClass(/is-armed/);
    await expect(page.getByTestId('blast-zone')).toContainText('Drop to simulate: Tomas Novak leaves');
    await page.mouse.move(zone!.x + zone!.width / 2, zone!.y + zone!.height / 2, { steps: 12 });
    await expect(page.getByTestId('blast-zone')).toHaveClass(/is-hot/);
    await snap(page, '16-studio-drag-to-blast-zone-light');
    await page.mouse.up();
    await expect(page.locator('.br-shock')).toContainText('Tomas Novak leaves');
    await wavesLanded(page);
    expect(await barColumn(page, 'shocked')).toEqual(pick(simulate(demo, [{ type: 'remove_person', personId: id }]).shocked.metrics, HEADLINE));
  });

  test('step and replay controls walk the waves', async ({ page }) => {
    await openStudio(page);
    await page.getByTestId('preset-marketing-capacity-cut').click();
    await wavesLanded(page);
    const stepper = page.getByTestId('wave-stepper');
    await page.getByTestId('play-back').click();
    await expect(stepper).toHaveAttribute('data-wave', '2');
    await expect(page.getByTestId('wave-3')).toContainText('Not reached yet');
    await expect(page.getByTestId('playback-status')).toHaveText('Paused at wave 2.');
    await page.getByTestId('play-back').click();
    await page.getByTestId('play-back').click();
    await expect(stepper).toHaveAttribute('data-wave', '0');
    await expect(page.getByTestId('wave-1')).toContainText('Not reached yet');
    await page.getByTestId('play-forward').click();
    await expect(stepper).toHaveAttribute('data-wave', '1');
    await page.getByTestId('play-replay').click();
    await expect(page.getByTestId('play-toggle')).toHaveAttribute('aria-label', 'Pause');
    await page.getByTestId('play-toggle').click();
    await expect(page.getByTestId('play-toggle')).toHaveAttribute('aria-label', 'Play the shockwave');
    await page.getByTestId('play-toggle').click();
    await wavesLanded(page);
  });

  test('with reduced motion the same information is shown without animation', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openStudio(page);
    const result = simulate(demo, lead.shocks);
    await page.getByTestId('preset-lose-launch-lead').click();
    // No waiting: every wave is on screen at once.
    await expect(page.getByTestId('wave-stepper')).toHaveAttribute('data-done', 'true', { timeout: 1500 });
    await expect(page.getByTestId('playback-status')).toContainText('Motion is reduced');
    await expect(page.getByTestId('play-toggle')).toBeDisabled();
    for (const wave of result.waves) await expect(page.getByTestId(`wave-${wave.wave}`).locator('.br-impact')).toHaveCount(wave.nodeIds.length);
    expect(await barColumn(page, 'shocked')).toEqual(pick(result.shocked.metrics, HEADLINE));
    // The waves can still be read one at a time.
    await page.getByTestId('play-back').click();
    await expect(page.getByTestId('wave-stepper')).toHaveAttribute('data-wave', '2');
    await expect(page.getByTestId('wave-3')).toContainText('Not reached yet');
    await page.getByTestId('play-forward').click();
    await expect(page.getByTestId('wave-stepper')).toHaveAttribute('data-done', 'true');
    await shot(page, '17-studio-reduced-motion-light');
  });
});

test.describe('Studio: keyboard, search and filters', () => {
  test('the whole flow works from the keyboard', async ({ page }) => {
    await openStudio(page);
    // Pick a person and remove them without a pointer.
    await page.getByLabel('A person is gone').focus();
    await page.getByLabel('A person is gone').selectOption(DEMO_IDS.people.priya);
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('shock-remove')).toBeFocused();
    await page.keyboard.press('Enter');
    await wavesLanded(page);

    // Every node is a focus stop with a spoken name; arrows move between nodes; Enter inspects.
    const goal = page.locator(`[data-node-id="${DEMO_IDS.goals.launch}"]`);
    await goal.focus();
    await expect(goal).toHaveAttribute('aria-label', /Quillpond Pro is generally available, Goal, QP-G1, Ship Confidence \d+, wave 3, at risk \+14d/);
    await page.keyboard.press('ArrowLeft');
    const moved = await page.evaluate(() => document.activeElement?.getAttribute('data-node-id'));
    expect(moved).toBeTruthy();
    expect(moved).not.toBe(DEMO_IDS.goals.launch);
    await goal.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('inspect-drawer')).toHaveAttribute('data-node-id', DEMO_IDS.goals.launch);
    await page.getByTestId('inspect-close').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('inspect-drawer')).toBeHidden();

    // B on a node breaks it, the keyboard twin of the Blast Zone.
    const team = page.locator(`[data-node-id="${DEMO_IDS.teams.legal}"]`);
    await team.focus();
    await page.keyboard.press('b');
    await expect(page.locator('.br-shock')).toHaveCount(2);
    await expect(page.locator('.br-shock').nth(1)).toContainText('Legal loses 50% of its capacity');

    // Dialogs trap focus and give it back.
    await page.getByTestId('open-scenarios').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('scenario-dialog')).toBeVisible();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('open-scenarios')).toBeFocused();
  });

  test('search finds a node and filters hide a type', async ({ page }) => {
    await openStudio(page);
    const search = page.getByRole('combobox', { name: 'Search the graph' });
    await search.fill('helena');
    const results = page.getByRole('listbox', { name: 'Matching nodes' }).getByRole('option');
    await expect(results).toHaveCount(1);
    await expect(results).toContainText('Helena Sorensen');
    await search.press('Enter');
    await expect(page.getByTestId('inspect-drawer')).toHaveAttribute('data-node-id', DEMO_IDS.people.helena);
    await expect(page.getByTestId('inspect-drawer')).toContainText('Single point of failure for 2 items');
    await search.fill('zzzz');
    await expect(page.getByText('Nothing matches "zzzz".')).toBeVisible();
    await search.fill('');

    const people = page.getByRole('button', { name: /^People/ });
    await expect(people).toHaveAttribute('aria-pressed', 'true');
    await people.click();
    await expect(people).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-kind="person"]')).toHaveCount(0);
    await expect(page.locator('[data-kind="goal"]')).toHaveCount(3);
    await people.click();
    await expect(page.locator('[data-kind="person"]')).toHaveCount(11);
  });
});

test.describe('Studio: Ask @Rebalance', () => {
  test('locally it opens a clearly labelled simulation driven by the real plan', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openStudio(page);
    const result = simulate(demo, lead.shocks);
    const plan = proposeRebalance(demo, result);
    await page.getByTestId('preset-lose-launch-lead').click();
    await page.getByTestId('tab-plan').click();
    await page.getByTestId('ask-rebalance').click();
    const chat = page.getByTestId('rebalance-chat');
    await expect(chat).toContainText('Local simulation, not Rovo');
    await expect(chat.getByTestId('chat-notice')).toContainText('No language model is involved');
    await expect(chat).toContainText('What breaks if Priya Raman leaves? Simulate it, then propose a rebalance plan.');
    await expect(chat).toContainText(`Ship Confidence drops from ${result.baseline.metrics.shipConfidence} to ${result.shocked.metrics.shipConfidence}.`);
    await expect(chat).toContainText(`Ship Confidence ${plan.recovery.shipConfidence.shocked} → ${plan.recovery.shipConfidence.healed}`);
    await expect(chat.locator('tbody tr')).toHaveCount(plan.actions.filter((a) => a.type !== 'create_handover_task').length);
    await shot(page, '18-studio-rebalance-simulation-light');
    await chat.getByTestId('chat-yes').click();
    await expect(chat.getByTestId('chat-result')).toContainText('Simulated only: nothing was written');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('plan-tab')).toBeVisible();
  });
});

test.describe('Studio: empty, sparse and failing data', () => {
  test('an empty graph leads to Seed Demo Org, and Reset Demo Data leads back', async ({ page }) => {
    await page.goto(url('studio', { graph: 'empty' }));
    const empty = page.getByTestId('empty-state');
    await expect(empty).toBeVisible();
    await expect(empty).toContainText('Nothing to shake yet');
    await expect(page.getByTestId('graph-canvas')).toHaveCount(0);
    await shot(page, '19-studio-empty-light');

    await page.getByTestId('empty-seed').click();
    const seed = page.getByTestId('demo-seed-dialog');
    await expect(seed.getByTestId('demo-plain')).toHaveText('It creates only new items, and every one is tagged blastradius-demo. Nothing that already exists is changed.');
    await shot(page, '20-studio-seed-confirm-light');
    await seed.getByTestId('demo-confirm').click();
    await expect(seed.getByTestId('demo-result')).toContainText('Nothing was created on any site');
    await seed.getByTestId('demo-done').click();
    await expect(page.getByTestId('graph-canvas')).toBeVisible();
    await expect(page.getByTestId('provenance')).toContainText(`${demo.nodes.length} nodes`);
    await expect(page.getByTestId('overall-confidence')).toHaveText(String(fragility.metrics.shipConfidence));

    await page.getByTestId('open-demo-menu').click();
    await page.getByTestId('menu-reset').click();
    const reset = page.getByTestId('demo-reset-dialog');
    await expect(reset.getByTestId('demo-plain')).toHaveText('It removes only items tagged blastradius-demo, the ones "Seed Demo Org" created. Nothing else is touched.');
    await reset.getByTestId('demo-confirm').click();
    await reset.getByTestId('demo-done').click();
    await expect(page.getByTestId('empty-state')).toBeVisible();
  });

  test('a nearly empty graph still works, with a badge per data source', async ({ page }) => {
    const sparse = sparseOrg(REF);
    const report = analyzeFragility(sparse);
    await openStudio(page, { graph: 'sparse' });
    for (const source of ['teamwork-graph', 'jira', 'confluence']) {
      await expect(page.getByTestId('source-badges').locator(`[data-source="${source}"]`)).toBeVisible();
    }
    await expect(page.getByTestId('sparse-note')).toContainText('This graph is small (7 nodes, no goals)');
    await expect(page.getByTestId('overall-confidence')).toHaveText(String(report.metrics.shipConfidence));
    await expect(page.getByTestId('overview-tab')).toContainText('scored on the whole graph because it has no goals');
    expect(await barColumn(page, 'before')).toEqual(pick(report.metrics, HEADLINE));
    // No presets (their targets are not in this graph), but the controls work.
    await expect(page.locator('[data-testid^="preset-"]')).toHaveCount(0);
    await page.getByLabel('A person is gone').selectOption('person:sam-otieno');
    await page.getByTestId('shock-remove').click();
    await wavesLanded(page);
    const result = simulate(sparse, [{ type: 'remove_person', personId: 'person:sam-otieno' }]);
    expect(await barColumn(page, 'shocked')).toEqual(pick(result.shocked.metrics, HEADLINE));
    // The engine reported the edge that points at nothing; the UI passes the note on.
    await expect(page.locator('.br-warnings').first()).toBeVisible();
    await page.getByTestId('tab-plan').click();
    await page.getByTestId('propose-plan').click();
    await expect(page.getByTestId('plan-tab')).toBeVisible();
    expect(await barColumn(page, 'healed')).toEqual(pick(proposeRebalance(sparse, result).metrics.healed, HEADLINE));
    await shot(page, '21-studio-sparse-light');
  });

  test('a failed load shows a real error state and an honest fallback', async ({ page }) => {
    await page.goto(url('studio', { fail: 'load' }));
    const error = page.getByTestId('error-state');
    await expect(error).toContainText('The graph could not be loaded');
    await expect(error).toContainText('simulated failure');
    await shot(page, '22-studio-error-light');
    await page.getByTestId('error-fallback').click();
    await expect(page.getByTestId('graph-canvas')).toBeVisible();
    const banner = page.getByTestId('provenance-banner');
    await expect(banner).toHaveAttribute('data-origin', 'fallback');
    await expect(banner).toContainText('Fallback demo data.');
    await expect(banner).toContainText('Nothing here comes from your site.');
    await expect(page.getByTestId('origin-badge')).toHaveText('Fallback');
  });

  test('Try again after a failed load recovers', async ({ page }) => {
    await page.goto(url('studio', { fail: 'load' }));
    await page.getByTestId('error-retry').click();
    await expect(page.getByTestId('graph-canvas')).toBeVisible();
    await expect(page.getByTestId('provenance-banner')).toHaveAttribute('data-origin', 'demo-local');
  });
});

test.describe('Studio: responsive', () => {
  for (const size of [
    { name: '1024', width: 1024, height: 768 },
    { name: '1280', width: 1280, height: 800 },
    { name: '1920', width: 1920, height: 1080 },
    { name: '4k', width: 3840, height: 2160 },
  ]) {
    test(`no overflow and nothing clipped at ${size.width} x ${size.height}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await openStudio(page);
      await page.getByTestId('preset-lose-launch-lead').click();
      await wavesLanded(page);
      const overflow = await page.evaluate(() => ({
        x: document.documentElement.scrollWidth - window.innerWidth,
        y: document.documentElement.scrollHeight - window.innerHeight,
      }));
      expect(overflow).toEqual({ x: 0, y: 0 });
      // Every headline metric is fully inside the viewport.
      for (const key of HEADLINE) {
        const box = await page.getByTestId(`metric-${key}-shocked`).boundingBox();
        expect(box).toBeTruthy();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(size.height);
      }
      await expect(page.getByTestId('impact-tab')).toBeVisible();
      await shot(page, `23-studio-${size.name}-light`);
    });
  }
});
