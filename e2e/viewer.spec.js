import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { scratchExamples, startViewer } from '../test/support/viewer.js';

let examples, viewer;
test.beforeAll(async () => {
  examples = await scratchExamples();
  viewer = await startViewer({ dir: examples.dir });
});
test.afterAll(async () => {
  await viewer?.stop();
  await examples?.remove();
});

const open = (page, hash = '') => page.goto(`${viewer.url}/${hash}`);

test('lists every spec with its result', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { name: 'Specs', level: 1 })).toBeVisible();
  const twoPhase = page.locator('.spec-card', { hasText: 'TwoPhase' });
  await expect(twoPhase).toContainText('Error found');
  await expect(twoPhase).toContainText('4 variables · 7 actions · 3 properties');
  await expect(page.locator('.spec-card', { hasText: 'DieHard' })).toContainText('Not checked');
});

test('shows what a spec models', async ({ page }) => {
  await open(page);
  await page.locator('.spec-card', { hasText: 'TwoPhase' }).click();
  await expect(page.getByRole('heading', { name: 'TwoPhase', level: 1 })).toBeVisible();
  await expect(page.locator('.result')).toContainText('TCConsistent is violated.');
  await expect(page.locator('.row', { hasText: 'RM' }).first()).toContainText('RM = {r1, r2, r3}');
  await expect(page.locator('.row', { hasText: 'rmState[rm] is the state' }))
    .toContainText('rmState ∈ [RM → {"working", "prepared", "committed", "aborted"}]');
  await expect(page.locator('.life', { hasText: 'rmState' }).locator('.move')).toHaveCount(5);
  await expect(page.locator('details.act')).toHaveCount(7);
});

test('explains an action and links to its source', async ({ page }) => {
  await open(page, '#/spec/TwoPhase.tla/overview');
  const action = page.locator('details.act', { hasText: 'RMChooseToAbort(rm)' });
  await action.locator('summary').click();
  await expect(action.locator('.clause.when')).toContainText('rmState[rm] ∈ {"working", "prepared"}');
  await expect(action.locator('.clause.then')).toContainText('rmState′ = [rmState EXCEPT ![rm] = "aborted"]');
  await expect(action.locator('.clause.keep')).toContainText('tmState, tmPrepared, msgs');
  await action.getByRole('link', { name: 'Line 57 in the source' }).click();
  await expect(page).toHaveURL(/#\/spec\/TwoPhase\.tla\/source\/57$/);
  await expect(page.locator('#L57')).toHaveClass(/mark/);
  await expect(page.locator('#L57')).toBeInViewport();
});

test('steps through the counterexample', async ({ page }) => {
  await open(page, '#/spec/TwoPhase.tla/overview');
  await page.getByRole('link', { name: 'See the trace →' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('TCConsistent is violated.');
  const steps = page.locator('.step');
  await expect(steps).toHaveCount(10);
  await expect(steps.nth(3)).toContainText('RMChooseToAbort(r1)');
  await expect(steps.nth(3).locator('.changes')).toHaveText('rmState[r1]"prepared"→"aborted"');
  await expect(steps.last().locator('.verdict')).toHaveText('TCConsistent is false in this state.');
  await steps.nth(8).getByText('Full state').click();
  await expect(steps.nth(8).locator('.state')).toContainText('tmState"committed"');
});

test('switches the source between symbols and ASCII, and shows the model', async ({ page }) => {
  await open(page, '#/spec/TwoPhase.tla/source');
  await expect(page.locator('#L78')).toContainText('TPSpec ≜ TPInit ∧ □[TPNext]_vars');
  await page.getByRole('button', { name: 'ASCII' }).click();
  await expect(page.locator('#L78')).toContainText('TPSpec == TPInit /\\ [][TPNext]_vars');
  await page.reload();
  await expect(page.locator('#L78')).toContainText('TPSpec ==');
  await page.getByRole('button', { name: 'Symbols' }).click();
  await page.getByRole('button', { name: 'TwoPhase.cfg' }).click();
  await expect(page.locator('.code')).toContainText('INVARIANT TPTypeOK TCConsistent');
});

test('runs a check from the page', async ({ page }) => {
  await open(page, '#/spec/DieHard.tla/overview');
  const result = page.locator('.result');
  await expect(result).toContainText('Nothing has checked this spec yet.');
  await expect(page.getByRole('link', { name: /^Trace/ })).toHaveCount(0);

  await result.getByRole('button', { name: 'Run check' }).click();
  await expect(result).toContainText('NotSolved is violated.');
  await expect(result).toContainText(/Checked with everystate [\d.]+ just now\./);
  await expect(result.getByRole('button', { name: 'Run again' })).toBeVisible();

  await result.getByRole('link', { name: 'See the trace →' }).click();
  await expect(page.locator('.step')).toHaveCount(7);
  await expect(page.locator('.step').last().locator('.verdict')).toHaveText('NotSolved is false in this state.');
  await page.getByRole('link', { name: /^Properties/ }).click();
  await expect(page.locator('.prop', { hasText: 'NotSolved' })).toContainText('Violated');
  await expect(page.locator('.prop', { hasText: 'NotSolved' })).toContainText('TLC finds a solution');
});

test('steps through the counterexample alongside the source', async ({ page }) => {
  await open(page, '#/spec/TwoPhase.tla/trace');
  await page.getByRole('link', { name: 'Step through it with the source →' }).click();
  await expect(page).toHaveURL(/#\/spec\/TwoPhase\.tla\/source$/);
  const nav = page.locator('.ex-nav');
  const run = page.locator('#ex-source .ln.run');
  await expect(nav).toContainText('State 1 of 10');
  await expect(page.locator('.ex-violation')).toHaveText('TCConsistent breaks at state 10, further along this run.');
  // The first state comes from the initial predicate.
  await expect(run.first()).toContainText('TPInit ≜');
  await expect(run.first()).toContainText('the starting state');

  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await expect(nav).toContainText('State 4 of 10');
  await expect(page.locator('.ex-side h3', { hasText: 'State 4' })).toHaveText('State 4, after RMChooseToAbort(r1)');
  await expect(run).toHaveCount(4);
  await expect(run.nth(0)).toContainText('rm = r1');
  await expect(run.nth(1)).toContainText('✓ held');
  await expect(run.nth(2)).toContainText('rmState[r1] → "aborted"');
  await expect(run.nth(3)).toContainText('unchanged');
  // Stepping happens in the page: nothing is fetched and nothing says it is working.
  await expect(page.locator('.ex-side .status.running')).toHaveCount(0);

  await page.keyboard.press('End');
  await expect(nav).toContainText('State 10 of 10');
  await expect(page.locator('.ex-violation')).toHaveText('TCConsistent is false in this state.');
  await expect(run.filter({ hasText: 'RMRcvCommitMsg(rm) ≜' })).toContainText('rm = r2');
  const broken = page.locator('#ex-source .ln.broken');
  await expect(broken.first()).toContainText('TCConsistent ≜');
  await expect(broken.first()).toContainText('✗ false in this state');

  await page.getByRole('button', { name: 'Previous state' }).click();
  await expect(nav).toContainText('State 9 of 10');
  await expect(broken).toHaveCount(0);
  await page.locator('.ex-path button', { hasText: 'RMPrepare(r2)' }).click();
  await expect(nav).toContainText('State 5 of 10');
  await page.keyboard.press('Home');
  await expect(nav).toContainText('State 1 of 10');
  await expect(page.getByRole('button', { name: 'Previous state' })).toBeDisabled();

  // The model file is shown on its own.
  await page.getByRole('button', { name: 'TwoPhase.cfg' }).click();
  await expect(page.locator('.ex-side')).toHaveCount(0);
});

test('picks a model, checks it, and steps through an example run', async ({ page }) => {
  await open(page, '#/spec/DieHard.tla/overview');
  const picker = page.getByRole('combobox', { name: 'Model' });
  await expect(picker).toHaveValue('DieHard');
  await picker.selectOption('DieHard_typeok');
  await expect(page.getByRole('link', { name: /^Properties/ })).toHaveText('Properties1');
  const result = page.locator('.result');
  await expect(result).toContainText('Nothing has checked this spec yet.');
  await result.getByRole('button', { name: 'Run check' }).click();
  await expect(result).toContainText('No errors');
  await result.getByRole('link', { name: 'Step through an example run →' }).click();

  const side = page.locator('.ex-side');
  await expect(side).toContainText('No counterexample, so here is an example run instead.');
  await expect(page.locator('.ex-nav')).toContainText(/State 1 of \d+/);
  await expect(page.locator('#ex-source .ln.run').first()).toContainText('Init ≜');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.ex-nav')).toContainText('State 2 of');
  await expect(page.locator('.ex-side h3', { hasText: 'State 2' })).toContainText(/after (Fill|Empty|SmallTo|BigTo)/);
  await expect(page.locator('#ex-source .ln.run').first()).toContainText(/(Fill|Empty|SmallTo|BigTo)\w* ≜/);
  // The model stays picked across tabs.
  await expect(page.getByRole('combobox', { name: 'Model' })).toHaveValue('DieHard_typeok');
  await side.getByRole('button', { name: 'Another run' }).click();
  await expect(page.locator('.ex-nav')).toContainText(/State 1 of \d+/);
});

test('hovering a name shows what it is and where it is defined', async ({ page }) => {
  await open(page, '#/spec/DieHard.tla/source');
  const card = page.getByRole('tooltip');
  const fillSmall = page.locator('#L41 .t-ref', { hasText: 'FillSmall' });

  await fillSmall.hover();
  await expect(card).toBeVisible();
  await expect(card.locator('.card-kind')).toHaveText('Action');
  await expect(card).toContainText('Fill a jug from the faucet.');
  await expect(card).toContainText('Changes small · keeps big · always possible');
  await expect(card.locator('.code')).toContainText("FillSmall ≜ ∧ small′ = 3");
  await page.mouse.move(0, 0);
  await expect(card).toBeHidden();

  // Keyboard users get the same card, and Escape closes it.
  await page.locator('#L19').getByText('small', { exact: true }).focus();
  await expect(card.locator('.card-kind')).toHaveText('Variable');
  await expect(card).toContainText('Gallons of water in the 3 gallon jug.');
  await expect(card.locator('.facts .f').first()).toHaveText('small ∈ 0..3');
  await expect(card.locator('.facts')).toContainText('TypeOK, Init, FillSmall');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();

  // Where a name is defined, the card spells out the action instead of repeating its code.
  await page.locator('#L19').getByText('FillSmall', { exact: true }).hover();
  await expect(card.locator('.card-kind')).toHaveText('Action');
  await expect(card.locator('.clause.when')).toHaveText('WhenAlways possible');
  await expect(card.locator('.clause.then')).toHaveText("Thensmall′ = 3");
  await expect(card.locator('.clause.keep')).toHaveText('Keepsbig');
  await expect(card.locator('.facts')).toContainText('Used inNext');
  await expect(card.locator('.code')).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(card).toBeHidden();

  // The card links to where the name is defined.
  await fillSmall.hover();
  await card.getByRole('link', { name: 'line 19' }).click();
  await expect(page).toHaveURL(/#\/spec\/DieHard\.tla\/source\/19$/);
  await expect(page.locator('#L19')).toHaveClass(/mark/);
  await expect(card).toBeHidden();
});

test('updates when a spec changes on disk', async ({ page }) => {
  await open(page, '#/spec/DieHard.tla/overview');
  const file = path.join(examples.dir, 'DieHard.tla');
  const source = (await readFile(file, 'utf8')).replace('Gallons of water in the 3 gallon jug.', 'Water in the small jug.');
  // The page may not be listening yet when the first save lands, so save again until the change shows.
  let saves = 0;
  await expect(async () => {
    await writeFile(file, `${source}\\* save ${++saves}\n`);
    await expect(page.locator('.row', { hasText: 'small' })).toContainText('Water in the small jug.', { timeout: 1000 });
  }).toPass();
  // The check run earlier no longer matches the spec.
  await expect(page.locator('.check-row')).toContainText('The spec has changed since this check.');
});
