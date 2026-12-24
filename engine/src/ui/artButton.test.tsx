// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type ArtSet, type Settings } from '../web/settings';
import type { SettingsPort } from '../web/settingsPort';
import { ART_NEXT_START } from './admin/parts';
import { ArtButton, placeArtPill, type ArtPillPlace } from './artButton';
import { UiStore } from './store';

const roots: HTMLElement[] = [];

/** A made-up settings port that records what the pill asks of it. */
function mount(over: { settings?: Partial<Settings>; loaded?: ArtSet; originalArt?: boolean; answer?: 'reloading' | 'later'; reloaded?: () => Promise<boolean> } = {}) {
  const store = new UiStore();
  let now: Settings = { ...structuredClone(DEFAULT_SETTINGS as Settings), ...over.settings };
  const sets: Partial<Settings>[] = [];
  const settings = {
    get: () => structuredClone(now),
    set: (change: Partial<Settings>) => { sets.push(change); now = { ...now, ...change }; store.bump(); return over.answer; },
    originalArt: over.originalArt ?? true,
    reloaded: over.reloaded,
  } as unknown as SettingsPort;
  const root = document.body.appendChild(document.createElement('div'));
  roots.push(root);
  act(() => render(<ArtButton settings={settings} store={store} loaded={over.loaded ?? now.artSet} />, root));
  return { root, store, sets, button: () => root.querySelector<HTMLButtonElement>('.au-artpill button') };
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => render(null, root));
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('the play page\'s ART pill', () => {
  it('shows the loaded set', () => {
    expect(mount({ settings: { artSet: 'original' }, loaded: 'original' }).button()?.textContent).toBe('ART: ORIGINAL');
    expect(mount({ settings: { artSet: 'repainted' }, loaded: 'repainted' }).button()?.textContent).toBe('ART: REPAINTED');
    // (art OFF: the set that is loaded, R13)
    expect(mount({ settings: { art: false, artSet: 'original' }, loaded: 'original' }).button()?.textContent).toBe('ART: ORIGINAL');
  });

  it('a press asks the port for the other set', () => {
    const pill = mount({ settings: { artSet: 'original' }, loaded: 'original', answer: 'reloading' });
    act(() => pill.button()!.click());
    expect(pill.sets).toEqual([{ art: true, artSet: 'repainted' }]);
    // (art OFF: a press turns it on, with the set not loaded)
    const off = mount({ settings: { art: false, artSet: 'repainted' }, loaded: 'repainted', answer: 'reloading' });
    act(() => off.button()!.click());
    expect(off.sets).toEqual([{ art: true, artSet: 'original' }]);
  });

  it('a kept change says so', () => {
    vi.useFakeTimers();
    const pill = mount({ settings: { artSet: 'repainted' }, loaded: 'repainted', answer: 'later' });
    expect(pill.root.textContent).not.toContain(ART_NEXT_START);
    act(() => pill.button()!.click());
    expect(pill.root.querySelector('.au-artpill-note')?.textContent).toBe(ART_NEXT_START);
    // (the choice kept for the next start is what it shows now, as the PADD's ART does)
    expect(pill.button()!.textContent).toBe('ART: ORIGINAL');
    // (briefly)
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(pill.root.textContent).not.toContain(ART_NEXT_START);
  });

  it('a reload that stays gives the pill back, and says the change is kept', async () => {
    let answer: (going: boolean) => void = () => {};
    const pill = mount({ settings: { artSet: 'repainted' }, loaded: 'repainted', answer: 'reloading', reloaded: () => new Promise<boolean>(resolve => { answer = resolve; }) });
    act(() => pill.button()!.click());
    expect(pill.button()!.disabled).toBe(true);
    expect(pill.root.textContent).not.toContain(ART_NEXT_START);
    await act(async () => { answer(false); await Promise.resolve(); });
    expect(pill.button()!.disabled).toBe(false);
    expect(pill.root.querySelector('.au-artpill-note')?.textContent).toBe(ART_NEXT_START);
  });

  it('a reload that goes keeps the pill off', async () => {
    const pill = mount({ settings: { artSet: 'repainted' }, loaded: 'repainted', answer: 'reloading', reloaded: async () => true });
    await act(async () => { pill.button()!.click(); await Promise.resolve(); });
    expect(pill.button()!.disabled).toBe(true);
    expect(pill.root.textContent).not.toContain(ART_NEXT_START);
  });

  it('a pointer press leaves the focus where it was', () => {
    // (else the game's Enter or Space would press it again: session.ts's window keys pass a focused button by)
    const pill = mount({ answer: 'later' });
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    pill.button()!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('hidden without an original set', () => {
    expect(mount({ originalArt: false }).root.querySelector('.au-artpill')).toBeNull();
  });

  it('hidden while a movie plays', () => {
    const pill = mount();
    expect(pill.button()).not.toBeNull();
    act(() => pill.store.set({ dialog: { kind: 'movie', title: 'x', url: null } }));
    expect(pill.root.querySelector('.au-artpill')).toBeNull();
    act(() => pill.store.set({ dialog: null }));
    expect(pill.button()).not.toBeNull();
  });
});

describe('placeArtPill', () => {
  const page = { width: 1000, height: 1000 };
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
  /** Where the pill lands in each place, as the page's CSS would put it. */
  const at = (places: Record<ArtPillPlace, ReturnType<typeof box>>) => (p: ArtPillPlace) => places[p];

  it('under the frame where the letterbox has room', () => {
    const frame = box(0, 125, 1000, 875);
    expect(placeArtPill(at({ below: box(440, 960, 560, 990), side: box(870, 960, 990, 990), corner: box(870, 10, 990, 40) }), frame, page)).toBe('below');
  });

  it('beside the frame where only the pillarbox has room', () => {
    const frame = box(100, 0, 900, 1000);
    expect(placeArtPill(at({ below: box(440, 960, 560, 990), side: box(905, 960, 990, 990), corner: box(905, 10, 990, 40) }), frame, page)).toBe('side');
  });

  it('in the corner where the frame fills the page', () => {
    const frame = box(0, 0, 1000, 1000);
    const put: ArtPillPlace[] = [];
    expect(placeArtPill(p => { put.push(p); return at({ below: box(440, 960, 560, 990), side: box(870, 960, 990, 990), corner: box(870, 10, 990, 40) })(p); }, frame, page)).toBe('corner');
    // (left where it was put last)
    expect(put.at(-1)).toBe('corner');
  });

  it('not off the page', () => {
    const frame = box(0, 0, 1000, 990);
    expect(placeArtPill(at({ below: box(440, 995, 560, 1025), side: box(870, 995, 990, 1025), corner: box(870, 10, 990, 40) }), frame, page)).toBe('corner');
  });
});
