// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { CutsceneDef, ObjectDef } from './types';
import { makeGame } from '../testing/fixture';
import { namesTransitions } from './transitions';

describe('namesTransitions', () => {
  const exit = (transition?: 'cut' | 'fade'): ObjectDef => ({
    id: 'exit', name: 'Exit', screen: 'room', at: 'door', transition: 'door',
    on: { use: [{ do: [{ screen: { to: 'hall', entrance: 'entry', ...(transition ? { transition } : {}) } }] }] },
  });

  it('finds a transition on a rule\'s screen effect, and not a cut, none, or an object\'s own transition field', () => {
    expect(namesTransitions(makeGame([exit('fade')]))).toBe(true);
    expect(namesTransitions(makeGame([exit('cut')]))).toBe(false);
    expect(namesTransitions(makeGame([exit()]))).toBe(false);
  });

  it('finds one on a cutscene\'s screen cue', () => {
    const cue = { duration: 1, screen: 'room', cues: [{ t: 0, do: { screen: { to: 'hall', entrance: 'entry', transition: 'dissolve' } } }] } as unknown as CutsceneDef;
    expect(namesTransitions({ ...makeGame([]), cutscenes: { intro: cue } })).toBe(true);
  });
});
