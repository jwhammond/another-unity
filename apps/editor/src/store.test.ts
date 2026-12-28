// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGame, saveFiles } from './api';
import { addSaveStep, load, useEditor } from './store';

vi.mock('./api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn() }));

const SCREEN = '# The only room.\nid: room\nmarkers: { door: { x: 0, z: 0 } }\nregions: { bridge: false }\n';
const FILES = [
  { path: 'game.yaml', text: 'id: demo\nstart: { screen: room, entrance: door, awayTeam: [picard], leader: picard }\n', hash: 'h-game' },
  { path: 'objects/crew/picard.yaml', text: 'id: picard\nname: Picard\nscreen: room\ncrew: true\n', hash: 'h-picard' },
  // (not YAML: the engine's parse never sees it)
  { path: 'rooms/test/room.json', text: '{}\n', hash: 'h-room' },
  { path: 'screens/room.yaml', text: SCREEN, hash: 'h-screen' },
];

let editor: ReturnType<typeof useEditor>;
let root: HTMLElement;

function Probe() {
  editor = useEditor();
  return null;
}

beforeEach(async () => {
  vi.mocked(loadGame).mockResolvedValue({ id: 'demo', files: FILES, media: [] });
  vi.mocked(saveFiles).mockReset();
  root = document.createElement('div');
  await act(async () => {
    await load();
    render(h(Probe, {}), root);
  });
});

afterEach(() => render(null, root));

const rename = (name: string) => act(() => { editor.edit('objects/crew/picard.yaml', [{ path: ['name'], value: name }]); });

describe('the editor store', () => {
  it('loads the game and parses it', () => {
    expect(editor.state.id).toBe('demo');
    expect(editor.state.problems).toEqual([]);
    expect(editor.state.content?.objects.picard?.name).toBe('Picard');
    expect(editor.state.pending.size).toBe(0);
    expect(editor.state.selection).toEqual({ tab: 'map' });
  });

  it('shows why the game could not be loaded', async () => {
    vi.mocked(loadGame).mockRejectedValue(new Error('loading the game failed (500): boom'));
    await act(() => load());
    expect(editor.state.serverErrors).toEqual(['loading the game failed (500): boom']);
    expect(editor.state.content).toBeNull();
  });

  it('edit keeps the change pending and re-parses', async () => {
    await rename('Jean-Luc');
    await act(() => { editor.edit('screens/room.yaml', [{ path: ['regions', 'bridge'], value: true }]); });
    expect(editor.state.pending.get('objects/crew/picard.yaml')).toContain('name: Jean-Luc');
    expect(editor.state.pending.get('screens/room.yaml')).toContain('# The only room.');
    expect(editor.state.content?.objects.picard?.name).toBe('Jean-Luc');
    expect(editor.state.files.get('objects/crew/picard.yaml')?.text).toContain('name: Picard');
    expect(saveFiles).not.toHaveBeenCalled();
  });

  it('keeps the last content that parsed while an edit leaves the game invalid', async () => {
    await act(() => { editor.write('game.yaml', 'id: demo\n'); });
    expect(editor.state.problems.join('\n')).toContain('game.yaml');
    expect(editor.state.content?.id).toBe('demo');
  });

  it('refuses to edit a file the game does not have', () => {
    expect(() => editor.edit('screens/none.yaml', [{ path: ['id'], value: 'x' }])).toThrow('screens/none.yaml');
  });

  it('saves pending files over their loaded hashes, new ones over none', async () => {
    vi.mocked(saveFiles).mockResolvedValue({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2', 'flags.yaml': 'h3' } });
    await rename('Jean-Luc');
    await act(() => { editor.write('flags.yaml', 'met: { kind: flag }\n'); });
    const text = editor.state.pending.get('objects/crew/picard.yaml')!;
    await act(async () => { await editor.save(); });
    expect(saveFiles).toHaveBeenCalledWith([
      { path: 'objects/crew/picard.yaml', text, baseHash: 'h-picard' },
      { path: 'flags.yaml', text: 'met: { kind: flag }\n', baseHash: null },
    ]);
    expect(editor.state.pending.size).toBe(0);
    expect(editor.state.files.get('objects/crew/picard.yaml')).toEqual({ path: 'objects/crew/picard.yaml', text, hash: 'h2' });
    expect(editor.state.files.get('flags.yaml')?.hash).toBe('h3');
  });

  it('keeps an edit made while its file was being saved', async () => {
    let done!: (r: Awaited<ReturnType<typeof saveFiles>>) => void;
    vi.mocked(saveFiles).mockReturnValue(new Promise(r => { done = r; }));
    await rename('Jean-Luc');
    const saving = editor.save();
    await rename('Locutus');
    await act(async () => {
      done({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2' } });
      await saving;
    });
    expect(editor.state.pending.get('objects/crew/picard.yaml')).toContain('Locutus');
    expect(editor.state.files.get('objects/crew/picard.yaml')?.hash).toBe('h2');
  });

  it('remove deletes a saved file on the next save, and drops one never saved', async () => {
    const lamp = 'id: lamp\nname: Lamp\nscreen: room\n';
    await act(() => { editor.write('objects/lamp.yaml', lamp); });
    expect(editor.state.content?.objects.lamp).toBeDefined();
    await act(() => { editor.remove('objects/lamp.yaml'); });
    expect(editor.state.pending.has('objects/lamp.yaml')).toBe(false);
    expect(editor.state.content?.objects.lamp).toBeUndefined();

    await act(() => { editor.remove('objects/crew/picard.yaml'); });
    expect(editor.state.pending.get('objects/crew/picard.yaml')).toBeNull();
    // (the start's away team names picard: the game no longer parses)
    expect(editor.state.problems.join('\n')).toMatch(/picard/);
    vi.mocked(saveFiles).mockResolvedValue({ ok: true, hashes: {} });
    await act(async () => { await editor.save(); });
    expect(saveFiles).toHaveBeenCalledWith([{ path: 'objects/crew/picard.yaml', text: null, baseHash: 'h-picard' }]);
    expect(editor.state.files.has('objects/crew/picard.yaml')).toBe(false);
    expect(editor.state.pending.size).toBe(0);
  });

  it('does not call the server with nothing to save', async () => {
    expect(await editor.save()).toEqual({ ok: true, hashes: {} });
    expect(saveFiles).not.toHaveBeenCalled();
  });

  it.each([409, 422] as const)('a %i save keeps changes pending and shows the problems', async status => {
    vi.mocked(saveFiles).mockResolvedValue({ ok: false, status, problems: ['objects/crew/picard.yaml: refused'] });
    await rename('Jean-Luc');
    await act(async () => { await editor.save(); });
    expect(editor.state.pending.has('objects/crew/picard.yaml')).toBe(true);
    expect(editor.state.files.get('objects/crew/picard.yaml')?.hash).toBe('h-picard');
    expect(editor.state.serverErrors).toEqual(['objects/crew/picard.yaml: refused']);
  });

  it("a refused save's problems outlast the next edit, until a save goes through", async () => {
    vi.mocked(saveFiles).mockResolvedValue({ ok: false, status: 409, problems: ['objects/crew/picard.yaml: changed on disk'] });
    await rename('Jean-Luc');
    await act(async () => { await editor.save(); });
    await rename('Locutus');
    expect(editor.state.serverErrors).toEqual(['objects/crew/picard.yaml: changed on disk']);
    expect(editor.state.problems).toEqual([]);
    vi.mocked(saveFiles).mockResolvedValue({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2' } });
    await act(async () => { await editor.save(); });
    expect(editor.state.serverErrors).toEqual([]);
  });

  it('a save that fails outright (403, 500, no network) is recorded, not thrown', async () => {
    vi.mocked(saveFiles).mockRejectedValue(new Error('saving failed (403): requests from other sites are refused'));
    await rename('Jean-Luc');
    let result: Awaited<ReturnType<typeof editor.save>> | undefined;
    await act(async () => { result = await editor.save(); });
    expect(result).toEqual({ ok: false, status: 'failed', problems: ['saving failed (403): requests from other sites are refused'] });
    expect(editor.state.serverErrors).toEqual(['saving failed (403): requests from other sites are refused']);
    expect(editor.state.pending.has('objects/crew/picard.yaml')).toBe(true);
  });

  it('a save asked for while one is running waits for it, then sends what is still unsaved', async () => {
    let done!: (r: Awaited<ReturnType<typeof saveFiles>>) => void;
    vi.mocked(saveFiles).mockReturnValueOnce(new Promise(r => { done = r; }));
    vi.mocked(saveFiles).mockResolvedValueOnce({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h3' } });
    await rename('Jean-Luc');
    const first = editor.save();
    await rename('Locutus');
    const second = editor.save();
    const third = editor.save();
    expect(saveFiles).toHaveBeenCalledTimes(1);
    await act(async () => {
      done({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2' } });
      await Promise.all([first, second, third]);
    });
    expect(saveFiles).toHaveBeenCalledTimes(2);
    expect(vi.mocked(saveFiles).mock.calls[1]![0]).toEqual([expect.objectContaining({ path: 'objects/crew/picard.yaml', baseHash: 'h2' })]);
    expect(vi.mocked(saveFiles).mock.calls[1]![0][0]!.text).toContain('Locutus');
    expect(editor.state.pending.size).toBe(0);
    expect(editor.state.files.get('objects/crew/picard.yaml')?.hash).toBe('h3');
  });

  it('runs the save steps before the save is sent: a file a step writes is in that save', async () => {
    const order: string[] = [];
    const removeStep = addSaveStep(async () => {
      order.push('step');
      editor.write('rooms/test/room.json', '{ "made": true }\n');
      return [];
    });
    vi.mocked(saveFiles).mockImplementation(async () => {
      order.push('send');
      return { ok: true, hashes: { 'objects/crew/picard.yaml': 'h2', 'rooms/test/room.json': 'h3' } };
    });
    try {
      await rename('Jean-Luc');
      await act(async () => { await editor.save(); });
    } finally {
      removeStep();
    }
    expect(order).toEqual(['step', 'send']);
    expect(vi.mocked(saveFiles).mock.calls[0]![0]).toEqual([
      expect.objectContaining({ path: 'objects/crew/picard.yaml' }),
      { path: 'rooms/test/room.json', text: '{ "made": true }\n', baseHash: 'h-room' },
    ]);
    expect(editor.state.pending.size).toBe(0);
    expect(editor.state.files.get('rooms/test/room.json')?.hash).toBe('h3');
  });

  it("shows a save step's problems once the save has gone through, without refusing it; a removed step no longer runs", async () => {
    vi.mocked(saveFiles).mockResolvedValue({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2' } });
    const step = vi.fn(async () => ["can't refit the front map of room: art/rooms/test/room/depth.png is not there"]);
    const removeStep = addSaveStep(step);
    const removeBroken = addSaveStep(async () => { throw new Error('the step broke'); });
    let outcome: Awaited<ReturnType<typeof editor.save>> | undefined;
    try {
      await rename('Jean-Luc');
      await act(async () => { outcome = await editor.save(); });
    } finally {
      removeStep();
      removeBroken();
    }
    const problems = ["can't refit the front map of room: art/rooms/test/room/depth.png is not there", 'the step broke'];
    expect(outcome).toEqual({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2' }, problems });
    expect(editor.state.serverErrors).toEqual(problems);
    expect(editor.state.pending.size).toBe(0);

    // (gone with the next save that goes through)
    await rename('Locutus');
    await act(async () => { await editor.save(); });
    expect(step).toHaveBeenCalledTimes(1);
    expect(editor.state.serverErrors).toEqual([]);
  });

  it("a refused save shows its own problems, then the save steps'", async () => {
    vi.mocked(saveFiles).mockResolvedValue({ ok: false, status: 422, problems: ['rooms/test/room.json: refused'] });
    const removeStep = addSaveStep(async () => ['the step could not']);
    try {
      await rename('Jean-Luc');
      await act(async () => { await editor.save(); });
    } finally {
      removeStep();
    }
    expect(editor.state.serverErrors).toEqual(['rooms/test/room.json: refused', 'the step could not']);
  });

  it('a save takes the text of the field being typed in, and leaves the focus there', async () => {
    vi.mocked(saveFiles).mockResolvedValue({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2' } });
    const field = document.createElement('textarea');
    document.body.append(field);
    // (as a browser does: leaving a field whose text changed fires its change, which the editor's fields commit on)
    field.addEventListener('blur', () => editor.edit('objects/crew/picard.yaml', [{ path: ['name'], value: field.value }]));
    field.focus();
    field.value = 'Jean-Luc';
    await act(async () => { await editor.save(); });
    expect(vi.mocked(saveFiles).mock.calls[0]![0][0]!.text).toContain('name: Jean-Luc');
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  describe('play', () => {
    const URL = 'http://localhost:5173/?game=demo&dev&start=room&entrance=door';
    const tab = () => ({ location: { href: '' }, close: vi.fn() });
    afterEach(() => vi.restoreAllMocks());

    it('saves, then sends the tab it opened at once to the game', async () => {
      const opened = tab();
      const open = vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
      let done!: (r: Awaited<ReturnType<typeof saveFiles>>) => void;
      vi.mocked(saveFiles).mockReturnValue(new Promise(r => { done = r; }));
      await rename('Jean-Luc');
      const playing = editor.play(URL);
      // (opened before the save ends: a browser blocks a tab opened later than the click)
      expect(open).toHaveBeenCalledWith('', '_blank');
      expect(opened.location.href).toBe('');
      await act(async () => {
        done({ ok: true, hashes: { 'objects/crew/picard.yaml': 'h2' } });
        await playing;
      });
      expect(opened.location.href).toBe(URL);
      expect(opened.close).not.toHaveBeenCalled();
      expect(editor.state.pending.size).toBe(0);
    });

    it("closes the tab when the save doesn't go through, and shows why", async () => {
      const opened = tab();
      vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
      vi.mocked(saveFiles).mockResolvedValue({ ok: false, status: 422, problems: ['objects/crew/picard.yaml: refused'] });
      await rename('Jean-Luc');
      await act(async () => { await editor.play(URL); });
      expect(opened.close).toHaveBeenCalledOnce();
      expect(opened.location.href).toBe('');
      expect(editor.state.serverErrors).toEqual(['objects/crew/picard.yaml: refused']);
      expect(editor.state.pending.size).toBe(1);
    });

    it('opens the game after the save if the browser blocked the blank tab', async () => {
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      await act(async () => { await editor.play(URL); });
      expect(open.mock.calls).toEqual([['', '_blank'], [URL, '_blank']]);
    });
  });

  it('addMedia notes an imported picture once', async () => {
    await act(() => { editor.addMedia('art/rooms/b.png'); });
    await act(() => { editor.addMedia('art/rooms/a.png'); });
    await act(() => { editor.addMedia('art/rooms/b.png'); });
    expect(editor.state.media).toEqual(['art/rooms/a.png', 'art/rooms/b.png']);
    expect(editor.state.pending.size).toBe(0);
  });

  it('frontMade counts the front maps written, through a reload of the game', async () => {
    const before = editor.state.frontsMade;
    await act(() => { editor.frontMade(); });
    expect(editor.state.frontsMade).toBe(before + 1);
    await act(() => load());
    expect(editor.state.frontsMade).toBe(before + 1);
  });

  it('select changes part of the selection', async () => {
    await act(() => { editor.select({ tab: 'scene', scene: 'room' }); });
    await act(() => { editor.select({ object: 'picard' }); });
    expect(editor.state.selection).toEqual({ tab: 'scene', scene: 'room', object: 'picard' });
  });
});
