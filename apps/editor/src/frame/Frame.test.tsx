// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render, type ComponentChild } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGame, saveFiles } from '../api';
import { load, useEditor } from '../store';
import { EditOnly } from './EditOnly';
import { Frame } from './Frame';
import { Panel } from './Panel';

vi.mock('../api', () => ({ loadGame: vi.fn(), saveFiles: vi.fn() }));
const mode = vi.hoisted(() => ({ view: false }));
vi.mock('../store', async original => ({
  ...(await original<typeof import('../store')>()),
  get VIEW_ONLY() { return mode.view; },
}));

const roots: HTMLElement[] = [];

afterEach(() => {
  // (unmounted, so a frame's key handler goes with it)
  for (const root of roots.splice(0)) render(null, root);
  mode.view = false;
  document.body.innerHTML = '';
});

async function mount(ui: ComponentChild): Promise<HTMLElement> {
  const root = document.createElement('div');
  document.body.append(root);
  roots.push(root);
  await act(() => { render(ui, root); });
  return root;
}

const tabs = (root: HTMLElement) => [...root.querySelectorAll<HTMLButtonElement>('nav button')];
const current = (root: HTMLElement) => tabs(root).filter(b => b.getAttribute('aria-current') === 'page').map(b => b.textContent);

describe('the frame', () => {
  it('renders the eight tabs with Map active', async () => {
    const root = await mount(<Frame section="Scene map"><p>body</p></Frame>);
    expect(tabs(root).map(b => b.textContent)).toEqual(['Map', 'Scene', 'Dialogue', 'Items', 'Timeline', 'Starslater', 'Hailslater', 'Battleslater']);
    expect(tabs(root).map(b => b.disabled)).toEqual([false, false, false, false, false, true, true, true]);
    expect(current(root)).toEqual(['Map']);
    expect(root.querySelector('h1')?.textContent).toBe('Scene editor');
    expect(root.querySelector('h2')?.textContent).toBe('Scene map');
    expect(root.querySelector('main p')?.textContent).toBe('body');
  });

  it('switches tab on a click', async () => {
    const root = await mount(<Frame section="Scene map">x</Frame>);
    await act(() => { tabs(root)[1]!.click(); });
    expect(current(root)).toEqual(['Scene']);
    await act(() => { tabs(root)[4]!.click(); });
    expect(current(root)).toEqual(['Timeline']);
    await act(() => { tabs(root)[0]!.click(); });
  });
});

describe('saving', () => {
  let editor: ReturnType<typeof useEditor>;
  function Probe() {
    editor = useEditor();
    return null;
  }
  const save = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('.frame-title button');

  beforeEach(async () => {
    vi.mocked(loadGame).mockResolvedValue({ id: 'demo', files: [{ path: 'flags.yaml', text: '{}\n', hash: 'h' }], media: [] });
    vi.mocked(saveFiles).mockReset().mockResolvedValue({ ok: true, hashes: { 'flags.yaml': 'h2', 'editor.yaml': 'h3' } });
    await act(() => load());
  });

  it('the Save button shows how many files are unsaved and saves them', async () => {
    const root = await mount(<><Probe /><Frame section="Scene map">x</Frame></>);
    expect(save(root)?.textContent).toBe('Saved');
    expect(save(root)?.disabled).toBe(true);
    await act(() => {
      editor.write('flags.yaml', 'met: { kind: bool }\n');
      editor.write('editor.yaml', 'layout: {}\n');
    });
    expect(save(root)?.textContent).toBe('Save · 2');
    await act(async () => { save(root)!.click(); });
    expect(saveFiles).toHaveBeenCalledOnce();
    expect(save(root)?.textContent).toBe('Saved');
  });

  it.each([{ metaKey: true }, { ctrlKey: true }])('%o with S saves', async keys => {
    await mount(<><Probe /><Frame section="Scene map">x</Frame></>);
    await act(() => { editor.write('flags.yaml', 'met: { kind: bool }\n'); });
    const key = new KeyboardEvent('keydown', { key: 's', cancelable: true, ...keys });
    await act(async () => { window.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(true);
    expect(saveFiles).toHaveBeenCalledOnce();
  });

  it('asks before a reload or a closed tab drops unsaved changes', async () => {
    await mount(<><Probe /><Frame section="Scene map">x</Frame></>);
    const leave = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leave()).toBe(false);
    await act(() => { editor.write('flags.yaml', 'met: { kind: bool }\n'); });
    expect(leave()).toBe(true);
    await act(async () => { await editor.save(); });
    expect(leave()).toBe(false);
  });

  it('view mode has no Save button, and Ctrl+S is the browser\'s', async () => {
    mode.view = true;
    const root = await mount(<><Probe /><Frame section="Scene map">x</Frame></>);
    expect(save(root)).toBeNull();
    const key = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
    await act(async () => { window.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(false);
    expect(saveFiles).not.toHaveBeenCalled();
    await act(() => { editor.write('flags.yaml', 'met: { kind: bool }\n'); });
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
  });
});

describe('Panel', () => {
  it('shows its title, its actions and its content', async () => {
    const onClick = vi.fn();
    const root = await mount(<Panel title="Scenes" colour="#9999ff" actions={[{ label: 'Add', onClick }]}><p>list</p></Panel>);
    expect(root.querySelector('h3')?.textContent).toBe('Scenes');
    expect(root.querySelector('p')?.textContent).toBe('list');
    await act(() => { root.querySelector('button')!.click(); });
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('EditOnly', () => {
  it('renders its children when editing', async () => {
    const root = await mount(<EditOnly><button>Save</button></EditOnly>);
    expect(root.innerHTML).toBe('<button>Save</button>');
  });

  it('renders nothing in view mode', async () => {
    mode.view = true;
    const root = await mount(<EditOnly><button>Save</button></EditOnly>);
    expect(root.innerHTML).toBe('');
  });
});
