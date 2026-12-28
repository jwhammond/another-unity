// SPDX-License-Identifier: GPL-3.0-or-later
import { CUTSCENE_ID, parseGame } from '@another-unity/engine';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  addCue, CutsceneError, cutsceneId, cutscenePath, moveCue, newCutsceneFile, removeCue, setCue, setLength,
} from './cutsceneEdits';

const base = [
  { path: 'game.yaml', text: 'id: test\nstart: { screen: room, entrance: arrival, awayTeam: [captain], leader: captain }\n' },
  { path: 'screens/room.yaml', text: 'id: room\nworld: room\nmarkers: { arrival: { x: 0, z: 0 } }\n' },
  { path: 'objects/captain.yaml', text: 'id: captain\nname: Captain\nscreen: room\ncrew: true\n' },
];

const text = '# the opening\nscreen: room\nlength: 4\ncues:\n  - t: 0 # first\n    do: { caption: { text: Stardate } }\n';

describe('the cue edits', () => {
  it('moves, adds, sets and removes cues, keeping comments', () => {
    expect(moveCue(text, 0, 1.5)).toContain('t: 1.5 # first');
    expect(parse(addCue(text, { t: 2, do: { pan: { x: 200 } } })).cues).toHaveLength(2);
    expect(parse(setCue(text, 0, { caption: { text: 'Later' } })).cues[0].do).toEqual({ caption: { text: 'Later' } });
    expect(parse(removeCue(text, 0)).cues).toEqual([]);
    expect(setLength(text, 6)).toContain('# the opening');
  });

  const two = `${text}  # then the pan
  - t: 3
    do: { pan: { x: 200, seconds: 2 } } # slowly
`;

  it('keeps the cues in their file order', () => {
    const moved = moveCue(two, 1, 0.5);
    expect(parse(moved).cues.map((q: { t: number }) => q.t)).toEqual([0, 0.5]);
    expect(moved).toBe(two.replace('t: 3', 't: 0.5'));
    const added = addCue(two, { t: 1, do: { fade: { to: 'black', seconds: 1 } } });
    expect(added).toBe(`${two}  - t: 1\n    do: { fade: { to: black, seconds: 1 } }\n`);
  });

  it('changes only the values it edits', () => {
    expect(setLength(two, 6)).toBe(two.replace('length: 4', 'length: 6'));
    expect(setCue(two, 1, { pan: { x: 300, seconds: 2 } })).toBe(two.replace('x: 200', 'x: 300'));
    expect(setCue(two, 0, { card: { lines: ['Chapter 1'] } })).toContain('t: 0 # first\n    do: { card: { lines: [ Chapter 1 ] } }\n');
    const removed = removeCue(two, 0);
    expect(removed).toContain('do: { pan: { x: 200, seconds: 2 } } # slowly');
    expect(removed).toMatch(/^# the opening\nscreen: room\nlength: 4\ncues:\n/);
    expect(removed).toContain('  # then the pan\n  - t: 3\n');
    expect(parse(removeCue(two, 0)).cues).toEqual([{ t: 3, do: { pan: { x: 200, seconds: 2 } } }]);
  });

  it('writes the first cue of an empty cutscene in block style', () => {
    const empty = newCutsceneFile('intro', 'room').text;
    expect(addCue(empty, { t: 0, do: { caption: { text: 'Stardate' } } }))
      .toBe('screen: room\nlength: 5\ncues:\n  - t: 0\n    do: { caption: { text: Stardate } }\n');
    expect(addCue('screen: room\nlength: 5\n# soon\ncues: [] # none yet\n', { t: 1, do: { pan: { x: 0 } } }))
      .toBe('screen: room\nlength: 5\n# soon\ncues:\n  # none yet\n  - t: 1\n    do: { pan: { x: 0 } }\n');
  });

  it('refuses what the engine would refuse', () => {
    expect(() => moveCue(text, 0, 5)).toThrow(CutsceneError);
    expect(() => moveCue(text, 0, -1)).toThrow(CutsceneError);
    expect(() => moveCue(text, 3, 1)).toThrow('the cutscene has no cue 3');
    expect(() => addCue(text, { t: 4.5, do: { pan: { x: 0 } } })).toThrow(CutsceneError);
    expect(() => setCue(text, 0, { wait: { seconds: 1 } })).toThrow(CutsceneError);
    expect(() => setCue(text, 0, { wait: { seconds: 1 } })).toThrow("a cue can't wait");
    expect(() => setCue(text, 1, { pan: { x: 0 } })).toThrow('the cutscene has no cue 1');
    expect(() => removeCue(text, 1)).toThrow('the cutscene has no cue 1');
    expect(() => setLength(text, 0)).toThrow(CutsceneError);
    expect(() => setLength(two, 2)).toThrow(CutsceneError);
  });
});

describe('a new cutscene', () => {
  it('makes a new cutscene the engine reads', () => {
    const f = newCutsceneFile('intro', 'room');
    expect(f.path).toBe('cutscenes/intro.yaml');
    expect(parseGame([...base, f]).cutscenes!.intro).toEqual({ id: 'intro', screen: 'room', length: 5, cues: [] });
    expect(cutsceneId('The opening', () => false)).toBe('the_opening');
  });

  it('names its file for its id', () => {
    expect(cutscenePath('the_opening')).toBe('cutscenes/the_opening.yaml');
    expect(() => newCutsceneFile('The opening', 'room')).toThrow(CutsceneError);
  });

  it('makes an id from the name, numbered past any taken, always valid', () => {
    expect(cutsceneId('Intro', id => id === 'intro')).toBe('intro_2');
    for (const [name, id] of [['  ', 'cutscene'], ['3 Borg attack!', 'borg_attack']]) {
      expect(cutsceneId(name!, () => false)).toBe(id);
      expect(id).toMatch(CUTSCENE_ID);
    }
  });
});
