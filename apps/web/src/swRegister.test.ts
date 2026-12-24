// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSettings, SETTINGS_KEY, startingArtSet } from '../../../engine/src/web/settings';
import { activateWaiting, cacheAll, keptArtSet, onUpdating, registerServiceWorker } from './swRegister';

// A page already controlled by a worker, with a newer one waiting.
function stub() {
  const postMessage = vi.fn();
  const reg = { waiting: { postMessage }, active: null };
  vi.stubGlobal('navigator', {
    serviceWorker: { controller: {}, addEventListener: vi.fn(), register: vi.fn(async () => reg), ready: Promise.resolve(reg) },
    storage: { persist: async () => true, persisted: async () => true },
  });
  vi.stubGlobal('isSecureContext', true);
  return postMessage;
}
beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('registerServiceWorker', () => {
  it('the game page tells a waiting worker to skip waiting', async () => {
    const post = stub();
    await registerServiceWorker();
    expect(post).toHaveBeenCalledWith({ type: 'skip' });
  });
  it('a site page registers without activating a waiting worker', async () => {
    const post = stub();
    await registerServiceWorker({ activate: false });
    expect(navigator.serviceWorker.register).toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('activateWaiting', () => {
  it('tells the waiting worker to take over and shows Updating…; with none waiting it does nothing', () => {
    const postMessage = vi.fn();
    const updating = vi.fn();
    onUpdating(updating);
    expect(activateWaiting({ waiting: null })).toBe(false);
    expect(activateWaiting({ waiting: { postMessage } as unknown as ServiceWorker })).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: 'skip' });
    expect(updating).toHaveBeenCalled();
  });
});

describe('cacheAll', () => {
  it('also downloads the sealed files no other list has, once each', async () => {
    stub();
    const manifest = {
      version: 'v', shell: [], data: ['/assets/a-ab12.json', '/assets/s-ab12.json'],
      assets: [{ url: '/assets/b-ab12.webp', size: 10 }], sealed: ['/assets/s-ab12.json', '/assets/c-ab12.rgb'],
    };
    const fetched: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/au-manifest.json') return new Response(JSON.stringify(manifest));
      fetched.push(url);
      return new Response('x');
    }));
    const p = await cacheAll();
    expect(fetched.sort()).toEqual(['/assets/a-ab12.json', '/assets/b-ab12.webp', '/assets/c-ab12.rgb', '/assets/s-ab12.json']);
    expect(p.total).toBe(4);
    expect(p.done).toBe(4);
  });
});

describe('cacheAll and the art sets (Plan 36)', () => {
  const manifest = {
    version: 'v', shell: [], data: ['/assets/a-ab12.json'],
    assets: [{ url: '/assets/r-ab12.webp', size: 10 }, { url: '/assets/o-ab12.webp', size: 10 }],
    sealed: ['/assets/r-ab12.webp', '/assets/o-ab12.webp', '/assets/p-ab12.webp'], original: ['/assets/o-ab12.webp', '/assets/p-ab12.webp'],
  };
  function fetches(): string[] {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/au-manifest.json') return new Response(JSON.stringify(manifest));
      fetched.push(url);
      return new Response('x');
    }));
    return fetched;
  }

  it('cacheAll skips the original set in REPAINTED', async () => {
    stub();
    const fetched = fetches();
    const p = await cacheAll(undefined, 'repainted');
    expect(fetched.sort()).toEqual(['/assets/a-ab12.json', '/assets/r-ab12.webp']);
    expect([p.total, p.totalBytes]).toEqual([2, 10]);
  });
  it('takes the original set in ORIGINAL', async () => {
    stub();
    const fetched = fetches();
    await cacheAll(undefined, 'original');
    expect(fetched.sort()).toEqual(['/assets/a-ab12.json', '/assets/o-ab12.webp', '/assets/p-ab12.webp', '/assets/r-ab12.webp']);
  });
  it('uses the kept set when given none', async () => {
    stub();
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null });
    let fetched = fetches();
    await cacheAll();
    expect(fetched).not.toContain('/assets/o-ab12.webp');
    kept.set('au.settings', JSON.stringify({ artSet: 'original' }));
    fetched = fetches();
    await cacheAll();
    expect(fetched).toContain('/assets/o-ab12.webp');
  });
  it('keptArtSet reads the record as the engine does: the set a page without parameters starts', () => {
    const texts = [null, '', 'not json', '[]', '{}', '{"artSet":"original"}', '{"artSet":"repainted"}', '{"artSet":"ORIGINAL"}', '{"artSet":1}',
      '{"art":false,"artSet":"original"}', '{"art":true,"artSet":"original"}', '{"art":"no","artSet":"original"}', '{"art":0,"artSet":"original"}'];
    for (const text of texts) {
      const storage = { getItem: (key: string) => (key === SETTINGS_KEY ? text : null) };
      expect(keptArtSet(storage), String(text)).toBe(startingArtSet(readSettings(storage)));
    }
    // (the art off: the original's pictures aren't downloaded)
    expect(keptArtSet({ getItem: () => '{"art":false,"artSet":"original"}' })).toBe('repainted');
  });
});
