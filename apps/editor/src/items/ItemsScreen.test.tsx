// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { importMedia, loadGame } from '../api';
import { buildScene, type SceneDraft } from '../model/scene';
import { itemHeightPx, itemRect } from '../scene/itemPlacement';
import { load, useEditor } from '../store';
import { ItemsScreen } from './ItemsScreen';

vi.mock('../api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn(), importMedia: vi.fn() }));
// (where the dev server serves the game's pictures, read as the screen loads)
vi.hoisted(() => { vi.stubEnv('VITE_EDITOR_MEDIA', '/media/'); });
const mode = vi.hoisted(() => ({ view: false }));
vi.mock('../store', async original => ({
  ...(await original<typeof import('../store')>()),
  get VIEW_ONLY() { return mode.view; },
}));

const ICON = 'art/items/tricorder/icon.png';

function files() {
  const out: Record<string, unknown> = {
    'game.yaml': { id: 'mine', start: { screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain'], leader: 'captain' } },
    'screens/away/landing.yaml': { id: 'away.landing', world: 'away', markers: { arrival: { x: 0, z: 0 } } },
    'objects/crew/captain.yaml': { id: 'captain', name: 'Captain', screen: null, crew: true },
    'objects/inventory/tricorder.yaml': { id: 'tricorder', name: 'Tricorder', screen: null, inventory: true },
    'objects/items/crystal.yaml': { id: 'crystal', name: 'Crystal', screen: 'away.landing' },
    'objects/items/hypo.yaml': { id: 'hypo', name: 'Hypospray', screen: null },
    'objects/items/rock.yaml': { id: 'rock', name: 'Rock', screen: null },
    'objects/away/panel.yaml': {
      id: 'panel', name: 'Panel', screen: 'away.landing',
      on: { use: [{ when: { other: 'tricorder' }, do: [{ alter: { object: 'hypo', get: true, active: true } }] }] },
    },
    'conversations/chat.yaml': {
      id: 'chat',
      responses: [{ situation: 1, key: 2, text: 'Here.', state: 'enabled', who: ['$anyone'], results: [[{ do: [{ alter: { object: 'tricorder', active: false } }] }]] }],
    },
    'presentation.yaml': { art: { icons: { tricorder: ICON, rock: 'art/items/rock/icon.png' } } },
    'editor.yaml': { items: { rock: { height: 0.5 } } },
  };
  return Object.entries(out).map(([path, value]) => ({ path, text: stringify(value), hash: `h-${path}` }));
}

let editor: ReturnType<typeof useEditor>;
function Probe() {
  editor = useEditor();
  return null;
}

let root: HTMLElement;
async function mount() {
  root = document.createElement('div');
  document.body.append(root);
  await act(() => { render(<><Probe /><ItemsScreen /></>, root); });
}
beforeEach(async () => {
  vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: files(), media: [ICON] });
  await act(() => load());
  await mount();
});
afterEach(() => {
  render(null, root);
  mode.view = false;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const button = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent === text)!;
const field = <T extends HTMLElement = HTMLInputElement>(label: string) => root.querySelector<T>(`[aria-label="${label}"]`)!;
const names = () => [...root.querySelectorAll('.item-list .name')].map(n => n.textContent);
const section = (label: string) => root.querySelector<HTMLElement>(`section[aria-label="${label}"]`)!;
const pending = (path: string) => editor.state.pending.get(path);
const value = (path: string) => parse(pending(path)!);

async function change(label: string, to: string, type = 'change') {
  const el = field(label);
  el.value = to;
  await act(() => { el.dispatchEvent(new Event(type, { bubbles: true })); });
}
const pick = (name: string) => act(() => { [...root.querySelectorAll<HTMLElement>('.item-list .name')].find(n => n.textContent === name)!.click(); });
async function add(name: string) {
  await act(() => { button('New item').click(); });
  await change('Item name', name, 'input');
  await act(() => { root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}
/** Chooses a file for the named import button, and waits for the import. */
async function importFile(buttonText: string, name: string) {
  await act(() => { button(buttonText).click(); });
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([new Uint8Array([1])], name)] });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 64, height: 64, close() {} }));
  vi.mocked(importMedia).mockResolvedValue({ ok: true, problems: [] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 0));
  });
}

describe('the items screen', () => {
  it('lists the items with their icons, and a filter narrows them', async () => {
    expect(names()).toEqual(['Crystal', 'Hypospray', 'Rock', 'Tricorder']);
    const icons = [...root.querySelectorAll<HTMLImageElement>('.item-list img')].map(i => i.getAttribute('src'));
    // (the rock's icon is named but not in the game's art/)
    expect(icons).toEqual([`/media/${ICON}`]);
    await change('Filter', 'tri', 'input');
    expect(names()).toEqual(['Tricorder']);
    await change('Filter', 'zzz', 'input');
    expect(root.querySelector('.item-list .empty')?.textContent).toBe('no item matches');
  });

  it('a new item gets its id from its name, editable until it is first saved', async () => {
    await add('Isolinear rod');
    expect(value('objects/items/isolinear_rod.yaml')).toEqual({ id: 'isolinear_rod', name: 'Isolinear rod', screen: null });
    expect(editor.state.selection.item).toBe('isolinear_rod');
    expect(field('Id').value).toBe('isolinear_rod');

    await change('Id', 'rod');
    expect(pending('objects/items/isolinear_rod.yaml')).toBeUndefined();
    expect(value('objects/items/rod.yaml')).toEqual({ id: 'rod', name: 'Isolinear rod', screen: null });
    expect(editor.state.selection.item).toBe('rod');

    // (saved, as the store has it then)
    await act(() => { editor.state.files.set('objects/items/rod.yaml', { path: 'objects/items/rod.yaml', text: pending('objects/items/rod.yaml')!, hash: 'h' }); editor.select({}); });
    expect(field('Id')).toBeNull();
    await pick('Tricorder');
    expect(field('Id')).toBeNull();
  });

  it('a new item takes no id an object has', async () => {
    await add('Panel');
    expect(value('objects/items/panel_2.yaml').id).toBe('panel_2');
  });

  it('a rename carries the icon and height along, and refuses a taken or malformed id', async () => {
    await add('Rod');
    await importFile('Import icon', 'x.png');
    await act(() => { editor.write('editor.yaml', stringify({ items: { rod: { height: 0.3 } } })); });
    await change('Id', 'rock');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('there is already an object rock');
    await change('Id', 'Bad id');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('an id is lowercase letters, digits and _, starting with a letter');
    await change('Id', 'wand');
    expect(value('presentation.yaml').art.icons).toMatchObject({ wand: 'art/items/rod/icon.png' });
    expect(value('presentation.yaml').art.icons.rod).toBeUndefined();
    expect(value('editor.yaml').items).toEqual({ wand: { height: 0.3 } });
    // (its old id's art folder is still its icon's)
    await add('Rod');
    expect(editor.state.selection.item).toBe('rod_2');
  });

  it.each([['Import icon', 'x.png'], ['Import scene picture', 'x.webp']])('a rename can be undone after %s', async (from, file) => {
    await add('Rod');
    await importFile(from, file);
    await change('Id', 'wand');
    await change('Id', 'rod');
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(value('objects/items/rod.yaml').id).toBe('rod');
    expect(pending('objects/items/wand.yaml')).toBeUndefined();
    expect(editor.state.selection.item).toBe('rod');
  });

  it('edits the name and the look text', async () => {
    await pick('Tricorder');
    await change('Name', 'Old tricorder');
    await change('Look text', 'It hums.');
    expect(value('objects/inventory/tricorder.yaml')).toMatchObject({ name: 'Old tricorder', description: { text: 'It hums.' } });
    await change('Look text', '');
    expect(value('objects/inventory/tricorder.yaml').description).toBeUndefined();
  });

  it('writes carried at the start, which a placed item cannot be', async () => {
    await pick('Hypospray');
    await act(() => { field('Carried at the start').click(); });
    expect(value('objects/items/hypo.yaml').inventory).toBe(true);
    await act(() => { field('Carried at the start').click(); });
    expect(value('objects/items/hypo.yaml').inventory).toBeUndefined();
    await pick('Crystal');
    expect(field('Carried at the start').disabled).toBe(true);
  });

  it('imports an icon, shows it at 48 px and names it in art.icons', async () => {
    await pick('Hypospray');
    await importFile('Import icon', 'Hypo.PNG');
    expect(vi.mocked(importMedia).mock.lastCall![0]).toBe('art/items/hypo/icon.png');
    expect(value('presentation.yaml').art.icons.hypo).toBe('art/items/hypo/icon.png');
    const img = section('Icon').querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/media/art/items/hypo/icon.png?t=1');
    expect(img.getAttribute('height')).toBe('48');
  });

  it('the scene picture is the icon until one is imported, and can go back to it', async () => {
    await pick('Tricorder');
    expect(section('Scene picture').textContent).toContain('uses the icon');
    await importFile('Import scene picture', 'big.webp');
    expect(value('editor.yaml').items.tricorder).toEqual({ picture: 'art/items/tricorder/picture.webp' });
    expect(section('Scene picture').textContent).toContain('picture.webp');
    expect(pending('presentation.yaml')).toBeUndefined();
    await act(() => { button('Use the icon').click(); });
    expect(value('editor.yaml').items.tricorder?.picture).toBeUndefined();
    expect(section('Scene picture').textContent).toContain('uses the icon');
  });

  it('sets the height in editor.yaml', async () => {
    await pick('Hypospray');
    expect(field('Height').value).toBe('0.15');
    await change('Height', '0.4');
    expect(value('editor.yaml').items.hypo).toEqual({ height: 0.4 });
    await change('Height', '-1');
    expect(value('editor.yaml').items.hypo).toEqual({ height: 0.4 });
    expect(field('Height').value).toBe('0.4');
  });

  it('a new height redraws an item lying in a walkable scene; in a click-only scene the panel says its corner sizes it', async () => {
    await pick('Crystal');
    // (away.landing has no floor, so no scale, yet)
    expect(section('Scene picture').textContent).toContain('landing has none yet: it\'s sized by dragging its corner');
    await pick('Hypospray');
    expect(section('Scene picture').textContent).not.toContain('dragging its corner');
    const closeup = buildScene({ id: 'away.landing', world: 'away', kind: 'click', scale: null, floor: [], entries: { arrival: { x: 320, y: 240 } }, hotspots: [] });
    await act(() => { editor.write('screens/away/landing.yaml', stringify(closeup.screen)); });
    await pick('Crystal');
    expect(section('Scene picture').textContent).toContain("In a click-only scene like this one, it's sized by dragging its corner");

    const landing: SceneDraft = {
      id: 'away.landing', world: 'away', kind: 'walkable',
      scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
      floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
      entries: { arrival: { x: 320, y: 400 } },
      hotspots: [{ object: 'crystal', kind: 'item', rect: [300, 400, 320, 430], walkTo: { x: 310, y: 442 } }],
    };
    const { screen, room } = buildScene(landing);
    await act(() => {
      editor.write('screens/away/landing.yaml', stringify(screen));
      editor.write('rooms/away/landing.json', JSON.stringify(room));
      editor.write('presentation.yaml', stringify({ art: { icons: { crystal: ICON }, rooms: { 'away.landing': { masks: [{ object: 'crystal', image: ICON, rect: [300, 400, 20, 30], depth: 430, card: true }] } } } }));
    });
    await pick('Crystal');
    expect(section('Scene picture').textContent).not.toContain('dragging its corner');
    await change('Height', '0.4');
    expect(value('editor.yaml').items.crystal).toEqual({ height: 0.4 });
    const [x0, y0, x1, y1] = itemRect({ x: 310, y: 430 }, itemHeightPx(landing, 430, 0.4), 20 / 30);
    expect(value('presentation.yaml').art.rooms['away.landing'].masks).toEqual([{ object: 'crystal', image: ICON, rect: [x0, y0, x1 - x0, y1 - y0], depth: 430, card: true }]);
    expect(JSON.parse(pending('rooms/away/landing.json')!).editor.items).toEqual(['crystal']);
  });

  it('says where an item is', async () => {
    const where = () => section('Where it is').querySelector('p')!.textContent;
    await pick('Tricorder');
    expect(where()).toBe('carried at the start');
    await pick('Hypospray');
    expect(where()).toBe('given by Panel · use');
    await pick('Rock');
    expect(where()).toBe('nowhere yet');
    await pick('Crystal');
    await act(() => { section('Where it is').querySelector('button')!.click(); });
    expect(editor.state.selection).toMatchObject({ tab: 'scene', scene: 'away.landing', object: 'crystal' });
  });

  it('lists where an item is used, each a link there', async () => {
    await pick('Tricorder');
    const links = () => [...section('Used in').querySelectorAll('button')];
    expect(links().map(b => b.textContent)).toEqual(['used onPanel · use', 'taken bychat · menu 1, choice 2']);
    await act(() => { links()[0]!.click(); });
    expect(editor.state.selection).toMatchObject({ tab: 'scene', scene: 'away.landing', object: 'panel' });
    await act(() => { links()[1]!.click(); });
    expect(editor.state.selection).toMatchObject({ tab: 'dialogue', conversation: 'chat', choice: '1a' });
    await pick('Rock');
    expect(section('Used in').textContent).toContain('nothing yet');
  });

  it('links a cutscene that gives the item to it on the Timeline', async () => {
    render(null, root);
    const intro = { screen: 'away.landing', length: 2, cues: [{ t: 1, do: { alter: { object: 'rock', get: true, active: true } } }] };
    vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: [...files(), { path: 'cutscenes/intro.yaml', text: stringify(intro), hash: 'h-intro' }], media: [ICON] });
    await act(() => load());
    await mount();
    await pick('Rock');
    const link = section('Used in').querySelector('button')!;
    expect(link.textContent).toBe('given bycutscene intro');
    await act(() => { link.click(); });
    expect(editor.state.selection).toMatchObject({ tab: 'timeline', cutscene: 'intro' });
  });

  it('refuses to delete an item in use, with the reason, and writes nothing', async () => {
    await pick('Tricorder');
    await act(() => { button('Delete').click(); });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Tricorder is used by 2 rules: Panel · use, chat · menu 1, choice 2');
    expect(editor.state.pending.size).toBe(0);
  });

  it('deletes an unused item with its icon and editor settings', async () => {
    await pick('Rock');
    await act(() => { button('Delete').click(); });
    expect(pending('objects/items/rock.yaml')).toBeNull();
    expect(value('presentation.yaml').art.icons).toEqual({ tricorder: ICON });
    expect(value('editor.yaml').items).toEqual({});
    expect(names()).toEqual(['Crystal', 'Hypospray', 'Tricorder']);
  });

  it('the view build has no New, Delete or import control', async () => {
    render(null, root);
    document.body.innerHTML = '';
    mode.view = true;
    await mount();
    await pick('Tricorder');
    const buttons = [...root.querySelectorAll('button')].map(b => b.textContent);
    expect(buttons.filter(b => /New|Delete|Import|Use the icon/.test(b!))).toEqual([]);
    expect(root.querySelector('input[type="file"], textarea, select, input:not([type="search"]):not([type="checkbox"])')).toBeNull();
    expect(field('Carried at the start')).toBeNull();
    expect(section('Start').textContent).toContain('yes');
  });
});
