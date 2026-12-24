// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { KEY_MAP } from '../view/combat/controls';
import { BINDABLE_ACTIONS, DEFAULT_KEYS } from '../view/combat/bindings';
import { artWord, barSegments, DEFAULT_SETTINGS, levelFromBar, needsArtReload, nextArt, readSettings, SETTINGS_KEY, startingArtSet, withArtChoice, writeSettings } from './settings';
import { SettingsRecord } from './settingsPort';

const store = (o: Record<string, string>) => ({ getItem: (k: string) => o[k] ?? null });

describe('settings', () => {
  it('missing or broken storage gives the defaults', () => {
    expect(readSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(readSettings(store({}))).toEqual(DEFAULT_SETTINGS);
    expect(readSettings(store({ [SETTINGS_KEY]: '{nope' }))).toEqual(DEFAULT_SETTINGS);
    expect(readSettings({ getItem: () => { throw new Error('denied'); } })).toEqual(DEFAULT_SETTINGS);
  });

  it('unknown values fall back field by field', () => {
    const s = readSettings(store({ [SETTINGS_KEY]: JSON.stringify({ master: 'x', music: 0.25, difficulty: 7, combat: { stars: false, detail: 'ultra' }, keys: { pause: 'o', stop: 3 } }) }));
    expect(s.master).toBe(0.5);
    expect(s.music).toBe(0.25);
    expect(s.difficulty).toBe(1);
    expect(s.combat).toEqual({ stars: false, resolution: 1, radar: true, detail: 'high' });
    expect(s.keys.pause).toBe('o');
    expect(s.keys.stop).toBe('Enter');
    expect(readSettings(store({ [SETTINGS_KEY]: JSON.stringify({ keys: { pause: 'x'.repeat(17), stop: '', phasers: 'g' } }) })).keys)
      .toEqual({ ...DEFAULT_KEYS, phasers: 'g' });
  });

  describe('stored key bindings', () => {
    const read = (keys: Record<string, unknown>) => readSettings(store({ [SETTINGS_KEY]: JSON.stringify({ keys }) })).keys;
    it('normalises a letter to lower case', () => {
      expect(read({ phasers: 'K' })).toEqual({ ...DEFAULT_KEYS, phasers: 'k' });
    });
    it('sends the later of two actions with one key back to its default', () => {
      expect(read({ pitchDown: 'k', pitchUp: 'K' })).toEqual({ ...DEFAULT_KEYS, pitchDown: 'k' });
    });
    it('sends an action back to its default for a fixed key, a view or orbit key, or the browser\'s own', () => {
      expect(read({ phasers: 'F1', torpedoes: 'Escape', stop: '3', pause: '0', fireBoth: 'F5', cycleSpeed: 'F12', zoomIn: 'F6' })).toEqual(DEFAULT_KEYS);
    });
    it('leaves no duplicate when a default clashes with an earlier action\'s key', () => {
      // (torpedoes is bound to the Enter that stop has by default, and stop is stored as itself)
      const keys = read({ torpedoes: 'Enter' });
      expect(new Set(Object.values(keys)).size).toBe(Object.values(keys).length);
    });
  });

  it('the legacy keys are folded in once', () => {
    const legacy = { 'au.difficulty': '2', 'au.combatAssists': JSON.stringify({ difficulty: 'story', speed: 4 }), 'au.hotspotLabels': '1' };
    const s = readSettings(store(legacy));
    expect(s.difficulty).toBe(2);
    expect(s.assists).toEqual({ difficulty: 'story', speed: 4 });
    expect(s.hotspots).toBe(true);
    // once a record exists the legacy keys no longer count
    expect(readSettings(store({ ...legacy, [SETTINGS_KEY]: '{}' }))).toEqual(DEFAULT_SETTINGS);
  });

  it('levelFromBar matches the original', () => {
    expect(levelFromBar(244)).toBe(0);
    expect(levelFromBar(82)).toBe(1);
    expect(levelFromBar(70)).toBe(1);
    expect(levelFromBar(244 - (799 * 162) / 0x7fff)).toBe(0);
    expect(levelFromBar(163)).toBeCloseTo(81 / 162, 2);
  });

  it('barSegments counts the lit segments of 27', () => {
    expect(barSegments(0)).toBe(0);
    expect(barSegments(1)).toBe(27);
    expect(barSegments(0.5)).toBe(14);
    // a step boundary: the segment at y = 81 + 6 * 2 = 93 is lit from an edge of 93 down, dark above it
    expect(barSegments((240 - 92.5) / 162)).toBe(25);
    expect(barSegments((240 - 93.5) / 162)).toBe(24);
    expect(barSegments(levelFromBar(244))).toBe(0);
  });

  it('a write round-trips', () => {
    const o: Record<string, string> = {};
    const s = { ...DEFAULT_SETTINGS, master: 0.8, hotspots: true, difficulty: 2 as const, keys: { ...DEFAULT_KEYS, pause: 'o' } };
    writeSettings({ setItem: (k, v) => { o[k] = v; } }, s);
    expect(readSettings(store(o))).toEqual(s);
    expect(() => writeSettings(undefined, s)).not.toThrow();
  });

  it('every default key is one KEY_MAP gives that action', () => {
    for (const a of BINDABLE_ACTIONS) expect(KEY_MAP[DEFAULT_KEYS[a]], a).toBe(a);
  });

  it('a settings record without threeD reads as on, its other fields kept', () => {
    const old = { master: 0.8, voices: 0.4, music: 0.3, text: false, art: false, hotspots: true, movies: false, difficulty: 2, combat: { stars: false, resolution: 2, radar: false, detail: 'low' }, keys: { pause: 'o' } };
    const s = readSettings(store({ [SETTINGS_KEY]: JSON.stringify(old) }));
    expect(DEFAULT_SETTINGS.threeD).toBe(true);
    expect(s).toEqual({ ...DEFAULT_SETTINGS, ...old, assists: DEFAULT_SETTINGS.assists, keys: { ...DEFAULT_KEYS, pause: 'o' }, threeD: true });
    // (and a broken one is on too)
    expect(readSettings(store({ [SETTINGS_KEY]: JSON.stringify({ ...old, threeD: 'yes' }) })).threeD).toBe(true);
  });

  it('threeD round-trips', () => {
    const o: Record<string, string> = {};
    const s = { ...DEFAULT_SETTINGS, threeD: false };
    writeSettings({ setItem: (k, v) => { o[k] = v; } }, s);
    expect(readSettings(store(o))).toEqual(s);
    expect(readSettings(store(o)).threeD).toBe(false);
  });

  it('reads artSet and crt, defaulting to repainted and off', () => {
    const read = (o: Record<string, unknown>) => {
      const { artSet, crt } = readSettings(store({ [SETTINGS_KEY]: JSON.stringify(o) }));
      return { artSet, crt };
    };
    expect(read({})).toEqual({ artSet: 'repainted', crt: false });
    expect(read({ artSet: 'original', crt: true })).toEqual({ artSet: 'original', crt: true });
    expect(read({ artSet: 'bogus', crt: 'yes' })).toEqual({ artSet: 'repainted', crt: false });
  });

  it('artWord names the three states', () => {
    expect(artWord({ art: true, artSet: 'repainted' })).toBe('REPAINTED');
    expect(artWord({ art: true, artSet: 'original' })).toBe('ORIGINAL');
    expect(artWord({ art: false, artSet: 'original' })).toBe('OFF');
  });

  it('nextArt cycles REPAINTED, ORIGINAL, OFF', () => {
    expect(nextArt({ art: true, artSet: 'repainted' }, true)).toEqual({ art: true, artSet: 'original' });
    expect(nextArt({ art: true, artSet: 'original' }, true)).toEqual({ art: false, artSet: 'original' });
    expect(nextArt({ art: false, artSet: 'original' }, true)).toEqual({ art: true, artSet: 'repainted' });
    // (a game without the original art skips it)
    expect(nextArt({ art: true, artSet: 'repainted' }, false)).toEqual({ art: false, artSet: 'repainted' });
  });

  it('needsArtReload only when the art is on and the set differs', () => {
    expect(needsArtReload({ art: true, artSet: 'original' }, 'repainted')).toBe(true);
    expect(needsArtReload({ art: false, artSet: 'original' }, 'repainted')).toBe(false);
    expect(needsArtReload({ art: true, artSet: 'repainted' }, 'repainted')).toBe(false);
  });

  it('startingArtSet: ?artset= where given, else the kept set with the art on, else REPAINTED', () => {
    expect(startingArtSet({ art: true, artSet: 'original' })).toBe('original');
    expect(startingArtSet({ art: true, artSet: 'repainted' })).toBe('repainted');
    // (the art off, kept or by ?art=0: no use for the original's pictures)
    expect(startingArtSet({ art: false, artSet: 'original' })).toBe('repainted');
    expect(startingArtSet({ art: true, artSet: 'original' }, undefined, true)).toBe('repainted');
    // (?art=1 over a record with the art off)
    expect(startingArtSet({ art: false, artSet: 'original' }, undefined, false)).toBe('original');
    // (?artset= is taken as asked, the art on or off)
    expect(startingArtSet({ art: false, artSet: 'repainted' }, 'original')).toBe('original');
    expect(startingArtSet({ art: true, artSet: 'original' }, 'repainted', true)).toBe('repainted');
  });

  it('?artset overrides for one load and is not written back by another change', () => {
    const o: Record<string, string> = { [SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_SETTINGS, artSet: 'repainted' }) };
    const storage = { getItem: (k: string) => o[k] ?? null, setItem: (k: string, v: string) => { o[k] = v; } };
    const record = new SettingsRecord(() => storage, { artSet: 'original' });
    expect(record.now.artSet).toBe('original');
    record.change({ crt: true });
    expect(record.now.artSet).toBe('original');
    expect(JSON.parse(o[SETTINGS_KEY]!)).toMatchObject({ artSet: 'repainted', crt: true });
  });

  it('an ART press is kept over ?artset, which stops applying (Plan 36 R9)', () => {
    const o: Record<string, string> = { [SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_SETTINGS, artSet: 'repainted' }) };
    const storage = { getItem: (k: string) => o[k] ?? null, setItem: (k: string, v: string) => { o[k] = v; } };
    const record = new SettingsRecord(() => storage, { artSet: 'original' });
    record.change({ art: true, artSet: 'repainted' });
    expect([record.now.artSet, JSON.parse(o[SETTINGS_KEY]!).artSet]).toEqual(['repainted', 'repainted']);
    record.change({ artSet: 'original' });
    expect([record.now.artSet, JSON.parse(o[SETTINGS_KEY]!).artSet]).toEqual(['original', 'original']);
    // (and from then on it is the record's like any other field)
    record.change({ crt: true });
    expect(JSON.parse(o[SETTINGS_KEY]!)).toMatchObject({ artSet: 'original', crt: true });
  });

  it('an ART press keeps ?art= unwritten while it keeps the set', () => {
    const o: Record<string, string> = { [SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_SETTINGS, art: true, artSet: 'repainted' }) };
    const storage = { getItem: (k: string) => o[k] ?? null, setItem: (k: string, v: string) => { o[k] = v; } };
    const record = new SettingsRecord(() => storage, { art: false });
    record.change({ art: true, artSet: 'original' });
    expect(JSON.parse(o[SETTINGS_KEY]!)).toMatchObject({ art: true, artSet: 'original' });
    record.change({ art: false, artSet: 'original' });
    expect(JSON.parse(o[SETTINGS_KEY]!)).toMatchObject({ art: true, artSet: 'original' });
  });

  describe('the first choice of ORIGINAL turns the CRT filter on', () => {
    const fresh = { art: true, artSet: 'repainted' as const, originalChosen: false };
    it('turns it on, and remembers the choice was made', () => {
      expect(withArtChoice(fresh, { art: true, artSet: 'original' })).toEqual({ art: true, artSet: 'original', crt: true, originalChosen: true });
      // (from OFF too, and by naming only the set while the art is on)
      expect(withArtChoice({ ...fresh, art: false }, { art: true, artSet: 'original' })).toMatchObject({ crt: true });
      expect(withArtChoice(fresh, { artSet: 'original' })).toMatchObject({ crt: true });
    });
    it('leaves the filter alone after the first time, and for anything but choosing ORIGINAL', () => {
      expect(withArtChoice({ ...fresh, originalChosen: true }, { art: true, artSet: 'original' })).toEqual({ art: true, artSet: 'original' });
      expect(withArtChoice(fresh, { art: true, artSet: 'repainted' })).toEqual({ art: true, artSet: 'repainted' });
      expect(withArtChoice(fresh, { art: false, artSet: 'original' })).toEqual({ art: false, artSet: 'original' });
      expect(withArtChoice({ ...fresh, artSet: 'original' }, { master: 0.3 })).toEqual({ master: 0.3 });
    });
    it('a filter set in the same change wins', () => {
      expect(withArtChoice(fresh, { art: true, artSet: 'original', crt: false })).toEqual({ art: true, artSet: 'original', crt: false, originalChosen: true });
    });
    it('the record applies it, keeps it, and then keeps the player\'s own filter setting', () => {
      const o: Record<string, string> = { [SETTINGS_KEY]: JSON.stringify(DEFAULT_SETTINGS) };
      const storage = { getItem: (k: string) => o[k] ?? null, setItem: (k: string, v: string) => { o[k] = v; } };
      const record = new SettingsRecord(() => storage);
      record.change({ art: true, artSet: 'original' });
      expect(record.now.crt).toBe(true);
      expect(JSON.parse(o[SETTINGS_KEY]!)).toMatchObject({ artSet: 'original', crt: true, originalChosen: true });
      record.change({ crt: false });
      record.change({ art: true, artSet: 'repainted' });
      record.change({ art: true, artSet: 'original' });
      expect(record.now.crt).toBe(false);
      expect(JSON.parse(o[SETTINGS_KEY]!)).toMatchObject({ crt: false });
    });
    it('?artset=original is not a choice: the filter stays off', () => {
      const o: Record<string, string> = { [SETTINGS_KEY]: JSON.stringify(DEFAULT_SETTINGS) };
      const storage = { getItem: (k: string) => o[k] ?? null, setItem: (k: string, v: string) => { o[k] = v; } };
      const record = new SettingsRecord(() => storage, { artSet: 'original' });
      expect(record.now.crt).toBe(false);
      record.change({ master: 0.2 });
      expect(record.now.crt).toBe(false);
    });
  });
});
