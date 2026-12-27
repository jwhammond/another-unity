// SPDX-License-Identifier: GPL-3.0-or-later
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { parseGame } from '@another-unity/engine';
import { dragToInventory, settled } from '../../web/e2e/helpers';
import { GAME, GAME_DIR } from './setup';

const GUARD = 'away.cave.character';
const KEEPER = 'away.landing.character';
/** A 1×1 magenta PNG: the rod's icon, and so its picture in the scene. */
const ICON = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z/AfAAQAAf8iCjrwAAAAAElFTkSuQmCC', 'base64');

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

/** Opens the editor, with the tabs its Play buttons open recorded instead; page errors go to `errors`. */
async function openEditor(page: Page, errors: string[]): Promise<void> {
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
}

/** Drags a box on the scene's picture, as the Hotspot tool draws one. */
async function dragPicture(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const a = await onPicture(page, ...from);
  const b = await onPicture(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
}

test('builds and plays a two-scene game', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);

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
  await dragPicture(page, [420, 220], [480, 340]);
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
  await type(page, "Captain Rowan's line", 'We were just leaving.');
  await expect(page.locator('.frame-title .save')).toHaveText('Save · 1');
  for (const other of ['Lieutenant Kesh', 'Lt. Commander Teague']) await page.getByRole('group', { name: 'Away team' }).getByLabel(other).uncheck();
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

// (in the landing, with names of its own: it runs alone or after the test above)
test('items: make one, place it, give another, pick it up in the game', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);

  // the rod, with an icon
  await button(page, 'Items').click();
  const newItem = async (name: string) => {
    await button(page, 'New item').click();
    const add = page.getByRole('dialog', { name: 'New item' });
    await add.getByLabel('Item name').fill(name);
    await add.getByRole('button', { name: 'Add' }).click();
    await expect(add).toBeHidden();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);
  };
  await newItem('Isolinear rod');
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Import icon').click();
  await (await chooser).setFiles({ name: 'rod.png', mimeType: 'image/png', buffer: ICON });
  await expect(page.getByRole('img', { name: 'icon' })).toBeVisible();

  // placed in the landing with the Item tool
  await button(page, 'Scene').click();
  await page.locator('.scene-pick').getByRole('button', { name: /landing/i }).click();
  await button(page, 'Item').click();
  await button(page, 'Isolinear rod').click();
  // (the tool reads the picture's shape first, and says to click again until it has)
  await expect(async () => {
    await clickPicture(page, 480, 420);
    await expect(page.locator('.scene-sub')).toContainText('isolinear_rod', { timeout: 1_000 });
  }).toPass();

  // the key, and someone in the landing whose conversation gives it
  await button(page, 'Items').click();
  await newItem('Key');
  await button(page, 'Scene').click();
  await button(page, 'Hotspot').click();
  await page.getByLabel('Kind').selectOption('character');
  await dragPicture(page, [150, 240], [210, 370]);
  await expect(page.locator('.scene-sub')).toHaveText(`Hotspot · character · ${KEEPER}`);
  await button(page, 'Dialogue').click();
  await button(page, 'New').click();
  const conv = page.getByRole('dialog', { name: 'Add conversation' });
  await conv.getByLabel('Id').fill('key_talk');
  await conv.getByRole('button', { name: 'Add' }).click();
  await type(page, 'Menu line', 'Have you a key?');
  await button(page, '+ give item').click();
  await page.getByLabel('Item', { exact: true }).selectOption('key');
  // (a second choice: with only one, the game says it without putting up a menu)
  await button(page, '+ choice').click();
  await expect(page.locator('.choice-panel .scene-title')).toHaveText('Choice 1b');
  await type(page, 'Menu line', 'Never mind.');
  await button(page, 'Scene').click();
  await page.getByLabel('Conversation').selectOption('key_talk');
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');

  // what was saved is a game the engine reads
  const game = parseGame(yamlFiles(GAME_DIR));
  expect(game.objects.isolinear_rod).toMatchObject({ name: 'Isolinear rod', screen: 'away.landing' });
  expect(game.objects.key).toMatchObject({ name: 'Key', screen: null });
  expect(game.conversations.key_talk.responses[0].results).toEqual([[{ do: [{ alter: { object: 'key', get: true, active: true } }] }]]);

  // in the game: the guard's menu is up, and the choice hands the key over
  await button(page, 'Dialogue').click();
  await button(page, 'Play this conversation').click();
  const talk = await opened(page);
  expect(talk.searchParams.get('talkTo')).toBe(KEEPER);
  const play = await context.newPage();
  play.on('pageerror', e => errors.push(`game: ${e.message}`));
  await play.goto(`${talk.href}&mute&speed=4`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  const menu = play.getByRole('dialog', { name: 'Say' });
  await expect(menu).toBeVisible({ timeout: 60_000 });
  const inventory = play.getByRole('group', { name: /^Inventory/ });
  await expect(inventory.getByRole('button')).toHaveCount(0);
  await menu.getByRole('button', { name: 'Have you a key?' }).click();
  await expect(inventory.getByRole('button', { name: 'Key', exact: true })).toBeVisible({ timeout: 60_000 });

  // the rod's picture is in the scene until it is dragged onto the inventory (the engine's own gesture)
  const shown = () => play.evaluate(() => window.__au!.art().shown);
  await expect.poll(shown, { timeout: 30_000 }).toContain('isolinear_rod');
  await settled(play);
  await dragToInventory(play, 'isolinear_rod');
  await expect(inventory.getByRole('button', { name: 'Isolinear rod', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect.poll(shown).not.toContain('isolinear_rod');

  expect(errors).toEqual([]);
});
