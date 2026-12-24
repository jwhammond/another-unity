// SPDX-License-Identifier: GPL-3.0-or-later
// The page's reloads into Continue: the game is written down by the autosave first.

/** What a reload needs of the autosave: a write now, answering whether it was made. */
export interface Flushable {
  flush(): Promise<boolean>;
}

/**
 * The art set's reload (Plan 36): only once the game is written down, so the switch never loses the player's progress. Otherwise the page
 * stays, says why in the console, and answers false (the new set is kept for the next start).
 */
export async function reloadWhenWritten(autosave: Flushable | null, reload: () => void, warn: (m: string) => void = m => console.warn(m)): Promise<boolean> {
  const written = (await autosave?.flush()) ?? false;
  if (!written) {
    warn('The game could not be written down just now, so the page stays: the new art set shows when the game next starts.');
    return false;
  }
  reload();
  return true;
}

/**
 * A lost WebGL context's reload: the game written down first if it can be, waited for at most `cap` ms, and then the page reloads either
 * way (with no context it is of no more use).
 */
export async function reloadAfterFlush(autosave: Flushable | null, reload: () => void, cap: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>(resolve => { timer = setTimeout(resolve, cap); });
  await Promise.race([autosave?.flush().catch(() => false), late]);
  clearTimeout(timer);
  reload();
}
