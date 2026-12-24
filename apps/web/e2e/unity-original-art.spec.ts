// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
// (for its `window.__au` declaration; Playwright erases the import)
import type {} from '../src/debug';
import { GAME_DIR, gameLifted, NEEDS_GAME, quiet, settled, station, stripButton, watchConsole } from './helpers';

// The original art set and the CRT filter (Plan 36), on the PADD's SETTINGS > GAME page. It needs the lifted game and the original set
// (`npm run art -- original publish all`, docs/unity-local.md "Original art"). ?autosave keeps the autosave on under Playwright, so that
// leaving ORIGINAL can write it and reload to the title.

const originalSet = existsSync(`${GAME_DIR}presentation.original.yaml`);
const NEEDS_ORIGINAL = 'needs the original art set (npm run art -- original publish all, docs/unity-local.md)';

const padd = (page: Page) => page.getByRole('dialog', { name: 'Admin console' });
const inPadd = (page: Page, name: string) => padd(page).getByRole('button', { name, exact: true });

/** The title's Start (or Continue) pressed, once the game is ready. */
async function start(page: Page, label: 'Start' | 'Continue'): Promise<void> {
  await page.waitForFunction(() => window.__au?.ready === true);
  const press = page.locator('#loading .lc-start');
  await expect(press).toBeVisible({ timeout: 30_000 });
  await expect(press).toHaveText(label);
  await press.click();
  await expect(page.locator('#loading')).toHaveCount(0);
}

test('?artset=original: the ART box says ORIGINAL; CRT FILTER ON lays the filter over the frame, and a click goes through it to the canvas', async ({ page }) => {
  test.skip(!gameLifted, NEEDS_GAME);
  test.skip(!originalSet, NEEDS_ORIGINAL);
  const errors = watchConsole(page);
  // (an away room: its picture is the canvas, where the bridge's is HTML over it)
  await page.goto('/play/afu/?game=unity&speed=4&mute&dev&start=horst3.s01&artset=original');
  await page.waitForFunction(() => window.__au?.ready === true);
  await settled(page);
  await page.keyboard.press('Escape');
  await inPadd(page, 'SETTINGS').click();
  await expect(inPadd(page, 'ART ORIGINAL')).toBeVisible();
  // (the canvas is shown with hard pixels: the browser's own fraction-of-a-pixel stretch of it smooths nothing)
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('view')!).imageRendering)).toBe('pixelated');

  await expect(page.locator('.au-crt')).toHaveCount(0);
  await inPadd(page, 'CRT FILTER ON').click();
  await expect(inPadd(page, 'CRT FILTER ON')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.au-crt')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(padd(page)).toHaveCount(0);
  // (the middle of the room, under the filter: the canvas is what a press there finds, and what gets it)
  const frame = (await page.locator('.au-crt').boundingBox())!;
  const at = { x: frame.x + frame.width / 2, y: frame.y + frame.height * 0.4 };
  expect(await page.evaluate(p => document.elementFromPoint(p.x, p.y)?.id, at)).toBe('view');
  await page.evaluate(() => {
    document.getElementById('view')!.addEventListener('pointerdown', () => { (window as unknown as { canvasPressed?: boolean }).canvasPressed = true; });
  });
  await page.mouse.click(at.x, at.y);
  expect(await page.evaluate(() => (window as unknown as { canvasPressed?: boolean }).canvasPressed)).toBe(true);
  expect(errors).toEqual([]);
});

test('from ORIGINAL, ART goes to OFF at once, then to REPAINTED, which reloads to the title', async ({ page }) => {
  test.skip(!gameLifted, NEEDS_GAME);
  test.skip(!originalSet, NEEDS_ORIGINAL);
  test.setTimeout(300_000);
  const errors = watchConsole(page);
  // (no movies: the opening is a movie, and nothing here needs it)
  await page.addInitScript(() => {
    if (!localStorage.getItem('au.settings')) localStorage.setItem('au.settings', JSON.stringify({ movies: false }));
  });
  await page.goto('/play/afu/?game=unity&speed=4&mute&dev&autosave&artset=original');
  await start(page, 'Start');
  await quiet(page);
  await expect(station(page, 'bridge')).toBeVisible();

  // ORIGINAL to OFF: at once, on the same page
  await page.evaluate(() => { (window as unknown as { samePage?: boolean }).samePage = true; });
  await stripButton(page, 'admin').click();
  await inPadd(page, 'SETTINGS').click();
  await inPadd(page, 'ART ORIGINAL').click();
  await expect(inPadd(page, 'ART OFF')).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(await page.evaluate(() => (window as unknown as { samePage?: boolean }).samePage)).toBe(true);

  // and OFF to REPAINTED: the autosave is written and the page reloads to the title (without ?artset), where Continue goes on
  await inPadd(page, 'ART OFF').click();
  await page.waitForURL(url => !url.search.includes('artset'), { timeout: 30_000 });
  await start(page, 'Continue');
  expect(await page.evaluate(() => (window as unknown as { samePage?: boolean }).samePage)).toBeUndefined();
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('au.settings') ?? '{}') as { art?: boolean; artSet?: string });
  expect([kept.art, kept.artSet]).toEqual([true, 'repainted']);
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('view')!).imageRendering)).toBe('auto');
  expect(errors).toEqual([]);
});
