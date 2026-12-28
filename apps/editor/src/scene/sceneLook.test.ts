// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { filterText, sceneLook } from './sceneLook';

describe('a scene\'s look', () => {
  it('sets and clears a scene\'s filter, keeping the file\'s comments', () => {
    const text = '# looks\nart:\n  rooms:\n    room:\n      plate: art/rooms/w/room/plate.png\n';
    expect(sceneLook(parse(filterText(text, 'room', 'film')), 'room').filter).toBe('film');
    expect(filterText(filterText(text, 'room', 'film'), 'room', 'none')).toBe(text);
  });

  it('reads no filter and no door panel from what has none', () => {
    expect(sceneLook(undefined, 'room')).toEqual({ filter: 'none', doorPanel: undefined });
    expect(sceneLook({ art: { rooms: { room: { plate: 'p.png' } } } }, 'room')).toEqual({ filter: 'none', doorPanel: undefined });
    // (an inherited key is no scene, and a value the game doesn't take is none)
    expect(sceneLook({ art: { rooms: {} } }, 'constructor')).toEqual({ filter: 'none', doorPanel: undefined });
    expect(sceneLook({ art: { rooms: { room: { filter: 'sepia', doorPanel: 3 } } } }, 'room')).toEqual({ filter: 'none', doorPanel: undefined });
    expect(sceneLook({ art: { rooms: { room: { filter: 'crt', doorPanel: 'art/rooms/w/room/doors.png' } } } }, 'room'))
      .toEqual({ filter: 'crt', doorPanel: 'art/rooms/w/room/doors.png' });
  });

  it('none leaves a file without a filter as it is', () => {
    expect(filterText(undefined, 'room', 'none')).toBe('');
    const text = '# looks\nart:\n  icons: {}\n';
    expect(filterText(text, 'room', 'none')).toBe(text);
    expect(parse(filterText(undefined, 'room', 'crt'))).toEqual({ art: { rooms: { room: { filter: 'crt' } } } });
  });

  it('a filter set then taken out leaves the file as it was, the maps it made taken out with it', () => {
    const roundTrip = (text: string, scene = 'room') => filterText(filterText(text, scene, 'film'), scene, 'none');
    // (no art.rooms, no art, a new game's `{}`, and a room entry that wasn't there beside one that was)
    for (const text of [
      '# looks\nart:\n  icons:\n    rod: art/items/rod/icon.png\n',
      '# looks\nhails:\n  bridge: art/hails/bridge.png\n',
      '{}\n',
      '# looks\nart:\n  rooms:\n    hall:\n      plate: art/rooms/w/hall/plate.png\n',
    ]) expect(roundTrip(text)).toBe(text);
  });

  it('keeps a map written in flow style in flow style, and taking the filter out again gives the text back', () => {
    const room = '# looks\nart:\n  rooms:\n    hall: { plate: art/rooms/w/hall/plate.png }\n';
    expect(filterText(room, 'hall', 'film')).toBe('# looks\nart:\n  rooms:\n    hall: { plate: art/rooms/w/hall/plate.png, filter: film }\n');
    expect(filterText(filterText(room, 'hall', 'film'), 'hall', 'none')).toBe(room);
    // (a scene's entry made in a flow map of rooms is written in it, flow too)
    const rooms = '# looks\nart:\n  rooms: { hall: { plate: art/rooms/w/hall/plate.png } }\n';
    expect(filterText(rooms, 'room', 'crt')).toBe('# looks\nart:\n  rooms: { hall: { plate: art/rooms/w/hall/plate.png }, room: { filter: crt } }\n');
    expect(filterText(filterText(rooms, 'room', 'crt'), 'room', 'none')).toBe(rooms);
  });
});
