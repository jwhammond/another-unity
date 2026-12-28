// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { cueEffect, cueKey, cueWho, isCueFx } from './cutscenes';
import { ContentError, parseGame, type SourceFile } from './parse';

const file = (path: string, text: string): SourceFile => ({ path, text });

const base = [
  file('game.yaml', 'id: demo\nstart: { screen: room, entrance: door, awayTeam: [picard], leader: picard }\n'),
  file('screens/room.yaml', 'id: room\nmarkers: { door: { x: 0, z: 0 }, panel: { x: 10, z: 0 } }\nregions: { bridge: false }\n'),
  file('objects/picard.yaml', 'id: picard\nname: Picard\nscreen: room\ncrew: true\n'),
  file('flags.yaml', 'met: { kind: bool }\n'),
];

/** parseGame's problems over the base game plus one more file. */
function problems(path: string, text: string): string[] {
  try {
    parseGame([...base, file(path, text)]);
  } catch (e) {
    if (e instanceof ContentError) return e.problems;
    throw e;
  }
  throw new Error('expected a ContentError');
}

/** The problems of a two-second cutscene on `room` with one cue at the start. */
const cueProblems = (fx: string): string[] => problems('cutscenes/intro.yaml', `screen: room\nlength: 2\ncues: [{ t: 0, do: ${fx} }]`);

describe('cutscene files', () => {
  it('reads cutscenes/<id>.yaml, the id from its name', () => {
    const c = parseGame([...base, file('cutscenes/intro.yaml', 'screen: room\nlength: 4\ncues:\n  - t: 0\n    do: { caption: { text: Stardate } }\n  - t: 1.5\n    do: { walk: { who: picard, to: panel } }\n  - t: 2\n    do: { flag: { set: met } }\n')]);
    expect(c.cutscenes!.intro).toEqual({ id: 'intro', screen: 'room', length: 4, cues: [
      { t: 0, do: { caption: { text: 'Stardate' } } }, { t: 1.5, do: { walk: { who: 'picard', to: 'panel' } } }, { t: 2, do: { flag: { set: 'met' } } }] });
  });

  it('reads every kind of cue', () => {
    const cues = [
      '{ walk: { who: picard, to: { x: 100, y: 300 }, speed: 3 } }', '{ anim: { who: picard, play: 4 } }', '{ anim: { who: picard, play: scan } }',
      '{ fire: { who: picard, at: picard, weapon: rifle } }', '{ beam: { who: picard, in: true, at: door } }', '{ beam: { who: picard, out: true } }',
      '{ beam: { to: room } }', '{ caption: { text: A, style: serial, seconds: 2 } }', '{ card: { lines: [A, B] } }', '{ pan: { x: 200 } }',
      '{ fade: { to: black, seconds: 1 } }', '{ play: { sound: boom } }', '{ say: { who: picard, text: Engage. } }',
    ];
    const c = parseGame([...base, file('cutscenes/intro.yaml', `screen: room\nlength: 2\ncues:\n${cues.map(d => `  - { t: 2, do: ${d} }\n`).join('')}`)]);
    expect(c.cutscenes!.intro.cues).toHaveLength(cues.length);
  });

  it('leaves content without cutscenes as it was', () => {
    expect('cutscenes' in parseGame(base)).toBe(false);
  });

  it('refuses a cue after the end, a wait, a choose, a nested cutscene, a film and a bad id', () => {
    expect(problems('cutscenes/intro.yaml', 'screen: room\nlength: 2\ncues: [{ t: 3, do: { flag: { set: met } } }]')).toContain('cutscenes/intro.yaml: cues[0].t: a cue is at most the length');
    const choose = '{ choose: { question: Q, options: [{ text: A, do: [] }, { text: B, do: [] }] } }';
    for (const fx of ['{ wait: { seconds: 1 } }', choose, '{ cutscene: intro }', '{ play: { movie: intro } }']) {
      expect(cueProblems(fx)).toContain('cutscenes/intro.yaml: cues[0].do: a cue can\'t wait, choose, start a cutscene or play a film');
    }
    expect(problems('cutscenes/Intro.yaml', 'screen: room\nlength: 2\ncues: []')).toContain('cutscenes/Intro.yaml: a cutscene id is a lowercase letter, then lowercase letters, digits and _');
    expect(problems('cutscenes/act1/intro.yaml', 'screen: room\nlength: 2\ncues: []')).toContain('cutscenes/act1/intro.yaml: a cutscene\'s file is cutscenes/<id>.yaml');
  });

  it('refuses a beam cue that is not one of in and out, or takes a marker going out', () => {
    const neither = 'cutscenes/intro.yaml: cues[0].do.beam: a beam cue is one of in and out';
    expect(cueProblems('{ beam: { who: picard } }')).toEqual([neither]);
    expect(cueProblems('{ beam: { who: picard, in: true, out: true } }')).toEqual([neither]);
    expect(cueProblems('{ beam: { who: picard, out: true, at: door } }')).toEqual(['cutscenes/intro.yaml: cues[0].do.beam: only beaming in has a marker']);
  });

  it('refuses a cutscene with no length, or a cue before the start', () => {
    expect(problems('cutscenes/intro.yaml', 'screen: room\nlength: 0\ncues: []')).toEqual(['cutscenes/intro.yaml: length: Number must be greater than 0']);
    expect(problems('cutscenes/intro.yaml', 'screen: room\nlength: 2\ncues: [{ t: -1, do: { flag: { set: met } } }]'))
      .toEqual(['cutscenes/intro.yaml: cues[0].t: Number must be greater than or equal to 0']);
  });

  it('checks what the cutscene names', () => {
    expect(problems('cutscenes/intro.yaml', 'screen: nowhere\nlength: 2\ncues: [{ t: 0, do: { walk: { who: riker, to: bar } } }]')).toEqual([
      'cutscenes/intro.yaml: screen: unknown screen "nowhere"', 'cutscenes/intro.yaml: cues[0].do.walk.who: unknown object "riker"']);
    expect(cueProblems('{ walk: { who: picard, to: bar } }')).toEqual(['cutscenes/intro.yaml: cues[0].do.walk.to: unknown marker "bar" on screen "room"']);
    expect(cueProblems('{ beam: { who: picard, in: true, at: bar } }')).toEqual(['cutscenes/intro.yaml: cues[0].do.beam.at: unknown marker "bar" on screen "room"']);
    expect(cueProblems('{ fire: { who: picard, at: borg } }')).toEqual(['cutscenes/intro.yaml: cues[0].do.fire.at: unknown object "borg"']);
    expect(cueProblems('{ flag: { set: nope } }')).toEqual(['cutscenes/intro.yaml: cues[0].do.flag.set: unknown flag "nope"']);
    expect(problems('objects/door.yaml', 'id: door\nname: Door\nscreen: room\non: { use: [{ do: [{ cutscene: missing }] }] }')).toContain('objects/door.yaml: on.use[0].do[0].cutscene: unknown cutscene "missing"');
  });

  it('finds the cutscene a rule starts', () => {
    const door = file('objects/door.yaml', 'id: door\nname: Door\nscreen: room\non: { use: [{ do: [{ cutscene: intro }] }] }');
    const c = parseGame([...base, door, file('cutscenes/intro.yaml', 'screen: room\nlength: 2\ncues: []')]);
    expect(c.objects.door.on!.use![0].do).toEqual([{ cutscene: 'intro' }]);
  });

  it('tells a beam cue from the beam effect, and finds who a cue is about', () => {
    expect(isCueFx({ beam: { who: 'borg', in: true } })).toBe(true);
    expect(isCueFx({ beam: { to: 'hall' } })).toBe(false);
    expect(cueWho({ say: { who: 'picard', text: 'Engage.' } })).toBe('picard');
    expect(cueWho({ alter: { object: 'door', active: false } })).toBe('door');
    expect(cueWho({ walk: { who: 'picard', to: 'panel' } })).toBe('picard');
    expect(cueWho({ pan: { x: 200 } })).toBeNull();
    expect(cueEffect({ pan: { x: 200 } })).toBeNull();
    expect(cueEffect({ beam: { to: 'hall' } })).toEqual({ beam: { to: 'hall' } });
    expect(cueKey({ stop: true, flag: { set: 'met' } })).toBe('flag');
    expect(cueKey({ card: { lines: ['A'] } })).toBe('card');
  });
});
