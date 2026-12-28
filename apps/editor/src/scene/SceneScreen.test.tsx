// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import type { RouteDef } from '@another-unity/engine';
import { encodeGrey16 } from '@another-unity/engine/view/grey16';
import type { DepthNotes, RoomFile } from '@another-unity/lift/room';
import { parseBundle } from '@another-unity/rooms/bundle';
import { FIXTURE_DIR, readBundleDir } from '@another-unity/rooms/bundleFs';
import { importMedia, loadGame } from '../api';
import { currentFiles } from '../map/gameView';
import { roomProblem, viewFileProblems } from '../server/gameApi';
import { buildScene, type SceneDraft } from '../model/scene';
import { load, useEditor } from '../store';
import { CarryTests } from '../ui/flagEditors';
import { fitWarning } from './frontMap';
import { importDepth } from './importDepth';
import { stripImage } from './doors';
import { cutMask } from './mask';
import { SceneScreen } from './SceneScreen';
import { draftOf } from './sceneEdit';

vi.mock('../api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn(), importMedia: vi.fn() }));
// (the browser's canvas cuts the mask: not here)
vi.mock('./mask', async original => ({ ...(await original<typeof import('./mask')>()), cutMask: vi.fn() }));
// (the browser's canvas lays out a door's opening frames: not here)
vi.mock('./doors', async original => ({ ...(await original<typeof import('./doors')>()), stripImage: vi.fn() }));
// (reading depth maps is importDepth.test's)
vi.mock('./importDepth');
// (a classic scrollbar's room, as Windows gives it: happy-dom lays nothing out)
vi.mock('./scrollbar', () => ({ scrollbarRoom: () => 17 }));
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

/** A pointer event at a point of the picture, which is laid out at its scene's size (`width`×480) at the page's corner. */
function pointer(type: string, x: number, y: number, width = 640) {
  const picture = root.querySelector('.scene-picture')!;
  picture.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: 480, right: width, bottom: 480, x: 0, y: 0, toJSON: () => ({}) });
  // (Chromium's pointerdown carries no click count)
  picture.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, detail: 0 }));
}

/** A press as a browser sends it: pointerdown, then mousedown with the click count (2 for a double-click's second). */
function press(x: number, y: number, count = 1, width = 640) {
  pointer('pointerdown', x, y, width);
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

const LANDING_ART = { depth: 'art/rooms/away/landing/depth.png', front: 'art/rooms/away/landing/front.png' };

/**
 * Gives away.landing an imported depth map with these notes in its room (and its depth and front named in presentation.yaml,
 * unless `front` is false), stubs reading the front map, a 4x4 one, and opens the scene.
 */
async function withDepth(notes: Partial<DepthNotes>, { front = true, scene = DRAFTS[0]! } = {}) {
  const depth: DepthNotes = { kind: 'relative', size: [1280, 960], p90: 1.2, samples: 500, basis: '', ...notes };
  const png = await encodeGrey16({ width: 4, height: 4, data: new Uint16Array(16).fill(350 * 64) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => png.slice().buffer })));
  await act(() => {
    editor.write('rooms/away/landing.json', JSON.stringify(buildScene({ ...scene, depth }).room));
    if (front) editor.write('presentation.yaml', stringify({ art: { rooms: { 'away.landing': LANDING_ART } } }));
    editor.select({ scene: 'away.landing' });
  });
  // (the front map's read: fetched, then inflated, over several turns)
  if (front) await vi.waitFor(() => act(() => { if (!fetchedFront()) throw new Error('the front map is not read yet'); }));
  else await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}

const background = () => root.querySelector('.scene-background')!;
const overlay = () => root.querySelector('.scene-overlay')!;
/** A file's unsaved text ('' if it has none). */
const written = (path: string) => editor.state.pending.get(path) ?? '';

/** Imports a picture of this size as the open scene's plate, with its Import picture button. */
async function importPlate(width: number, height: number) {
  vi.stubGlobal('createImageBitmap', async () => ({ width, height, close() {} }));
  vi.mocked(importMedia).mockResolvedValue({ ok: true, problems: [] });
  const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
  await act(() => { button('Import picture').click(); });
  Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'plate.png')], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { await Promise.resolve(); });
}

/** away.landing 1024 wide, its ground reaching x 1020 and an entry out east at x 1000. */
const WIDE_LANDING: SceneDraft = {
  ...DRAFTS[0]!,
  width: 1024,
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 1020, y: 300 }, { x: 1020, y: 470 }, { x: 40, y: 470 }] }],
  entries: { ...DRAFTS[0]!.entries, east: { x: 1000, y: 400 } },
};
/** Makes away.landing WIDE_LANDING, and opens it. */
async function wideLanding() {
  const { screen, room } = buildScene(WIDE_LANDING);
  await act(() => {
    editor.write('screens/away/landing.yaml', stringify(screen));
    editor.write('rooms/away/landing.json', JSON.stringify(room));
    editor.select({ scene: 'away.landing' });
  });
}
/** Whether the front map has been read: Show front rows can be ticked. */
const fetchedFront = () => !root.querySelector<HTMLInputElement>('[aria-label="Show front rows"]')?.disabled;
const showFront = () => field<HTMLInputElement>('Show front rows');

describe('the scene screen', () => {
  it('with no scene selected, lists the scenes to pick from', async () => {
    expect(root.querySelector('.scene-list')).not.toBeNull();
    await act(() => { named('landing').click(); });
    expect(editor.state.selection.scene).toBe('away.landing');
    expect(root.querySelector('.scene-title')?.textContent).toBe('landing');
  });

  it("shows a walkable scene's tools, and a click scene's without Floor, Entry and Scale", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(tools()).toEqual(['Select', 'Floor', 'Hotspot', 'Exit', 'Entry', 'Scale', 'Mask', 'Item', 'Route']);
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

  it("a hotspot's use plays one of the game's cutscenes", async () => {
    const cutscene = (id: string) => ({ path: `cutscenes/${id}.yaml`, text: stringify({ screen: 'away.landing', length: 2, cues: [] }), hash: `h-${id}` });
    vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: [...files(), cutscene('outro'), cutscene('intro')], media: [] });
    await act(() => load());
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Hotspot').click(); });
    await act(() => { pointer('pointerdown', 100, 150); });
    await act(() => { pointer('pointermove', 160, 250); });
    await act(() => { pointer('pointerup', 160, 250); });
    await act(() => { button('Select').click(); });
    await act(() => { editor.select({ object: 'away.landing.hotspot' }); });
    await act(() => { button('Add a use').click(); });
    await change('Line', 'Watch this.');
    await act(() => { button('+ play cutscene').click(); });
    const use = () => parse(editor.state.pending.get('objects/away/landing/hotspot.yaml')!).on.use[0].do;
    expect([...field<HTMLSelectElement>('Play cutscene').options].map(o => o.value)).toEqual(['intro', 'outro']);
    expect(use()[1]).toEqual({ cutscene: 'intro', stop: true });
    await change('Play cutscene', 'outro');
    expect(use()[1]).toEqual({ cutscene: 'outro', stop: true });
  });

  it("labels a cutscene's problem in the Check list, a link to it on the Timeline", async () => {
    const intro = { path: 'cutscenes/intro.yaml', text: stringify({ screen: 'away.landing', length: 2, cues: [] }), hash: 'h-intro' };
    vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: [...files(), intro], media: [] });
    await act(() => load());
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const item = [...root.querySelectorAll('section[aria-label="Check"] li')].find(li => li.textContent === 'cutscene intro is never played')!;
    await act(() => { item.querySelector('button')!.click(); });
    expect(editor.state.selection).toMatchObject({ tab: 'timeline', cutscene: 'intro' });
  });

  it("an exit over a door's mask opens that door, and Door none leaves it shut", async () => {
    const hatch = { object: 'away.landing.mask_door_hatch', image: 'art/rooms/away/landing/door.hatch.png', rect: [300, 140, 40, 76], depth: 216, anim: 0,
      strips: { 1: { image: 'art/rooms/away/landing/door.hatch.1.png', frames: 3, cell: [10, 19], rect: [300, 140, 40, 76], delays: [80, 80, 80], loop: false } } };
    const rock = { object: 'away.landing.mask_rock', image: 'art/rooms/away/landing/mask.rock.png', rect: [100, 100, 100, 60], depth: 160 };
    vi.mocked(loadGame).mockResolvedValue({
      id: 'mine',
      files: [
        ...files(),
        { path: 'presentation.yaml', text: stringify({ art: { rooms: { 'away.landing': { masks: [rock, hatch] } } } }), hash: 'h-p' },
        { path: 'objects/away/landing/mask_door_hatch.yaml', text: stringify({ id: hatch.object, name: 'Door hatch', screen: 'away.landing' }), hash: 'h-d' },
        { path: 'objects/away/landing/mask_rock.yaml', text: stringify({ id: rock.object, name: 'Rock', screen: 'away.landing' }), hash: 'h-r' },
      ],
      media: [],
    });
    await act(() => load());
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Exit').click(); });
    await act(() => { pointer('pointerdown', 298, 138); });
    await act(() => { pointer('pointermove', 342, 218); });
    await act(() => { pointer('pointerup', 342, 218); });
    await act(() => { button('Select').click(); });
    await act(() => { editor.select({ object: 'away.landing.exit' }); });

    // (only a mask that opens is a door; the exit's box covers the hatch, so it opens it once it goes somewhere)
    const door = field<HTMLSelectElement>('Door');
    expect([...door.options].map(o => o.textContent)).toEqual(['none', 'Door hatch']);
    expect(door.selectedOptions[0]!.textContent).toBe('Door hatch');
    await change('Scene', 'ship.bridge');
    const use = () => parse(editor.state.pending.get('objects/away/landing/exit.yaml')!).on.use;
    expect(use()).toEqual([{ when: { other: '$none' }, do: [
      { alter: { object: 'away.landing.mask_door_hatch', anim: { play: 1, wait: true } } },
      { screen: { to: 'ship.bridge', entrance: 'arrival' }, stop: true },
    ] }]);

    await change('Door', '');
    expect(use()).toEqual([{ when: { other: '$none' }, do: [{ screen: { to: 'ship.bridge', entrance: 'arrival' }, stop: true }] }]);
    expect(field<HTMLSelectElement>('Door').value).toBe('');
    // (choosing where it goes again doesn't open the door again)
    await change('Scene', 'ship.bridge');
    expect(use()[0].do).toHaveLength(1);
  });

  it("an exit's Transition writes its screen change, kept as it goes elsewhere; a beam's has its own effect", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Exit').click(); });
    for (const kind of ['exit', 'beam']) {
      // (the Exit tool's kind)
      const pick = root.querySelector<HTMLSelectElement>('.scene-tools select')!;
      pick.value = kind;
      await act(() => { pick.dispatchEvent(new Event('change', { bubbles: true })); });
      const x = kind === 'exit' ? 400 : 100;
      await act(() => { pointer('pointerdown', x, 150); });
      await act(() => { pointer('pointermove', x + 60, 250); });
      await act(() => { pointer('pointerup', x + 60, 250); });
    }
    await act(() => { button('Select').click(); });
    await act(() => { editor.select({ object: 'away.landing.exit' }); });
    // (until it goes somewhere there is no screen change to write it into)
    expect(field<HTMLSelectElement>('Transition').disabled).toBe(true);
    await change('Scene', 'ship.bridge');
    const transition = field<HTMLSelectElement>('Transition');
    expect(transition.disabled).toBe(false);
    expect([...transition.options].map(o => [o.value, o.textContent])).toEqual([['cut', 'Cut'], ['fade', 'Fade'], ['dissolve', 'Dissolve'], ['doors', 'Doors']]);
    expect(transition.value).toBe('cut');
    // (a cut has nothing to preview)
    expect(button('Preview').hasAttribute('disabled')).toBe(true);
    await change('Transition', 'dissolve');
    expect(button('Preview').hasAttribute('disabled')).toBe(false);
    await act(() => { button('Preview').click(); });
    expect(root.querySelector('.scene-picture.previewing canvas[aria-label="Transition preview"]')).not.toBeNull();
    const use = () => parse(editor.state.pending.get('objects/away/landing/exit.yaml')!).on.use;
    expect(use()).toEqual([{ when: { other: '$none' }, do: [{ screen: { to: 'ship.bridge', entrance: 'arrival', transition: 'dissolve' }, stop: true }] }]);
    expect(field<HTMLSelectElement>('Transition').value).toBe('dissolve');
    // (choosing where it goes again rebuilds the exit)
    await change('Scene', 'ship.bridge');
    expect(use()[0].do[0].screen.transition).toBe('dissolve');
    await change('Transition', 'cut');
    expect(use()).toEqual([{ when: { other: '$none' }, do: [{ screen: { to: 'ship.bridge', entrance: 'arrival' }, stop: true }] }]);

    await act(() => { editor.select({ object: 'away.landing.beam' }); });
    await change('Scene', 'ship.bridge');
    const beam = field<HTMLSelectElement>('Transition');
    expect(beam.disabled).toBe(true);
    expect(beam.value).toBe('cut');
    expect(beam.title).toBe('a beam has its own effect');
  });

  it("the background panel's Filter names the scene's filter in presentation.yaml, none taking it out", async () => {
    await act(() => {
      editor.write('presentation.yaml', '# the look\nart:\n  rooms:\n    away.landing:\n      plate: art/rooms/away/landing/plate.png\n');
      editor.select({ scene: 'away.landing' });
    });
    const filter = field<HTMLSelectElement>('Filter');
    expect([...filter.options].map(o => [o.value, o.textContent])).toEqual([['none', 'None'], ['film', 'Film'], ['crt', 'CRT']]);
    expect(filter.value).toBe('none');
    await change('Filter', 'film');
    expect(written('presentation.yaml')).toBe('# the look\nart:\n  rooms:\n    away.landing:\n      plate: art/rooms/away/landing/plate.png\n      filter: film\n');
    expect(field<HTMLSelectElement>('Filter').value).toBe('film');
    await change('Filter', 'none');
    expect(written('presentation.yaml')).toBe('# the look\nart:\n  rooms:\n    away.landing:\n      plate: art/rooms/away/landing/plate.png\n');
  });

  it("films the canvas of a scene whose saved presentation has the film filter, and not another scene's", async () => {
    const presentation = 'art:\n  rooms:\n    away.landing:\n      plate: art/rooms/away/landing/plate.png\n      filter: film\n';
    vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: [...files(), { path: 'presentation.yaml', text: presentation, hash: 'h-p' }], media: ['art/rooms/away/landing/plate.png'] });
    await act(() => load());
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(field<HTMLSelectElement>('Filter').value).toBe('film');
    expect(root.querySelector('.scene-picture .scene-look canvas[aria-label="Film preview"]')).not.toBeNull();
    await act(() => { editor.select({ scene: 'ship.bridge' }); });
    expect(root.querySelector('.scene-look')).toBeNull();
  });

  it("lays a wide scene's look over the 640 view the canvas is scrolled to", async () => {
    await wideLanding();
    await change('Filter', 'film');
    const look = () => root.querySelector<HTMLElement>('.scene-look')!;
    expect(look().style.left).toBe('0%');
    expect(look().style.width).toBe(`${(640 / 1024) * 100}%`);
    // (the picture laid out 2048 wide in a box 1280 wide, so it scrolls 768: halfway, the view starts at column 192)
    const scroll = root.querySelector<HTMLElement>('.scene-scroll')!;
    Object.defineProperty(scroll, 'scrollWidth', { value: 2048, configurable: true });
    Object.defineProperty(scroll, 'clientWidth', { value: 1280, configurable: true });
    scroll.scrollLeft = 384;
    await act(() => { scroll.dispatchEvent(new Event('scroll')); });
    expect(look().style.left).toBe(`${(192 / 1024) * 100}%`);
    // (scrolled to the end, it is the scene's last 640 columns)
    scroll.scrollLeft = 768;
    await act(() => { scroll.dispatchEvent(new Event('scroll')); });
    expect(look().style.left).toBe(`${(384 / 1024) * 100}%`);
  });

  it("imports a door panel as the scene's doorPanel, leaving a wide scene's width as it is", async () => {
    await wideLanding();
    expect(background().textContent).toContain('Door panelnone');
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1000, height: 960, close() {} }));
    vi.mocked(importMedia).mockResolvedValue({ ok: true, problems: [] });
    const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
    await act(() => { button('Import door panel').click(); });
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'Doors.PNG')], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); });
    expect(importMedia).toHaveBeenCalledWith('art/rooms/away/landing/doors.png', expect.any(File));
    expect(parse(written('presentation.yaml'))).toEqual({ art: { rooms: { 'away.landing': { doorPanel: 'art/rooms/away/landing/doors.png' } } } });
    expect(editor.state.media).toContain('art/rooms/away/landing/doors.png');
    expect(draftOf(currentFiles(editor.state), 'away.landing').width).toBe(1024);
    expect(background().textContent).toContain('Door paneldoors.png');
    expect(background().textContent).toContain('Door panel: 1000×960 is not 4:3');
  });

  it('the view build shows the Transition and the Filter, disabled', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await act(() => { button('Exit').click(); });
    await act(() => { pointer('pointerdown', 400, 150); });
    await act(() => { pointer('pointermove', 460, 250); });
    await act(() => { pointer('pointerup', 460, 250); });
    await act(() => { editor.select({ object: 'away.landing.exit' }); });
    await change('Scene', 'ship.bridge');
    await change('Transition', 'fade');
    await change('Filter', 'crt');

    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    expect(field<HTMLSelectElement>('Filter').disabled).toBe(true);
    expect(field<HTMLSelectElement>('Filter').value).toBe('crt');
    expect(field<HTMLSelectElement>('Transition').disabled).toBe(true);
    expect(field<HTMLSelectElement>('Transition').value).toBe('fade');
    expect(buttons()).not.toContain('Import door panel');
    await act(() => { button('Preview').click(); });
    expect(root.querySelector('.scene-picture.previewing canvas')).not.toBeNull();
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

  it('widens a walkable scene to its picture, and draws and clicks the whole width', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(background().textContent).toContain('Width640 px');
    const scroll = () => root.querySelector<HTMLElement>('.scene-scroll')!;
    expect(scroll().style.getPropertyValue('--scroll-gutter')).toBe('');
    await importPlate(2048, 960);
    expect(written('screens/away/landing.yaml')).toMatch(/^width: 1024$/m);
    expect(overlay().getAttribute('viewBox')).toBe('0 0 1024 480');
    expect(root.querySelector<HTMLElement>('.scene-scroll .scene-picture')!.style.aspectRatio).toBe('1024 / 480');
    // (the picture leaves its scrollbar room below it, inside the stage)
    expect(scroll().style.getPropertyValue('--scroll-gutter')).toBe('17px');
    expect(background().textContent).toContain('Width1024 px · pans');
    expect(root.querySelector('[role="alert"]')).toBeNull();
    // (a floor across the whole width, then an entry clicked at the picture's right edge)
    await act(() => { button('Floor').click(); });
    for (const [x, y] of [[20, 300], [1020, 300], [1020, 470], [20, 470]]) await act(() => { press(x, y, 1, 1024); });
    await act(() => { press(21, 301, 1, 1024); });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    await act(() => { button('Entry').click(); });
    await act(() => { pointer('pointermove', 1023, 400, 1024); });
    expect(root.textContent).toContain('cursor 1023, 400 · 1024×480');
    await act(() => { pointer('pointerdown', 1023, 400, 1024); });
    const points = (JSON.parse(written('rooms/away/landing.json')) as RoomFile).editor!.points;
    // (the new entry, not its team's places)
    const added = Object.entries(points).filter(([name]) => !(name in DRAFTS[0]!.entries) && !name.includes('.')).map(([, p]) => p);
    expect(added).toHaveLength(1);
    expect(added[0]!.x).toBeGreaterThan(1010);
  });

  it('keeps a click scene 640 wide, saying why', async () => {
    await act(() => { editor.select({ scene: 'ship.bridge' }); });
    await importPlate(2048, 960);
    expect(parse(written('presentation.yaml')).art.rooms['ship.bridge']).toEqual({ plate: 'art/rooms/ship/bridge/plate.png' });
    expect(editor.state.pending.has('screens/ship/bridge.yaml')).toBe(false);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(background().textContent).toContain('a click scene stays 640 wide');
    expect(background().textContent).toContain('Width640 px');
    expect(background().textContent).not.toContain('pans');
    expect(overlay().getAttribute('viewBox')).toBe('0 0 640 480');
  });

  it("says nothing of the files not parsing when an imported picture leaves the scene's width as it is", async () => {
    await act(() => {
      editor.select({ scene: 'ship.bridge' });
      editor.remove('screens/away/landing.yaml');
    });
    expect(editor.state.problems).not.toEqual([]);
    await importPlate(2048, 960);
    expect(parse(written('presentation.yaml')).art.rooms['ship.bridge']).toEqual({ plate: 'art/rooms/ship/bridge/plate.png' });
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps an imported picture whose width the scene can't take, saying why", async () => {
    await wideLanding();
    await importPlate(1280, 960);
    expect(parse(written('presentation.yaml')).art.rooms['away.landing'].plate).toBe('art/rooms/away/landing/plate.png');
    expect(root.querySelector('.scene-status [role="alert"]')?.textContent).toBe('entry east lies past x 640: move it first');
    expect(written('screens/away/landing.yaml')).toMatch(/^width: 1024$/m);
  });

  it('keeps warning while the picture paints another width than the scene\'s', async () => {
    const warning = 'Picture: paints a 640 scene; the scene is 1024 wide';
    await wideLanding();
    await importPlate(2048, 960);
    expect(background().textContent).not.toContain('paints a');
    await importPlate(1280, 960);
    expect(background().textContent).toContain(warning);
  });

  it("widens the scene from the files as they are once the picture is in, keeping its name in presentation.yaml", async () => {
    // (an item's layer out of step with its hotspot: widening the scene moves it, in presentation.yaml, which the
    // picture's name has just been written to)
    const { screen, room } = buildScene({ ...DRAFTS[0]!, hotspots: [{ object: 'tricorder', kind: 'item', rect: [300, 200, 320, 230] }] });
    const layer = { object: 'tricorder', image: 'art/items/tricorder.png', rect: [100, 100, 20, 30], depth: 130 };
    await act(() => {
      editor.write('screens/away/landing.yaml', stringify(screen));
      editor.write('rooms/away/landing.json', JSON.stringify(room));
      editor.write('presentation.yaml', stringify({ art: { rooms: { 'away.landing': { masks: [layer] } } } }));
      editor.select({ scene: 'away.landing' });
    });
    await importPlate(2048, 960);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(written('screens/away/landing.yaml')).toMatch(/^width: 1024$/m);
    expect(parse(written('presentation.yaml')).art.rooms['away.landing']).toEqual({
      masks: [{ ...layer, rect: [300, 200, 20, 30], depth: 230 }],
      plate: 'art/rooms/away/landing/plate.png',
    });
  });

  it('widens the scene the picture was imported to, though another is open when the import ends', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    let done!: (r: { ok: boolean; problems: string[] }) => void;
    vi.mocked(importMedia).mockImplementation(() => new Promise(resolve => { done = resolve; }));
    vi.stubGlobal('createImageBitmap', async () => ({ width: 2048, height: 960, close() {} }));
    const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
    await act(() => { button('Import picture').click(); });
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'plate.png')], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(() => { editor.select({ scene: 'ship.bridge' }); });
    await act(async () => { done({ ok: true, problems: [] }); await Promise.resolve(); });
    expect(parse(written('presentation.yaml')).art.rooms).toEqual({ 'away.landing': { plate: 'art/rooms/away/landing/plate.png' } });
    expect(written('screens/away/landing.yaml')).toMatch(/^width: 1024$/m);
    expect(editor.state.pending.has('screens/ship/bridge.yaml')).toBe(false);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it("cuts a wide scene's mask at its width", async () => {
    await wideLanding();
    await act(() => {
      editor.write('presentation.yaml', stringify({ art: { rooms: { 'away.landing': { plate: 'art/rooms/away/landing/plate.png' } } } }));
      editor.addMedia('art/rooms/away/landing/plate.png');
    });
    await act(() => { button('Mask').click(); });
    for (const [x, y] of [[700, 100], [900, 100], [800, 180]]) await act(() => { press(x, y, 1, 1024); });
    await act(() => { press(701, 101, 1, 1024); });
    const plate = { width: 2048, height: 960, close: vi.fn() };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob([new Uint8Array([2])]) })));
    vi.stubGlobal('createImageBitmap', async () => plate);
    vi.mocked(cutMask).mockResolvedValue(new Blob([new Uint8Array([1])], { type: 'image/png' }));
    vi.mocked(importMedia).mockResolvedValue({ ok: true, problems: [] });
    await act(async () => {
      field('New mask').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 0));
    });
    expect(cutMask).toHaveBeenCalledWith(plate, [{ x: 700, y: 100 }, { x: 900, y: 100 }, { x: 800, y: 180 }], { width: 2048, height: 960 }, 1024);
  });

  it("shows the depth map's kind and its fit on the floor", async () => {
    await withDepth({ kind: 'relative', p90: 1.2 });
    expect(background().textContent).toContain('depth.png · Estimated');
    expect(background().textContent).toContain('within 1.2 rows');
    expect(background().textContent).not.toContain('unreliable');
  });

  it('warns of a fit over 6 rows, as the import does', async () => {
    await withDepth({ kind: 'metric', p90: 7, far: 50 });
    expect(background().textContent).toContain('depth.png · Rendered');
    expect(background().textContent).toContain('within 7 rows');
    expect(background().textContent).toContain(fitWarning({ kind: 'metric', size: [1280, 960], p90: 7, samples: 500, basis: '' })!);
  });

  it("shows the front rows over the picture, only with a front map", async () => {
    await withDepth({});
    expect(fetch).toHaveBeenCalledWith('/media/art/rooms/away/landing/front.png');
    expect(root.querySelector('.scene-front')).toBeNull();
    expect(showFront().disabled).toBe(false);
    await act(() => { showFront().click(); });
    expect(root.querySelector('.scene-overlay .scene-front')).not.toBeNull();
    await act(() => { showFront().click(); });
    expect(root.querySelector('.scene-front')).toBeNull();
  });

  it("shows the front rows across a wide scene's whole width (Plan 43)", async () => {
    await wideLanding();
    await withDepth({ size: [2048, 960] }, { scene: WIDE_LANDING });
    await act(() => { showFront().click(); });
    const heat = root.querySelector('.scene-overlay .scene-front')!;
    expect(heat.getAttribute('width')).toBe('1024');
    expect(heat.getAttribute('height')).toBe('480');
  });

  it('has nothing to show without a front map in presentation.yaml', async () => {
    await withDepth({}, { front: false });
    expect(showFront().disabled).toBe(true);
    expect(root.querySelector('.scene-front')).toBeNull();
  });

  it('imports a rendered depth map from its two files: both pictures named, and the notes kept in the room', async () => {
    const notes: DepthNotes = { kind: 'metric', size: [1280, 960], far: 40, p90: 0.4, samples: 900, basis: 'b' };
    vi.mocked(importDepth).mockResolvedValue({
      ok: true,
      scene: 'away.landing',
      media: [LANDING_ART.depth, LANDING_ART.front],
      edits: [
        { path: ['art', 'rooms', 'away.landing', 'depth'], value: LANDING_ART.depth },
        { path: ['art', 'rooms', 'away.landing', 'front'], value: LANDING_ART.front },
      ],
      notes,
      warnings: ['3 of the depth map\'s pixels are 0 (no depth)'],
      problems: [],
    });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const kind = field<HTMLSelectElement>('Depth kind');
    expect([...kind.options].map(o => o.textContent)).toEqual(['Estimated (relative)', 'Rendered (metric)']);
    kind.value = 'metric';
    await act(() => { kind.dispatchEvent(new Event('change', { bubbles: true })); });
    const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
    await act(() => { button('Import depth map').click(); });
    expect(input.multiple).toBe(true);
    const picked = [new File([new Uint8Array([1])], 'depth.png'), new File(['{"depth_far": 40}'], 'depth.json')];
    Object.defineProperty(input, 'files', { value: picked, configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); });
    expect(importDepth).toHaveBeenCalledWith('away.landing', expect.objectContaining({ id: 'away.landing', kind: 'walkable' }), 'metric', picked);
    expect(parse(editor.state.pending.get('presentation.yaml')!)).toEqual({ art: { rooms: { 'away.landing': LANDING_ART } } });
    expect(editor.state.media).toEqual(expect.arrayContaining([LANDING_ART.depth, LANDING_ART.front]));
    expect((JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile).editor?.depth).toEqual(notes);
    expect(background().textContent).toContain('depth.png · Rendered');
    expect(background().textContent).toContain("Depth map: 3 of the depth map's pixels are 0");
  });

  it("keeps the depth and front names in presentation.yaml when the room's notes move an item's layer", async () => {
    // (an item's layer out of step with its hotspot: writing the scene moves it, in presentation.yaml, which the depth
    // and front maps have just been named in)
    const { screen, room } = buildScene({ ...DRAFTS[0]!, hotspots: [{ object: 'tricorder', kind: 'item', rect: [300, 200, 320, 230] }] });
    const layer = { object: 'tricorder', image: 'art/items/tricorder.png', rect: [100, 100, 20, 30], depth: 130 };
    await act(() => {
      editor.write('screens/away/landing.yaml', stringify(screen));
      editor.write('rooms/away/landing.json', JSON.stringify(room));
      editor.write('presentation.yaml', stringify({ art: { rooms: { 'away.landing': { masks: [layer] } } } }));
      editor.select({ scene: 'away.landing' });
    });
    const notes: DepthNotes = { kind: 'relative', size: [1280, 960], p90: 0.4, samples: 900, basis: 'b' };
    vi.mocked(importDepth).mockResolvedValue({
      ok: true,
      scene: 'away.landing',
      media: [LANDING_ART.depth, LANDING_ART.front],
      edits: [
        { path: ['art', 'rooms', 'away.landing', 'depth'], value: LANDING_ART.depth },
        { path: ['art', 'rooms', 'away.landing', 'front'], value: LANDING_ART.front },
      ],
      notes,
      warnings: [],
      problems: [],
    });
    const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
    await act(() => { button('Import depth map').click(); });
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'depth.png')], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); });
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(parse(written('presentation.yaml')).art.rooms['away.landing']).toEqual({
      masks: [{ ...layer, rect: [300, 200, 20, 30], depth: 230 }],
      ...LANDING_ART,
    });
    expect((JSON.parse(written('rooms/away/landing.json')) as RoomFile).editor?.depth).toEqual(notes);
  });

  it("says why a depth map's notes can't be written when its scene can't be read once the import is in", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const notes: DepthNotes = { kind: 'relative', size: [1280, 960], p90: 0.4, samples: 900, basis: 'b' };
    let done!: () => void;
    vi.mocked(importDepth).mockImplementation(() => new Promise(resolve => {
      done = () => resolve({
        ok: true,
        scene: 'away.landing',
        media: [LANDING_ART.depth, LANDING_ART.front],
        edits: [
          { path: ['art', 'rooms', 'away.landing', 'depth'], value: LANDING_ART.depth },
          { path: ['art', 'rooms', 'away.landing', 'front'], value: LANDING_ART.front },
        ],
        notes,
        warnings: [],
        problems: [],
      });
    }));
    const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
    await act(() => { button('Import depth map').click(); });
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'depth.png')], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    // (the scene's screen file taken away while the import was going on, with the bridge open)
    await act(() => {
      editor.select({ scene: 'ship.bridge' });
      editor.remove('screens/away/landing.yaml');
    });
    await act(async () => { done(); await Promise.resolve(); });
    expect(parse(written('presentation.yaml')).art.rooms['away.landing']).toEqual(LANDING_ART);
    // (the start screen gone, the game's files don't read: nothing is written over what the store can't see)
    expect(root.querySelector('.scene-status [role="alert"]')?.textContent)
      .toBe(`the game's files don't read, so the depth map's notes weren't kept: game.yaml: start.screen: unknown screen "away.landing"`);
  });

  it("an estimated depth map is one picture", async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(field<HTMLSelectElement>('Depth kind').value).toBe('relative');
    await act(() => { button('Import depth map').click(); });
    expect(root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!.multiple).toBe(false);
  });

  it('shows why a depth map was not imported, and writes nothing', async () => {
    vi.mocked(importDepth).mockResolvedValue({ ok: false, scene: 'away.landing', media: [], edits: [], notes: null, warnings: [], problems: ['an estimated depth map is one .png, .jpg or .webp picture'] });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const input = root.querySelector<HTMLInputElement>('.scene-background input[type="file"]')!;
    await act(() => { button('Import depth map').click(); });
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'depth.tif')], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); });
    expect(importDepth).toHaveBeenCalledWith('away.landing', expect.anything(), 'relative', [expect.any(File)]);
    expect(background().querySelector('[role="alert"]')?.textContent).toContain('one .png, .jpg or .webp picture');
    expect(editor.state.pending.size).toBe(0);
  });

  it('view mode shows the depth map and its front rows, with no import', async () => {
    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await withDepth({});
    expect(root.querySelector('[aria-label="Depth kind"]')).toBeNull();
    expect(buttons()).not.toContain('Import depth map');
    expect(background().textContent).toContain('within 1.2 rows');
    expect(showFront().disabled).toBe(false);
    await act(() => { showFront().click(); });
    expect(root.querySelector('.scene-front')).not.toBeNull();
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
    expect(cutMask).toHaveBeenCalledWith(plate, [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 180 }], { width: 1280, height: 960 }, 640);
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

  it('types a camera into the Scale panel, and clearing it goes back to a level one', async () => {
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const camera = () => parse(editor.textOf('screens/away/landing.yaml')!).pixelMetric.camera;
    await change('Camera focal length', '514.7');
    // (one field alone is no camera yet, and stays typed)
    expect(camera()).toBeUndefined();
    expect(field<HTMLInputElement>('Camera focal length').value).toBe('514.7');
    await change('Camera pitch', '14');
    expect(camera()).toEqual({ focalPx: 514.7, pitch: 14 });
    await change('Camera pitch', '');
    expect(camera()).toBeUndefined();
    expect(field<HTMLInputElement>('Camera focal length').value).toBe('514.7');
    await change('Camera pitch', '14');
    expect(camera()).toEqual({ focalPx: 514.7, pitch: 14 });
    await change('Camera focal length', '');
    expect(camera()).toBeUndefined();
  });

  it('view mode shows the camera, with nothing to change it', async () => {
    const row = () => root.querySelector('[aria-label="Scale"]')!;
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await change('Camera focal length', '514.7');
    await change('Camera pitch', '14');
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); editor.select({ scene: 'away.landing' }); });
    expect(row().textContent).toContain('514.7 px · 14° down');
    expect(row().querySelector('input')).toBeNull();
  });

  it('view mode calls a scene without a camera level', async () => {
    mode.view = true;
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(root.querySelector('[aria-label="Scale"]')!.textContent).toContain('level');
  });

  it('view mode has no editing controls', async () => {
    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    // (no Item tool among them, and none of its picking list)
    expect(tools()).toEqual(['Select']);
    expect(root.querySelector('.scene-item-tool')).toBeNull();
    // (showing the front rows changes nothing in the game, and the filter is shown, disabled)
    expect(root.querySelectorAll('input:not([aria-label="Show front rows"]), select:not(:disabled), textarea')).toHaveLength(0);
    expect(field<HTMLSelectElement>('Filter').disabled).toBe(true);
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

/** The deck hand's object file, as the Route tool writes it. */
const HAND = 'objects/away/landing/hand.yaml';
const hand = () => parse(editor.state.pending.get(HAND)!) as { route?: RouteDef };

/**
 * Puts two character hotspots on away.landing, the deck hand (walking the route if one is given: as the file has it,
 * which a hand edit may have broken) and a guard, and opens the scene.
 */
async function withCharacter(route?: RouteDef | object) {
  const { screen, room } = buildScene({ ...DRAFTS[0]!, hotspots: [
    { object: 'away.landing.hand', kind: 'character', rect: [300, 320, 340, 420] },
    { object: 'away.landing.guard', kind: 'character', rect: [500, 320, 540, 420] },
  ] });
  await act(() => {
    editor.write('screens/away/landing.yaml', stringify(screen));
    editor.write('rooms/away/landing.json', JSON.stringify(room));
    editor.write(HAND, stringify({ id: 'away.landing.hand', name: 'Deck hand', screen: 'away.landing', at: 'away.landing.hand', ...(route ? { route } : {}) }));
    editor.write('objects/away/landing/guard.yaml', stringify({ id: 'away.landing.guard', name: 'Guard', screen: 'away.landing', at: 'away.landing.guard' }));
    editor.select({ scene: 'away.landing', object: undefined });
  });
}

const hotspotCount = () => (JSON.parse(editor.state.pending.get('rooms/away/landing.json')!) as RoomFile).hotspots.length;

/** With the Route tool, the deck hand's route started with two points: (300, 200), above the floor, and (500, 420). */
async function twoPoints() {
  await withCharacter();
  await act(() => { button('Route').click(); });
  await change('Character', 'away.landing.hand');
  await act(() => { pointer('pointerdown', 300, 200); });
  await act(() => { pointer('pointerdown', 500, 420); });
}

describe('the Route tool', () => {
  it('is there on a walkable scene, not on a click one, and not in the view build', async () => {
    await withCharacter();
    expect(tools()).toContain('Route');
    await act(() => { editor.select({ scene: 'ship.bridge' }); });
    expect(tools()).not.toContain('Route');

    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(tools()).not.toContain('Route');
    expect(root.querySelector('.scene-route-tool')).toBeNull();
  });

  it("clicks on the picture add the picked character's points, on the floor in whole pixels, to a route that loops", async () => {
    await twoPoints();
    expect(root.querySelector('[role="alert"]')).toBeNull();
    // (the click above the floor is put on its back edge)
    expect(hand().route).toEqual({ points: [{ x: 300, y: 300 }, { x: 500, y: 420 }], loop: true });
    expect(root.querySelectorAll('.scene-route-point')).toHaveLength(2);
    expect(root.querySelector('.scene-route polygon, .scene-route polyline')).not.toBeNull();
  });

  it("writes a point's wait and animation", async () => {
    await twoPoints();
    await act(() => { button('Point 1 · 300, 300').click(); });
    expect(root.querySelector('[aria-label="Route point"] h4')?.textContent).toBe('Point 1');
    await change('Wait (s)', '2');
    expect(hand().route!.points[0]).toEqual({ x: 300, y: 300, wait: 2 });
    await change('Animation', 'scan');
    expect(hand().route!.points[0]).toEqual({ x: 300, y: 300, wait: 2, anim: 'scan' });
    expect(hand().route!.points[1]).toEqual({ x: 500, y: 420 });
  });

  it("offers the crew's poses as well as their actions for a point's animation, each once", async () => {
    await twoPoints();
    await act(() => { button('Point 1 · 300, 300').click(); });
    const options = [...root.querySelectorAll<HTMLOptionElement>('select[aria-label="Animation"] option')].map(o => o.value);
    expect(options).toEqual(expect.arrayContaining(['stand', 'scan', 'kneeling', 'seated', 'rise', 'situp']));
    expect(new Set(options).size).toBe(options.length);
    await change('Animation', 'seated');
    expect(hand().route!.points[0]).toEqual({ x: 300, y: 300, anim: 'seated' });
  });

  it('drags a stop, sets a facing, and Remove point or Delete takes out the picked stop only', async () => {
    await twoPoints();
    // (happy-dom's SVG elements have no onpointerdown, so Preact listens for 'PointerDown' as named: see the masks' test)
    const stop = root.querySelector('.scene-route-point[data-stop="0"] circle')!;
    await act(() => { stop.dispatchEvent(new PointerEvent('PointerDown', { clientX: 300, clientY: 300, button: 0, bubbles: true })); });
    expect(root.querySelector('[aria-label="Route point"] h4')?.textContent).toBe('Point 1');
    await act(() => { pointer('pointermove', 250, 380); });
    await act(() => { pointer('pointerup', 250, 380); });
    expect(hand().route!.points).toEqual([{ x: 250, y: 380 }, { x: 500, y: 420 }]);
    await change('Facing', '9');
    expect(hand().route!.points[0]).toEqual({ x: 250, y: 380, face: 9 });

    await act(() => { pointer('pointerdown', 400, 450); });
    await act(() => { button('Remove point').click(); });
    expect(hand().route!.points).toEqual([{ x: 250, y: 380, face: 9 }, { x: 500, y: 420 }]);
  });

  it('sets the route\'s loop and start', async () => {
    await twoPoints();
    const loop = field<HTMLInputElement>('Loop');
    loop.checked = false;
    await act(() => { loop.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(hand().route).toMatchObject({ loop: false });
    await change('Starts at', '1');
    expect(hand().route).toMatchObject({ loop: false, start: 1 });
  });

  it('starts on the character picked with Select, and its Delete takes out the picked stop, never the picked hotspot', async () => {
    await withCharacter({ points: [{ x: 200, y: 400 }, { x: 400, y: 400 }], loop: true });
    await act(() => { editor.select({ object: 'away.landing.guard' }); });
    await act(() => { button('Route').click(); });
    expect(field<HTMLSelectElement>('Character').value).toBe('away.landing.guard');
    await act(() => { button('Select').click(); });
    await act(() => { editor.select({ object: 'away.landing.hand' }); });
    expect(buttons()).toContain('Delete');
    await act(() => { button('Route').click(); });
    expect(field<HTMLSelectElement>('Character').value).toBe('away.landing.hand');
    // (the hand stays picked, with no Delete action beside it)
    expect(editor.state.selection.object).toBe('away.landing.hand');
    expect(buttons()).not.toContain('Delete');
    const before = editor.state.pending.get(HAND);
    await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' })); });
    expect(editor.state.pending.get(HAND)).toBe(before);
    expect(hotspotCount()).toBe(2);

    await act(() => { button('Point 2 · 400, 400').click(); });
    await act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' })); });
    expect(hand().route!.points).toEqual([{ x: 200, y: 400 }]);
    expect(hotspotCount()).toBe(2);
    expect(editor.state.selection.object).toBe('away.landing.hand');
  });

  it('shows a route a hand edit has broken nowhere, and refuses to write over it', async () => {
    for (const broken of [{}, { loop: true }, { points: [{ x: 'here' }], loop: true }]) {
      await withCharacter(broken);
      const text = editor.state.pending.get(HAND);
      await act(() => { button('Select').click(); });
      await act(() => { editor.select({ object: 'away.landing.hand' }); });
      expect(root.querySelector('.scene-route')).toBeNull();

      await act(() => { button('Route').click(); });
      expect(root.querySelector('.scene-route-tool')?.textContent).toMatch(/Fix its file first/);
      expect(root.querySelector('.scene-route')).toBeNull();
      await act(() => { pointer('pointerdown', 300, 400); });
      expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/can't be given a route here: its route isn't one .*Fix its file first/);
      expect(button('Clear route').disabled).toBe(true);
      await act(() => { button('Clear route').click(); });
      expect(editor.state.pending.get(HAND)).toBe(text);
    }
  });

  it('refuses a speed of 0 or a wait below nothing, writing nothing and showing the value as it was', async () => {
    await twoPoints();
    const before = editor.state.pending.get(HAND);
    expect(field<HTMLInputElement>('Speed (m/s)').placeholder).toBe('1.4');
    await change('Speed (m/s)', '0');
    expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/more than 0 metres a second/);
    expect(editor.state.pending.get(HAND)).toBe(before);
    // (the field shows the route's speed again: none)
    expect(field<HTMLInputElement>('Speed (m/s)').value).toBe('');

    await change('Wait (s)', '2');
    await change('Wait (s)', '-1');
    expect(root.querySelector('[role="alert"]')?.textContent).toMatch(/0 seconds or more/);
    expect(hand().route!.points[1]).toEqual({ x: 500, y: 420, wait: 2 });
    expect(field<HTMLInputElement>('Wait (s)').value).toBe('2');
  });

  it('previews the route, drawing where the character is, until stopped', async () => {
    await twoPoints();
    await act(() => { button('Preview').click(); });
    expect(buttons()).toContain('Stop preview');
    expect(root.querySelector('.scene-route-walker')).not.toBeNull();
    await act(() => { button('Stop preview').click(); });
    expect(buttons()).toContain('Preview');
    expect(root.querySelector('.scene-route-walker')).toBeNull();
  });

  it('Clear route takes the route out of the file', async () => {
    await twoPoints();
    await act(() => { button('Clear route').click(); });
    expect(hand()).not.toHaveProperty('route');
    expect(hand()).toMatchObject({ id: 'away.landing.hand', name: 'Deck hand' });
    expect(root.querySelector('.scene-route')).toBeNull();
  });

  it("with Select, a picked routed character's route is drawn with no point handles", async () => {
    await withCharacter({ points: [{ x: 200, y: 400 }, { x: 400, y: 400 }], loop: false });
    expect(root.querySelector('.scene-route')).toBeNull();
    await act(() => { editor.select({ object: 'away.landing.hand' }); });
    expect(root.querySelector('.scene-route polyline')?.getAttribute('points')).toBe('200,400 400,400');
    expect(root.querySelector('.scene-route-point')).toBeNull();

    // (and so in the view build, where Select is the one tool)
    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing', object: 'away.landing.hand' }); });
    expect(root.querySelector('.scene-route polyline')?.getAttribute('points')).toBe('200,400 400,400');
    expect(root.querySelector('.scene-route-point')).toBeNull();
  });
});

describe('importing a room', () => {
  const ROOM_FILES = readBundleDir(FIXTURE_DIR);
  /** The fixture's floor in scene pixels: its plate is 120 tall, so 4 scene pixels to a plate pixel. */
  const FIXTURE_FLOOR_IN_SCENE_PX = parseBundle(ROOM_FILES).floor.polygons.map(polygon => polygon.map(p => ({ x: p.x * 4, y: p.y * 4 })));
  const ROOM_NOTES: DepthNotes = { kind: 'metric', size: [640, 480], far: 80, p90: 0.5, samples: 800, basis: 'b' };
  const ROOM_ART = { depth: 'art/rooms/away/landing/depth.png', front: 'art/rooms/away/landing/front.png' };

  /** The fixture's files as the browser gives a chosen folder's, leaving out `without`. */
  function roomFolder(without?: string): File[] {
    return [...ROOM_FILES].filter(([path]) => path !== without).map(([path, bytes]) => {
      const file = new File([new Uint8Array(bytes)], path.slice(path.lastIndexOf('/') + 1));
      Object.defineProperty(file, 'webkitRelativePath', { value: `box.room/${path}` });
      return file;
    });
  }

  /**
   * The fixture's files as a 256×120 bundle (Plan 43), as wide as a 1024 scene's shape: a plate and a depth that size, and
   * the camera saying so; the floor and the door stay where they are.
   */
  async function wideFolder(): Promise<File[]> {
    const camera = JSON.parse(new TextDecoder().decode(ROOM_FILES.get('camera.json')!));
    const files = new Map(ROOM_FILES);
    files.set('plate.png', await encodeGrey16({ width: 256, height: 120, data: new Uint16Array(256 * 120) }));
    files.set('camera.json', new TextEncoder().encode(JSON.stringify({ ...camera, size: [256, 120] })));
    files.set('depth.u16', new Uint8Array(256 * 120 * 2));
    return [...files].map(([path, bytes]) => {
      const file = new File([new Uint8Array(bytes)], path.slice(path.lastIndexOf('/') + 1));
      Object.defineProperty(file, 'webkitRelativePath', { value: `box.room/${path}` });
      return file;
    });
  }

  /** The fixture's files with its door taken out of meta.json and its frames left out. */
  function doorlessFolder(): File[] {
    return roomFolder().filter(f => !f.webkitRelativePath.includes('/doors/')).map(f => {
      if (f.name !== 'meta.json') return f;
      const meta = JSON.parse(new TextDecoder().decode(ROOM_FILES.get('meta.json')!));
      const file = new File([JSON.stringify({ ...meta, doors: [] })], 'meta.json');
      Object.defineProperty(file, 'webkitRelativePath', { value: 'box.room/meta.json' });
      return file;
    });
  }

  /** Stubs what an import reads and sends: the plate's bitmap, a still and a strip for the door, and the depth's import. */
  function stubRoom() {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 160, height: 120, close() {} }));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    vi.mocked(importMedia).mockReset().mockResolvedValue({ ok: true, problems: [] });
    vi.mocked(cutMask).mockReset().mockResolvedValue(new Blob([new Uint8Array([1])], { type: 'image/png' }));
    vi.mocked(stripImage).mockReset().mockResolvedValue(new Blob([new Uint8Array([3])], { type: 'image/png' }));
    vi.mocked(importDepth).mockReset().mockResolvedValue({
      ok: true,
      scene: 'away.landing',
      media: [ROOM_ART.depth, ROOM_ART.front],
      edits: [
        { path: ['art', 'rooms', 'away.landing', 'depth'], value: ROOM_ART.depth },
        { path: ['art', 'rooms', 'away.landing', 'front'], value: ROOM_ART.front },
      ],
      notes: ROOM_NOTES,
      warnings: ['2 of the depth map\'s pixels are 0 (no depth)'],
      problems: [],
    });
  }

  /** Chooses the folder on the Import room input and waits for the import to end. */
  async function chooseRoom(folder: File[]) {
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Room folder"]')!;
    expect(input.webkitdirectory).toBe(true);
    await act(() => { button('Import room').click(); });
    Object.defineProperty(input, 'files', { value: folder, configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await vi.waitFor(() => act(() => { if (button('Import room').disabled) throw new Error('still importing'); }));
  }

  const written = (path: string) => editor.state.pending.get(path);
  /** What the save check would refuse: the game's content, presentation.yaml and the scene's room. */
  const saveProblems = () => [
    ...editor.state.problems,
    ...viewFileProblems('presentation.yaml', written('presentation.yaml')!),
    ...[roomProblem('rooms/away/landing.json', written('rooms/away/landing.json')!)].filter(p => p !== undefined),
  ];
  const draftFloor = () => draftOf(currentFiles(editor.state), 'away.landing').floor.map(f => f.points);

  it('imports a room: the picture, the camera and scale, the depth, a door\'s mask and exit, and a floor to accept', async () => {
    stubRoom();
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder());

    expect(root.querySelector('.scene-background [role="alert"]')).toBeNull();
    expect(editor.state.problems).toEqual([]);
    expect(viewFileProblems('presentation.yaml', written('presentation.yaml')!)).toEqual([]);
    expect(roomProblem('rooms/away/landing.json', written('rooms/away/landing.json')!)).toBeUndefined();
    expect(importMedia).toHaveBeenCalledWith('art/rooms/away/landing/plate.png', expect.any(Blob));
    expect(importMedia).toHaveBeenCalledWith('art/rooms/away/landing/door.hatch.png', expect.any(Blob));
    expect(importMedia).toHaveBeenCalledWith('art/rooms/away/landing/door.hatch.1.png', expect.any(Blob));
    expect(importDepth).toHaveBeenCalledWith('away.landing', expect.anything(), 'metric', [expect.objectContaining({ name: 'depth.u16' }), expect.objectContaining({ name: 'depth.json' })]);
    // (the depth is fitted on the floor the author is offered, with the camera imported)
    const fitted = vi.mocked(importDepth).mock.calls[0]![1];
    expect(fitted.floor.map(f => f.points)).toEqual(FIXTURE_FLOOR_IN_SCENE_PX);
    expect(fitted.camera).toEqual({ focalPx: expect.closeTo(514.682, 2), pitch: expect.closeTo(20, 4) });
    expect(written('rooms/away/landing.json')).toMatch(/"kind":\s*"metric"/);   // the depth action's notes
    expect(written('screens/away/landing.yaml')).toMatch(/focalPx: 514\.6/);
    expect(written('objects/away/landing/mask_door_hatch.yaml')).toContain('name: Door hatch');

    // (the still is cut from the plate over the door's box; the strip's frames are checked against the door's size)
    expect(cutMask).toHaveBeenCalledWith(expect.anything(), [{ x: 268, y: 20 }, { x: 372, y: 20 }, { x: 372, y: 176 }, { x: 268, y: 176 }], { width: 160, height: 120 }, 640);
    expect(stripImage).toHaveBeenCalledWith([expect.any(Blob), expect.any(Blob), expect.any(Blob)], [26, 39]);
    const presentation = parse(written('presentation.yaml')!).art.rooms['away.landing'];
    expect(presentation).toMatchObject({ plate: 'art/rooms/away/landing/plate.png', ...ROOM_ART });
    expect(presentation.masks).toEqual([expect.objectContaining({ object: 'away.landing.mask_door_hatch', image: 'art/rooms/away/landing/door.hatch.png', rect: [268, 20, 104, 156], depth: 176 })]);
    expect(editor.state.media).toEqual(expect.arrayContaining(['art/rooms/away/landing/plate.png', 'art/rooms/away/landing/door.hatch.png', 'art/rooms/away/landing/door.hatch.1.png', ...Object.values(ROOM_ART)]));
    expect(draftOf(currentFiles(editor.state), 'away.landing').hotspots.map(h => [h.object, h.kind])).toEqual([['away.landing.door_hatch', 'exit']]);

    // (the panel: the picture, and what the import left out or changed)
    const panel = background().textContent!;
    expect(panel).toContain('plate.png · 160×120');
    expect(panel).toContain("Room: the scale figures were replaced by the camera's");
    expect(panel).toContain('Room: the depth is 160×120: enlarged to 640×480 for the front map');
    expect(panel).toContain("Depth map: 2 of the depth map's pixels are 0");

    // (the floor is proposed, not taken, until the author accepts it)
    expect(draftFloor()).toEqual([DRAFTS[0]!.floor[0]!.points]);
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(1);
    await act(() => { button('Use the proposed floor').click(); });
    expect(draftFloor()).toEqual(FIXTURE_FLOOR_IN_SCENE_PX);
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
    expect(buttons()).not.toContain('Dismiss');
    expect(saveProblems()).toEqual([]);
  });

  it("puts the exit this import added onto the floor it proposes, once it's taken", async () => {
    stubRoom();
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder());
    const exit = () => draftOf(currentFiles(editor.state), 'away.landing').hotspots.find(h => h.object === 'away.landing.door_hatch')!;
    // (snapped onto the old floor, which starts at row 300)
    expect(exit().walkTo!.y).toBeGreaterThanOrEqual(300);
    await act(() => { button('Use the proposed floor').click(); });
    // (the door's foot, row 176, is on the room's floor: the walk-to stands there)
    expect(exit().walkTo).toEqual({ x: 320, y: 176 });
  });

  it('Dismiss keeps the scene\'s own floor', async () => {
    stubRoom();
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder());
    await act(() => { button('Dismiss').click(); });
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
    expect(draftFloor()).toEqual([DRAFTS[0]!.floor[0]!.points]);
    expect(buttons()).not.toContain('Use the proposed floor');
  });

  it('reports the depth\'s problems and goes on with the doors and the floor', async () => {
    stubRoom();
    vi.mocked(importDepth).mockResolvedValue({ ok: false, scene: 'away.landing', media: [], edits: [], notes: null, warnings: [], problems: ['the scene has no open floor'] });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder());
    expect(background().querySelector('[role="alert"]')?.textContent).toContain('Depth map: the scene has no open floor');
    expect(written('objects/away/landing/mask_door_hatch.yaml')).toContain('name: Door hatch');
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(1);
    expect(written('rooms/away/landing.json')).not.toMatch(/"kind":\s*"metric"/);
  });

  it('stops at a failure, with its message, and runs nothing after it', async () => {
    stubRoom();
    vi.mocked(importMedia).mockImplementation(async path => (path.endsWith('door.hatch.png') ? { ok: false, problems: ['the disk is full'] } : { ok: true, problems: [] }));
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder());
    expect(background().querySelector('[role="alert"]')?.textContent).toContain('the disk is full');
    expect(written('objects/away/landing/mask_door_hatch.yaml')).toBeUndefined();
    expect(parse(written('presentation.yaml')!).art.rooms['away.landing'].masks).toBeUndefined();
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
  });

  it('keeps a change made while the import waited', async () => {
    stubRoom();
    let release = () => {};
    const held = new Promise<void>(r => { release = r; });
    const done = await vi.mocked(importDepth).getMockImplementation()!('away.landing', DRAFTS[0]!, 'metric', []);
    vi.mocked(importDepth).mockImplementation(async () => { await held; return done; });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Room folder"]')!;
    Object.defineProperty(input, 'files', { value: roomFolder(), configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await vi.waitFor(() => { if (!vi.mocked(importDepth).mock.calls.length) throw new Error('not at the depth yet'); });
    await act(() => {
      editor.edit('presentation.yaml', [{ path: ['art', 'rooms', 'ship.bridge', 'plate'], value: 'art/rooms/ship/bridge/plate.png' }]);
      editor.write('objects/crew/captain.yaml', stringify({ id: 'captain', name: 'Captain Reyes', screen: null, crew: true }));
      // (an entry added to the scene as it is after the import's first step)
      const { screen, room } = buildScene({ ...draftOf(currentFiles(editor.state), 'away.landing'), entries: { ...DRAFTS[0]!.entries, dock: { x: 200, y: 420 } } });
      editor.write('screens/away/landing.yaml', stringify(screen));
      editor.write('rooms/away/landing.json', JSON.stringify(room));
    });
    await act(async () => { release(); });
    await vi.waitFor(() => act(() => { if (button('Import room').disabled) throw new Error('still importing'); }));
    const presentation = parse(written('presentation.yaml')!).art.rooms;
    expect(presentation['ship.bridge']).toEqual({ plate: 'art/rooms/ship/bridge/plate.png' });
    expect(presentation['away.landing'].masks).toHaveLength(1);
    expect(written('objects/crew/captain.yaml')).toContain('Captain Reyes');
    // (the depth's notes are kept in the scene as it was by then)
    const after = draftOf(currentFiles(editor.state), 'away.landing');
    expect(after.entries.dock).toEqual({ x: 200, y: 420 });
    expect(after.depth).toEqual(ROOM_NOTES);
    expect(after.hotspots.map(h => h.object)).toEqual(['away.landing.door_hatch']);
  });

  /** Starts an import on away.landing with importDepth held until the returned release is called. */
  async function holdAtDepth() {
    stubRoom();
    let release = () => {};
    const held = new Promise<void>(r => { release = r; });
    const done = await vi.mocked(importDepth).getMockImplementation()!('away.landing', DRAFTS[0]!, 'metric', []);
    vi.mocked(importDepth).mockImplementation(async () => { await held; return done; });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Room folder"]')!;
    Object.defineProperty(input, 'files', { value: roomFolder(), configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await vi.waitFor(() => { if (!vi.mocked(importDepth).mock.calls.length) throw new Error('not at the depth yet'); });
    return async () => {
      await act(async () => { release(); });
      await vi.waitFor(() => act(() => { if (vi.mocked(importMedia).mock.calls.length < 3 && !root.querySelector('.scene-background [role="alert"]')) throw new Error('still importing'); }));
      await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    };
  }

  it("stops, saying why, when the game's files stop parsing while it waits", async () => {
    const release = await holdAtDepth();
    // (an object file broken by hand meanwhile: the store keeps the content it read last)
    await act(() => { editor.write('objects/crew/captain.yaml', 'id: captain\nscreen: [\n'); });
    expect(editor.state.problems).not.toEqual([]);
    await release();
    expect(background().querySelector('[role="alert"]')?.textContent).toContain("the game's files don't read, so the import stopped");
    expect(written('objects/away/landing/mask_door_hatch.yaml')).toBeUndefined();
    expect(parse(written('presentation.yaml')!).art.rooms['away.landing'].depth).toBeUndefined();
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
  });

  it("stops before proposing the floor when the files stop parsing, with the depth refused and no doors", async () => {
    stubRoom();
    let release = () => {};
    const held = new Promise<void>(r => { release = r; });
    vi.mocked(importDepth).mockImplementation(async () => {
      await held;
      return { ok: false, scene: 'away.landing', media: [], edits: [], notes: null, warnings: [], problems: ['the scene has no open floor'] };
    });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    const input = root.querySelector<HTMLInputElement>('input[aria-label="Room folder"]')!;
    Object.defineProperty(input, 'files', { value: doorlessFolder(), configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await vi.waitFor(() => { if (!vi.mocked(importDepth).mock.calls.length) throw new Error('not at the depth yet'); });
    await act(() => { editor.write('objects/crew/captain.yaml', 'id: captain\nscreen: [\n'); });
    await act(async () => { release(); });
    await vi.waitFor(() => act(() => { if (button('Import room').disabled) throw new Error('still importing'); }));
    expect(background().querySelector('[role="alert"]')?.textContent).toContain("the game's files don't read, so the import stopped");
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
  });

  it("refuses the proposed floor, saying so, while the game's files don't parse", async () => {
    stubRoom();
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder());
    await act(() => { editor.write('objects/crew/captain.yaml', 'id: captain\nscreen: [\n'); });
    await act(() => { button('Use the proposed floor').click(); });
    const alert = [...root.querySelectorAll('[role="alert"]')].map(a => a.textContent).join(' ');
    expect(alert).toContain("the game's files don't read, so the proposed floor wasn't taken");
    expect(alert).not.toContain('the import stopped');
    expect(draftFloor()).toEqual([DRAFTS[0]!.floor[0]!.points]);
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(1);
  });

  it('proposes nothing and reports nothing in a scene the author has moved to meanwhile', async () => {
    const release = await holdAtDepth();
    await act(() => { editor.select({ scene: 'ship.bridge' }); });
    await release();
    // (the import itself goes on in its own scene)
    expect(written('objects/away/landing/mask_door_hatch.yaml')).toContain('name: Door hatch');
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
    expect(background().textContent).not.toContain('Room:');
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
    expect(buttons()).not.toContain('Use the proposed floor');
  });

  it('leaves a door\'s object file that is already there', async () => {
    stubRoom();
    await act(() => { editor.write('objects/away/landing/mask_door_hatch.yaml', stringify({ id: 'away.landing.mask_door_hatch', name: 'Airlock', screen: 'away.landing' })); });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder());
    expect(written('objects/away/landing/mask_door_hatch.yaml')).toContain('name: Airlock');
    expect(parse(written('presentation.yaml')!).art.rooms['away.landing'].masks).toHaveLength(1);
  });

  it('widens the scene to a wide bundle, and cuts its door still at the scene\'s width', async () => {   // Plan 43
    stubRoom();
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(await wideFolder());
    expect(background().querySelector('[role="alert"]')).toBeNull();
    expect(written('screens/away/landing.yaml')).toMatch(/^width: 1024$/m);
    expect(cutMask).toHaveBeenCalledWith(expect.anything(), [{ x: 268, y: 20 }, { x: 372, y: 20 }, { x: 372, y: 176 }, { x: 268, y: 176 }], { width: 256, height: 120 }, 1024);
  });

  it("stops before writing anything when the scene can't be narrowed to the bundle's width", async () => {   // Plan 43
    stubRoom();
    await wideLanding();
    const before = new Map(editor.state.pending);
    await chooseRoom(roomFolder());
    expect(background().querySelector('[role="alert"]')?.textContent).toContain('entry east lies past x 640: move it first');
    // (the plan's warnings are for an import that went in)
    expect(background().textContent).not.toContain('Room: ');
    expect(editor.state.pending).toEqual(before);
    expect(importMedia).not.toHaveBeenCalled();
    expect(importDepth).not.toHaveBeenCalled();
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
  });

  it('on a click scene takes the picture and the doors, and proposes no floor', async () => {
    stubRoom();
    await act(() => { editor.select({ scene: 'ship.bridge' }); });
    await chooseRoom(roomFolder());
    expect(importDepth).not.toHaveBeenCalled();
    expect(written('objects/ship/bridge/mask_door_hatch.yaml')).toContain('name: Door hatch');
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
    expect(background().textContent).toContain('Room: a click scene: its floor, scale, camera and depth were not taken');
  });

  it('reports a folder that isn\'t a room bundle, and changes nothing', async () => {
    stubRoom();
    await act(() => { editor.select({ scene: 'away.landing' }); });
    await chooseRoom(roomFolder('meta.json'));
    expect(background().querySelector('[role="alert"]')?.textContent).toContain('meta.json is missing');
    expect(editor.state.pending.size).toBe(0);
    expect(importMedia).not.toHaveBeenCalled();
    expect(root.querySelectorAll('.scene-proposal')).toHaveLength(0);
  });

  it('has no Import room in the view build', async () => {
    render(null, root);
    mode.view = true;
    await act(() => { render(<><Probe /><SceneScreen /></>, root); });
    await act(() => { editor.select({ scene: 'away.landing' }); });
    expect(buttons()).not.toContain('Import room');
    expect(root.querySelector('input[aria-label="Room folder"]')).toBeNull();
  });
});
