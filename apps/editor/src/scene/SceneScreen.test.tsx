// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import type { RoomFile } from '@another-unity/lift/room';
import { importMedia, loadGame } from '../api';
import { buildScene, type SceneDraft } from '../model/scene';
import { load, useEditor } from '../store';
import { CarryTests } from '../ui/flagEditors';
import { cutMask } from './mask';
import { SceneScreen } from './SceneScreen';

vi.mock('../api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn(), importMedia: vi.fn() }));
// (the browser's canvas cuts the mask: not here)
vi.mock('./mask', async original => ({ ...(await original<typeof import('./mask')>()), cutMask: vi.fn() }));
// (where the dev server serves the game's pictures, read as SceneScreen loads)
vi.hoisted(() => { vi.stubEnv('VITE_EDITOR_MEDIA', '/media/'); });
const mode = vi.hoisted(() => ({ view: false }));
vi.mock('../store', async original => ({
  ...(await original<typeof import('../store')>()),
  get VIEW_ONLY() { return mode.view; },
}));

const DRAFTS: SceneDraft[] = [
  {
    id: 'away.landing', world: 'away', kind: 'walkable',
    scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
    floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
    entries: { arrival: { x: 320, y: 400 }, 'arrival.1': { x: 380, y: 400 } },
    hotspots: [],
  },
  { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: { arrival: { x: 320, y: 240 } }, hotspots: [] },
];

function files() {
  const out: Record<string, string> = {
    'game.yaml': stringify({ id: 'mine', start: { screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain'], leader: 'captain' } }),
    'objects/crew/captain.yaml': stringify({ id: 'captain', name: 'Captain', screen: null, crew: true }),
    'objects/items/tricorder.yaml': stringify({ id: 'tricorder', name: 'Tricorder', screen: null, inventory: true }),
  };
  for (const d of DRAFTS) {
    const { screen, room } = buildScene(d);
    out[`screens/${d.id.replace('.', '/')}.yaml`] = stringify(screen);
    out[`rooms/${d.id.replace('.', '/')}.json`] = JSON.stringify(room);
  }
  return Object.entries(out).map(([path, text]) => ({ path, text, hash: `h-${path}` }));
}

let editor: ReturnType<typeof useEditor>;
function Probe() {
  editor = useEditor();
  return null;
}

let root: HTMLElement;
beforeEach(async () => {
  vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: files(), media: [] });
  await act(() => load());
  root = document.createElement('div');
  document.body.append(root);
  await act(() => { render(<><Probe /><SceneScreen /></>, root); });
});
afterEach(() => {
  render(null, root);
  mode.view = false;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

/** How-to-edit text, which the view build never shows. */
const EDIT_HINTS = /drag to move|Delete removes|draw one|edit them/;

const buttons = () => [...root.querySelectorAll('button')].map(b => b.textContent);
const tools = () => [...root.querySelectorAll('.scene-tool')].map(b => b.textContent);
const button = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent === text)!;
const field = <T extends HTMLElement>(label: string) => root.querySelector<T>(`[aria-label="${label}"]`)!;
/** Sets a field's value and sends the change event a browser sends as it is committed. */
async function change(label: string, value: string) {
  const el = field<HTMLInputElement>(label);
  el.value = value;
  await act(() => { el.dispatchEvent(new Event('change', { bubbles: true })); });
}
const named = (scene: string) => [...root.querySelectorAll<HTMLElement>('.scene-list .name')].find(n => n.textContent === scene)!;

/** A pointer event at a point of the picture, which is laid out 640×480 at the page's corner. */
function pointer(type: string, x: number, y: number) {
  const picture = root.querySelector('.scene-picture')!;
  picture.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 480, right: 640, bottom: 480, x: 0, y: 0, toJSON: () => ({}) });
  // (Chromium's pointerdown carries no click count)
  picture.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, detail: 0 }));
}

/** A press as a browser sends it: pointerdown, then mousedown with the click count (2 for a double-click's second). */
function press(x: number, y: number, count = 1) {
  pointer('pointerdown', x, y);
  root.querySelector('.scene-picture')!.dispatchEvent(new MouseEvent('mousedown', { clientX: x, clientY: y, button: 0, bubbles: true, detail: count }));
}

/** A double-click: two presses at one point, then dblclick, each rendered before the next as a browser would. */
async function doubleClick(x: number, y: number) {
  await act(() => { press(x, y, 1); });
  await act(() => { press(x, y, 2); });
  await act(() => { root.querySelector('.scene-picture')!.dispatchEvent(new MouseEvent('dblclick', { clientX: x, clientY: y, button: 0, bubbles: true, detail: 2 })); });
}

/** Reloads the game with a plate on away.landing and a mask cut from it (its object, its entry and its picture). */
async function loadWithMask(object = 'away.landing.mask_rock', rect = [100, 100, 200, 160]) {
  const presentation = stringify({ art: { rooms: { 'away.landing': {
    plate: 'art/rooms/away/landing/plate.png',
    masks: [{ object, image: 'art/rooms/away/landing/mask.rock.png', rect, depth: rect[1] + rect[3] }],
  } } } });
  const path = `objects/away/landing/${object.slice('away.landing.'.length)}.yaml`;
  vi.mocked(loadGame).mockResolvedValue({
    id: 'mine',
    files: [...files(), { path: 'presentation.yaml', text: presentation, hash: 'h-p' }, { path, text: stringify({ id: object, name: 'Rock', screen: 'away.landing' }), hash: 'h-o' }],
    media: ['art/rooms/away/landing/mask.rock.png', 'art/rooms/away/landing/plate.png'],
  });
  await act(() => load());
}

/** On ship.bridge, with a plate: draws a mask with the Mask tool and closes it, and stubs what cutting reads, the plate's fetch held until `release`. */
async function drawMask() {
  await act(() => {
    editor.write('presentation.yaml', stringify({ art: { rooms: { 'ship.bridge': { plate: 'art/rooms/ship/bridge/plate.png' } } } }));
    editor.addMedia('art/rooms/ship/bridge/plate.png');
    editor.select({ scene: 'ship.bridge' });
  });
  await act(() => { button('Mask').click(); });
  for (const [x, y] of [[100, 100], [200, 100], [150, 180]]) await act(() => { press(x, y); });
  await act(() => { press(101, 101); });
  let release = () => {};
  const held = new Promise<void>(r => { release = r; });
  vi.stubGlobal('fetch', vi.fn(async () => { await held; return { ok: true, status: 200, blob: async () => new Blob([new Uint8Array([2])]) }; }));
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1280, height: 960, close() {} }));
  vi.mocked(cutMask).mockResolvedValue(new Blob([new Uint8Array([1])], { type: 'image/png' }));
  vi.mocked(importMedia).mockReset().mockResolvedValue({ ok: true, problems: [] });
  return async () => {
    await act(async () => {
      release();
      await new Promise(r => setTimeout(r, 0));
    });
  };
}

/** Picks the item with the Item tool, and lets its picture's read (which starts once that is drawn) finish. */
async function pickItem(label: string) {
  await act(() => { button(label).click(); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}

/**
 * Adds items to the game (Rod with an icon, lying where `rod` says, and Hypospray with no picture) and stubs reading the
 * icon, a 20×30 picture; then opens away.landing.
 */
async function withItems({ rod }: { rod?: string } = {}) {
  await act(() => {
    editor.write('objects/items/rod.yaml', stringify({ id: 'rod', name: 'Rod', screen: null, description: { text: 'A humming rod.' } }));
    editor.write('objects/items/hypo.yaml', stringify({ id: 'hypo', name: 'Hypospray', screen: null }));
    editor.write('presentation.yaml', stringify({ art: { icons: { rod: 'art/items/rod/icon.png' } } }));
    editor.addMedia('art/items/rod/icon.png');
  });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob([new Uint8Array([1])]) })));
  vi.stubGlobal('createImageBitmap', async () => ({ width: 20, height: 30, close() {} }));
  if (rod) {
    // (placed there with the Item tool)
    await act(() => { editor.select({ scene: rod }); });
    await act(() => { button('Item').click(); });
    await pickItem('Rod');
    await act(() => { pointer('pointerdown', 100, 140); });
  }
  await act(() => { editor.select({ scene: 'away.landing', object: undefined }); });
}

describe('the scene screen', () => {
  it('with no scene selected, lists the scenes to pick from', async () => {
    expect(root.querySelector('.scene-list')).not.toBeNull();
    await act(() => { named('landing').click(); });
    expect(editor.state.selection.scene).toBe('away.landing');
    expect(root.querySelector('.scene-title')?.textContent).toBe('landing');
  });

  it("shows a walkable scene's tools, and a click scene's without Floor, Entry and Scale", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(tools()).toEqual(['Select', 'Floor', 'Hotspot', 'Exit', 'Entry', 'Scale', 'Mask', 'Item']);
    // (the team's second place is not an entry of its own)
    expect([...root.querySelectorAll('[aria-label="Entries"] li span:first-child')].map(s => s.textContent)).toEqual(['arrival']);
    await act(() => { editor.select({ scene: 'ship.bridge' }); });
    expect(tools()).toEqual(['Select', 'Hotspot', 'Exit', 'Mask', 'Item']);
  });

  it('dragging with the Hotspot tool adds a hotspot and its object, and picks it', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Hotspot').click(); });
    await act(() => { pointer('pointerdown', 200, 150); });
    await act(() => { pointer('pointermove', 260, 250); });
    expect(root.textContent).toContain('cursor 260, 250');
    await act(() => { pointer('pointerup', 260, 250); });
    const room = JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile;
    expect(room.hotspots.map(h => [h.object, h.rect])).toEqual([['away.landing.hotspot', [200, 150, 260, 250]]]);
    expect(parse(editor.state.pending.get('objects/away/landing/hotspot.yaml')!)).toEqual({ id: 'away.landing.hotspot', name: 'Hotspot', screen: 'away.landing', at: 'away.landing.hotspot' });
    expect(editor.state.selection.object).toBe('away.landing.hotspot');

    await act(() => { button('Delete').click(); });
    expect(editor.state.pending.has('objects/away/landing/hotspot.yaml')).toBe(false);
    expect((JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile).hotspots).toEqual([]);
  });

  it('draws a floor polygon corner by corner, closing it on the first', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Floor').click(); });
    for (const [x, y] of [[100, 100], [200, 100], [150, 180]]) await act(() => { press(x, y); });
    expect(editor.state.pending.size).toBe(0);
    await act(() => { press(102, 101); });
    const screen = parse(editor.state.pending.get('screens/away/landing.yaml')!) as { regions: Record<string, boolean> };
    expect(screen.regions).toEqual({ ground: true, floor: true });
  });

  it('Enter in the same tick as the last corner closes the polygon with every corner, for Floor and Mask', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Floor').click(); });
    for (const [x, y] of [[100, 100], [200, 100]]) await act(() => { press(x, y); });
    await act(() => {
      press(150, 180);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    const room = JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile;
    expect(room.regions.map(r => [r.name, r.points.length])).toEqual([['ground', 4], ['floor', 3]]);

    await act(() => {
      editor.write('presentation.yaml', stringify({ art: { rooms: { 'away.landing': { plate: 'art/rooms/away/landing/plate.png' } } } }));
      editor.addMedia('art/rooms/away/landing/plate.png');
    });
    await act(() => { button('Mask').click(); });
    for (const [x, y] of [[300, 100], [400, 100]]) await act(() => { press(x, y); });
    await act(() => {
      press(350, 180);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector('.scene-cut')?.getAttribute('points')).toBe('300,100 400,100 350,180');
  });

  it('a double-click adds the last corner once and closes the floor polygon', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Floor').click(); });
    for (const [x, y] of [[100, 100], [200, 100], [200, 180]]) await act(() => { press(x, y); });
    await doubleClick(100, 180);
    expect(root.querySelector('.scene-status [role="alert"]')).toBeNull();
    const room = JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile;
    expect(room.regions.map(r => [r.name, r.points.length])).toEqual([['ground', 4], ['floor', 4]]);
    expect(root.querySelector('.scene-drawing')).toBeNull();
  });

  it('a double-click on the first corner closes the floor polygon and starts no other', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Floor').click(); });
    for (const [x, y] of [[100, 100], [200, 100], [150, 180]]) await act(() => { press(x, y); });
    await doubleClick(101, 100);
    expect(root.querySelector('.scene-status [role="alert"]')).toBeNull();
    const room = JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile;
    expect(room.regions.map(r => [r.name, r.points.length])).toEqual([['ground', 4], ['floor', 3]]);
    expect(root.querySelector('.scene-drawing')).toBeNull();
  });

  it("a picked hotspot's panel writes its look text, its uses and where it leads", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    for (const [tool, x] of [['Hotspot', 100], ['Exit', 400]] as const) {
      await act(() => { button(tool).click(); });
      await act(() => { pointer('pointerdown', x, 150); });
      await act(() => { pointer('pointermove', x + 60, 250); });
      await act(() => { pointer('pointerup', x + 60, 250); });
    }
    await act(() => { button('Select').click(); });
    await act(() => { editor.select({ object: 'away.landing.hotspot' }); });
    expect(root.querySelector('.scene-side .panel h3')?.textContent).toBe('Hotspot');
    expect([...root.querySelectorAll('[aria-label="In this scene"] li span:first-child')].map(s => s.textContent)).toEqual(['Hotspot', 'Exit']);

    await change('Name', 'Glyph wall');
    await change('Look text', 'Old carvings.');
    await act(() => { button('Add a use').click(); });
    await change('Line', 'Readings are off the scale.');
    const wall = parse(editor.state.pending.get('objects/away/landing/hotspot.yaml')!);
    expect(wall).toMatchObject({ name: 'Glyph wall', description: { text: 'Old carvings.' } });
    expect(wall.on.use).toEqual([{ when: { other: 'tricorder' }, do: [{ say: { who: 'captain', text: 'Readings are off the scale.' }, stop: true }] }]);

    await act(() => { [...root.querySelectorAll('[aria-label="In this scene"] button')][1].dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(editor.state.selection.object).toBe('away.landing.exit');
    await change('Scene', 'ship.bridge');
    expect(parse(editor.state.pending.get('objects/away/landing/exit.yaml')!).on.use).toEqual([{ when: { other: '$none' }, do: [{ screen: { to: 'ship.bridge', entrance: 'arrival' }, stop: true }] }]);
  });

  it("a hotspot's use gives an item, and its exit waits on carrying one, with the locked line", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    for (const [tool, x] of [['Hotspot', 100], ['Exit', 400]] as const) {
      await act(() => { button(tool).click(); });
      await act(() => { pointer('pointerdown', x, 150); });
      await act(() => { pointer('pointermove', x + 60, 250); });
      await act(() => { pointer('pointerup', x + 60, 250); });
    }
    await act(() => { button('Select').click(); });
    await act(() => { editor.select({ object: 'away.landing.hotspot' }); });
    await act(() => { button('Add a use').click(); });
    await change('Line', 'Take this.');
    await act(() => { button('+ give item').click(); });
    expect(parse(editor.state.pending.get('objects/away/landing/hotspot.yaml')!).on.use[0].do[1]).toEqual({ alter: { object: 'tricorder', get: true, active: true }, stop: true });

    await act(() => { editor.select({ object: 'away.landing.exit' }); });
    await change('Scene', 'ship.bridge');
    await act(() => { button('Add a carrying test').click(); });
    expect([...root.querySelectorAll('[aria-label="Goes to"] .hotspot-row')].map(r => r.textContent)).toContain('carryingTricorder×');
    // (every item is tested)
    expect(buttons()).not.toContain('Add a carrying test');
    await change('While locked', 'Not without it.');
    const exit = () => parse(editor.state.pending.get('objects/away/landing/exit.yaml')!).on.use;
    expect(exit()[0].when).toEqual({ other: '$none', checks: [{ object: 'tricorder', status: 'inInventory' }] });
    expect(exit()[1].do[0].say.text).toBe('Not without it.');
    expect(root.querySelector('[aria-label="Goes to"]')!.textContent).not.toContain('always');

    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing', object: undefined }); });
    const picked = root.querySelector('.scene-hotspot[data-object="away.landing.exit"] rect')!;
    await act(() => { picked.dispatchEvent(new PointerEvent('PointerDown', { clientX: 430, clientY: 200, button: 0, bubbles: true })); });
    await act(() => { pointer('pointerup', 430, 200); });
    expect(root.querySelector('[aria-label="Goes to"]')!.textContent).toContain('carrying Tricorder');
    await act(() => { editor.select({ object: 'away.landing.hotspot' }); });
    expect(root.querySelector('.hotspot-effects')?.textContent).toBe('then give Tricorder');
  });

  it('carrying tests stop at the 4 checks a condition may have', async () => {
    const at = document.createElement('div');
    await act(() => { render(<CarryTests items={['key']} objects={{}} tests={[]} checksElsewhere={4} onChange={() => {}} />, at); });
    expect(at.textContent).toContain('at most 4 checks');
    expect(at.querySelectorAll('button')).toHaveLength(0);
  });

  it('a new carrying test is for the first item not yet tested, by name', async () => {
    const at = document.createElement('div');
    const objects = { key: { name: 'Key' }, rod: { name: 'Rod' } };
    const added = vi.fn();
    await act(() => { render(<CarryTests items={['key', 'rod']} objects={objects} tests={[{ item: 'key' }]} checksElsewhere={0} onChange={added} />, at); });
    expect([...at.querySelectorAll('option')].map(o => o.textContent)).toEqual(['Key', 'Rod']);
    await act(() => { [...at.querySelectorAll('button')].find(b => b.textContent === 'Add a carrying test')!.click(); });
    expect(added).toHaveBeenCalledWith([{ item: 'key' }, { item: 'rod' }]);
    await act(() => { render(<CarryTests items={['key', 'rod']} objects={objects} tests={[{ item: 'key' }, { item: 'rod' }]} checksElsewhere={0} onChange={added} />, at); });
    expect([...at.querySelectorAll('button')].map(b => b.textContent)).not.toContain('Add a carrying test');
  });

  it('imports a picture as the scene\'s plate, naming it in presentation.yaml and warning of its size', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1000, height: 800, close() {} }));
    vi.mocked(importMedia).mockResolvedValue({ ok: true, problems: [] });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
    await act(() => { button('Import picture').click(); });
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'landing.png')], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); });
    expect(importMedia).toHaveBeenCalledWith('art/rooms/away/landing/plate.png', expect.any(File));
    expect(parse(editor.state.pending.get('presentation.yaml')!)).toEqual({ art: { rooms: { 'away.landing': { plate: 'art/rooms/away/landing/plate.png' } } } });
    expect(editor.state.media).toEqual(['art/rooms/away/landing/plate.png']);
    const panel = root.querySelector('.scene-background')!.textContent!;
    expect(panel).toContain('plate.png · 1000×800');
    expect(panel).toContain('Picture: 1000×800 is not 4:3');
  });

  it('cuts a named mask from the plate: its image, an object with no hotspot, and its presentation entry', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Mask').click(); });
    expect(root.querySelector('.scene-status')?.textContent).toContain('Import a picture first');
    for (const [x, y] of [[100, 100], [200, 100], [150, 180]]) await act(() => { press(x, y); });
    expect(root.querySelector('.scene-drawing')).toBeNull();

    await act(() => {
      editor.write('presentation.yaml', stringify({ art: { rooms: { 'ship.bridge': { plate: 'art/rooms/ship/bridge/plate.png' } } } }));
      editor.addMedia('art/rooms/ship/bridge/plate.png');
      editor.select({ scene: 'ship.bridge' });
    });
    await act(() => { button('Mask').click(); });
    for (const [x, y] of [[100, 100], [200, 100], [150, 180]]) await act(() => { press(x, y); });
    expect(root.querySelector('.scene-drawing')).not.toBeNull();
    await act(() => { press(101, 101); });
    expect(root.querySelector('.scene-drawing')).toBeNull();
    expect(root.querySelector('.scene-cut')).not.toBeNull();
    expect(field<HTMLInputElement>('Mask name').value).toBe('front');

    const plate = { width: 1280, height: 960, close: vi.fn() };
    const png = new Blob([new Uint8Array([1])], { type: 'image/png' });
    const fetched = vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob([new Uint8Array([2])]) }));
    vi.stubGlobal('fetch', fetched);
    vi.stubGlobal('createImageBitmap', async () => plate);
    vi.mocked(cutMask).mockResolvedValue(png);
    vi.mocked(importMedia).mockResolvedValue({ ok: true, problems: [] });
    const name = field<HTMLInputElement>('Mask name');
    name.value = 'console';
    await act(() => { name.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => {
      field('New mask').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 0));
    });

    expect(fetched).toHaveBeenCalledWith('/media/art/rooms/ship/bridge/plate.png');
    expect(cutMask).toHaveBeenCalledWith(plate, [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 180 }], { width: 1280, height: 960 });
    expect(plate.close).toHaveBeenCalled();
    expect(importMedia).toHaveBeenCalledWith('art/rooms/ship/bridge/mask.console.png', png);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(parse(editor.state.pending.get('objects/ship/bridge/mask_console.yaml')!)).toEqual({ id: 'ship.bridge.mask_console', name: 'Mask console', screen: 'ship.bridge' });
    expect(parse(editor.state.pending.get('presentation.yaml')!).art.rooms['ship.bridge']).toEqual({
      plate: 'art/rooms/ship/bridge/plate.png',
      masks: [{ object: 'ship.bridge.mask_console', image: 'art/rooms/ship/bridge/mask.console.png', rect: [100, 100, 100, 80], depth: 180 }],
    });
    // (no hotspot in the room: nothing to click)
    expect(editor.state.pending.has('rooms/ship/bridge.json')).toBe(false);
    expect(editor.state.media).toContain('art/rooms/ship/bridge/mask.console.png');
    expect(root.querySelector('.scene-mask')).toBeNull();
    expect(root.querySelector('.scene-cut')).toBeNull();
  });

  it('draws and lists the masks already cut; Select picks one and Delete takes out its entry and object', async () => {
    await loadWithMask();
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const outline = root.querySelector('.scene-mask-outline[data-mask="away.landing.mask_rock"]')!;
    expect(outline.querySelector('rect')?.getAttribute('x')).toBe('100');
    expect(outline.querySelector('rect')?.getAttribute('width')).toBe('200');
    // (only the outline takes a press: what lies inside it, such as a floor corner, can still be picked)
    expect([...outline.children].filter(r => r.tagName.toLowerCase() === 'rect').map(r => [r.getAttribute('fill'), r.getAttribute('pointer-events')])).toEqual([['none', 'none'], ['none', 'stroke']]);
    expect(outline.textContent).toBe('rock · mask');
    expect([...root.querySelectorAll('[aria-label="Masks"] li span')].map(s => s.textContent)).toEqual(['rock', '100, 100 · 200×160']);

    // (happy-dom's SVG elements have no onpointerdown, so Preact listens for 'PointerDown' as named; a browser's have, and it listens for 'pointerdown')
    await act(() => { outline.querySelector('.scene-mask-hit')!.dispatchEvent(new PointerEvent('PointerDown', { button: 0, bubbles: true })); });
    expect(root.querySelector('[aria-label="Masks"] button')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[aria-label="Picked"]')?.textContent).toContain("its picture stays in art/");
    await act(() => { button('Delete').click(); });
    expect(editor.state.pending.get('objects/away/landing/mask_rock.yaml')).toBeNull();
    expect(parse(editor.state.pending.get('presentation.yaml')!).art.rooms['away.landing']).toEqual({ plate: 'art/rooms/away/landing/plate.png' });
    expect(root.querySelector('.scene-mask-outline')).toBeNull();
    expect(root.querySelector('[aria-label="Masks"]')?.textContent).toContain('none');
  });

  it("a floor corner inside a mask's rect can still be picked and dragged with Select", async () => {
    await loadWithMask('away.landing.mask_rock', [560, 260, 70, 70]);
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { [...root.querySelectorAll<HTMLButtonElement>('[aria-label="Floor"] button')][0].click(); });
    const corner = [...root.querySelectorAll('[data-region="ground"] .scene-handle')][1];
    expect([corner.getAttribute('x'), corner.getAttribute('y')]).toEqual(['596', '296']);
    // (the corner (600, 300) lies inside the mask's rect, which takes no press there: only its outline does)
    expect(root.querySelector('.scene-mask-hit')?.getAttribute('pointer-events')).toBe('stroke');
    await act(() => { corner.dispatchEvent(new PointerEvent('PointerDown', { button: 0, bubbles: true })); });
    await act(() => { pointer('pointermove', 580, 320); });
    await act(() => { pointer('pointerup', 580, 320); });
    const screen = parse(editor.state.pending.get('screens/away/landing.yaml')!) as { pixelMetric: { floor: { region: string; points: { x: number; y: number }[] }[] } };
    expect(screen.pixelMetric.floor.find(f => f.region === 'ground')?.points[1]).toMatchObject({ x: 580, y: 320 });
    expect(root.querySelector('[aria-label="Masks"] button')?.getAttribute('aria-pressed')).toBe('false');
  });

  it("Delete takes out a mask's entry but leaves an object the Mask tool didn't make", async () => {
    await loadWithMask('away.landing.rock');
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { (root.querySelector('[aria-label="Masks"] button') as HTMLButtonElement).click(); });
    await act(() => { button('Delete').click(); });
    expect(parse(editor.state.pending.get('presentation.yaml')!).art.rooms['away.landing']).toEqual({ plate: 'art/rooms/away/landing/plate.png' });
    expect(editor.state.pending.has('objects/away/landing/rock.yaml')).toBe(false);
  });

  it('a cut keeps a presentation.yaml change made while it waited', async () => {
    const release = await drawMask();
    await act(() => { field('New mask').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await act(() => { editor.edit('presentation.yaml', [{ path: ['art', 'rooms', 'ship.bridge', 'depth'], value: 'art/rooms/ship/bridge/depth.png' }]); });
    await release();
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(parse(editor.state.pending.get('presentation.yaml')!).art.rooms['ship.bridge']).toMatchObject({
      depth: 'art/rooms/ship/bridge/depth.png',
      masks: [{ object: 'ship.bridge.mask_front' }],
    });
  });

  it('a mask dropped while it is being cut writes nothing', async () => {
    const release = await drawMask();
    await act(() => { field('New mask').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await act(() => { button('Cancel').click(); });
    await release();
    expect(importMedia).not.toHaveBeenCalled();
    expect(editor.state.pending.has('objects/ship/bridge/mask_front.yaml')).toBe(false);
    expect(parse(editor.state.pending.get('presentation.yaml')!).art.rooms['ship.bridge'].masks).toBeUndefined();
  });

  it('view mode shows the masks, with nothing to change them', async () => {
    render(null, root);
    mode.view = true;
    await loadWithMask();
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(root.querySelector('.scene-mask-outline')).not.toBeNull();
    await act(() => { (root.querySelector('[aria-label="Masks"] button') as HTMLButtonElement).click(); });
    expect(root.querySelector('[aria-label="Picked"]')?.textContent).toContain('rock');
    expect(root.querySelector('[aria-label="Picked"]')?.textContent).not.toContain('Delete');
    expect(buttons()).not.toContain('Delete');
  });

  it('view mode has no editing controls', async () => {
    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    // (no Item tool among them, and none of its picking list)
    expect(tools()).toEqual(['Select']);
    expect(root.querySelector('.scene-item-tool')).toBeNull();
    expect(root.querySelectorAll('input, select, textarea')).toHaveLength(0);
    expect(root.querySelector('[aria-label="Scale"]')?.textContent).toContain('460');
    expect(buttons()).not.toContain('Delete');
  });

  it('view mode leaves out the how-to-edit hints', async () => {
    // (a walkable scene with a picture and no floor or masks: each of its lists says how to draw one, in edit mode)
    const { screen, room } = buildScene({ id: 'away.cave', world: 'away', kind: 'walkable', scale: DRAFTS[0]!.scale, floor: [], entries: { arrival: { x: 320, y: 400 } }, hotspots: [] });
    await act(() => {
      editor.write('screens/away/cave.yaml', stringify(screen));
      editor.write('rooms/away/cave.json', JSON.stringify(room));
      editor.write('presentation.yaml', stringify({ art: { rooms: { 'away.cave': { plate: 'art/rooms/away/cave/plate.png' } } } }));
      editor.addMedia('art/rooms/away/cave/plate.png');
      editor.select({ scene: 'away.cave' });
    });
    expect(root.textContent).toMatch(EDIT_HINTS);
    expect(root.textContent).toContain('draw one with Floor');
    expect(root.textContent).toContain('draw one with Mask');

    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    expect(root.querySelector('.scene-status')?.textContent).toContain('Click to pick.');
    expect(root.textContent).not.toMatch(EDIT_HINTS);
  });

  it("view mode shows a picked hotspot's panel with nothing to change it", async () => {
    // (a hotspot with a look text and a use, and an exit, made in edit mode and kept as unsaved changes)
    await act(() => { editor.select({ scene: 'away.landing' }); });
    for (const [tool, x] of [['Hotspot', 100], ['Exit', 400]] as const) {
      await act(() => { button(tool).click(); });
      await act(() => { pointer('pointerdown', x, 150); });
      await act(() => { pointer('pointermove', x + 60, 250); });
      await act(() => { pointer('pointerup', x + 60, 250); });
    }
    await act(() => { editor.select({ object: 'away.landing.hotspot' }); });
    await change('Look text', 'Old carvings.');
    await act(() => { button('Add a use').click(); });
    await change('Line', 'Readings are off the scale.');

    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing', object: undefined }); });
    // (picked on the picture, with Select: the one tool there is)
    expect(tools()).toEqual(['Select']);
    // (happy-dom's SVG elements have no onpointerdown, so Preact listens for 'PointerDown' as named: see the masks' test)
    const hotspot = root.querySelector('.scene-hotspot[data-object="away.landing.hotspot"] rect')!;
    await act(() => { hotspot.dispatchEvent(new PointerEvent('PointerDown', { clientX: 130, clientY: 200, button: 0, bubbles: true })); });
    await act(() => { pointer('pointerup', 130, 200); });
    expect(editor.state.selection.object).toBe('away.landing.hotspot');
    const panel = root.querySelector('.scene-side .panel')!;
    expect(panel.querySelector('h3')?.textContent).toBe('Hotspot');
    expect(panel.textContent).toContain('Old carvings.');
    expect(panel.textContent).toContain('Readings are off the scale.');
    expect(panel.querySelectorAll('input, select, textarea')).toHaveLength(0);
    expect([...panel.querySelectorAll('button')].map(b => b.textContent).filter(t => /Add|Delete/.test(t ?? ''))).toEqual([]);
    expect(buttons()).not.toContain('Delete');
    expect(root.textContent).not.toMatch(EDIT_HINTS);
  });

  it('the Item tool puts the picked item where it is clicked, sized by the scale, its picture over the plate', async () => {
    await withItems();
    await act(() => { button('Item').click(); });
    expect([...root.querySelectorAll('[aria-label="Items to place"] button')].map(b => b.textContent)).toEqual(['Hypospray', 'Rod', 'Tricorder · carried']);
    await pickItem('Rod');
    expect(fetch).toHaveBeenCalledWith('/media/art/items/rod/icon.png');
    await act(() => { pointer('pointerdown', 310, 460); });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    // (0.15 m at full scale is 12 pixels; the picture is 20×30)
    const presentation = parse(editor.state.pending.get('presentation.yaml')!);
    expect(presentation.art.rooms['away.landing'].masks).toEqual([{ object: 'rod', image: 'art/items/rod/icon.png', rect: [306, 448, 8, 12], depth: 460, card: true }]);
    expect(parse(editor.state.pending.get('objects/items/rod.yaml')!)).toMatchObject({ screen: 'away.landing', at: 'rod' });
    expect((JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile).hotspots.map(h => h.object)).toEqual(['rod']);
    expect(editor.state.selection.object).toBe('rod');
    expect(root.querySelector('.scene-card[data-object="rod"]')?.getAttribute('href')).toBe('/media/art/items/rod/icon.png');
    // (an item's picture is no mask)
    expect(root.querySelector('.scene-mask-outline')).toBeNull();
  });

  it('refuses an item with no picture, and asks before moving one from another scene', async () => {
    await withItems({ rod: 'ship.bridge' });
    // (a click scene has no scale: 48 pixels tall, as wide as the 20×30 picture's shape makes it)
    expect(parse(editor.state.pending.get('presentation.yaml')!).art.rooms['ship.bridge'].masks[0].rect).toEqual([84, 92, 32, 48]);
    await act(() => { button('Item').click(); });
    await pickItem('Hypospray');
    await act(() => { pointer('pointerdown', 310, 460); });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Hypospray has no picture yet: import an icon first');
    expect(editor.state.pending.has('rooms/away/landing.json')).toBe(false);

    await pickItem('Rod · bridge');
    await act(() => { pointer('pointerdown', 310, 460); });
    expect(root.querySelector('[aria-label="Move item"]')?.textContent).toContain('Move Rod from bridge?');
    expect(editor.state.pending.has('rooms/away/landing.json')).toBe(false);
    await act(() => { button('Cancel').click(); });
    expect(root.querySelector('[aria-label="Move item"]')).toBeNull();
    expect(editor.state.pending.has('rooms/away/landing.json')).toBe(false);

    await act(() => { pointer('pointerdown', 310, 460); });
    await act(() => { button('Move').click(); });
    expect(parse(editor.state.pending.get('objects/items/rod.yaml')!)).toMatchObject({ screen: 'away.landing' });
    expect((JSON.parse(editor.state.pending.get('rooms/ship/bridge.json')!) as RoomFile).hotspots).toEqual([]);
    const masks = parse(editor.state.pending.get('presentation.yaml')!).art.rooms;
    expect(masks['ship.bridge']?.masks).toBeUndefined();
    expect(masks['away.landing'].masks.map((m: { object: string }) => m.object)).toEqual(['rod']);
  });

  it("a picked item has a corner handle with Select that sizes it, the same shape, standing where it was", async () => {
    await withItems({ rod: 'ship.bridge' });
    await act(() => { editor.select({ scene: 'ship.bridge', object: 'rod' }); });
    const corner = () => root.querySelector('.scene-hotspot[data-object="rod"] .scene-corner');
    // (none with another tool)
    expect(corner()).toBeNull();
    await act(() => { button('Select').click(); });
    // (the 32×48 box standing on (100, 140): its top right corner)
    expect([corner()?.getAttribute('x'), corner()?.getAttribute('y')]).toEqual(['112', '88']);
    // (happy-dom's SVG elements have no onpointerdown, so Preact listens for 'PointerDown' as named: see the masks' test)
    await act(() => { corner()!.dispatchEvent(new PointerEvent('PointerDown', { button: 0, bubbles: true })); });
    await act(() => { pointer('pointermove', 132, 44); });
    // (the picture follows the drag)
    expect(root.querySelector('.scene-card[data-object="rod"]')?.getAttribute('height')).toBe('96');
    await act(() => { pointer('pointerup', 132, 44); });
    expect(parse(editor.state.pending.get('presentation.yaml')!).art.rooms['ship.bridge'].masks[0]).toMatchObject({ rect: [68, 44, 64, 96], depth: 140 });
    expect((JSON.parse(editor.state.pending.get('rooms/ship/bridge.json')!) as RoomFile).hotspots).toHaveLength(1);
    expect(editor.state.selection.object).toBe('rod');
    // (none in the view build)
    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'ship.bridge', object: 'rod' }); });
    expect(root.querySelector('.scene-hotspot[data-object="rod"]')).not.toBeNull();
    expect(corner()).toBeNull();
  });

  it("an item's hotspot panel: its look text read-only with a link to the Items tab, the pick-up line and When used", async () => {
    await withItems();
    await act(() => { button('Item').click(); });
    await pickItem('Rod');
    await act(() => { pointer('pointerdown', 310, 460); });
    const panel = () => root.querySelector('.scene-side .panel')!;
    expect(panel().textContent).toContain('A humming rod.');
    expect(panel().querySelector('[aria-label="Look text"]')).toBeNull();
    expect(panel().querySelector('[aria-label="Station"]')).toBeNull();
    expect(panel().textContent).toContain('When used');
    await change('Pick-up line', 'Got it.');
    const rod = parse(editor.state.pending.get('objects/items/rod.yaml')!);
    expect(rod.on.get[0].do).toEqual([{ say: { who: 'captain', text: 'Got it.' } }, { alter: { object: 'rod', get: true }, stop: true }]);
    expect(rod.on.use[0].do[0]).toEqual({ say: { who: 'captain', text: 'Got it.' } });
    await act(() => { button('Edit in Items').click(); });
    expect(editor.state.selection).toMatchObject({ tab: 'items', item: 'rod' });
  });

  it("shows why a change can't be made", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Floor').click(); });
    for (const [x, y] of [[100, 100], [200, 100]]) await act(() => { press(x, y); });
    await act(() => { root.querySelector('.scene-picture')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    // (a double-click with two corners closes nothing; Enter tries)
    await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); });
    expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/at least three points/);
    expect(editor.state.pending.size).toBe(0);
  });
});
