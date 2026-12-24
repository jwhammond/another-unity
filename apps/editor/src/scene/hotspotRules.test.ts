// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { ObjectDef, RuleGroup } from '@another-unity/engine';
import { parse } from 'yaml';
import { game, screen } from '../model/testGame';
import { editYaml } from '../model/yamlEdit';
import { sceneGraph } from '../model/graph';
import { hotspotEdits, readHotspot, writeHotspot, type HotspotRules } from './hotspotRules';

const DOOR: ObjectDef = { id: 'away.ruins.door', name: 'Door', screen: 'away.ruins', at: 'away.ruins.door' };

const NONE: HotspotRules = { name: 'Door', look: null, uses: [], exit: null, talk: null, station: null };

describe('hotspot rules', () => {
  it('round-trips look, uses, exit, talk and station', () => {
    const exit: HotspotRules = {
      name: 'Sealed door',
      look: { text: 'A stone door carved with a mark.', voice: 'door_look' },
      uses: [
        { item: 'tricorder', speaker: 'okafor', line: { text: 'Duranium core.' }, effects: [{ set: 'door_scanned' }, { add: { flag: 'scans', by: 1 } }] },
        { item: '$anything', speaker: 'reyes', line: { text: 'Not on something this old.' }, effects: [] },
      ],
      exit: { to: 'away.cavern', entry: 'from_ruins', beam: false, onlyIf: [{ flag: 'door_open', is: true }], locked: { speaker: 'tal', line: { text: "It's sealed, sir." } } },
      talk: null,
      station: null,
    };
    expect(readHotspot(writeHotspot(DOOR, exit))).toEqual(exit);

    const pad: HotspotRules = { ...NONE, exit: { to: 'ship.bridge', entry: 'pad', beam: true, onlyIf: [], locked: null } };
    expect(readHotspot(writeHotspot(DOOR, pad))).toEqual(pad);

    const desk: HotspotRules = { ...NONE, name: 'Console', talk: { conversation: 'keeper', situation: 2 }, station: 'tactical' };
    const written = writeHotspot(DOOR, desk);
    expect(written.talk).toBe('@keeper,2');
    expect(written.on?.use).toEqual([{ when: { other: '$none' }, do: [{ call: { hook: 'station.tactical' }, stop: true }] }]);
    expect(readHotspot(written)).toEqual(desk);
  });

  it('an item use becomes a use rule with when.other', () => {
    const def = writeHotspot(DOOR, {
      ...NONE,
      uses: [
        { item: '$anything', speaker: 'captain', line: { text: 'Nothing happens.' }, effects: [] },
        { item: 'phaser', speaker: 'reyes', line: { text: 'Not on this.' }, effects: [{ clear: 'door_whole' }] },
      ],
    });
    expect(def.on?.use).toEqual([
      { when: { other: 'phaser' }, do: [{ say: { who: 'reyes', text: 'Not on this.' } }, { flag: { clear: 'door_whole' }, stop: true }] },
      // (anything else is written last, with no item)
      { do: [{ say: { who: 'captain', text: 'Nothing happens.' }, stop: true }] },
    ]);
  });

  it('an exit with a flag condition writes a guarded screen rule then the locked line', () => {
    const def = writeHotspot(DOOR, {
      ...NONE,
      exit: { to: 'away.cavern', entry: 'from_ruins', beam: false, onlyIf: [{ flag: 'door_open', is: true }], locked: { speaker: 'tal', line: { text: "It's sealed." } } },
    });
    expect(def.on?.use).toEqual([
      // (only a use with no item walks through, or hears it's locked)
      { when: { other: '$none', flags: [{ flag: 'door_open', is: true }] }, do: [{ screen: { to: 'away.cavern', entrance: 'from_ruins' }, stop: true }] },
      { when: { other: '$none' }, do: [{ say: { who: 'tal', text: "It's sealed." }, stop: true }] },
    ]);
    const beam = writeHotspot(DOOR, { ...NONE, exit: { to: 'ship.bridge', entry: 'pad', beam: true, onlyIf: [], locked: null } });
    expect(beam.on?.use).toEqual([{ when: { other: '$none' }, do: [{ react: { who: 'team', do: { beamTo: { screen: 'ship.bridge', entrance: 'pad' } } }, stop: true }] }]);
  });

  it('reads the exit the map screen writes, and keeps the rules and talk it has no place for', () => {
    const custom: RuleGroup = { when: { checks: [{ object: 'captain', status: 'inTeam' }] }, do: [{ wait: { seconds: 1 } }] };
    const def: ObjectDef = {
      ...DOOR,
      talk: '@keeper,?3',
      on: { look: [{ do: [{ describe: { object: DOOR.id } }] }], use: [custom, { do: [{ screen: { to: 'away.cavern', entrance: 'from_ruins' } }] }] },
    };
    const rules = readHotspot(def);
    expect(rules.exit).toEqual({ to: 'away.cavern', entry: 'from_ruins', beam: false, onlyIf: [], locked: null });
    expect(rules.talk).toBeNull();
    const out = writeHotspot(def, { ...rules, exit: null, look: { text: 'A door.' } });
    expect(out.talk).toBe('@keeper,?3');
    expect(out.on).toEqual({ look: def.on!.look, use: [custom] });
    expect(out.description).toEqual({ text: 'A door.' });
  });

  it("the map still reads a written exit, with its condition", () => {
    const door = writeHotspot({ ...DOOR, screen: 'away.ruins' }, {
      ...NONE,
      uses: [{ item: '$anything', speaker: 'captain', line: { text: 'No.' }, effects: [] }],
      exit: { to: 'away.cavern', entry: 'arrival', beam: false, onlyIf: [{ flag: 'door_open', is: true }], locked: { speaker: 'captain', line: { text: 'Sealed.' } } },
    });
    const pad = writeHotspot({ ...DOOR, id: 'away.ruins.pad' }, { ...NONE, exit: { to: 'ship.bridge', entry: 'arrival', beam: true, onlyIf: [], locked: null } });
    const c = game({ screens: [screen('away.ruins'), screen('away.cavern'), screen('ship.bridge')], objects: [door, pad] });
    expect(sceneGraph(c).edges.map(e => [e.via, e.kind, e.to, e.entry, e.condition])).toEqual([
      ['away.ruins.door', 'exit', 'away.cavern', 'arrival', [{ flag: 'door_open', is: true }]],
      ['away.ruins.pad', 'beam', 'ship.bridge', 'arrival', null],
    ]);
  });

  it("clears what is no longer there, and edits only the keys that changed", () => {
    const before = writeHotspot(DOOR, { ...NONE, look: { text: 'A door.' }, talk: { conversation: 'keeper', situation: 0 }, station: 'computer' });
    const after = writeHotspot(before, NONE);
    expect(after).toEqual(DOOR);
    expect(hotspotEdits(before, after)).toEqual([
      { path: ['description'], delete: true },
      { path: ['talk'], delete: true },
      { path: ['on'], delete: true },
    ]);
    expect(hotspotEdits(DOOR, { ...DOOR, name: 'Hatch' })).toEqual([{ path: ['name'], value: 'Hatch' }]);
  });

  it("edits a use row leaf by leaf: a hand-written on.look's comment and flow style stay", () => {
    const text = [
      'id: away.ruins.door',
      'name: Door',
      'screen: away.ruins',
      'at: away.ruins.door',
      'on:',
      '  look:',
      '    # written by hand: the panel shows it as kept',
      '    - do: [{ say: { who: okafor, text: Old stone. } }]',
      '  use:',
      '    - when: { other: tricorder }',
      '      do:',
      '        - { say: { who: okafor, text: Duranium. }, stop: true } # the scan',
      '',
    ].join('\n');
    const def = parse(text) as ObjectDef;
    const rules = readHotspot(def);
    const uses = rules.uses.map(u => ({ ...u, line: { text: 'Duranium core.' } }));
    const edits = hotspotEdits(def, writeHotspot(def, { ...rules, uses }));
    expect(edits).toEqual([{ path: ['on', 'use', 0, 'do', 0, 'say', 'text'], value: 'Duranium core.' }]);
    expect(editYaml(text, edits)).toBe(text.replace('Duranium.', 'Duranium core.'));
  });
});
