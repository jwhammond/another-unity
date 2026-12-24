// SPDX-License-Identifier: GPL-3.0-or-later
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { parseGame } from '@another-unity/engine';
import { GAME, GAME_DIR } from './setup';

const GUARD = 'away.cave.character';

declare global {
  interface Window { __opened?: string[] }
}

/** games/e2e-editor's YAML, as the engine reads it. */
function yamlFiles(dir: string): { path: string; text: string }[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.yaml'))
    .map(e => {
      const path = join(e.parentPath, e.name);
      return { path: relative(dir, path), text: readFileSync(path, 'utf8') };
    });
}

/** Where a pixel of the scene's 640×480 picture is on the page. */
async function onPicture(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await page.locator('.scene-picture').boundingBox())!;
  return { x: box.x + (x / 640) * box.width, y: box.y + (y / 480) * box.height };
}

async function clickPicture(page: Page, x: number, y: number): Promise<void> {
  const p = await onPicture(page, x, y);
  await page.mouse.click(p.x, p.y);
}

/** Types into a field the editor reads on change. */
async function type(page: Page, label: string, text: string): Promise<void> {
  const field = page.getByLabel(label, { exact: true });
  await field.fill(text);
  await field.blur();
}

/** The game app's URL the editor last sent a tab to (window.open is replaced, so nothing opens). */
async function opened(page: Page): Promise<URL> {
  return new URL(await page.evaluate(() => window.__opened!.at(-1)!));
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('builds and plays a two-scene game', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.__opened = [];
    // (a Play button opens a blank tab at once, then sends it to the game once its save is through)
    window.open = (url?: string | URL) => {
      if (url) window.__opened!.push(String(url));
      const location = { set href(to: string) { window.__opened!.push(to); } };
      return { location, close() {} } as unknown as Window;
    };
  });
  await page.goto('/');
  await expect(page.locator('.frame-corner')).toHaveText(GAME);

  // a walkable scene, and a way into it from the landing
  await button(page, 'Add scene').click();
  const add = page.getByRole('dialog', { name: 'Add scene' });
  await add.getByLabel('Id').fill('away.cave');
  await add.getByRole('button', { name: 'Add' }).click();
  await button(page, 'Link').click();
  const link = page.getByRole('dialog', { name: 'Link scenes' });
  await link.getByLabel('From').selectOption('away.landing');
  await link.getByLabel('To').selectOption('away.cave');
  await link.getByRole('button', { name: 'Exit' }).click();
  await expect(link).toBeHidden();

  // the cave: a second floor (closed on its first corner), an entry and a character
  await button(page, 'Open').click();
  await expect(page.locator('.scene-sub')).toContainText('away.cave');
  await button(page, 'Floor').click();
  for (const [x, y] of [[80, 200], [300, 200], [300, 280], [80, 280], [81, 201]]) await clickPicture(page, x, y);
  await expect(page.getByRole('region', { name: 'Floor' }).getByRole('button')).toHaveText([/^ground/, /^floor/]);
  await button(page, 'Entry').click();
  await clickPicture(page, 200, 420);
  await expect(page.getByRole('region', { name: 'Entries' })).toContainText('arrival');
  await button(page, 'Hotspot').click();
  await page.getByLabel('Kind').selectOption('character');
  const from = await onPicture(page, 420, 220);
  const to = await onPicture(page, 480, 340);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.scene-sub')).toHaveText(`Hotspot · character · ${GUARD}`);

  // its conversation: a choice with an exchange after it, and one the captain says their own way
  await button(page, 'Dialogue').click();
  await button(page, 'New').click();
  const conv = page.getByRole('dialog', { name: 'Add conversation' });
  await conv.getByLabel('Id').fill('guard_talk');
  await conv.getByRole('button', { name: 'Add' }).click();
  await type(page, 'Menu line', 'Who goes there?');
  await button(page, '+ line').click();
  await page.locator('.choice-panel').getByLabel('Speaker', { exact: true }).selectOption(GUARD);
  await type(page, 'Exchange line', 'Move along.');
  await button(page, '+ choice').click();
  await expect(page.locator('.choice-panel .scene-title')).toHaveText('Choice 1b');
  await type(page, 'Menu line', "We'll be going.");

  // the guard talks with it
  await button(page, 'Scene').click();
  await page.getByLabel('Conversation').selectOption('guard_talk');
  await expect(page.getByLabel('Menu', { exact: true })).toHaveValue('1');

  // named, and saved with Cmd/Ctrl+S while still typing in the name (which the editor reads on leaving the field)
  await page.getByLabel('Name', { exact: true }).fill('Guard');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await expect(page.locator('.problems')).toHaveCount(0);

  // what was saved is a game the engine reads
  const game = parseGame(yamlFiles(GAME_DIR));
  expect(Object.keys(game.screens).sort()).toEqual(['away.cave', 'away.landing', 'ship.bridge']);
  expect(game.objects['away.landing.to_away.cave']).toBeDefined();
  expect(game.objects[GUARD]).toMatchObject({ name: 'Guard', screen: 'away.cave', talk: '@guard_talk,1' });
  const [first, second] = game.conversations.guard_talk.responses;
  expect(first).toMatchObject({ text: 'Who goes there?', exchange: [{ speaker: GUARD, text: 'Move along.' }] });
  expect(second).toMatchObject({ text: "We'll be going." });
  expect(game.screens['away.cave'].markers).toHaveProperty('arrival');

  // Play from here, at the picked entry (Escape, out of the name field the save left the focus in, drops the hotspot)
  await page.getByLabel('Name', { exact: true }).blur();
  await page.keyboard.press('Escape');
  await page.getByRole('region', { name: 'Entries' }).getByRole('button', { name: /^arrival/ }).click();
  await button(page, 'Play').click();
  const here = await opened(page);
  expect(here.origin).toBe('http://localhost:5293');
  expect(Object.fromEntries(here.searchParams)).toEqual({ game: GAME, dev: '', start: 'away.cave', entrance: 'arrival' });

  // the captain says the second choice their own way, and Play this conversation, unsaved, with the captain alone: the
  // line is saved first, then the game starts in the guard's scene and the captain talks to them, so its menu is up
  await button(page, 'Dialogue').click();
  await expect(page.locator('.choice-panel .scene-title')).toHaveText('Choice 1b');
  await type(page, "Captain's line", 'We were just leaving.');
  await expect(page.locator('.frame-title .save')).toHaveText('Save · 1');
  await page.getByRole('group', { name: 'Away team' }).getByLabel('Officer').uncheck();
  await button(page, 'Play this conversation').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  expect(parseGame(yamlFiles(GAME_DIR)).conversations.guard_talk.responses[1]).toMatchObject({ variants: { captain: { text: 'We were just leaving.' } } });
  const talk = await opened(page);
  expect(talk.searchParams.get('start')).toBe('away.cave');
  expect(talk.searchParams.get('team')).toBe('captain');
  expect(talk.searchParams.get('talkTo')).toBe(GUARD);
  const play = await context.newPage();
  play.on('pageerror', e => errors.push(`game: ${e.message}`));
  await play.goto(`${talk.href}&mute`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  const menu = play.getByRole('dialog', { name: 'Say' });
  await expect(menu).toBeVisible({ timeout: 60_000 });
  await expect(menu).toHaveAttribute('data-conversation', 'guard_talk');
  // (the game lists a menu's choices last first, as the original does, each in the leader's words: the captain's for the second)
  expect(await play.evaluate(() => window.__au!.state().awayTeam)).toEqual(['captain']);
  await expect(menu.getByRole('button')).toHaveText(['We were just leaving.', 'Who goes there?']);

  expect(errors).toEqual([]);
});
