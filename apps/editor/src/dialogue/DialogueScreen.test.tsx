// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { loadGame, saveFiles } from '../api';
import { load, useEditor } from '../store';
import { DialogueScreen } from './DialogueScreen';

vi.mock('../api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn(), importMedia: vi.fn() }));
const mode = vi.hoisted(() => ({ view: false }));
vi.mock('../store', async original => ({
  ...(await original<typeof import('../store')>()),
  get VIEW_ONLY() { return mode.view; },
}));

/** Lets a Play button's save (and the opening after it) finish. */
const saved = () => new Promise(r => setTimeout(r));

const ARCHIVE = `id: archive
responses:
  # the greeting
  - situation: 1
    key: 1
    text: We mean no harm.
    state: enabled
    who: [$anyone]
    variants: { tal: { text: We are explorers. } }
    exchange:
      - { speaker: vashti, text: Explorers., voice: vsh_021 }
      - { speaker: okafor, text: The vaults are empty., voice: oka_007, optional: true }
    next: 2
    results: [[{ do: [{ flag: { add: { flag: vashti_trust, by: 1 } } }] }]]
  - situation: 1
    key: 2
    text: May we see the chamber?
    state: enabled
    who: [$anyone]
    replier: { object: vashti }
    replies: [{ text: Not yet. }, { text: Ask me again. }]
  - situation: 2
    key: 1
    text: What does it say?
    state: disabled
    who: [okafor]
    # (results the panel can't edit: a condition on the group)
    results: [[{ when: { flags: [{ flag: vashti_trust }] }, do: [{ flag: { add: { flag: vashti_trust, by: 1 } } }] }]]
`;

function files() {
  const out: Record<string, string> = {
    'game.yaml': stringify({ id: 'mine', start: { screen: 'kessa.ruins', entrance: 'arrival', awayTeam: ['reyes', 'tal', 'okafor'], leader: 'reyes' } }),
    'screens/kessa/ruins.yaml': stringify({ id: 'kessa.ruins', world: 'kessa', markers: { arrival: { x: 0, z: 0 } } }),
    'objects/crew/reyes.yaml': stringify({ id: 'reyes', name: 'Reyes', screen: null, crew: true }),
    'objects/crew/tal.yaml': stringify({ id: 'tal', name: 'Tal', screen: null, crew: true }),
    'objects/crew/okafor.yaml': stringify({ id: 'okafor', name: 'Okafor', screen: null, crew: true }),
    'objects/kessa/vashti.yaml': stringify({ id: 'vashti', name: 'Vashti', screen: 'kessa.ruins', talk: '@archive,1' }),
    'objects/items/key.yaml': stringify({ id: 'key', name: 'Key', screen: null }),
    'flags.yaml': stringify({ vashti_trust: { kind: 'counter' } }),
    'conversations/archive.yaml': ARCHIVE,
  };
  return Object.entries(out).map(([path, text]) => ({ path, text, hash: `h-${path}` }));
}

let editor: ReturnType<typeof useEditor>;
function Probe() {
  editor = useEditor();
  return null;
}

let root: HTMLElement;
async function mount() {
  await act(() => { render(<><Probe /><DialogueScreen /></>, root); });
}
beforeEach(async () => {
  vi.mocked(loadGame).mockResolvedValue({ id: 'mine', files: files(), media: ['audio/voice/kessa/vsh_021.ogg'] });
  await act(() => load());
  root = document.createElement('div');
  document.body.append(root);
  await mount();
});
afterEach(() => {
  render(null, root);
  mode.view = false;
  document.body.innerHTML = '';
});

const button = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent === text)!;
// (by attribute, not a selector: happy-dom misreads a quote inside one)
const field = <T extends HTMLElement>(label: string) => [...root.querySelectorAll<T>('[aria-label]')].find(e => e.getAttribute('aria-label') === label)!;
async function change(label: string, value: string) {
  const el = field<HTMLInputElement>(label);
  el.value = value;
  await act(() => { el.dispatchEvent(new Event('change', { bubbles: true })); });
}
const pending = () => editor.state.pending.get('conversations/archive.yaml')!;
const text = (selector: string) => root.querySelector(selector)?.textContent ?? '';

describe('the dialogue screen', () => {
  it('shows the conversation as a script: menus, wording by speaker, the exchange, replies and tags', () => {
    expect(text('.talk-list [aria-label="kessa"]')).toContain('archive');
    expect([...root.querySelectorAll('.script-label')].map(b => b.textContent)).toEqual(['1a', '1b', '2a']);
    const first = text('[aria-label="Choice 1a"]');
    expect(first).toContain('each says it their own way');
    expect(first).toContain('chimes in');
    expect([...root.querySelectorAll('[aria-label="Choice 1a"] .script-tags span')].map(s => s.textContent)).toEqual(['→ 2', 'vashti_trust +1']);
    expect(text('[aria-label="Choice 1b"]')).toContain('Vashti answers one at random');
    expect(text('[aria-label="Choice 1b"] .script-cue')).toBe('One of');
    expect([...root.querySelectorAll('[aria-label="Choice 2a"] .script-tags span')].map(s => s.textContent)).toEqual(['ends', 'starts off', 'results']);
    expect([...root.querySelectorAll('.talk-cast .who')].map(s => s.textContent)).toEqual(['Reyes', 'Tal', 'Okafor', 'Vashti']);
  });

  it("edits a line in place, writing only that key and keeping the file's comments", async () => {
    await change('1b line', 'May we see the inner chamber?');
    expect(pending()).toContain('# the greeting');
    expect(pending()).toContain('text: May we see the inner chamber?');
    expect(pending().replace('text: May we see the inner chamber?', 'text: May we see the chamber?')).toBe(ARCHIVE);
  });

  it('the choice panel turns on another choice, adds a choice and lists missing voices', async () => {
    expect(text('.choice-panel .scene-title')).toBe('Choice 1a');
    expect(text('.choice-missing')).toContain('oka_007');
    expect(text('.choice-missing')).not.toContain('vsh_021');
    await act(() => { button('+ change').click(); });
    expect(parse(pending()).responses[0].changes).toEqual([{ to: 'enabled', situation: 1, key: 2 }]);
    await change('Choice', '2a');
    expect(parse(pending()).responses[0].changes).toEqual([{ to: 'enabled', situation: 2, key: 1 }]);
    expect(text('[aria-label="Choice 1a"] .script-tags')).toContain('turns on 2a');

    await change('Menu line voice', 'rey_001');
    await change("Tal's line voice", 'tal_001');
    expect(parse(pending()).responses[0]).toMatchObject({ voice: 'rey_001', variants: { tal: { text: 'We are explorers.', voice: 'tal_001' } } });
    expect(text('.choice-missing')).toContain('rey_001');
    expect(text('.choice-missing')).toContain('tal_001');

    await act(() => { button('Add').click(); });
    expect(parse(pending()).responses[3]).toEqual({ situation: 1, key: 3, text: '', state: 'enabled', who: ['$anyone'] });
    expect(editor.state.selection.choice).toBe('1c');
  });

  it("who can say it: the last crew member named can't be unchecked", async () => {
    await act(() => { button('2a').click(); });
    const box = (who: string) => [...root.querySelectorAll<HTMLLabelElement>('[aria-label="Who can say it"] label')].find(l => l.textContent === who)!.querySelector('input')!;
    expect(box('Okafor').disabled).toBe(true);
    box('Tal').click();
    await act(() => { box('Tal').dispatchEvent(new Event('change', { bubbles: true })); });
    expect(parse(pending()).responses[2].who).toEqual(['okafor', 'tal']);
    expect(box('Okafor').disabled).toBe(false);
    expect(pending()).toContain('who: [okafor, tal]');
  });

  it('the choice panel gives and takes items, listing items from their files', async () => {
    await act(() => { button('+ give item').click(); });
    expect(parse(pending()).responses[0].results[0][0].do[1]).toEqual({ alter: { object: 'key', get: true, active: true } });
    expect([...root.querySelectorAll('[aria-label="Results"] [aria-label="Item"] option')].map(o => o.textContent)).toEqual(['Key']);
    await change('Item change', 'take');
    expect(parse(pending()).responses[0].results[0][0].do[1]).toEqual({ alter: { object: 'key', active: false } });
    expect(text('[aria-label="Choice 1a"] .script-tags')).toContain('takes key');
    render(null, root);
    mode.view = true;
    await mount();
    expect(text('[aria-label="Results"] .hotspot-effects')).toBe('then add 1 to vashti_trust, take Key');
  });

  it('speakers are the cast and the objects that are not items, an item with no inventory key among them', async () => {
    await act(() => { editor.write('objects/kessa/torch.yaml', stringify({ id: 'torch', name: 'Torch', screen: 'kessa.ruins' })); });
    expect([...root.querySelectorAll('[aria-label="Speaker"]')[0].querySelectorAll('option')].map(o => o.textContent)).toEqual(['Reyes', 'Tal', 'Okafor', 'Vashti', 'Torch']);
  });

  it('adds a conversation with one menu and one choice', async () => {
    await act(() => { button('New').click(); });
    const input = root.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    input.value = 'Bad id';
    await act(() => { input.dispatchEvent(new Event('input', { bubbles: true })); });
    const add = [...root.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === 'Add')!;
    await act(() => { add.click(); });
    expect(text('[role="dialog"] [role="alert"]')).toMatch(/a-z/);
    input.value = 'okafor_scan';
    await act(() => { input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(() => { add.click(); });
    expect(parse(editor.state.pending.get('conversations/okafor_scan.yaml')!)).toEqual({ id: 'okafor_scan', responses: [{ situation: 1, key: 1, text: '', state: 'enabled', who: ['$anyone'] }] });
    expect(editor.state.problems).toEqual([]);
    expect(root.querySelector('.dialogue-script .panel-head h3')?.textContent).toBe('okafor_scan');
  });

  it('switches to the graph, where picking a choice shows it in the panel', async () => {
    await act(() => { button('Graph').click(); });
    expect(root.querySelector('.script')).toBeNull();
    expect([...root.querySelectorAll('.graph-menu')].map(m => m.textContent)).toEqual(['Menu 1', 'Menu 2']);
    expect([...root.querySelectorAll('.graph-choice b')].map(b => b.textContent)).toEqual(['1a', '1b', '2a']);
    expect([...root.querySelectorAll('.graph-choice.off b')].map(b => b.textContent)).toEqual(['2a']);
    expect(text('.graph-reply')).toBe('Vashti: “Explorers.”');
    expect(text('.graph-tags')).toBe('→ 2');
    expect([...root.querySelectorAll('.graph-edge.next title')].map(t => t.textContent)).toEqual(['1a goes on to menu 2']);
    await act(() => { root.querySelectorAll<HTMLButtonElement>('.graph-choice')[2].click(); });
    expect(editor.state.selection).toMatchObject({ conversation: 'archive', choice: '2a' });
    expect(text('.choice-panel .scene-title')).toBe('Choice 2a');
    expect(root.querySelector('.graph-choice[aria-current="true"] b')?.textContent).toBe('2a');
    await act(() => { button('Script').click(); });
    expect(root.querySelector('[aria-label="Choice 2a"]')?.getAttribute('aria-current')).toBe('true');
  });

  it('a long reply in the graph leaves the tags their own line, and the whole of it in a tooltip', async () => {
    const long = 'Not yet, and not until you have walked every hall of this archive with me.';
    await change('1b reply 1', long);
    await change('1b line', 'May we stay?');
    await act(() => { button('Graph').click(); });
    const card = root.querySelectorAll<HTMLButtonElement>('.graph-choice')[1];
    expect(card.querySelector('.graph-reply')?.textContent).toBe(`Vashti: “${long}”`);
    expect(card.querySelector('.graph-tags')?.textContent).toBe('ends');
    expect(card.title).toContain(long);
  });

  it('view mode counts a recorded voice as recorded and names only the missing one', async () => {
    render(null, root);
    mode.view = true;
    await mount();
    await act(() => { root.querySelector<HTMLElement>('.talk-list button[aria-pressed]')!.click(); });
    await act(() => { button('1a').click(); });
    const voices = text('[aria-label="Voices"]');
    expect(voices).toContain('1 of 2 voice ids');
    expect(voices).toContain('Missing: oka_007');
    expect(voices).not.toContain('vsh_021');
  });

  it('says how to change hand-written results only in edit mode', async () => {
    await act(() => { root.querySelector<HTMLElement>('.talk-list button[aria-pressed]')!.click(); });
    await act(() => { button('2a').click(); });
    expect(text('[aria-label="Results"]')).toContain('hand-written results: edit them in the YAML');
    render(null, root);
    mode.view = true;
    await mount();
    expect(text('[aria-label="Results"]')).toContain('hand-written results, in the YAML');
    expect(root.textContent).not.toMatch(/drag to move|Delete removes|draw one|edit them/);
  });

  it('view mode has no editing controls', async () => {
    render(null, root);
    mode.view = true;
    await mount();
    await act(() => { root.querySelector<HTMLElement>('.talk-list button[aria-pressed]')!.click(); });
    await act(() => { button('1b').click(); });
    expect(editor.state.selection).toMatchObject({ conversation: 'archive', choice: '1b' });
    expect(text('.choice-panel .scene-title')).toBe('Choice 1b');
    expect(text('.choice-panel')).toContain('Not yet.');
    expect(text('[aria-label="Choice 1a"]')).toContain('“We are explorers.”');
    expect(root.querySelectorAll('input, select, textarea')).toHaveLength(0);
    const labels = [...root.querySelectorAll('button')].map(b => b.textContent ?? '');
    expect(labels.filter(l => /new|add|delete|\+|×/i.test(l))).toEqual([]);
    expect(root.textContent).not.toMatch(/drag to move|Delete removes|draw one|edit them/);
  });

  it('plays the conversation in the game, talking to the hotspot that has it', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await act(async () => { button('Play this conversation').click(); await saved(); });
    expect(open).toHaveBeenLastCalledWith('http://localhost:5173/?game=mine&dev&start=kessa.ruins&entrance=arrival&talkTo=vashti', '_blank');
    open.mockRestore();
  });

  it('saves an unsaved line before the game, which reads the saved files, plays it', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.mocked(saveFiles).mockReset().mockImplementation(async changes => {
      // (nothing opened at the game yet)
      expect(open.mock.calls).toEqual([['', '_blank']]);
      return { ok: true, hashes: Object.fromEntries(changes.map(c => [c.path, 'h2'])) };
    });
    await act(() => { editor.write('conversations/archive.yaml', ARCHIVE.replace('We mean no harm.', 'We come in peace.')); });
    await act(async () => { button('Play this conversation').click(); await saved(); });
    expect(saveFiles).toHaveBeenCalledOnce();
    expect(vi.mocked(saveFiles).mock.calls[0]![0][0]!.text).toContain('We come in peace.');
    expect(open).toHaveBeenLastCalledWith('http://localhost:5173/?game=mine&dev&start=kessa.ruins&entrance=arrival&talkTo=vashti', '_blank');
    expect(editor.state.pending.size).toBe(0);
    open.mockRestore();
  });

  it('plays it with the away team picked, one at least', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const box = (name: string) => root.querySelector<HTMLInputElement>(`.team-picker input[data-crew="${name}"]`)!;
    expect([...root.querySelectorAll<HTMLInputElement>('.team-picker input')].map(i => [i.dataset.crew, i.checked])).toEqual([['reyes', true], ['tal', true], ['okafor', true]]);
    await act(() => { box('reyes').click(); });
    await act(() => { box('okafor').click(); });
    expect(box('tal').disabled).toBe(true);
    await act(async () => { button('Play this conversation').click(); await saved(); });
    expect(open).toHaveBeenLastCalledWith('http://localhost:5173/?game=mine&dev&start=kessa.ruins&entrance=arrival&team=tal&talkTo=vashti', '_blank');
    open.mockRestore();
  });

  it("can't play a conversation that no hotspot talks with", async () => {
    await act(() => { editor.write('conversations/lone.yaml', stringify({ id: 'lone', responses: [{ situation: 1, key: 1, text: 'Hm.', state: 'enabled', who: ['$anyone'] }] })); });
    await act(() => { editor.select({ conversation: 'lone' }); });
    expect(button('Play this conversation').disabled).toBe(true);
    expect(button('Play this conversation').title).toBe('No hotspot on a scene with an entry talks with lone');
  });

  it('view mode has no Play this conversation', async () => {
    render(null, root);
    mode.view = true;
    await mount();
    expect(button('Play this conversation')).toBeUndefined();
    expect(root.querySelector('.team-picker')).toBeNull();
  });
});

