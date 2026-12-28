// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { loadGame } from '../api';
import type { SceneNode } from '../model/graph';
import { buildScene, type SceneDraft } from '../model/scene';
import { load, useEditor } from '../store';
import { CARD_H, placeCards } from './MapGraph';
import { MapScreen } from './MapScreen';

vi.mock('../api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn() }));
const mode = vi.hoisted(() => ({ view: false }));
vi.mock('../store', async original => ({
  ...(await original<typeof import('../store')>()),
  get VIEW_ONLY() { return mode.view; },
}));

/** Lets a Play button's save (and the opening after it) finish. */
const saved = () => new Promise(r => setTimeout(r));

const floor = (y: number) => [{ region: 'ground', open: true, points: [{ x: 40, y }, { x: 600, y }, { x: 600, y: 470 }, { x: 40, y: 470 }] }];
const DRAFTS: SceneDraft[] = [
  { id: 'away.landing', world: 'away', kind: 'walkable', scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } }, floor: floor(200), entries: { arrival: { x: 320, y: 400 }, 'arrival.1': { x: 380, y: 400 } }, hotspots: [] },
  { id: 'away.cave', world: 'away', kind: 'walkable', scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } }, floor: floor(300), entries: {}, hotspots: [] },
  { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: {}, hotspots: [] },
];

function files() {
  const out: Record<string, string> = {
    'game.yaml': stringify({ id: 'mine', start: { screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain'], leader: 'captain' } }),
    'objects/crew/captain.yaml': stringify({ id: 'captain', name: 'Captain', screen: null, crew: true }),
    'objects/crew/officer.yaml': stringify({ id: 'officer', name: 'Officer', screen: null, crew: true }),
    'flags.yaml': 'met: { kind: bool }\n',
    'editor.yaml': 'layout: {}\n',
    'presentation.yaml': '{}\n',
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
});
afterEach(() => {
  render(null, root);
  mode.view = false;
  document.body.innerHTML = '';
});

async function mount(): Promise<HTMLElement> {
  root = document.createElement('div');
  document.body.append(root);
  await act(() => { render(<><Probe /><MapScreen /></>, root); });
  return root;
}

const buttons = (el: Element) => [...el.querySelectorAll('button')].map(b => b.textContent);
const card = (el: Element, scene: string) => el.querySelector<HTMLElement>(`.map-card[data-scene="${scene}"]`)!;

describe('the map screen', () => {
  it('the map lists scenes by world', async () => {
    const el = await mount();
    const list = el.querySelector('.scene-list')!;
    const sections = [...list.querySelectorAll('section')];
    expect(sections.map(s => s.getAttribute('aria-label'))).toEqual(['away', 'ship', 'Totals']);
    expect([...sections[0].querySelectorAll('.name')].map(n => n.textContent)).toEqual(['cave', 'landing']);
    expect([...sections[1].querySelectorAll('.kind')].map(n => n.textContent)).toEqual(['click']);
    // (neither the cave nor the bridge can be reached from the start)
    expect([...sections[0].querySelectorAll('.count')].map(n => n.textContent)).toEqual(['1']);
    expect([...el.querySelectorAll('.map-band')].map(b => b.textContent)).toEqual(['away', 'ship']);
  });

  it("shows a wide scene's width on its map card", async () => {
    const cave = buildScene({ ...DRAFTS[1], width: 1024, floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 1000, y: 300 }, { x: 1000, y: 470 }, { x: 40, y: 470 }] }] });
    const wide = { 'screens/away/cave.yaml': stringify(cave.screen), 'rooms/away/cave.json': JSON.stringify(cave.room) };
    vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: files().map(f => (Object.hasOwn(wide, f.path) ? { ...f, text: wide[f.path as keyof typeof wide] } : f)), media: [] });
    await act(() => load());
    const el = await mount();
    expect(card(el, 'away.cave').querySelector('small')!.textContent).toBe('no way in · 1024 wide');
    expect(card(el, 'away.cave').getAttribute('aria-label')).toBe('cave, no way in · 1024 wide');
    expect(card(el, 'away.landing').querySelector('small')!.textContent).toBe('start');
  });

  it("plays the scene with the team picked in the scene panel, shared with the editor's other Play buttons", async () => {
    const el = await mount();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const box = (id: string) => el.querySelector<HTMLInputElement>(`.map-scene .team-picker input[data-crew="${id}"]`)!;
    expect([box('captain').checked, box('officer').checked]).toEqual([true, false]);
    // (the last one picked can't be taken off)
    expect(box('captain').disabled).toBe(true);
    await act(() => { box('officer').click(); });
    await act(() => { box('captain').click(); });
    expect(editor.state.selection.team).toEqual(['officer']);
    await act(async () => { [...el.querySelectorAll('button')].find(b => b.textContent === 'Play')!.click(); await saved(); });
    expect(open).toHaveBeenLastCalledWith('http://localhost:5173/?game=mine&dev&start=away.landing&entrance=arrival&team=officer', '_blank');
    open.mockRestore();
  });

  it('labels a cutscene\'s problem in the scene\'s Check list, a link to it on the Timeline', async () => {
    const intro = { path: 'cutscenes/intro.yaml', text: stringify({ screen: 'away.landing', length: 2, cues: [] }), hash: 'h-intro' };
    vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: [...files(), intro], media: [] });
    await act(() => load());
    const el = await mount();
    const item = [...el.querySelectorAll('.map-scene .scene-problems li')].find(li => li.textContent === 'cutscene intro is never played')!;
    await act(() => { item.querySelector('button')!.click(); });
    expect(editor.state.selection).toMatchObject({ tab: 'timeline', cutscene: 'intro' });
  });

  it('view mode hides Add scene, Link and Add flag', async () => {
    let el = await mount();
    expect(buttons(el)).toEqual(expect.arrayContaining(['Add scene', 'Link', 'Play', 'Add flag']));
    expect(el.querySelectorAll('.map-handle')).toHaveLength(3);
    render(null, root);

    mode.view = true;
    el = await mount();
    expect(buttons(el)).not.toContain('Add scene');
    expect(buttons(el)).not.toContain('Link');
    expect(buttons(el)).not.toContain('Add flag');
    expect(el.querySelectorAll('.map-handle')).toHaveLength(0);
    expect(buttons(el)).toEqual(expect.arrayContaining(['Open', 'Check']));
    expect(el.textContent).not.toMatch(/drag to move|Delete removes|draw one|edit them/);
    expect([...el.querySelectorAll('[title]')].map(e => e.getAttribute('title'))).not.toContainEqual(expect.stringMatching(/^Drag/));
  });

  it('selecting a scene shows it in the scene panel', async () => {
    const el = await mount();
    expect(el.querySelector('.scene-title')?.textContent).toBe('landing');
    // (not the team's second place, arrival.1)
    const entries = [...el.querySelectorAll('.scene-panel .rows dt')].find(dt => dt.textContent === 'Entry points')!;
    expect(entries.nextElementSibling?.textContent).toBe('arrival');
    await act(() => { card(el, 'away.cave').click(); });
    expect(editor.state.selection.scene).toBe('away.cave');
    expect(el.querySelector('.scene-title')?.textContent).toBe('cave');
    expect(el.querySelector('.scene-problems')?.textContent).toContain('no way from the start reaches this scene');
  });

  it('shows an exit gated on carrying as one with a condition, naming the item', async () => {
    const el = await mount();
    await act(() => {
      editor.write('objects/items/key.yaml', stringify({ id: 'key', name: 'Brass key', screen: null }));
      editor.write('objects/away/cave/door.yaml', stringify({
        id: 'away.cave.door', name: 'Door', screen: 'away.cave',
        on: { use: [{ when: { other: '$none', checks: [{ object: 'key', status: 'inInventory' }] }, do: [{ screen: { to: 'away.landing', entrance: 'arrival' } }] }] },
      }));
    });
    const arrow = el.querySelector('.map-edge')!;
    expect(arrow.getAttribute('aria-label')).toBe('Exit from cave to landing, when carrying Brass key');
    expect(arrow.querySelector('path')!.getAttribute('stroke-dasharray')).toBe('5 5');
    await act(() => { card(el, 'away.cave').click(); });
    expect(el.querySelector('[aria-label="Exits"]')!.textContent).toContain('landing · if carrying Brass key');
  });

  it('dragging a card writes its position to editor.yaml', async () => {
    const el = await mount();
    const c = card(el, 'ship.bridge');
    const x = parseFloat(c.style.left);
    const y = parseFloat(c.style.top);
    await act(() => { c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x + 10, clientY: y + 10 })); });
    await act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: x + 60, clientY: y + 30 })); });
    await act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: x + 60, clientY: y + 30 })); });
    expect(parse(editor.state.pending.get('editor.yaml')!)).toEqual({ layout: { positions: { 'ship.bridge': { x: x + 50, y: y + 20 } } } });
    expect(card(el, 'ship.bridge').style.left).toBe(`${x + 50}px`);
  });

  it('a quick click selects, and leaves the card where it was', async () => {
    const el = await mount();
    const c = card(el, 'ship.bridge');
    const left = c.style.left;
    // (down and up before any render)
    await act(() => {
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 30, clientY: 30 }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 30, clientY: 30 }));
      c.click();
    });
    await act(() => { window.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 200 })); });
    await act(() => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: 300, clientY: 200 })); });
    expect(editor.state.selection.scene).toBe('ship.bridge');
    expect(editor.state.pending.has('editor.yaml')).toBe(false);
    expect(card(el, 'ship.bridge').style.left).toBe(left);
  });

  it('Link asks exit or beam, then adds the exit', async () => {
    const el = await mount();
    const link = [...el.querySelectorAll('button')].find(b => b.textContent === 'Link')!;
    await act(() => { link.click(); });
    const dialog = el.querySelector('[role="dialog"]')!;
    const [from, to] = [...dialog.querySelectorAll('select')];
    expect(from.value).toBe('away.landing');
    await act(() => {
      to.value = 'away.cave';
      to.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(buttons(dialog)).toEqual(['Exit', 'Beam', 'Cancel']);
    await act(() => { [...dialog.querySelectorAll('button')][0].click(); });
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(editor.state.pending.has('objects/away/landing/to_away.cave.yaml')).toBe(true);
    expect(editor.state.problems).toEqual([]);
    expect(el.querySelector('.map-edge')?.getAttribute('aria-label')).toBe('Exit from landing to cave');
  });

  it('Add flag declares a story flag in flags.yaml, which the table then lists', async () => {
    const el = await mount();
    await act(() => { [...el.querySelectorAll('button')].find(b => b.textContent === 'Add flag')!.click(); });
    const dialog = el.querySelector('[role="dialog"][aria-label="Add flag"]')!;
    const input = (label: string) => [...dialog.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))!.querySelector<HTMLInputElement & HTMLSelectElement>('input, select')!;
    const enter = (field: HTMLInputElement | HTMLSelectElement, value: string, event = 'input') => act(() => {
      field.value = value;
      field.dispatchEvent(new Event(event, { bubbles: true }));
    });
    await enter(input('Id'), 'met');
    await act(() => { dialog.querySelector('form')!.requestSubmit(); });
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('there is already a flag met');
    await enter(input('Id'), 'trust');
    await enter(input('Kind'), 'counter', 'change');
    await enter(input('Starts at'), '3');
    await act(() => { dialog.querySelector('form')!.requestSubmit(); });
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(editor.state.pending.get('flags.yaml')).toBe('met: { kind: bool }\ntrust: { kind: counter, start: 3 }\n');
    expect(editor.state.content?.flags.trust).toEqual({ id: 'trust', kind: 'counter', start: 3 });
    expect([...el.querySelectorAll('.flags-row .flag')].map(f => f.textContent)).toEqual(['met', 'trust']);
  });

  it('Add scene writes the new scene and selects it', async () => {
    const el = await mount();
    await act(() => { [...el.querySelectorAll('button')].find(b => b.textContent === 'Add scene')!.click(); });
    const input = el.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    await act(() => {
      input.value = 'oops';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => { el.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit(); });
    expect(el.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain('<world>.<name>');
    await act(() => {
      input.value = 'away.ridge';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => { el.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit(); });
    expect([...editor.state.pending.keys()]).toEqual(['screens/away/ridge.yaml', 'rooms/away/ridge.json']);
    expect(editor.state.selection.scene).toBe('away.ridge');
    expect(el.querySelector('.scene-title')?.textContent).toBe('ridge');
  });
});

describe('placeCards', () => {
  const node = (id: string): SceneNode => ({ id, world: id.split('.')[0], kind: 'walkable', width: 640, hotspots: 0, talks: 0 });

  it('lays out cards without a saved position in place bands, in order', () => {
    const nodes = ['away.a', 'away.b', 'ship.c', 'ship.d'].map(node);
    const { cards, bands } = placeCards(nodes, { positions: { 'ship.d': { x: 400, y: 300 } }, places: { ship: { label: 'USS Calder', colour: '#123456' } } });
    expect(cards['away.a'].y).toBe(cards['away.b'].y);
    expect(cards['away.b'].x).toBeGreaterThan(cards['away.a'].x);
    expect(cards['ship.d']).toEqual({ x: 400, y: 300 });
    expect(cards['ship.c'].y).toBeGreaterThan(cards['away.a'].y + CARD_H);
    expect(bands.map(b => [b.world, b.label, b.colour])).toEqual([['away', 'away', '#cc6666'], ['ship', 'USS Calder', '#123456']]);
    // (each band holds its cards)
    for (const b of bands) {
      for (const n of nodes.filter(n => n.world === b.world)) {
        expect(cards[n.id].y).toBeGreaterThan(b.top);
        expect(cards[n.id].y + CARD_H).toBeLessThan(b.top + b.height);
      }
    }
  });
});
