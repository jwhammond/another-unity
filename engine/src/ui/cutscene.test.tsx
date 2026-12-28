// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { CutsceneOverlay, fadeStyle } from './cutscene';
import type { CutsceneView } from './store';

const roots: HTMLElement[] = [];

function mount(view: CutsceneView | null): HTMLElement {
  const root = document.body.appendChild(document.createElement('div'));
  roots.push(root);
  act(() => render(<CutsceneOverlay view={view} />, root));
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => render(null, root));
  document.body.innerHTML = '';
});

describe('the cutscene overlay', () => {
  it('draws the caption, the card and the fade', () => {
    const root = mount({ caption: { text: 'Stardate', style: 'serial' }, card: null, fade: { colour: 'black', opacity: 1, seconds: 0.5 } });
    expect(root.querySelector('[role=status]')!.textContent).toBe('Stardate');
    expect(root.querySelector('.au-caption')!.getAttribute('data-style')).toBe('serial');
    expect(root.querySelector('.au-card')).toBeNull();
    const fade = root.querySelector<HTMLElement>('.au-fade')!;
    expect(fade.getAttribute('aria-hidden')).toBe('true');
    expect(fade.style.opacity).toBe('1');
    expect(fadeStyle({ colour: 'black', opacity: 1, seconds: 0.5 })).toEqual({ background: '#000', opacity: '1', transition: 'opacity 0.5s linear' });
    expect(fadeStyle(null).opacity).toBe('0');
  });

  it('draws a fade the cutscene starts with clear first, so it has something to fade from', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    roots.push(root);
    const reads: string[] = [];
    const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        reads.push(this.style.opacity);
        return 0;
      },
    });
    try {
      // (no act: the first commit, and its layout effect, before the render that effect asks for)
      render(<CutsceneOverlay view={{ caption: null, card: null, fade: { colour: 'white', opacity: 1, seconds: 2 } }} />, root);
      const fade = root.querySelector<HTMLElement>('.au-fade')!;
      expect([fade.style.opacity, fade.style.transition]).toEqual(['0', 'none']);
      // (laid out while still clear)
      expect(reads).toEqual(['0']);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect([fade.style.opacity, fade.style.background, fade.style.transition]).toEqual(['1', '#fff', 'opacity 2s linear']);
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth);
    }
  });

  it('draws a card full frame, a line to each row', () => {
    const root = mount({ caption: null, card: { lines: ['Chapter One', 'The Borg'], style: 'plain' }, fade: null });
    const card = root.querySelector('.au-card')!;
    expect(card.getAttribute('data-style')).toBe('plain');
    expect([...card.querySelectorAll('.au-card-line')].map(l => l.textContent)).toEqual(['Chapter One', 'The Borg']);
    expect(root.querySelector('.au-caption')).toBeNull();
  });

  it('fades to clear from the colour it had, and to white', () => {
    expect(fadeStyle({ colour: 'white', opacity: 0, seconds: 2 })).toEqual({ background: '#fff', opacity: '0', transition: 'opacity 2s linear' });
    expect(fadeStyle({ colour: 'white', opacity: 1, seconds: 0 })).toEqual({ background: '#fff', opacity: '1', transition: 'none' });
  });

  it('draws nothing with no cutscene playing', () => {
    expect(mount(null).innerHTML).toBe('');
  });
});
