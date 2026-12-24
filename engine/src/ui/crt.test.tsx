// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CrtOverlay, crtRows } from './crt';

const roots: HTMLElement[] = [];

function mount(on: boolean): HTMLElement {
  const root = document.body.appendChild(document.createElement('div'));
  roots.push(root);
  act(() => render(<CrtOverlay on={on} />, root));
  return root;
}

const rows = (root: HTMLElement) => root.querySelector<HTMLElement>('.au-crt')!.style.getPropertyValue('--au-crt-rows');

afterEach(() => {
  for (const root of roots.splice(0)) act(() => render(null, root));
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the CRT overlay', () => {
  it('crtRows keeps lines at least 3 device pixels', () => {
    expect([crtRows(1440), crtRows(1439), crtRows(600)]).toEqual([480, 240, 240]);
  });

  it('renders nothing when off', () => {
    expect(mount(false).querySelector('.au-crt')).toBeNull();
  });

  it('renders a pass-through overlay when on', () => {
    // (no ResizeObserver: the overlay is drawn all the same)
    vi.stubGlobal('ResizeObserver', undefined);
    const root = mount(true);
    expect(root.querySelector('.au-crt')?.getAttribute('aria-hidden')).toBe('true');
    expect(rows(root)).toBe('240');
  });

  it("follows its parent's height in device pixels", () => {
    let resized = () => {};
    const watched: Element[] = [];
    let disconnected = false;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback; }
      observe(el: Element) { watched.push(el); }
      disconnect() { disconnected = true; }
    });
    vi.stubGlobal('devicePixelRatio', 2);
    const root = mount(true);
    expect(watched).toEqual([root]);
    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 720 });
    act(() => resized());
    expect(rows(root)).toBe('480');
    expect(root.querySelector<HTMLElement>('.au-crt')!.style.getPropertyValue('--au-dpr')).toBe('2');
    act(() => render(<CrtOverlay on={false} />, root));
    expect(disconnected).toBe(true);
  });
});
