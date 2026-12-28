// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { DEEP_FLOOR, DEEP_SCREEN, parseGame, poseAt, Projection, recordCutscene } from '@another-unity/engine';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { loadGame } from '../api';
import { load, useEditor } from '../store';
import { TimelineScreen } from './TimelineScreen';
import { tickStep } from './TrackView';

vi.mock('../api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn(), importMedia: vi.fn() }));
// (the engine's recorder, counted: the screen's recordings go through it)
vi.mock('@another-unity/engine', async original => {
  const engine = await original<typeof import('@another-unity/engine')>();
  return { ...engine, recordCutscene: vi.fn(engine.recordCutscene) };
});
vi.hoisted(() => { vi.stubEnv('VITE_EDITOR_MEDIA', '/media/'); });
const mode = vi.hoisted(() => ({ view: false }));
vi.mock('../store', async original => ({
  ...(await original<typeof import('../store')>()),
  get VIEW_ONLY() { return mode.view; },
}));

const fit = new Projection(DEEP_FLOOR);
const PLATE = 'art/rooms/room.png';

/** The test game: `room` on DEEP_FLOOR, its door at pixel (75, 300) and its panel at (565, 300); `intro` 4 s long on it. */
function files() {
  const out: Record<string, unknown> = {
    'game.yaml': { id: 'mine', start: { screen: 'room', entrance: 'door', awayTeam: ['picard'], leader: 'picard' } },
    'screens/room.yaml': { id: 'room', world: 'away', ...DEEP_SCREEN, markers: { door: fit.toWorld(75, 300), panel: fit.toWorld(565, 300) } },
    'screens/hall.yaml': { id: 'hall', world: 'away', markers: { entry: { x: 0, z: 0 } } },
    'objects/crew/picard.yaml': { id: 'picard', name: 'Picard', screen: null, crew: true },
    'objects/crew/worf.yaml': { id: 'worf', name: 'Worf', screen: null, crew: true },
    'objects/away/console.yaml': { id: 'console', name: 'Console', screen: 'room', at: 'panel', on: { use: [{ do: [{ cutscene: 'intro' }] }] } },
    'presentation.yaml': { art: { rooms: { room: { plate: PLATE } } } },
    'cutscenes/intro.yaml': {
      screen: 'room', length: 4, cues: [
        { t: 0, do: { caption: { text: 'Stardate' } } },
        { t: 0, do: { walk: { who: 'picard', to: 'panel', speed: 5 } } },
        { t: 3, do: { fade: { to: 'black', seconds: 1 } } },
      ],
    },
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
  await act(() => { render(<><Probe /><TimelineScreen /></>, root); });
}
beforeEach(async () => {
  vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: files(), media: [PLATE] });
  await act(() => load());
});
afterEach(() => {
  render(null, root);
  mode.view = false;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const button = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent === text);
const field = <T extends HTMLElement = HTMLInputElement>(label: string) => root.querySelector<T>(`[aria-label="${label}"]`)!;
const track = (label: string) => [...root.querySelectorAll<HTMLElement>('.cutscene-track')].find(t => t.querySelector('.cutscene-track-label')?.textContent === label)!;
const keys = (label: string) => [...track(label).querySelectorAll<HTMLElement>('.cutscene-key')];
const value = (path: string) => parse(editor.state.pending.get(path)!);
const WIDTH = 400;

/** Gives an element a box `WIDTH` wide at the left of the page. */
function sized(el: HTMLElement) {
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: WIDTH, height: 20, right: WIDTH, bottom: 20, x: 0, y: 0, toJSON: () => ({}) });
}
const pointer = (el: EventTarget, type: string, x: number) => el.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 5, button: 0, bubbles: true }));

/** Clicks or drags on the ruler to `seconds` into the 4 s cutscene. */
async function scrub(seconds: number) {
  const ruler = root.querySelector<HTMLElement>('.cutscene-ruler')!;
  sized(ruler);
  await act(() => {
    pointer(ruler, 'pointerdown', (seconds / 4) * WIDTH);
    pointer(window, 'pointerup', (seconds / 4) * WIDTH);
  });
}

/** Waits for the recording, made 300 ms after the last change. */
async function recorded() {
  await vi.waitFor(() => { expect(root.querySelector('.cutscene-preview[data-recorded="true"]')).not.toBeNull(); }, { timeout: 3000 });
}

describe('the timeline screen', () => {
  it('lists the cutscenes, and a new one on a scene is a file the game reads', async () => {
    await mount();
    expect([...root.querySelectorAll('.cutscene-list .name')].map(n => n.textContent)).toEqual(['intro']);
    await act(() => { button('New cutscene')!.click(); });
    const name = field('Cutscene name');
    name.value = 'The opening';
    await act(() => { name.dispatchEvent(new Event('input', { bubbles: true })); });
    const scene = field<HTMLSelectElement>('Scene');
    scene.value = 'room';
    await act(() => { scene.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(() => { root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(value('cutscenes/the_opening.yaml')).toEqual({ screen: 'room', length: 5, cues: [] });
    const game = parseGame([...editor.state.files.values(), { path: 'cutscenes/the_opening.yaml', text: editor.state.pending.get('cutscenes/the_opening.yaml')! }]
      .filter(f => f.path.endsWith('.yaml')).map(f => ({ path: f.path, text: f.text })));
    expect(game.cutscenes?.the_opening).toEqual({ id: 'the_opening', screen: 'room', length: 5, cues: [] });
    expect(editor.state.selection.cutscene).toBe('the_opening');
  });

  it('shows a track per actor and the fixed ones, each cue a key at its time along the row', async () => {
    await mount();
    expect([...root.querySelectorAll('.cutscene-track-label')].map(l => l.textContent)).toEqual(['Picard', 'Sound', 'Captions', 'Camera', 'Story']);
    expect(keys('Picard').map(k => k.style.left)).toEqual(['0%']);
    expect(keys('Captions').map(k => k.style.left)).toEqual(['0%']);
    expect(keys('Camera').map(k => k.style.left)).toEqual([`${(3 / 4) * 100}%`]);
    expect(keys('Sound')).toEqual([]);
    expect(keys('Story')).toEqual([]);
    // (once recorded, a key is as long as its cue runs: the walk 2 s of the 4)
    await recorded();
    expect(keys('Picard')[0].style.width).toBe('50%');
  });

  it('drags a key sideways to move its cue, snapped to a tenth of a second', async () => {
    await mount();
    const key = keys('Captions')[0];
    sized(key.parentElement!);
    await act(() => {
      pointer(key, 'pointerdown', 10);
      pointer(window, 'pointermove', 10 + WIDTH / 4);
      pointer(window, 'pointerup', 10 + WIDTH / 4);
    });
    expect(value('cutscenes/intro.yaml').cues[0]).toEqual({ t: 1, do: { caption: { text: 'Stardate' } } });
  });

  it('a key clicked opens its cue, whose fields edit it', async () => {
    await mount();
    await act(() => {
      pointer(keys('Captions')[0], 'pointerdown', 10);
      pointer(window, 'pointerup', 10);
    });
    const text = field('Caption text');
    expect(text.value).toBe('Stardate');
    text.value = 'Captain\'s log';
    await act(() => { text.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(value('cutscenes/intro.yaml').cues[0]).toEqual({ t: 0, do: { caption: { text: 'Captain\'s log' } } });
  });

  it('a screen change cue picks its transition, kept when its screen changes', async () => {
    const intro = { screen: 'room', length: 4, cues: [{ t: 2, do: { screen: { to: 'hall', entrance: 'entry', stay: true } } }] };
    vi.mocked(loadGame).mockResolvedValue({
      id: 'mine', media: [PLATE],
      files: files().map(f => (f.path === 'cutscenes/intro.yaml' ? { ...f, text: stringify(intro) } : f)),
    });
    await act(() => load());
    await mount();
    await act(() => {
      pointer(keys('Story')[0], 'pointerdown', 10);
      pointer(window, 'pointerup', 10);
    });
    const choose = async (label: string, to: string) => {
      const select = field<HTMLSelectElement>(label);
      select.value = to;
      await act(() => { select.dispatchEvent(new Event('change', { bubbles: true })); });
    };
    expect(field<HTMLSelectElement>('Transition').value).toBe('cut');
    expect([...field<HTMLSelectElement>('Transition').options].map(o => [o.value, o.textContent])).toEqual([['cut', 'Cut'], ['fade', 'Fade'], ['dissolve', 'Dissolve'], ['doors', 'Doors']]);
    await choose('Transition', 'dissolve');
    expect(value('cutscenes/intro.yaml').cues[0].do).toEqual({ screen: { to: 'hall', entrance: 'entry', stay: true, transition: 'dissolve' } });
    // (another screen keeps the rest of the change)
    await choose('Screen', 'room');
    expect(value('cutscenes/intro.yaml').cues[0].do).toEqual({ screen: { to: 'room', entrance: 'door', stay: true, transition: 'dissolve' } });
    // (a cut is the default, written as nothing)
    await choose('Transition', 'cut');
    expect(value('cutscenes/intro.yaml').cues[0].do).toEqual({ screen: { to: 'room', entrance: 'door', stay: true } });
  });

  it('adds a caption on the Captions track at the playhead', async () => {
    await mount();
    await scrub(2);
    await act(() => { field<HTMLButtonElement>('Add to Captions').click(); });
    await act(() => { button('Caption')!.click(); });
    expect(value('cutscenes/intro.yaml').cues.at(-1)).toEqual({ t: 2, do: { caption: { text: 'Caption' } } });
  });

  it('draws each actor where the recording has it at the playhead', async () => {
    await mount();
    await recorded();
    await scrub(1);
    const rec = await recordCutscene(editor.state.content!, 'intro', { entrance: 'door' });
    const at = poseAt(rec, 1).actors.picard;
    const figure = root.querySelector<HTMLElement>('.cutscene-actor[data-actor="picard"]')!;
    expect(figure.style.left).toBe(`${(at.x / 640) * 100}%`);
    expect(figure.style.top).toBe(`${(at.y / 480) * 100}%`);
    expect(figure.textContent).toBe('Picard');
    // (not the console: a hotspot, which the picture shows, though the recording has it on the screen)
    expect(poseAt(rec, 1).actors.console?.visible).toBe(true);
    expect(root.querySelector('.cutscene-actor[data-actor="console"]')).toBeNull();
    // (and the caption is up, in the game's style)
    expect(root.querySelector('.cutscene-preview .au-caption')?.textContent).toBe('Stardate');
    expect(root.querySelector<HTMLImageElement>('.cutscene-preview img')?.getAttribute('src')).toBe(`/media/${PLATE}`);
  });

  it('hides the keys\' lengths from a change until the recording is made again', async () => {
    await mount();
    await recorded();
    const length = field('Length');
    length.value = '8';
    await act(() => { length.dispatchEvent(new Event('change', { bubbles: true })); });
    // (the walk's 2 s were of the recording before: not shown against the new length)
    expect(keys('Picard')[0].style.width).toBe('');
    expect(root.querySelector('.cutscene-preview')?.getAttribute('data-recorded')).toBe('false');
    await recorded();
    expect(keys('Picard')[0].style.width).toBe('25%');
  });

  it('a walk\'s "Pick on the picture" takes the next click on the preview as where it goes', async () => {
    await mount();
    await act(() => {
      pointer(keys('Picard')[0], 'pointerdown', 10);
      pointer(window, 'pointerup', 10);
    });
    expect(field<HTMLSelectElement>('Walk to').value).toBe('panel');
    await act(() => { button('Pick on the picture')!.click(); });
    const picture = root.querySelector<HTMLElement>('.cutscene-picture')!;
    picture.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 240, right: 320, bottom: 240, x: 0, y: 0, toJSON: () => ({}) });
    await act(() => { picture.dispatchEvent(new PointerEvent('pointerdown', { clientX: 150, clientY: 175, button: 0, bubbles: true })); });
    expect(value('cutscenes/intro.yaml').cues[1]).toEqual({ t: 0, do: { walk: { who: 'picard', to: { x: 300, y: 350 }, speed: 5 } } });
  });

  it('shows a wide scene whole, the view a window over it where the game starts it', async () => {
    // (the room 1280 wide, the door at column 1000: the game's entry pans to keep Picard 160 pixels inside the view's right edge)
    const wide = new Projection({ ...DEEP_FLOOR, centerX: 640 });
    const room = { id: 'room', world: 'away', width: 1280, pixelMetric: { ...DEEP_FLOOR, centerX: 640 }, regions: { deck: true },
      markers: { door: wide.toWorld(1000, 300), panel: wide.toWorld(565, 300) } };
    vi.mocked(loadGame).mockResolvedValue({
      id: 'mine', media: [PLATE],
      files: files().map(f => (f.path === 'screens/room.yaml' ? { ...f, text: stringify(room) } : f)),
    });
    await act(() => load());
    await mount();
    await recorded();
    const view = root.querySelector<HTMLElement>('.cutscene-view')!;
    expect(view.style.left).toBe(`${(520 / 1280) * 100}%`);
    expect(view.style.width).toBe('50%');
    const at = root.querySelector<HTMLElement>('.cutscene-actor[data-actor="picard"]')!;
    expect(at.style.left).toBe(`${(1000 / 1280) * 100}%`);
  });

  it('refuses to delete a cutscene a rule plays, saying which, and writes nothing', async () => {
    await mount();
    await act(() => { button('Delete')!.click(); });
    expect(root.querySelector('.cutscene-head [role="alert"]')?.textContent).toBe('intro is played by Console (use)');
    expect(editor.state.pending.size).toBe(0);
  });

  it('deletes a cutscene nothing plays', async () => {
    const outro = { path: 'cutscenes/outro.yaml', text: stringify({ screen: 'room', length: 2, cues: [] }), hash: 'h-outro' };
    vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: [...files(), outro], media: [PLATE] });
    await act(() => load());
    await mount();
    await act(() => { editor.select({ cutscene: 'outro' }); });
    await act(() => { button('Delete')!.click(); });
    expect(editor.state.pending.get('cutscenes/outro.yaml')).toBeNull();
    expect([...root.querySelectorAll('.cutscene-list .name')].map(n => n.textContent)).toEqual(['intro']);
  });

  it('records once for changes in quick succession, and stops a recording a change has made out of date', async () => {
    const record = vi.mocked(recordCutscene);
    record.mockClear();
    await mount();
    const length = field('Length');
    for (const to of ['5', '6']) {
      length.value = to;
      await act(() => { length.dispatchEvent(new Event('change', { bubbles: true })); });
    }
    await recorded();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0].cutscenes?.intro.length).toBe(6);
    // (its flush, once a change comes, throws: a recording still running stops at its next step)
    const flush = record.mock.calls[0][2]!.flush!;
    await expect(flush()).resolves.toBeUndefined();
    length.value = '7';
    await act(() => { length.dispatchEvent(new Event('change', { bubbles: true })); });
    await expect(flush()).rejects.toThrow('out of date');
  });

  it('puts a refused cue edit\'s field back, saying why', async () => {
    await mount();
    await act(() => {
      pointer(keys('Captions')[0], 'pointerdown', 10);
      pointer(window, 'pointerup', 10);
    });
    // (a caption is up for more than no time at all: the engine refuses 0)
    const seconds = field('Seconds');
    seconds.value = '0';
    await act(() => { seconds.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(seconds.value).toBe('');
    expect(editor.state.pending.size).toBe(0);
    expect(root.querySelector('.cutscene-head [role="alert"]')?.textContent).toMatch(/^not a cutscene: /);
  });

  it('offers as actors the scene\'s objects and the team picked, not the rest of the crew', async () => {
    await mount();
    expect([...field<HTMLSelectElement>('Add actor').options].map(o => o.textContent)).toEqual(['…', 'Console']);
    await act(() => { editor.select({ team: ['picard', 'worf'] }); });
    expect([...field<HTMLSelectElement>('Add actor').options].map(o => o.textContent)).toEqual(['…', 'Console', 'Worf']);
  });

  it('steps the ruler so a long cutscene keeps to a dozen ticks or so', () => {
    expect([4, 12, 13, 30, 90, 600].map(tickStep)).toEqual([1, 1, 2, 5, 10, 60]);
  });

  it('plays the cutscene in the game from the scene\'s entry', async () => {
    await mount();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await act(async () => { button('Play')!.click(); await new Promise(r => setTimeout(r, 0)); });
    expect(open).toHaveBeenLastCalledWith('http://localhost:5173/?game=mine&dev&start=room&entrance=door&cutscene=intro', '_blank');
  });

  it('refuses a length that would leave a cue past the end, saying why', async () => {
    await mount();
    const length = field('Length');
    length.value = '2';
    await act(() => { length.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(editor.state.pending.size).toBe(0);
    expect(root.querySelector('.cutscene-head [role="alert"]')?.textContent).toMatch(/^not a cutscene: /);
    length.value = '6';
    await act(() => { length.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(value('cutscenes/intro.yaml').length).toBe(6);
  });

  it('the view build shows the tracks and the preview, and changes nothing', async () => {
    mode.view = true;
    await mount();
    expect([...root.querySelectorAll('.cutscene-track-label')].map(l => l.textContent)).toEqual(['Picard', 'Sound', 'Captions', 'Camera', 'Story']);
    expect(root.querySelector('.cutscene-preview')).not.toBeNull();
    for (const text of ['New cutscene', 'Delete', 'Play']) expect(button(text)).toBeUndefined();
    expect(root.querySelectorAll('.cutscene-add')).toHaveLength(0);
    expect(root.querySelectorAll('.cutscene-key[data-draggable="true"]')).toHaveLength(0);
    expect(root.querySelector('input[aria-label="Length"]')).toBeNull();
    // (a key still drags nothing)
    const key = keys('Captions')[0];
    sized(key.parentElement!);
    await act(() => {
      pointer(key, 'pointerdown', 10);
      pointer(window, 'pointermove', 10 + WIDTH / 4);
      pointer(window, 'pointerup', 10 + WIDTH / 4);
    });
    expect(editor.state.pending.size).toBe(0);
    // (scrubbing still works)
    await recorded();
    await scrub(1);
    expect(root.querySelector('.cutscene-time')?.textContent).toBe('1.0 s');
  });
});
