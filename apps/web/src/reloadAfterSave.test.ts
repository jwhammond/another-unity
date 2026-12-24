// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadAfterFlush, reloadWhenWritten } from './reloadAfterSave';

/** A made-up autosave whose flush answers when told to. */
function autosave() {
  let answer: (written: boolean) => void = () => {};
  const flushes = vi.fn(() => new Promise<boolean>(resolve => { answer = resolve; }));
  return { flush: flushes, flushes, answer: (written: boolean) => answer(written) };
}

describe('reloadWhenWritten (the art set\'s reload, Plan 36)', () => {
  it('reloads only once the game is written down', async () => {
    const a = autosave();
    const reload = vi.fn();
    const going = reloadWhenWritten(a, reload, () => {});
    expect(a.flushes).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(reload).not.toHaveBeenCalled();
    a.answer(true);
    await expect(going).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a game that could not be written down stays, and says why', async () => {
    const a = autosave();
    const reload = vi.fn();
    const warn = vi.fn();
    const going = reloadWhenWritten(a, reload, warn);
    a.answer(false);
    await expect(going).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    // (no autosave at all: the same)
    await expect(reloadWhenWritten(null, reload, warn)).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('reloadAfterFlush (a lost context\'s reload)', () => {
  afterEach(() => vi.useRealTimers());

  it('reloads once the flush settles, written or not', async () => {
    for (const written of [true, false]) {
      const a = autosave();
      const reload = vi.fn();
      const done = reloadAfterFlush(a, reload, 3000);
      await Promise.resolve();
      expect(reload).not.toHaveBeenCalled();
      a.answer(written);
      await done;
      expect(reload).toHaveBeenCalledTimes(1);
    }
  });

  it('reloads anyway when the flush takes too long, or there is no autosave', async () => {
    vi.useFakeTimers();
    const a = autosave();
    const reload = vi.fn();
    const done = reloadAfterFlush(a, reload, 3000);
    await vi.advanceTimersByTimeAsync(2999);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
    // (the flush answering late reloads no second time)
    a.answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledTimes(1);
    const bare = vi.fn();
    await reloadAfterFlush(null, bare, 3000);
    expect(bare).toHaveBeenCalledTimes(1);
  });
});
