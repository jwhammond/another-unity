// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { parsePresentation } from '../../../../engine/src/view/package';
import { originalGaps, originalWants, statusLines } from './status';

const room = (screen: string) => ({ plate: `art/rooms/${screen}/plate.webp` });

describe('originalGaps', () => {
  it('lists what the original set lacks', () => {
    const main = parsePresentation(stringify({ art: { rooms: { a: room('a'), b: room('b') } } }));
    expect(originalGaps(main, { rooms: { a: room('a') } })).toEqual([{ category: 'rooms', key: 'b' }]);
  });

  it('covers the cards, the kit, the ship and its hails', () => {
    const card = { image: 'art/cards/x.png', frames: 1, anchor: [0.5, 1], pixelHeight: 20 };
    const main = parsePresentation(stringify({
      art: {
        cards: { riker: card, 'bridge.worf': card },
        portraits: { riker: 'art/avatars/riker.webp', 'lab.riker.0101': 'art/avatars/riker.webp' },
        icons: { tricorder: 'art/icons/tricorder.webp' },
        ship: {
          viewscreen: { plate: 'art/ship/viewscreen/plate.webp', window: 'art/ship/viewscreen/window.webp', hails: { vhail: { image: 'art/ship/view/vhail.still.webp', scale: 4, at: [1, 2] } } },
          transporter: { plate: 'art/ship/transporter/plate.webp' },
        },
      },
    }));
    expect(originalWants(main).map(w => `${w.category} ${w.key}`)).toEqual([
      'cards riker', 'bridge bridge.worf', 'portraits riker', 'portraits lab.riker.0101', 'icons tricorder',
      'ship viewscreen.plate', 'ship viewscreen.window', 'ship transporter.plate', 'hails vhail',
    ]);
    expect(originalGaps(main, {
      cards: { riker: card },
      portraits: { riker: 'art/original/avatars/riker.webp' },
      ship: { viewscreen: { plate: 'art/original/ship/viewscreen/plate.webp', hails: {} } },
    })).toEqual([
      { category: 'bridge', key: 'bridge.worf' },
      { category: 'portraits', key: 'lab.riker.0101' },
      { category: 'icons', key: 'tricorder' },
      { category: 'ship', key: 'viewscreen.window' },
      { category: 'ship', key: 'transporter.plate' },
      { category: 'hails', key: 'vhail' },
    ]);
  });

  it('prints the counts by category, then the missing keys', () => {
    const main = parsePresentation(stringify({ art: { rooms: { a: room('a'), b: room('b') }, icons: { tricorder: 'art/icons/tricorder.webp' } } }));
    const lines = statusLines(main, { rooms: { a: room('a') } });
    expect(lines[0]).toMatch(/^rooms +1 covered +1 missing$/);
    expect(lines.find(l => l.startsWith('icons'))).toMatch(/0 covered +1 missing$/);
    expect(lines.slice(-2)).toEqual(['missing rooms: b', 'missing icons: tricorder']);
  });
});
