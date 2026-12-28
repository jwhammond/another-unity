// SPDX-License-Identifier: GPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { voicedLines } from './hazardBorg';

const GAME = fileURLToPath(new URL('../../../games/hazard-borg', import.meta.url));

describe("the Hazard Team example's voices", () => {
  const lines = voicedLines(GAME, 'teague');
  const by = (stem: string) => lines.find(l => l.stem === stem);

  it('finds every voiced line once, with who says it', () => {
    expect(new Set(lines.map(l => l.stem)).size).toBe(lines.length);
    // (a say in a rule; a reply; each leader's way of asking; a line of an exchange; a description, read by the leader)
    expect(by('hb_borg_01')).toMatchObject({ speaker: 'collective', text: expect.stringContaining('Resistance is futile') });
    expect(by('hb_kesh_touch')?.speaker).toBe('kesh');
    expect(by('hb_ask_voss_touch')).toMatchObject({ speaker: 'voss', text: 'What happens when we touch it?' });
    expect(by('hb_med_okafor')?.speaker).toBe('okafor');
    expect(by('hb_look_node')?.speaker).toBe('teague');
  });

  it('reads through YAML merges: the overload sequence the node shares between its stun and kill', () => {
    expect(by('hb_rowan_win')?.speaker).toBe('rowan');
  });
});
