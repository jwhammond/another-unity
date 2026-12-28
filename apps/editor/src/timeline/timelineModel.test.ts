// SPDX-License-Identifier: GPL-3.0-or-later
import type { CutsceneDef, CutsceneRecording, GameContent } from '@another-unity/engine';
import { describe, expect, it } from 'vitest';
import { game, object, screen } from '../model/testGame';
import { keyLabel, snapTime, trackOf, tracksOf } from './timelineModel';

const c: GameContent = {
  ...game({
    screens: [screen('room', ['arrival', 'panel'])],
    objects: [
      object('picard', 'room', [], { name: 'Picard', crew: true }),
      object('data', 'room', [], { name: 'Data', crew: true }),
      object('borg', 'room', [], { name: 'Borg drone' }),
      object('worf', null, [], { name: 'Worf', crew: true }),
      object('console', 'room', [], { name: 'Console' }),
    ],
  }),
};
c.start = { ...c.start, awayTeam: ['picard', 'data'], leader: 'picard' };

const def: CutsceneDef = {
  id: 'intro',
  screen: 'room',
  length: 4,
  cues: [
    { t: 0, do: { walk: { who: 'borg', to: 'panel' } } },
    { t: 0.5, do: { caption: { text: 'Stardate' } } },
    { t: 1, do: { say: { who: 'picard', text: 'Engage.' } } },
    { t: 2, do: { flag: { set: 'met' } } },
  ],
};

describe('trackOf and tracksOf', () => {
  it('puts each cue on its track', () => {
    expect(trackOf({ walk: { who: 'picard', to: 'panel' } })).toBe('actor:picard');
    expect(trackOf({ say: { who: 'data', text: 'Aye.' } })).toBe('actor:data');
    expect(trackOf({ play: { sound: 'hum' } })).toBe('sound');
    expect(trackOf({ card: { lines: ['Chapter 1'] } })).toBe('caption');
    expect(trackOf({ fade: { to: 'black', seconds: 1 } })).toBe('camera');
    expect(trackOf({ flag: { set: 'met' } })).toBe('story');
    expect(tracksOf(def, c, null).map(t => t.id)).toEqual(['actor:picard', 'actor:borg', 'sound', 'caption', 'camera', 'story']);
  });

  it('puts every other kind where it belongs', () => {
    expect(trackOf({ anim: { who: 'data', play: 'scan' } })).toBe('actor:data');
    expect(trackOf({ fire: { who: 'borg', at: 'picard' } })).toBe('actor:borg');
    expect(trackOf({ beam: { who: 'worf', in: true } })).toBe('actor:worf');
    expect(trackOf({ alter: { object: 'console', active: false } })).toBe('actor:console');
    expect(trackOf({ caption: { text: 'Later' } })).toBe('caption');
    expect(trackOf({ pan: { x: 200 } })).toBe('camera');
    // (the rule effect beam takes the team away: no one in particular)
    expect(trackOf({ beam: { to: null } })).toBe('story');
    expect(trackOf({ screen: { to: 'room', entrance: 'arrival' } })).toBe('story');
  });

  it('puts the team first in team order, then the others by their first cue, then the empty ones asked for', () => {
    const later: CutsceneDef = {
      ...def,
      cues: [
        { t: 3, do: { walk: { who: 'borg', to: 'panel' } } },
        // (Data speaks before Picard, and still comes after him: the team's order, not the cues')
        { t: 0, do: { say: { who: 'data', text: 'Aye.' } } },
        { t: 1, do: { alter: { object: 'console', active: false } } },
        { t: 2, do: { say: { who: 'picard', text: 'Engage.' } } },
      ],
    };
    const ids = tracksOf(later, c, null, ['worf', 'borg']).map(t => t.id);
    expect(ids).toEqual(['actor:picard', 'actor:data', 'actor:console', 'actor:borg', 'actor:worf', 'sound', 'caption', 'camera', 'story']);
  });

  it("puts the team picked first, in the picker's order, then the others (the start team's too) by their first cue", () => {
    const cues: CutsceneDef = {
      ...def,
      cues: [
        { t: 0, do: { say: { who: 'picard', text: 'Engage.' } } },
        { t: 1, do: { walk: { who: 'borg', to: 'panel' } } },
        { t: 2, do: { say: { who: 'worf', text: 'Aye.' } } },
        { t: 3, do: { say: { who: 'data', text: 'Aye.' } } },
      ],
    };
    expect(tracksOf(cues, c, null, [], ['data', 'worf']).map(t => t.id).slice(0, 4)).toEqual(['actor:data', 'actor:worf', 'actor:picard', 'actor:borg']);
    // (none picked: the start team's)
    expect(tracksOf(cues, c, null).map(t => t.id).slice(0, 4)).toEqual(['actor:picard', 'actor:data', 'actor:borg', 'actor:worf']);
  });

  it('labels tracks and keys, timed by the recording', () => {
    const rec = {
      id: 'intro', screen: 'room', length: 4, width: 640, startPan: 0, leader: 'picard', start: {}, events: [], warnings: [],
      cues: [{ index: 0, t: 0, seconds: 1.25 }, { index: 1, t: 0.5, seconds: 3 }, { index: 2, t: 1, seconds: 0.8 }, { index: 3, t: 2, seconds: 0 }],
    } satisfies CutsceneRecording;
    const tracks = tracksOf(def, c, rec, ['worf']);
    expect(tracks.map(t => t.label)).toEqual(['Picard', 'Borg drone', 'Worf', 'Sound', 'Captions', 'Camera', 'Story']);
    expect(tracks.find(t => t.id === 'actor:borg')!.keys).toEqual([{ index: 0, t: 0, seconds: 1.25, label: 'walk → panel' }]);
    expect(tracks.find(t => t.id === 'caption')!.keys).toEqual([{ index: 1, t: 0.5, seconds: 3, label: '"Stardate"' }]);
    expect(tracks.find(t => t.id === 'actor:worf')!.keys).toEqual([]);
    expect(tracks.find(t => t.id === 'sound')!.keys).toEqual([]);
    // (without a recording, or with another cutscene's, no key has a length yet)
    expect(tracksOf(def, c, null).flatMap(t => t.keys.map(k => k.seconds))).toEqual([0, 0, 0, 0]);
    expect(tracksOf(def, c, { ...rec, id: 'other' }).flatMap(t => t.keys.map(k => k.seconds))).toEqual([0, 0, 0, 0]);
  });

  it('keeps a track\'s keys in time order', () => {
    const swapped: CutsceneDef = { ...def, cues: [{ t: 2, do: { pan: { x: 100 } } }, { t: 1, do: { fade: { to: 'black', seconds: 1 } } }] };
    expect(tracksOf(swapped, c, null).find(t => t.id === 'camera')!.keys.map(k => k.index)).toEqual([1, 0]);
  });
});

describe('keyLabel', () => {
  it('says what a cue does in a few words', () => {
    expect(keyLabel({ walk: { who: 'picard', to: 'panel' } }, c)).toBe('walk → panel');
    expect(keyLabel({ walk: { who: 'picard', to: { x: 120, y: 300 } } }, c)).toBe('walk → 120, 300');
    expect(keyLabel({ caption: { text: 'Stardate' } }, c)).toBe('"Stardate"');
    expect(keyLabel({ card: { lines: ['Chapter 1', 'The fall'] } }, c)).toBe('"Chapter 1 / The fall"');
    expect(keyLabel({ pan: { x: 200 } }, c)).toBe('pan → 200');
    expect(keyLabel({ fade: { to: 'black', seconds: 1 } }, c)).toBe('fade → black');
    expect(keyLabel({ flag: { set: 'met' } }, c)).toBe('set met');
    expect(keyLabel({ flag: { clear: 'met' } }, c)).toBe('clear met');
    expect(keyLabel({ flag: { add: { flag: 'count', by: -2 } } }, c)).toBe('add -2 to count');
    expect(keyLabel({ say: { who: 'data', text: 'Aye.' } }, c)).toBe('"Aye."');
    expect(keyLabel({ anim: { who: 'data', play: 'scan' } }, c)).toBe('anim scan');
    expect(keyLabel({ fire: { who: 'borg', at: 'picard', weapon: 'rifle' } }, c)).toBe('fire → Picard');
    expect(keyLabel({ beam: { who: 'worf', in: true, at: 'panel' } }, c)).toBe('beam in → panel');
    expect(keyLabel({ beam: { who: 'worf', in: true } }, c)).toBe('beam in');
    expect(keyLabel({ beam: { who: 'worf', out: true } }, c)).toBe('beam out');
    expect(keyLabel({ play: { sound: 'hum' } }, c)).toBe('sound hum');
    expect(keyLabel({ screen: { to: 'bridge', entrance: 'door' } }, c)).toBe('screen → bridge');
    // (an effect without a label of its own goes by its name)
    expect(keyLabel({ restartTimers: true }, c)).toBe('restartTimers');
    expect(keyLabel({ alter: { object: 'console', active: false }, stop: true }, c)).toBe('alter');
  });
});

describe('snapTime', () => {
  it('snaps a time to tenths, within the cutscene', () => {
    expect(snapTime(1.26, 4)).toBe(1.3);
    expect(snapTime(-1, 4)).toBe(0);
    expect(snapTime(9, 4)).toBe(4);
    expect(snapTime(0.1 + 0.2, 4)).toBe(0.3);
    expect(snapTime(2.47, 2.45)).toBe(2.45);
  });
});
