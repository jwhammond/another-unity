// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LookPreview, type PreviewTransition } from './LookPreview';

const W = 640, H = 480;
type Rgba = [number, number, number, number];

/** The fake pictures by URL: a colour and a size. A URL not here fails to load. */
const PICTURES: Record<string, { rgba: Rgba; width: number; height: number }> = {
  '/red.png': { rgba: [200, 0, 0, 255], width: 640, height: 480 },
  '/blue.png': { rgba: [0, 0, 200, 255], width: 640, height: 480 },
  '/wide.png': { rgba: [0, 200, 0, 255], width: 2048, height: 960 },
};

/** Every frame put on a canvas, and every drawImage's source rect. */
let puts: Uint8ClampedArray[] = [];
let drawn: { src: string; rect: number[] }[] = [];
let now = 0;
let frames = new Map<number, FrameRequestCallback>();
let ids = 0;

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  url = '';
  set src(url: string) {
    this.url = url;
    queueMicrotask(() => {
      const p = PICTURES[url];
      if (!p) return this.onerror?.();
      this.naturalWidth = p.width;
      this.naturalHeight = p.height;
      this.onload?.();
    });
  }
}

/** A canvas that keeps one flat buffer: whole fills and whole draws only, which is all the preview does. */
function fakeContext(): unknown {
  const data = new Uint8ClampedArray(W * H * 4);
  const fill = (c: Rgba) => { for (let i = 0; i < data.length; i += 4) data.set(c, i); };
  const ctx = {
    fillStyle: '',
    cleared: 0,
    fillRect() { fill([128, 128, 128, 255]); },
    clearRect() { ctx.cleared++; fill([0, 0, 0, 0]); },
    drawImage(img: FakeImage, ...rect: number[]) { drawn.push({ src: img.url, rect: rect.slice(0, 4) }); fill(PICTURES[img.url]!.rgba); },
    getImageData: () => ({ data: data.slice(), width: W, height: H }),
    createImageData: () => ({ data: new Uint8ClampedArray(W * H * 4), width: W, height: H }),
    putImageData(px: { data: Uint8ClampedArray }) { puts.push(px.data.slice()); },
  };
  return ctx;
}

const roots: HTMLElement[] = [];
const contexts = new WeakMap<HTMLCanvasElement, unknown>();

beforeEach(() => {
  puts = [];
  drawn = [];
  now = 1000;
  frames = new Map();
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++ids, cb); return ids; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!contexts.has(this)) contexts.set(this, fakeContext());
    return contexts.get(this) as never;
  });
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => render(null, root));
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Props = Parameters<typeof LookPreview>[0];

async function mount(props: Partial<Props>, root: HTMLElement = document.body.appendChild(document.createElement('div'))): Promise<HTMLElement> {
  if (!roots.includes(root)) roots.push(root);
  await act(async () => {
    render(<LookPreview filter="none" transition={null} plate="/red.png" onDone={() => {}} {...props} />, root);
  });
  // (the plate's load, the render it brings, then the other pictures' and the start of the loop)
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(done => setTimeout(done, 0)); });
  return root;
}

/** How many times the preview's own canvas (not one off the page) has been cleared. */
const clears = (root: HTMLElement) => (contexts.get(root.querySelector('canvas')!) as { cleared: number }).cleared;

/** One animation frame, `ms` later. */
function tick(ms: number): void {
  now += ms;
  const due = [...frames.values()];
  frames.clear();
  act(() => { for (const cb of due) cb(now); });
}

const pixel = (frame: Uint8ClampedArray, x: number, y: number) => [...frame.slice((y * W + x) * 4, (y * W + x) * 4 + 4)];
const isGrey = (frame: Uint8ClampedArray) => {
  for (let i = 0; i < frame.length; i += 4) if (frame[i] !== frame[i + 1] || frame[i] !== frame[i + 2]) return false;
  return true;
};
const dissolve: PreviewTransition = { kind: 'dissolve', to: '/blue.png', doorPanel: undefined };

describe('LookPreview', () => {
  it('draws nothing for no filter and no transition', async () => {
    const root = await mount({});
    expect(root.innerHTML).toBe('');
    tick(50);
    expect(puts).toEqual([]);
  });

  it('puts grey film frames at 24 a second, and stops on unmount', async () => {
    const root = await mount({ filter: 'film' });
    const canvas = root.querySelector('canvas')!;
    expect([canvas.width, canvas.height]).toEqual([W, H]);
    tick(0);
    expect(puts).toHaveLength(1);
    expect(isGrey(puts[0]!)).toBe(true);
    // (the same film frame: nothing new)
    tick(10);
    expect(puts).toHaveLength(1);
    tick(40);
    expect(puts).toHaveLength(2);
    expect(isGrey(puts[1]!)).toBe(true);
    act(() => render(null, root));
    expect(frames.size).toBe(0);
  });

  it('clears its canvas while a new plate loads, so the last scene\'s picture is not left on it', async () => {
    const root = await mount({ filter: 'film' });
    tick(0);
    const before = clears(root);
    const shown = puts.length;
    // (the new plate asked for, its load not yet through)
    act(() => render(<LookPreview filter="film" transition={null} plate="/blue.png" onDone={() => {}} />, root));
    expect(clears(root)).toBe(before + 1);
    tick(50);
    expect(puts).toHaveLength(shown);
  });

  it('films grey where the plate fails to load', async () => {
    await mount({ filter: 'film', plate: '/missing.png' });
    tick(0);
    expect(drawn).toEqual([]);
    // (the middle of a grey 128 picture, filmed: well above black)
    expect(pixel(puts[0]!, 320, 240)[0]).toBeGreaterThan(80);
  });

  it('lays the CRT over the view', async () => {
    const root = await mount({ filter: 'crt' });
    expect(root.querySelector('.au-crt')).not.toBeNull();
    expect(root.querySelector('canvas')).toBeNull();
  });

  it('runs a dissolve to the destination for 1236 ms, then is done once', async () => {
    const onDone = vi.fn();
    await mount({ transition: dissolve, onDone });
    tick(0);
    expect(pixel(puts[0]!, 0, 0)).toEqual([200, 0, 0, 255]);
    tick(1235);
    expect(puts).toHaveLength(2);
    expect(onDone).not.toHaveBeenCalled();
    tick(1);
    expect(puts).toHaveLength(3);
    expect(pixel(puts[2]!, 0, 0)).toEqual([0, 0, 200, 255]);
    expect(onDone).toHaveBeenCalledTimes(1);
    tick(100);
    expect(puts).toHaveLength(3);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('starts the transition again when it is previewed again', async () => {
    const onDone = vi.fn();
    const root = await mount({ transition: { ...dissolve, run: 1 }, onDone });
    tick(0);
    tick(1000);
    await mount({ transition: { ...dissolve, run: 2 }, onDone }, root);
    tick(0);
    // (from the start: all of it the scene being left)
    const restarted = puts.at(-1)!;
    expect(restarted.every((v, i) => v === [200, 0, 0, 255][i % 4])).toBe(true);
    tick(1235);
    expect(onDone).not.toHaveBeenCalled();
    tick(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('shows grey for a destination with no picture', async () => {
    await mount({ transition: { ...dissolve, to: undefined } });
    tick(0);
    tick(1236);
    expect(pixel(puts.at(-1)!, 5, 5)).toEqual([128, 128, 128, 255]);
  });

  it('films each side by its own filter', async () => {
    await mount({ transition: { ...dissolve, toFilter: 'film' } });
    tick(0);
    expect(pixel(puts[0]!, 0, 0)).toEqual([200, 0, 0, 255]);
    tick(1236);
    expect(isGrey(puts.at(-1)!)).toBe(true);
  });

  it('closes the doors with the panel of the scene being left, or plain ones', async () => {
    await mount({ transition: { kind: 'doors', to: '/blue.png', doorPanel: '/wide.png' } });
    tick(0);
    tick(700);
    expect(pixel(puts.at(-1)!, 5, 5)).toEqual([0, 200, 0, 255]);
    puts = [];
    await mount({ transition: { kind: 'doors', to: '/blue.png', doorPanel: undefined } });
    tick(0);
    tick(700);
    expect(pixel(puts.at(-1)!, 5, 5)).toEqual([0x2a, 0x2a, 0x2e, 255]);
  });

  it('covers the 640 view a wide scene is scrolled to, and shows the destination from its left', async () => {
    // (a 1024 scene's plate at twice the size, scrolled 100 columns; the destination is as wide)
    const root = await mount({ plate: '/wide.png', width: 1024, x: 100, transition: { kind: 'fade', to: '/wide.png', toWidth: 1024, doorPanel: undefined } });
    const view = root.querySelector<HTMLElement>('.scene-look')!;
    expect(view.style.left).toBe(`${(100 / 1024) * 100}%`);
    expect(view.style.width).toBe(`${(640 / 1024) * 100}%`);
    // (outlined, so the plain picture beside it doesn't read as a bug; a 640 scene's look is the whole canvas, not outlined)
    expect(view.classList.contains('wide')).toBe(true);
    tick(0);
    expect(drawn.map(d => d.rect)).toEqual([[200, 0, 1280, 960], [0, 0, 1280, 960]]);
    const narrow = await mount({ filter: 'film' });
    expect(narrow.querySelector('.scene-look')!.classList.contains('wide')).toBe(false);
  });
});
