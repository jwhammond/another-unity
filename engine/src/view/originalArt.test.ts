// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify } from 'yaml';
import { AssetIndex } from './assets';
import { artSetParam, ORIGINAL_PRESENTATION, originalArtText, startingArt, withArtSet, withOriginalArt } from './originalArt';
import { parsePresentation, type GamePackage } from './package';
import { VoiceTable } from './voices';

const MASK = { object: 'door', image: 'art/rooms/w/s01/mask.door.webp', rect: [1, 2, 3, 4], depth: 50 };

/** A small presentation with one of each kind of art entry, repainted. */
const MAIN = parsePresentation(stringify({
  music: { room: 'hum' },
  art: {
    rooms: {
      r1: { plate: 'art/rooms/w/s01/plate.webp', depth: 'art/rooms/w/s01/depth.webp', normal: 'art/rooms/w/s01/normal.webp', masks: [MASK] },
      r2: { plate: 'art/rooms/w/s02/plate.webp', depth: 'art/rooms/w/s02/depth.webp' },
    },
    cards: { picard: { image: 'art/cards/picard/card.webp', pixelHeight: 60 }, data: { image: 'art/cards/data/card.webp' } },
    portraits: { picard: 'art/portraits/picard.webp', data: 'art/portraits/data.webp' },
    icons: { tricorder: 'art/icons/tricorder.webp', phaser: 'art/icons/phaser.webp' },
    panel: { scale: 4, sprites: { panel: 'art/panel/panel.webp' } },
    cursors: { scale: 4, sprites: { look: 'art/cursors/look.webp' }, hotspots: { look: [1, 1] } },
    admin: { scale: 4, frames: ['art/admin/frame0.webp'], buttons: {}, final: 'art/admin/final.webp', settings: 'art/admin/s.webp', settingsLit: 'art/admin/sl.webp', hd: { frame0: 'art/admin/hd/frame0.webp' } },
    space: { kinds: { 0: 'art/space/kind0.pack' } },
    ship: {
      bridge: { plate: 'art/ship/bridge/plate.webp', areas: { chair: [10, 20, 30, 40] } },
      viewscreen: { plate: 'art/ship/viewscreen/plate.webp', hails: { a: { image: 'art/ship/hail/a.webp', scale: 4, at: [1, 2] }, b: { image: 'art/ship/hail/b.webp', scale: 4, at: [3, 4] } } },
    },
  },
}));

const ORIGINAL = stringify({
  art: {
    rooms: { r1: { plate: 'art/original/rooms/w/s01/plate.webp', masks: [] } },
    cards: { picard: { image: 'art/original/cards/picard/card.webp', pixelHeight: 60 } },
    portraits: { picard: 'art/original/portraits/picard.webp' },
    icons: { tricorder: 'art/original/icons/tricorder.webp' },
    ship: {
      bridge: { plate: 'art/original/ship/bridge/plate.webp' },
      viewscreen: { hails: { a: { image: 'art/original/ship/hail/a.webp', scale: 1, at: [1, 2] } } },
    },
  },
});

describe('withOriginalArt', () => {
  const art = withOriginalArt(MAIN, ORIGINAL).art;

  it('a room\'s original entry replaces it whole', () => {
    expect(art.rooms.r1).toEqual({ plate: 'art/original/rooms/w/s01/plate.webp', masks: [] });
    expect(art.rooms.r1).not.toHaveProperty('depth');
    expect(art.rooms.r1).not.toHaveProperty('normal');
  });

  it('entries the original lacks keep their repainted art', () => {
    expect(art.rooms.r2).toEqual(MAIN.art.rooms.r2);
    expect(art.cards).toEqual({ picard: { image: 'art/original/cards/picard/card.webp', pixelHeight: 60, frames: 1, anchor: [0.5, 1], anims: {} }, data: MAIN.art.cards.data });
    expect(art.portraits).toEqual({ picard: 'art/original/portraits/picard.webp', data: 'art/portraits/data.webp' });
    expect(art.icons).toEqual({ tricorder: 'art/original/icons/tricorder.webp', phaser: 'art/icons/phaser.webp' });
  });

  it('ship stations merge by field, hails by entry', () => {
    expect(art.ship.bridge).toEqual({ ...MAIN.art.ship.bridge, plate: 'art/original/ship/bridge/plate.webp' });
    expect(art.ship.bridge?.areas).toEqual({ chair: [10, 20, 30, 40] });
    expect(art.ship.viewscreen?.plate).toBe('art/ship/viewscreen/plate.webp');
    expect(art.ship.viewscreen?.hails).toEqual({ a: { image: 'art/original/ship/hail/a.webp', scale: 1, at: [1, 2] }, b: MAIN.art.ship.viewscreen?.hails?.b });
  });

  it('space and admin.hd are dropped', () => {
    expect(art).not.toHaveProperty('space');
    expect(art.admin).toEqual({ ...MAIN.art.admin, hd: undefined });
    expect(art.admin).not.toHaveProperty('hd');
    expect([art.panel, art.cursors]).toEqual([MAIN.art.panel, MAIN.art.cursors]);
    // (and the rest of the presentation is the main one's)
    expect(withOriginalArt(MAIN, ORIGINAL).music).toEqual({ room: 'hum' });
  });

  it('leaves the main presentation as it was', () => {
    expect(MAIN.art.rooms.r1?.depth).toBe('art/rooms/w/s01/depth.webp');
    expect(MAIN.art.space).toBeDefined();
  });

  it('an empty file changes only what ORIGINAL always drops', () => {
    const plain = withOriginalArt(MAIN, '# nothing published yet\n').art;
    expect([plain.rooms, plain.cards, plain.ship]).toEqual([MAIN.art.rooms, MAIN.art.cards, MAIN.art.ship]);
    expect(plain).not.toHaveProperty('space');
  });

  it('says which sections it leaves out: only rooms, cards, portraits, icons and ship go over', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      withOriginalArt(MAIN, ORIGINAL);
      expect(warn).not.toHaveBeenCalled();
      const more = stringify({ art: { ...(parseYaml(ORIGINAL) as { art: object }).art, panel: { scale: 4, sprites: { panel: 'art/original/panel/panel.webp' } }, cursors: { scale: 4, sprites: {}, hotspots: {} } } });
      const art = withOriginalArt(MAIN, more).art;
      expect(art.panel).toEqual(MAIN.art.panel);
      expect(warn).toHaveBeenCalledTimes(1);
      const said = String(warn.mock.calls[0]![0]);
      expect(said).toContain(ORIGINAL_PRESENTATION);
      expect(said).toContain('panel');
      expect(said).toContain('cursors');
    } finally {
      warn.mockRestore();
    }
  });

  it('a malformed file throws naming it', () => {
    expect(() => withOriginalArt(MAIN, stringify({ art: { rooms: { r1: { plate: 7 } } } }))).toThrow(ORIGINAL_PRESENTATION);
    expect(() => withOriginalArt(MAIN, 'art: [unclosed')).toThrow(ORIGINAL_PRESENTATION);
    expect(() => withOriginalArt(MAIN, stringify({ music: {} }))).toThrow(ORIGINAL_PRESENTATION);
  });
});

describe('the art set at load', () => {
  const pkg = (files: Record<string, string>): GamePackage => ({
    id: 'mini', files: Object.entries(files).map(([path, text]) => ({ path, text })), assets: new AssetIndex(), voices: new VoiceTable(), presentation: MAIN,
  });

  it('originalArtText finds the file among the package\'s', () => {
    expect(originalArtText(pkg({ 'presentation.yaml': '', [ORIGINAL_PRESENTATION]: ORIGINAL }))).toBe(ORIGINAL);
    expect(originalArtText(pkg({ 'presentation.yaml': '' }))).toBeUndefined();
  });

  it('?artset= is a set or nothing', () => {
    expect([artSetParam('original'), artSetParam('repainted'), artSetParam(null), artSetParam(''), artSetParam('ORIGINAL')]).toEqual(['original', 'repainted', undefined, undefined, undefined]);
  });

  it('ORIGINAL loads the overlay where the game has it, and the repainted art where it doesn\'t', () => {
    const withFile = pkg({ [ORIGINAL_PRESENTATION]: ORIGINAL });
    const original = withArtSet(withFile, 'original');
    expect(original.artSet).toBe('original');
    expect(original.pkg.presentation.art.rooms.r1?.plate).toBe('art/original/rooms/w/s01/plate.webp');
    expect(withFile.presentation).toBe(MAIN);
    expect(withArtSet(withFile, 'repainted')).toEqual({ pkg: withFile, artSet: 'repainted' });
    const without = pkg({});
    expect(withArtSet(without, 'original')).toEqual({ pkg: without, artSet: 'repainted' });
  });

  it('the start takes the set wanted, and offers ORIGINAL only where the game\'s file reads', () => {
    const warn = vi.fn();
    const withFile = pkg({ [ORIGINAL_PRESENTATION]: ORIGINAL });
    const original = startingArt(withFile, 'original', warn);
    expect([original.artSet, original.originalArt, original.pkg.presentation.art.rooms.r1?.plate]).toEqual(['original', true, 'art/original/rooms/w/s01/plate.webp']);
    expect(startingArt(withFile, 'repainted', warn)).toEqual({ pkg: withFile, artSet: 'repainted', originalArt: true });
    const without = pkg({});
    expect(startingArt(without, 'original', warn)).toEqual({ pkg: without, artSet: 'repainted', originalArt: false });
    expect(warn).not.toHaveBeenCalled();
  });

  it('a file that doesn\'t read starts the repainted art, with no ORIGINAL, and says which file', () => {
    for (const text of ['art: [unclosed', stringify({ art: { rooms: { r1: { plate: 7 } } } })]) {
      for (const wanted of ['original', 'repainted'] as const) {
        const warn = vi.fn();
        const broken = pkg({ [ORIGINAL_PRESENTATION]: text });
        expect(startingArt(broken, wanted, warn)).toEqual({ pkg: broken, artSet: 'repainted', originalArt: false });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]![0]).toContain(ORIGINAL_PRESENTATION);
      }
    }
  });
});
