// SPDX-License-Identifier: GPL-3.0-or-later
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { parseGame } from '@another-unity/engine';
import { encodeGrey16 } from '@another-unity/engine/view/grey16';
import { parsePresentation } from '@another-unity/engine/view/package';
import { act, dragToInventory, heard, settled, watchConsole } from '../../web/e2e/helpers';
import { GAME, GAME_DIR, REPO } from './setup';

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

/**
 * Where a pixel of the scene's picture (`width`×480) is on the page. A wide scene's picture scrolls across: one whose pixel is
 * out of sight is scrolled to bring it to the middle first.
 */
async function onPicture(page: Page, x: number, y: number, width = 640): Promise<{ x: number; y: number }> {
  const scroll = page.locator('.scene-scroll');
  const view = (await scroll.boundingBox())!;
  let box = (await page.locator('.scene-picture').boundingBox())!;
  const at = box.x + (x / width) * box.width;
  if (at < view.x + 2 || at > view.x + view.width - 2) {
    await scroll.evaluate((el, left) => { el.scrollLeft = left; }, at - box.x - view.width / 2);
    box = (await page.locator('.scene-picture').boundingBox())!;
  }
  return { x: box.x + (x / width) * box.width, y: box.y + (y / 480) * box.height };
}

async function clickPicture(page: Page, x: number, y: number, width = 640): Promise<void> {
  const p = await onPicture(page, x, y, width);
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

/** Drags a box on the scene's picture (`width`×480), as the Hotspot tool draws one. */
async function dragPicture(page: Page, from: [number, number], to: [number, number], width = 640): Promise<void> {
  const a = await onPicture(page, ...from, width);
  const b = await onPicture(page, ...to, width);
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
  await page.getByLabel(/^Kind/).selectOption('character');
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
  await page.getByLabel(/^Kind/).selectOption('character');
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

/**
 * The landing's estimated depth map: the floor's values rise with its row (100 a row below row 100), and a pillar at columns
 * 300-340, from the top down to row 400, has row 400's value all the way up, so it stands in front of the floor above row 400.
 */
function pillarDepth(): { width: number; height: number; data: Uint16Array } {
  const data = new Uint16Array(640 * 480);
  for (let y = 0; y < 480; y++) {
    for (let x = 0; x < 640; x++) data[y * 640 + x] = x >= 300 && x <= 340 && y <= 400 ? 100 * (400 - 100) : Math.max(0, 100 * (y - 100));
  }
  return { width: 640, height: 480, data };
}

/**
 * The same pillar as an estimator might write it: an 8-bit RGB PNG, grey, its values on a square-root curve rather than in proportion
 * to the floor's rows, so the fit on the floor depends on which rows the floor covers. Not a grey PNG: the browser decodes it.
 */
function rgbPillar(): Buffer {
  const { width, height, data } = pillarDepth();
  const max = data.reduce((a, v) => Math.max(a, v), 0);
  const png = new PNG({ width, height });
  for (let i = 0; i < data.length; i++) {
    const v = Math.round(Math.sqrt(data[i]! / max) * 255);
    png.data.set([v, v, v, 255], 4 * i);
  }
  return PNG.sync.write(png, { colorType: 2 });
}

/** Where a pixel of the game's 640×480 picture is on its page. */
async function onGame(play: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await play.locator('#view').boundingBox())!;
  return { x: box.x + (x / 640) * box.width, y: box.y + (y / 480) * box.height };
}

/** The colour on the game's page at a page point. */
async function colourAt(play: Page, p: { x: number; y: number }): Promise<[number, number, number]> {
  const png = PNG.sync.read(await play.screenshot({ clip: { x: Math.floor(p.x), y: Math.floor(p.y), width: 1, height: 1 } }));
  return [png.data[0]!, png.data[1]!, png.data[2]!];
}

const farthest = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

// (in the landing, with names of its own: it runs alone or after the tests above)
test('per-pixel depth: a pillar in the front map hides the leader behind it and lets a click through', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);
  await button(page, 'Scene').click();
  await page.locator('.scene-pick').getByRole('button', { name: /landing/i }).click();

  // the pillar: a look hotspot
  await button(page, 'Hotspot').click();
  await page.getByLabel(/^Kind/).selectOption('look');
  await dragPicture(page, [300, 200], [340, 330]);
  await expect(page.locator('.scene-sub')).toHaveText(/^Hotspot · look · /);
  const pillar = (await page.locator('.scene-sub').textContent())!.replace(/^Hotspot · look · /, '');
  await page.getByLabel('Name', { exact: true }).fill('Pillar');
  await page.getByLabel('Name', { exact: true }).blur();

  // its depth, estimated: fitted on the floor within a few rows
  await page.getByLabel('Depth kind').selectOption('relative');
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Import depth map').click();
  await (await chooser).setFiles({ name: 'depth.png', mimeType: 'image/png', buffer: Buffer.from(await encodeGrey16(pillarDepth())) });
  const background = page.locator('.background-panel');
  await expect(background).toContainText('Estimated');
  const fit = background.locator('dt', { hasText: 'Fit' }).locator('xpath=following-sibling::dd');
  await expect(fit).toHaveText(/^within [\d.]+ rows$/);
  expect(Number(/within ([\d.]+) rows/.exec((await fit.textContent())!)![1])).toBeLessThan(6);
  const exact = (await fit.textContent())!;
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  await expect(page.locator('.problems')).toHaveCount(0);

  // played from the arrival, the captain alone (Escape, out of any field, drops the hotspot)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await page.getByRole('region', { name: 'Entries' }).getByRole('button', { name: /^arrival/ }).click();
  await button(page, 'Play').click();
  const url = await opened(page);
  url.searchParams.set('team', 'captain');
  const play = await context.newPage();
  // (the GL's complaints too: a front test that doesn't compile is a console error, and the figure would simply draw whole)
  const glErrors = watchConsole(play, { gl: true });
  await play.goto(`${url.href}&mute`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  await play.waitForFunction(() => window.__au!.art().front === true, undefined, { timeout: 60_000 });
  // (as the page shows it now: the loading screen fades out over the room once the game is up)
  const plate = async () => colourAt(play, await onGame(play, 600, 100));
  const captain = () => play.evaluate(() => window.__au!.point('captain'));
  const objectAt = (p: { x: number; y: number }) => play.evaluate(q => window.__au!.objectAt(q.x, q.y), p);

  // behind the pillar: the plate shows where the captain is, and a click there is the pillar's (they step aside first: from the
  // arrival, their own figure is where the floor behind the pillar is clicked)
  const walk = async (x: number, y: number) => {
    const p = await onGame(play, x, y);
    expect(await objectAt(p)).toBeNull();
    await act(play, () => play.mouse.click(p.x, p.y));
    await settled(play);
    // (the pointer off the room's middle: what it is over is named beside it)
    const aside = await onGame(play, 20, 240);
    await play.mouse.move(aside.x, aside.y);
  };
  await walk(480, 400);
  await walk(320, 350);
  const hidden = (await captain())!;
  expect(farthest(await colourAt(play, hidden), await plate())).toBeLessThanOrEqual(8);
  expect(await objectAt(hidden)).toBe(pillar);
  // (5 rows above their feet, below the pillar's rectangle, on the captain's hidden body: nothing of theirs to click)
  expect(await objectAt(await onGame(play, 320, 345))).not.toBe('captain');

  // in front of it: drawn, and clicked
  await walk(320, 440);
  const shown = (await captain())!;
  expect(farthest(await colourAt(play, shown), await plate())).toBeGreaterThan(24);
  expect(await objectAt(shown)).toBe('captain');
  // (and 5 rows above their feet, as the hidden check above was: their own body, which is theirs to click)
  expect(await objectAt(await onGame(play, 320, 435))).toBe('captain');
  expect(glErrors).toEqual([]);
  await play.close();

  // back in the editor: the same pillar, imported as an estimator writes it (8-bit RGB, which the browser decodes)
  const frontPng = join(GAME_DIR, 'art/rooms/away/landing/front.png');
  await page.getByLabel('Depth kind').selectOption('relative');
  const rgbChooser = page.waitForEvent('filechooser');
  await button(page, 'Import depth map').click();
  await (await rgbChooser).setFiles({ name: 'depth.png', mimeType: 'image/png', buffer: rgbPillar() });
  await expect(fit).not.toHaveText(exact);
  await expect(background.locator('.bad')).toHaveCount(0);
  const imported = (await fit.textContent())!;
  expect(Number(/^within ([\d.]+) rows$/.exec(imported)![1])).toBeLessThan(6);
  const importedFront = readFileSync(frontPng);

  // a floor corner moved: the front map is out of date with the floor
  const stale = page.getByRole('region', { name: 'Check' }).getByText('the front map is out of date', { exact: false });
  await button(page, 'Select').click();
  await page.getByRole('region', { name: 'Floor' }).getByRole('button', { name: /^ground/ }).click();
  await dragPicture(page, [600, 470], [600, 380]);
  await expect(stale).toBeVisible();

  // saving makes it again from the original in the game (fetched from the dev server), and the scene loads the new one
  const reloaded = page.waitForResponse(r => /\/front\.png\?t=\d+$/.test(r.url()));
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  await expect(page.locator('.problems')).toHaveCount(0);
  await expect(stale).toHaveCount(0);
  const notes = (JSON.parse(readFileSync(join(GAME_DIR, 'rooms/away/landing.json'), 'utf8')) as { editor: { depth: { kind: string; p90: number } } }).editor.depth;
  expect(notes.kind).toBe('relative');
  await expect(fit).toHaveText(`within ${notes.p90} rows`);
  expect(`within ${notes.p90} rows`).not.toBe(imported);
  const refitted = readFileSync(frontPng);
  expect(refitted.equals(importedFront)).toBe(false);
  expect(Buffer.from(await (await reloaded).body()).equals(refitted)).toBe(true);

  expect(errors).toEqual([]);
});

// (in the landing, with names of its own: it runs alone or after the tests above)
test('routes: an extra walks its loop in the game and stops to talk', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);

  // the extra, standing in the landing (whose id depends on the characters already there)
  await button(page, 'Scene').click();
  await page.locator('.scene-pick').getByRole('button', { name: /landing/i }).click();
  await button(page, 'Hotspot').click();
  await page.getByLabel(/^Kind/).selectOption('character');
  await dragPicture(page, [300, 240], [360, 370]);
  await expect(page.locator('.scene-sub')).toContainText('Hotspot · character · ');
  const extra = (await page.locator('.scene-sub').textContent())!.split(' · ').at(-1)!.trim();

  // its conversation, with two choices (with only one, the game says it without putting up a menu)
  await button(page, 'Dialogue').click();
  await button(page, 'New').click();
  const conv = page.getByRole('dialog', { name: 'Add conversation' });
  await conv.getByLabel('Id').fill('extra_talk');
  await conv.getByRole('button', { name: 'Add' }).click();
  await type(page, 'Menu line', 'Busy?');
  await button(page, '+ choice').click();
  await expect(page.locator('.choice-panel .scene-title')).toHaveText('Choice 1b');
  await type(page, 'Menu line', 'Never mind.');
  await button(page, 'Scene').click();
  await page.getByLabel('Conversation').selectOption('extra_talk');

  // its route: two stops on the floor, with a second's wait at the first
  await button(page, 'Route').click();
  await page.getByLabel('Character', { exact: true }).selectOption(extra);
  const stops = page.getByRole('list', { name: 'Route points' }).getByRole('button');
  // (the tool reads the picture's shape first, as the Item tool does)
  await expect(async () => {
    await clickPicture(page, 200, 400);
    await expect(stops).toHaveCount(1, { timeout: 1_000 });
  }).toPass();
  await clickPicture(page, 440, 400);
  await expect(stops).toHaveCount(2);
  await stops.first().click();
  await type(page, 'Wait (s)', '1');
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');

  // what was saved is a game the engine reads
  const route = parseGame(yamlFiles(GAME_DIR)).objects[extra]!.route!;
  expect(route.points).toHaveLength(2);
  expect(route.loop).toBe(true);
  expect(route.points[0]!.wait).toBe(1);

  // in the game: the conversation's menu is up, and the extra has stopped to talk
  await button(page, 'Dialogue').click();
  await button(page, 'Play this conversation').click();
  const talk = await opened(page);
  expect(talk.searchParams.get('talkTo')).toBe(extra);
  const play = await context.newPage();
  play.on('pageerror', e => errors.push(`game: ${e.message}`));
  await play.goto(`${talk.href}&mute&speed=4`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  const menu = play.getByRole('dialog', { name: 'Say' });
  await expect(menu).toBeVisible({ timeout: 60_000 });
  const where = () => play.evaluate(id => {
    const s = window.__au!.state();
    return { route: s.routes![id]!, pos: s.objects[id]!.pos };
  }, extra);
  const held = await where();
  // (a second is four of the game's: long past its wait, so it would have moved)
  await play.waitForTimeout(1_000);
  expect(await where()).toEqual(held);

  // left alone, it walks its loop: to the far stop, and round to the first again
  await menu.getByRole('button', { name: 'Never mind.' }).click();
  // (waitForFunction looks every frame: a stop isn't the last reached for long)
  const reached = (at: number) => play.waitForFunction(
    ([id, n]) => window.__au!.state().routes![id as string]!.at === n, [extra, at] as const, { timeout: 60_000 });
  await reached(1);
  await reached(0);
  const { pos } = await where();
  await expect.poll(async () => (await where()).pos, { timeout: 30_000 }).not.toEqual(pos);

  expect(errors).toEqual([]);
});

/** A 32×15 picture in one grey: as wide as a 1024 scene's shape (480 · 32 / 15), and the same colour wherever the game shows it. */
function widePlate(): Buffer {
  const png = new PNG({ width: 32, height: 15 });
  for (let i = 0; i < 32 * 15; i++) png.data.set([96, 96, 96, 255], 4 * i);
  return PNG.sync.write(png, { colorType: 2 });
}

/** pillarDepth across a 1024 scene, its pillar at columns 700-740: in the scene's far half, which the view pans to. */
function widePillarDepth(): { width: number; height: number; data: Uint16Array } {
  const width = 1024;
  const data = new Uint16Array(width * 480);
  for (let y = 0; y < 480; y++) {
    for (let x = 0; x < width; x++) data[y * width + x] = x >= 700 && x <= 740 && y <= 400 ? 100 * (400 - 100) : Math.max(0, 100 * (y - 100));
  }
  return { width, height: 480, data };
}

// (in the landing, with names of its own: it runs alone or after the tests above)
test('wide scenes: a 1024 scene pans to its far end, and its far hotspot is picked', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);
  await button(page, 'Scene').click();
  await page.locator('.scene-pick').getByRole('button', { name: /landing/i }).click();
  const background = page.locator('.background-panel');
  const widthRow = background.locator('dt', { hasText: 'Width' }).locator('xpath=following-sibling::dd');
  await expect(widthRow).toHaveText('640 px');

  // a 640 scene is laid out as before scenes could be wide: as large as fits the stage at 4:3, in its middle, with nothing to scroll
  const layout = () => page.evaluate(() => {
    const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const scroll = document.querySelector<HTMLElement>('.scene-scroll')!;
    const stage = document.querySelector<HTMLElement>('.scene-stage')!;
    const [st, sc, pic] = [rect('.scene-stage'), rect('.scene-scroll'), rect('.scene-picture')];
    return {
      stage: { left: st.left, right: st.right, top: st.top, bottom: st.bottom, width: stage.clientWidth, height: stage.clientHeight },
      scroll: { left: sc.left, right: sc.right, top: sc.top, bottom: sc.bottom, scrollWidth: scroll.scrollWidth, clientWidth: scroll.clientWidth },
      picture: { left: pic.left, top: pic.top, width: pic.width, height: pic.height },
    };
  });
  const narrow = await layout();
  const fits = Math.min(narrow.stage.width, (narrow.stage.height * 4) / 3);
  expect(narrow.picture.width).toBeCloseTo(fits, 0);
  expect(narrow.picture.height).toBeCloseTo((fits * 3) / 4, 0);
  expect(narrow.picture.left - narrow.stage.left).toBeCloseTo((narrow.stage.width - fits) / 2, 0);
  expect(narrow.picture.top).toBeCloseTo(narrow.stage.top, 0);
  expect(narrow.scroll.scrollWidth).toBe(narrow.scroll.clientWidth);

  // a picture twice as wide as 4:3 makes the scene 1024 wide: as tall as a 640 one, scrolling across, and all inside the stage
  const plateChooser = page.waitForEvent('filechooser');
  await button(page, 'Import picture').click();
  await (await plateChooser).setFiles({ name: 'plate.png', mimeType: 'image/png', buffer: widePlate() });
  await expect(widthRow).toHaveText('1024 px · pans');
  // (the stage as it is now: the panel's picture warning can change its height)
  const wide = await layout();
  const base = Math.min(wide.stage.width, (wide.stage.height * 4) / 3);
  expect(wide.picture.height).toBeCloseTo((base * 3) / 4, 0);
  expect(wide.picture.width).toBeCloseTo((base * 1024) / 640, 0);
  expect(wide.scroll.scrollWidth).toBeGreaterThan(wide.scroll.clientWidth);
  expect(wide.scroll.left).toBeGreaterThanOrEqual(wide.stage.left - 0.5);
  expect(wide.scroll.right).toBeLessThanOrEqual(wide.stage.right + 0.5);
  expect(wide.scroll.bottom).toBeLessThanOrEqual(wide.stage.bottom + 0.5);
  // (scrolled to its end, the picture's right edge is the scroll box's)
  await page.locator('.scene-scroll').evaluate(el => { el.scrollLeft = el.scrollWidth; });
  const end = await layout();
  expect(end.picture.left + end.picture.width).toBeCloseTo(end.scroll.right, 0);

  // a floor across it, a look hotspot at its far end, and an estimated depth with a pillar in its far half
  await button(page, 'Floor').click();
  for (const [x, y] of [[20, 300], [1000, 300], [1000, 470], [20, 470], [21, 301]]) await clickPicture(page, x!, y!, 1024);
  await expect(page.getByRole('region', { name: 'Floor' }).getByRole('button')).toHaveText([/^ground/, /^floor/]);
  await button(page, 'Hotspot').click();
  await page.getByLabel(/^Kind/).selectOption('look');
  await dragPicture(page, [940, 300], [1000, 380], 1024);
  await expect(page.locator('.scene-sub')).toHaveText(/^Hotspot · look · /);
  const panel = (await page.locator('.scene-sub').textContent())!.replace(/^Hotspot · look · /, '');
  await type(page, 'Look text', 'A far panel.');
  await page.getByLabel('Depth kind').selectOption('relative');
  const depthChooser = page.waitForEvent('filechooser');
  await button(page, 'Import depth map').click();
  await (await depthChooser).setFiles({ name: 'depth.png', mimeType: 'image/png', buffer: Buffer.from(await encodeGrey16(widePillarDepth())) });
  // (the import over: after the per-pixel depth test, the landing's earlier depth map shows a Fit row of its own until then)
  await expect(button(page, 'Import depth map')).toBeEnabled({ timeout: 30_000 });
  const fit = background.locator('dt', { hasText: 'Fit' }).locator('xpath=following-sibling::dd');
  await expect(fit).toHaveText(/^within [\d.]+ rows$/);
  expect(Number(/within ([\d.]+) rows/.exec((await fit.textContent())!)![1])).toBeLessThan(6);
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  await expect(page.locator('.problems')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Check' }).locator('.bad')).toHaveCount(0);
  const saved = parseGame(yamlFiles(GAME_DIR)).screens['away.landing']!;
  expect(saved.width).toBe(1024);
  expect(saved.pixelMetric).toMatchObject({ kind: 'perspective', centerX: 512 });

  // played from the arrival, the captain alone
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await page.getByRole('region', { name: 'Entries' }).getByRole('button', { name: /^arrival/ }).click();
  await button(page, 'Play').click();
  const url = await opened(page);
  url.searchParams.set('team', 'captain');
  const play = await context.newPage();
  play.on('pageerror', e => errors.push(`game: ${e.message}`));
  const glErrors = watchConsole(play, { gl: true });
  await play.goto(`${url.href}&mute`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  await play.waitForFunction(() => window.__au!.art().front === true, undefined, { timeout: 60_000 });
  const pan = () => play.evaluate(() => window.__au!.art().pan);
  const plate = async () => colourAt(play, await onGame(play, 600, 100));
  const captain = () => play.evaluate(() => window.__au!.point('captain'));
  const objectAt = (p: { x: number; y: number }) => play.evaluate(q => window.__au!.objectAt(q.x, q.y), p);
  /** Walks the captain to a pixel of the view (the scene's is it plus the pan), then moves the pointer off the room's middle. */
  const walk = async (x: number, y: number) => {
    const p = await onGame(play, x, y);
    expect(await objectAt(p)).toBeNull();
    await act(play, () => play.mouse.click(p.x, p.y));
    await settled(play);
    const aside = await onGame(play, 20, 240);
    await play.mouse.move(aside.x, aside.y);
  };
  /** Walks the captain to a pixel of the scene, with the view panned as it is. */
  const walkScene = async (x: number, y: number) => walk(x - (await pan()), y);
  expect(await pan()).toBe(0);

  // clicks near the view's right edge walk the captain east, and the view pans after them to the scene's far end
  await expect(async () => {
    await walk(620, 440);
    await expect.poll(pan, { timeout: 3_000 }).toBe(384);
  }).toPass({ timeout: 120_000 });
  // (back off the far hotspot, which their figure may stand over: the view stays at the end)
  await walkScene(800, 440);
  expect(await pan()).toBe(384);

  // the far hotspot, 940 to 1000 across the scene, is on the view where it is drawn, and Look there says its line
  const far = (await play.evaluate(id => window.__au!.point(id), panel))!;
  const view = (await play.locator('#view').boundingBox())!;
  expect((far.x - view.x) / view.width * 640).toBeGreaterThan(940 - 384);
  expect(await objectAt(far)).toBe(panel);
  await play.getByRole('button', { name: 'Look', exact: true }).click();
  await act(play, () => play.mouse.click(far.x, far.y));
  await heard(play, 'A far panel.');
  // (back to walking once the look is over: a verb chosen while it runs doesn't stay)
  await settled(play);
  const walking = play.getByRole('button', { name: 'Walk', exact: true });
  await walking.click();
  await expect(walking).toHaveAttribute('aria-pressed', 'true');

  // behind the pillar (scene 700-740), the captain is hidden where they stand, the view panned to 384: the front test reads the
  // scene's column, not the view's; in front of it, drawn
  await walkScene(720, 350);
  expect(await pan()).toBe(384);
  const hidden = (await captain())!;
  expect(farthest(await colourAt(play, hidden), await plate())).toBeLessThanOrEqual(8);
  expect(await objectAt(hidden)).not.toBe('captain');
  await walkScene(720, 440);
  const shown = (await captain())!;
  expect(farthest(await colourAt(play, shown), await plate())).toBeGreaterThan(24);
  expect(await objectAt(shown)).toBe('captain');

  // panned back to 240 (the captain at 400, 160 inside the view's left edge), then behind the pillar again: still hidden, at
  // another place in the view
  await walkScene(400, 440);
  await expect.poll(pan).toBe(240);
  await walkScene(720, 350);
  expect(await pan()).toBe(240);
  const again = (await captain())!;
  expect(Math.abs(again.x - hidden.x)).toBeGreaterThan(view.width * 0.15);
  expect(farthest(await colourAt(play, again), await plate())).toBeLessThanOrEqual(8);
  expect(await objectAt(again)).not.toBe('captain');
  expect(glErrors).toEqual([]);

  // (the far hotspot and floor deleted again, and saved: the rooms test after this one imports a 640 bundle into the
  // landing, which narrows it back to 640, and an import refuses to while anything lies past the new edge)
  await page.bringToFront();
  await button(page, 'Select').click();
  await page.locator(`.scene-hotspot[data-object="${panel}"] > rect`).first().click();
  await expect(page.locator('.scene-sub')).toHaveText(`Hotspot · look · ${panel}`);
  await button(page, 'Delete').click();
  const floor = page.getByRole('region', { name: 'Floor' }).getByRole('button');
  await floor.filter({ hasText: /^floor/ }).click();
  await button(page, 'Delete').click();
  await expect(floor).toHaveText([/^ground/]);
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  expect(errors).toEqual([]);
});

/** The room bundle the e2e imports: the committed fixture (Plan 42), a 160×120 box room with a hatch that slides up. */
const BOX_ROOM = join(REPO, 'tools/rooms/testdata/box.room');
const DOOR_EXIT = 'away.landing.door_hatch';
const DOOR_MASK = 'away.landing.mask_door_hatch';
/** The hatch in the bundle's plate pixels (meta.json's rect: x, y, w, h), and so ×4 in the scene's (the plate is 120 tall). */
const HATCH = { x: 67, y: 5, w: 26, h: 39 };

const readPng = (path: string) => PNG.sync.read(readFileSync(path));
const rgbOf = (png: PNG, x: number, y: number) => [...png.data.subarray(4 * (y * png.width + x), 4 * (y * png.width + x) + 3)];

/** A picture of the game's view, read at a point of its 640×480 picture. */
async function viewShot(play: Page): Promise<(x: number, y: number) => number[]> {
  const box = (await play.locator('#view').boundingBox())!;
  const clip = { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.width) - 1, height: Math.floor(box.height) - 1 };
  const png = PNG.sync.read(await play.screenshot({ clip }));
  return (x, y) => rgbOf(png, Math.floor(box.x + (x / 640) * box.width - clip.x), Math.floor(box.y + (y / 480) * box.height - clip.y));
}

// (in the landing, which it gives a new picture, camera and floor: it runs alone or after the tests above)
test('rooms: import a rendered room, accept its floor, open its door in the game', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);

  // the cave the door leads to, with an entry (the first test makes it: alone, this one does)
  if (!parseGame(yamlFiles(GAME_DIR)).screens['away.cave']) {
    await button(page, 'Add scene').click();
    const add = page.getByRole('dialog', { name: 'Add scene' });
    await add.getByLabel('Id').fill('away.cave');
    await add.getByRole('button', { name: 'Add' }).click();
    await expect(add).toBeHidden();
    await button(page, 'Open').click();
    await expect(page.locator('.scene-sub')).toContainText('away.cave');
    await button(page, 'Entry').click();
    await clickPicture(page, 200, 420);
    await expect(page.getByRole('region', { name: 'Entries' }).getByRole('button')).toHaveCount(1);
  }

  // the landing, from the bundle's folder: its picture, its floor proposed, and its door as an exit
  await button(page, 'Map').click();
  await page.locator('.scene-list').getByRole('button', { name: /landing/i }).click();
  await button(page, 'Open').click();
  await expect(page.locator('.scene-sub')).toContainText('away.landing');
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Import room').click();
  await (await chooser).setFiles(BOX_ROOM);
  const background = page.locator('.background-panel');
  await expect(background).toContainText('plate.png · 160×120');
  await expect(page.locator('polygon.scene-proposal')).toHaveCount(1);
  const hotspots = page.getByRole('region', { name: 'Hotspots' });
  await expect(hotspots.getByRole('button').filter({ hasText: /exit$/ }).filter({ hasText: /hatch/i })).toHaveCount(1);

  // the floor taken, and the door's exit sent to the cave: the door its box covers is the one it opens
  await button(page, 'Use the proposed floor').click();
  await expect(page.locator('polygon.scene-proposal')).toHaveCount(0);
  await hotspots.getByRole('button').filter({ hasText: /exit$/ }).filter({ hasText: /hatch/i }).click();
  await expect(page.locator('.scene-sub')).toHaveText(`Hotspot · exit · ${DOOR_EXIT}`);
  const door = page.getByRole('combobox', { name: 'Door', exact: true });
  await expect(door).toBeDisabled();
  await page.getByRole('combobox', { name: 'Scene', exact: true }).selectOption('away.cave');
  const entry = page.getByRole('combobox', { name: 'Entry', exact: true });
  const caveEntry = (await entry.locator('option').first().getAttribute('value'))!;
  await entry.selectOption(caveEntry);
  await expect(door).toBeEnabled();
  await expect(door).toHaveValue(DOOR_MASK);
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  await expect(page.locator('.problems')).toHaveCount(0);

  // what was saved: the camera, and the door's mask with its opening as strip 1
  const game = parseGame(yamlFiles(GAME_DIR));
  expect(game.screens['away.landing']!.pixelMetric!.camera!.pitch).toBeCloseTo(20, 1);
  const presentation = parsePresentation(readFileSync(join(GAME_DIR, 'presentation.yaml'), 'utf8'));
  const mask = presentation.art.rooms['away.landing']!.masks!.find(m => m.object === DOOR_MASK)!;
  expect(mask.rect).toEqual([HATCH.x * 4, HATCH.y * 4, HATCH.w * 4, HATCH.h * 4]);
  expect(mask.strips!['1']).toMatchObject({ frames: 3, cell: [HATCH.w, HATCH.h], loop: false });

  // the browser's cuts (cutMask, stripImage): the still is the plate where the hatch stands, and the strip the frames side by side
  const plate = readPng(join(BOX_ROOM, 'plate.png'));
  const frames = [1, 2, 3].map(k => readPng(join(BOX_ROOM, `doors/hatch/${k}.png`)));
  const still = readPng(join(GAME_DIR, mask.image));
  const strip = readPng(join(GAME_DIR, mask.strips!['1']!.image!));
  expect([still.width, still.height]).toEqual([HATCH.w, HATCH.h]);
  expect([strip.width, strip.height]).toEqual([HATCH.w * 3, HATCH.h]);
  for (let y = 0; y < HATCH.h; y++) {
    for (let x = 0; x < HATCH.w; x++) {
      expect(farthest(rgbOf(still, x, y), rgbOf(plate, HATCH.x + x, HATCH.y + y))).toBeLessThanOrEqual(2);
      frames.forEach((f, k) => expect(farthest(rgbOf(strip, k * HATCH.w + x, y), rgbOf(f, x, y))).toBeLessThanOrEqual(2));
    }
  }

  // played from the arrival, the captain alone (Escape, out of any field, drops the hotspot)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await page.getByRole('region', { name: 'Entries' }).getByRole('button', { name: /^arrival/ }).click();
  await button(page, 'Play').click();
  const url = await opened(page);
  url.searchParams.set('team', 'captain');
  const play = await context.newPage();
  const gameErrors = watchConsole(play, { gl: true });
  await play.goto(`${url.href}&mute`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  const layer = () => play.evaluate(id => window.__au!.art().layers.find(l => l.object === id) ?? null, DOOR_MASK);
  await expect.poll(layer, { timeout: 60_000 }).toMatchObject({ still: true });
  await settled(play);

  // the plate pixels in and around the hatch, at their centres in the scene, and those a figure covers: the captain's, or
  // another character's (after the tests above, the routes test's extra walks its loop past the hatch), and the samples
  // beside those, where a figure's edge may change the screen without being picked
  const samples: { x: number; y: number; px: number; py: number }[] = [];
  for (let py = HATCH.y - 2; py < HATCH.y + HATCH.h + 2; py++) {
    for (let px = HATCH.x - 2; px < HATCH.x + HATCH.w + 2; px++) samples.push({ x: (px + 0.5) * 4, y: (py + 0.5) * 4, px, py });
  }
  const covered = async () => {
    const points = await Promise.all(samples.map(s => onGame(play, s.x, s.y)));
    const hits = await play.evaluate(ps => ps.map(p => window.__au!.objectAt(p.x, p.y)), points);
    // (the door's exit is the one hotspot over the hatch: anything else picked there is a figure)
    const figures = samples.filter((_, i) => hits[i] !== null && hits[i] !== DOOR_EXIT);
    return new Set(samples.filter(s => figures.some(f => Math.abs(f.px - s.px) <= 1 && Math.abs(f.py - s.py) <= 1)));
  };
  // (slowed down while the screen and its figures are read, so that a walking figure is where it was drawn)
  await play.evaluate(() => window.__au!.setSpeed(0.01));
  const shut = await viewShot(play);
  const hidden = await covered();
  await play.evaluate(() => window.__au!.setSpeed(1));

  // used, the exit walks the captain to the door and plays its opening: slowed down as it starts, so a frame of it holds for a look
  const p = (await play.evaluate(id => window.__au!.point(id), DOOR_EXIT))!;
  expect(await play.evaluate(q => window.__au!.objectAt(q.x, q.y), p)).toBe(DOOR_EXIT);
  // (an editor's exit is used, as the player uses anything: in Use mode, the team walks to it, then its rules run)
  await button(play, 'Use').click();
  await act(play, () => play.mouse.click(p.x, p.y));
  // (the pointer off the room's middle: what it is over is named beside it)
  const aside = await onGame(play, 20, 240);
  await play.mouse.move(aside.x, aside.y);
  await play.waitForFunction(id => {
    const l = window.__au!.art().layers.find(x => x.object === id);
    if (l?.anim !== 1) return false;
    window.__au!.setSpeed(0.01);
    return true;
  }, DOOR_MASK, { polling: 'raf', timeout: 60_000 });
  const before = (await layer())!;
  const open = await viewShot(play);
  for (const s of await covered()) hidden.add(s);
  expect(await layer()).toEqual(before);
  expect(before.anim).toBe(1);
  expect(before.frame).not.toBeNull();

  // the strip's cell is drawn where the still was: inside the hatch's box the screen changes where the frame differs from the
  // plate and stays where it doesn't; around the box nothing changes (the captain, standing at the door, is left out)
  const frame = frames[before.frame!]!;
  const wrong: string[] = [];
  let changes = 0;
  for (const s of samples) {
    if (hidden.has(s)) continue;
    const inside = s.px >= HATCH.x && s.px < HATCH.x + HATCH.w && s.py >= HATCH.y && s.py < HATCH.y + HATCH.h;
    const differs = inside && farthest(rgbOf(frame, s.px - HATCH.x, s.py - HATCH.y), rgbOf(plate, s.px, s.py)) > 24;
    const moved = farthest(open(s.x, s.y), shut(s.x, s.y));
    if (differs) changes++;
    if (differs ? moved <= 12 : moved > 12) wrong.push(`(${s.px}, ${s.py}) ${differs ? 'unchanged' : 'changed'} by ${moved}`);
  }
  expect(changes).toBeGreaterThan(20);
  expect(wrong).toEqual([]);

  // then the team goes through to the cave
  await play.evaluate(() => window.__au!.setSpeed(1));
  await play.waitForFunction(() => window.__au!.art().screen === 'away.cave', undefined, { timeout: 60_000 });
  expect(gameErrors).toEqual([]);
  expect(errors).toEqual([]);
});

// (in the landing, with names of its own: it runs alone or after the tests above)
test('cutscene: make one on the timeline, play it, skip it, input comes back', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);
  const leader = parseGame(yamlFiles(GAME_DIR)).start.leader;

  // a new cutscene on the landing, three seconds long
  await button(page, 'Timeline').click();
  await button(page, 'New cutscene').click();
  const add = page.getByRole('dialog', { name: 'New cutscene' });
  await add.getByLabel('Cutscene name').fill('Arrival');
  await add.getByLabel('Scene', { exact: true }).selectOption('away.landing');
  await add.getByRole('button', { name: 'Add' }).click();
  await expect(add).toBeHidden();
  const detail = page.locator('.cutscene-detail');
  await expect(detail.locator('h3').first()).toHaveText('arrival');
  await type(page, 'Length', '3');

  // a caption from 0.5 s for 1.5 s
  await button(page, 'Add to Captions').click();
  await page.getByRole('menuitem', { name: 'Caption', exact: true }).click();
  const cue = page.getByRole('region', { name: 'Cue' });
  await expect(cue).toBeVisible();
  await type(page, 'Caption text', 'Stardate 4512');
  await type(page, 'Seconds', '1.5');
  await type(page, 'Time', '0.5');
  await cue.getByRole('button', { name: 'Close', exact: true }).click();

  // the leader's track, and a walk at 0 to a point picked on the picture
  await page.getByLabel('Add actor', { exact: true }).selectOption(leader);
  const track = page.locator(`[data-track="actor:${leader}"]`);
  await track.locator('.cutscene-add').click();
  await page.getByRole('menuitem', { name: 'Walk', exact: true }).click();
  await expect(cue.getByLabel('Walk to', { exact: true })).toBeVisible();
  await cue.getByRole('button', { name: 'Pick on the picture' }).click();
  const picture = (await page.locator('.cutscene-picture').boundingBox())!;
  const width = Math.round((picture.width / picture.height) * 480);
  await page.mouse.click(picture.x + (200 / width) * picture.width, picture.y + (420 / 480) * picture.height);
  await expect(cue.getByLabel('Walk to', { exact: true }).locator('option').first()).toHaveText(/^\d+, \d+$/);
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');

  // what was saved is a cutscene the engine reads, with both cues
  const arrival = parseGame(yamlFiles(GAME_DIR)).cutscenes!.arrival!;
  expect(arrival.screen).toBe('away.landing');
  expect(arrival.length).toBe(3);
  expect(arrival.cues).toHaveLength(2);
  expect(arrival.cues).toContainEqual({ t: 0.5, do: { caption: { text: 'Stardate 4512', seconds: 1.5 } } });
  const walk = arrival.cues.find(q => 'walk' in q.do)!;
  expect(walk.t).toBe(0);
  expect(walk.do).toMatchObject({ walk: { who: leader, to: { x: expect.any(Number), y: expect.any(Number) } } });

  // played in the game: the caption shows and the verbs are locked; at the end both go back, and the leader has walked
  await detail.getByRole('button', { name: 'Play', exact: true }).click();
  const url = await opened(page);
  expect(url.searchParams.get('cutscene')).toBe('arrival');
  const play = await context.newPage();
  play.on('pageerror', e => errors.push(`game: ${e.message}`));
  // (the game's server sees a new file a moment after it is written, apps/web/gamePlugin.ts: a page loaded before then has no cutscene)
  await expect.poll(async () => (await play.request.get(`${url.origin}/src/games/devPackages.ts`)).text(), { timeout: 30_000 })
    .toContain(`${GAME}/cutscenes/arrival.yaml`);
  await play.goto(`${url.href}&mute`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  const at = () => play.evaluate(id => window.__au!.state().objects[id]!.pos, leader);
  const start = await at();
  const caption = play.locator('.au-caption');
  const walkVerb = button(play, 'Walk');
  await expect(caption).toHaveText('Stardate 4512', { timeout: 10_000 });
  await expect(walkVerb).toBeDisabled();
  await expect(caption).toBeHidden({ timeout: 10_000 });
  await play.waitForFunction(() => window.__au!.cutscene() === null, undefined, { timeout: 10_000 });
  await expect(walkVerb).toBeEnabled();
  const end = await at();
  expect(end).not.toEqual(start);

  // played again and skipped with Escape once the caption is up: at once, it is over, and the leader stands where the walk ends
  await play.reload();
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  await expect(caption).toHaveText('Stardate 4512', { timeout: 10_000 });
  const pressed = Date.now();
  await play.keyboard.press('Escape');
  await play.waitForFunction(() => document.querySelector('.au-caption') === null && window.__au!.cutscene() === null, undefined, { timeout: 1_000 });
  expect(Date.now() - pressed).toBeLessThan(1_000);
  await expect(walkVerb).toBeEnabled();
  const skipped = await at();
  expect(skipped.x).toBeCloseTo(end.x, 3);
  expect(skipped.z).toBeCloseTo(end.z, 3);

  expect(errors).toEqual([]);
});

const HALL_EXIT = 'away.landing.to_away.hall';

/**
 * The middles of a 64×48 grid of 10-pixel cells over the game's 640×480 picture, those above the HUD's bar: it lies over the
 * picture's foot, and is neither filmed nor dissolved.
 */
async function viewGrid(play: Page): Promise<{ x: number; y: number }[]> {
  const view = (await play.locator('#view').boundingBox())!;
  const bar = await play.locator('.au-bar').boundingBox();
  const top = bar ? ((bar.y - view.y) / view.height) * 480 : 480;
  const grid: { x: number; y: number }[] = [];
  for (let y = 5; y < Math.min(480, top - 1); y += 10) for (let x = 5; x < 640; x += 10) grid.push({ x, y });
  return grid;
}

/** Opens a scene from the Map's list. */
async function openScene(page: Page, name: RegExp): Promise<void> {
  await button(page, 'Map').click();
  await page.locator('.scene-list').getByRole('button', { name }).click();
  await button(page, 'Open').click();
}

// (with names of its own: it runs alone or after the tests above)
test('transition: an exit that dissolves, and a film scene', async ({ page, context }) => {
  const errors: string[] = [];
  await openEditor(page, errors);

  // a hall, and an exit to it from the landing that dissolves
  await button(page, 'Add scene').click();
  const add = page.getByRole('dialog', { name: 'Add scene' });
  await add.getByLabel('Id').fill('away.hall');
  await add.getByRole('button', { name: 'Add' }).click();
  await expect(add).toBeHidden();
  await button(page, 'Link').click();
  const link = page.getByRole('dialog', { name: 'Link scenes' });
  await link.getByLabel('From').selectOption('away.landing');
  await link.getByLabel('To').selectOption('away.hall');
  await link.getByRole('button', { name: 'Exit' }).click();
  await expect(link).toBeHidden();
  // (and an exit on from the hall to the bridge, which gives the bridge an entry to be played from)
  await button(page, 'Link').click();
  await link.getByLabel('From').selectOption('away.hall');
  await link.getByLabel('To').selectOption('ship.bridge');
  await link.getByRole('button', { name: 'Exit' }).click();
  await expect(link).toBeHidden();
  await openScene(page, /landing/i);
  await expect(page.locator('.scene-sub')).toContainText('away.landing');
  await page.getByRole('region', { name: 'Hotspots' }).getByRole('button').filter({ hasText: /exit$/ }).filter({ hasText: /hall/i }).click();
  await expect(page.locator('.scene-sub')).toHaveText(`Hotspot · exit · ${HALL_EXIT}`);
  await page.getByRole('combobox', { name: 'Transition', exact: true }).selectOption('dissolve');
  // (moved up and right, off the landing's middle: after the tests above, a look hotspot there covers it in the game)
  await dragPicture(page, [320, 240], [520, 150]);
  await expect(page.locator('.scene-sub')).toHaveText(`Hotspot · exit · ${HALL_EXIT}`);

  // the bridge, filmed
  await openScene(page, /bridge/i);
  await expect(page.locator('.scene-sub')).toContainText('ship.bridge');
  await page.getByRole('combobox', { name: 'Filter', exact: true }).selectOption('film');
  await page.locator('.frame-title .save').click();
  await expect(page.locator('.frame-title .save')).toHaveText('Saved');
  await expect(page.locator('.problems')).toHaveCount(0);

  // what was saved: the exit's screen change dissolves, and the bridge's presentation has the filter
  const uses = parseGame(yamlFiles(GAME_DIR)).objects[HALL_EXIT]!.on!.use!.flatMap(r => r.do);
  expect(uses).toContainEqual(expect.objectContaining({ screen: expect.objectContaining({ to: 'away.hall', transition: 'dissolve' }) }));
  const presentation = parsePresentation(readFileSync(join(GAME_DIR, 'presentation.yaml'), 'utf8'));
  expect(presentation.art.rooms['ship.bridge']!.filter).toBe('film');
  const room = JSON.parse(readFileSync(join(GAME_DIR, 'rooms/away/landing.json'), 'utf8')) as { hotspots: { object: string; rect: number[] }[] };
  const [x0, y0, x1, y1] = room.hotspots.find(h => h.object === HALL_EXIT)!.rect as [number, number, number, number];
  expect(x0).toBeGreaterThan(400);

  // played from the landing's arrival, the captain alone, slowed to a quarter
  await openScene(page, /landing/i);
  await expect(page.locator('.scene-sub')).toContainText('away.landing');
  await button(page, 'Play').click();
  const url = await opened(page);
  expect(url.searchParams.get('start')).toBe('away.landing');
  url.searchParams.set('entrance', 'arrival');
  url.searchParams.set('team', 'captain');
  const play = await context.newPage();
  const gameErrors = watchConsole(play, { gl: true });
  await play.goto(`${url.href}&mute&speed=0.25`);
  await play.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  await play.waitForFunction(() => window.__au!.art().plate === true, undefined, { timeout: 60_000 });
  // (the canvas shown with hard pixels, as ORIGINAL shows it: the page lays it at a fraction of a pixel, and the browser's smoothing
  // would mix each of the dissolve's pixels with the one beside it)
  await play.addStyleTag({ content: '#view { image-rendering: pixelated; }' });
  const grid = await viewGrid(play);
  expect(grid.length).toBeGreaterThan(64 * 30);
  const transition = () => play.evaluate(() => window.__au!.art().transition);

  // the exit used: as the dissolve starts the game is all but stopped, and the room left is read as the transition holds it (the
  // captain where they used the exit, not at the arrival)
  // (a point of the exit's box that is the exit's: a figure can stand in front of some of it)
  const box: { x: number; y: number }[] = [(await play.evaluate(id => window.__au!.point(id), HALL_EXIT))!];
  for (let y = y0 + 5; y < y1; y += 10) for (let x = x0 + 5; x < x1; x += 10) box.push(await onGame(play, x, y));
  const picks = await play.evaluate(ps => ps.map(q => window.__au!.objectAt(q.x, q.y)), box);
  expect(picks).toContain(HALL_EXIT);
  const p = box[picks.indexOf(HALL_EXIT)]!;
  await button(play, 'Use').click();
  await act(play, () => play.mouse.click(p.x, p.y));
  const aside = await onGame(play, 20, 240);
  await play.mouse.move(aside.x, aside.y);
  await play.waitForFunction(() => {
    if (window.__au!.art().transition?.kind !== 'dissolve') return false;
    window.__au!.setSpeed(0.01);
    return true;
  }, undefined, { polling: 'raf', timeout: 60_000 });
  const before = await viewShot(play);
  expect(await transition()).toMatchObject({ kind: 'dissolve', level: 0 });

  // halfway in (AFU's levels 2 to 4 show a quarter to three quarters of the hall), held again for a look
  await play.evaluate(() => window.__au!.setSpeed(0.25));
  await play.waitForFunction(() => {
    const t = window.__au!.art().transition;
    if (t?.kind !== 'dissolve' || t.phase !== 'in' || t.level < 2 || t.level > 4) return false;
    window.__au!.setSpeed(0.01);
    return true;
  }, undefined, { polling: 'raf', timeout: 60_000 });
  const level = (await transition())!.level;
  const mid = await viewShot(play);
  expect(await transition()).toMatchObject({ kind: 'dissolve', phase: 'in', level });

  // over, the hall on show
  await play.evaluate(() => window.__au!.setSpeed(0.25));
  await play.waitForFunction(() => window.__au!.art().transition === null, undefined, { timeout: 60_000 });
  expect(await play.evaluate(() => window.__au!.art().screen)).toBe('away.hall');
  await settled(play);
  const after = await viewShot(play);

  // where the two rooms differ, the middle frame is some of each, block by block: each sample is the hall's or the landing's (on an
  // edge in either room, where a target's antialiasing and the screen's can differ by a level or two, none is taken)
  const flat = (shot: typeof before, x: number, y: number) => [[-1, 0], [1, 0], [0, -1], [0, 1]].every(([dx, dy]) => farthest(shot(x + dx!, y + dy!), shot(x, y)) <= 8);
  let changed = 0, shown = 0;
  const wrong: string[] = [];
  for (const { x, y } of grid) {
    if (farthest(before(x, y), after(x, y)) <= 24 || !flat(before, x, y) || !flat(after, x, y)) continue;
    changed++;
    if (farthest(mid(x, y), after(x, y)) <= 8) shown++;
    else if (farthest(mid(x, y), before(x, y)) > 8) wrong.push(`(${x}, ${y}) ${mid(x, y)}: before ${before(x, y)}, after ${after(x, y)}`);
  }
  expect(changed).toBeGreaterThan(grid.length / 4);
  expect(wrong).toEqual([]);
  expect(shown / changed).toBeGreaterThanOrEqual(0.2);
  expect(shown / changed).toBeLessThanOrEqual(0.8);
  await play.close();

  // played from the bridge: filmed, so its blue picture is drawn in greys
  await page.bringToFront();
  await openScene(page, /bridge/i);
  await button(page, 'Play').click();
  const bridgeUrl = await opened(page);
  const film = await context.newPage();
  const filmErrors = watchConsole(film, { gl: true });
  await film.goto(`${bridgeUrl.href}&mute`);
  await film.waitForFunction(() => window.__au?.ready === true, undefined, { timeout: 90_000 });
  await expect.poll(() => film.evaluate(() => window.__au!.art().filter), { timeout: 60_000 }).toBe('film');
  await settled(film);
  const filmGrid = await viewGrid(film);
  // (the loading screen fades out over the room once the game is up)
  await expect(async () => {
    const shot = await viewShot(film);
    const coloured = filmGrid.map(s => ({ ...s, rgb: shot(s.x, s.y) })).filter(({ rgb: [r, g, b] }) => Math.abs(r! - g!) > 2 || Math.abs(g! - b!) > 2);
    expect(coloured.slice(0, 5)).toEqual([]);
    // (the picture drawn, not black: #3366cc's luma is 98)
    expect(shot(320, 200)[0]).toBeGreaterThan(40);
  }).toPass({ timeout: 30_000 });

  expect(gameErrors).toEqual([]);
  expect(filmErrors).toEqual([]);
  expect(errors).toEqual([]);
});
