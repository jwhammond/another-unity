// SPDX-License-Identifier: GPL-3.0-or-later
import { readSettings, withArtChoice, writeSettings, type Settings } from './settings';

/** The admin console's sounds (phase4_rest.md §6.2): rgcd as it opens, beep7 a button, beep14 a sound bar, softbop a toggle. */
export type ConsoleSound = 'rgcd' | 'beep7' | 'beep14' | 'softbop';

/** Each console sound's name in presentation.yaml's `shipSounds` (the lifter's SHIP_SOUNDS): beep7 and softbop are the ship screens' own. */
export const CONSOLE_SOUNDS: Readonly<Record<ConsoleSound, string>> = { rgcd: 'adminOpen', beep7: 'shipBeep', beep14: 'adminLevel', softbop: 'shipSoftbop' };

/**
 * What the admin PADD (Plan 32) asks of the session: the settings record, applied at once, and the console being open, which stops the
 * game (the original's admin menu stops the clock and pauses the music: phase4_rest.md §6.2, §9).
 */
export interface SettingsPort {
  get(): Settings;
  /**
   * Applies at once, and keeps the record, less any field a URL parameter set for this page load. A change of art set may answer
   * 'reloading' (the page reloads to show it) or 'later' (kept for the next start).
   */
  set(change: Partial<Settings>): 'reloading' | 'later' | void;
  /**
   * After a set that answered 'reloading': true as the page goes, or false when it stays (the game couldn't be written down first), and
   * the change is kept for the next start, as a 'later' one is.
   */
  reloaded?(): Promise<boolean>;
  /** The game has the original's own pictures published, so ART offers ORIGINAL (Plan 36); undefined is false. */
  originalArt?: boolean;
  /** Only while no team is away (metaengine.cpp:84-86). */
  canChangeDifficulty(): boolean;
  adminOpen(): boolean;
  /** False, and nothing opens, while a warp is pending (the original's callers refuse with -1: phase4_rest.md §6.1). */
  openAdmin(): boolean;
  closeAdmin(): void;
  /** One of the console's sounds, at `level` (0..1) of its bus where given. */
  sound(name: ConsoleSound, level?: number): void;
  /** The game is over: the original's game-failure screen opens the console with no SAVE and no RESUME (phase4_rest.md §6.1). */
  gameOver(): boolean;
  /** NEW's YES: a new game (the original loads its restart point, savegame.0). */
  newGame(): Promise<void>;
  /** QUIT's YES: the game ends as the original's quit does, with the credits and then the title (result 0x20fe: game over 0x20). */
  quit(): Promise<void>;
}

/**
 * The fields a URL parameter gives for this page load (`?difficulty=`, `?art=`, `?artset=`): applied, never written back. The one
 * exception is the art set: a change to the art is the player's own choice of set, which is kept, and `?artset=` stops applying.
 */
export type SettingsOverrides = Partial<Pick<Settings, 'difficulty' | 'art' | 'artSet'>>;

type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** The page's localStorage, or none where the browser refuses it (the settings then last for the page). */
export function pageStorage(): SettingsStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The settings in force: the stored record (settings.ts readSettings) with this load's URL overrides over it. A change is checked as a
 * stored record is, and written back whole, from what is stored, with the overridden fields left as
 * the player last kept them (Plan 32 Review Focus 1: readSettings folds in the legacy keys only while there is no record).
 */
export class SettingsRecord {
  private current: Settings;
  private readonly overrides: SettingsOverrides;

  constructor(private readonly storage: () => SettingsStorage | undefined, overrides: SettingsOverrides = {}) {
    this.overrides = { ...overrides };
    this.current = { ...readSettings(storage()), ...overrides };
  }

  /** The settings in force (not to be changed: `change` does that). */
  get now(): Readonly<Settings> {
    return this.current;
  }

  /** Takes a change, returning the settings now in force; the stored record changes only for the fields not overridden. */
  change(asked: Partial<Settings>): Readonly<Settings> {
    // (the first choice of ORIGINAL turns the CRT filter on with it)
    const change = withArtChoice(this.current, asked);
    // (checked as a stored record is: a level clamped to 0..1, a value that is not one of the field's its default)
    const next = readSettings({ getItem: () => JSON.stringify({ ...this.current, ...change }) });
    this.current = next;
    // (an ART press chooses the set: it is kept for the page the art set's reload brings up, which has no ?artset=, Plan 36 R9)
    const choosesSet = 'art' in change || 'artSet' in change;
    if (choosesSet) delete this.overrides.artSet;
    const kept = [...Object.keys(change), ...(choosesSet ? ['artSet'] : [])]
      .filter((k, i, all) => all.indexOf(k) === i && k in next && !(k in this.overrides)) as (keyof Settings)[];
    if (kept.length > 0) {
      const storage = this.storage();
      const stored = readSettings(storage) as unknown as Record<keyof Settings, unknown>;
      for (const key of kept) stored[key] = next[key];
      writeSettings(storage, stored as unknown as Settings);
    }
    return next;
  }
}
