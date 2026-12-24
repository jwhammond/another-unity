// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { diffInto, editYaml, type YamlEdit } from './yamlEdit';

const text = [
  '# The ruins at Kessa.',
  'id: kessa.ruins',
  'world: kessa # the planet',
  'markers:',
  '  arrival: { x: 1.5, z: 2 }',
  '  from_gate: { x: -3, z: 4.25 }',
  'regions:',
  '  courtyard: true',
  '  rubble: false',
  'tags:',
  '  - outdoor',
  '  - ruined',
  '',
].join('\n');

describe('editYaml', () => {
  it('keeps comments and key order when changing one value', () => {
    expect(editYaml(text, [{ path: ['world'], value: 'vashti' }])).toBe(text.replace('world: kessa #', 'world: vashti #'));
    expect(editYaml(text, [{ path: ['markers', 'arrival', 'x'], value: 7 }])).toBe(text.replace('x: 1.5', 'x: 7'));
  });

  it('adds a new key at the end of its map', () => {
    expect(editYaml(text, [{ path: ['regions', 'stair'], value: true }]))
      .toBe(text.replace('  rubble: false\n', '  rubble: false\n  stair: true\n'));
    expect(editYaml(text, [{ path: ['startup'], value: { closeup: true } }])).toBe(`${text}startup:\n  closeup: true\n`);
  });

  it('deletes a key', () => {
    expect(editYaml(text, [{ path: ['regions', 'rubble'], delete: true }])).toBe(text.replace('  rubble: false\n', ''));
    expect(editYaml(text, [{ path: ['markers', 'from_gate'], delete: true }])).toBe(text.replace('  from_gate: { x: -3, z: 4.25 }\n', ''));
  });

  it('edits inside a sequence by index', () => {
    expect(editYaml(text, [{ path: ['tags', 1], value: 'overgrown' }])).toBe(text.replace('- ruined', '- overgrown'));
    expect(editYaml(text, [{ path: ['tags', 0], delete: true }, { path: ['tags', 0], value: 'night' }]))
      .toBe(text.replace('  - outdoor\n  - ruined\n', '  - night\n'));
  });

  it("keeps an untouched flow collection's padding as it was written", () => {
    const flow = 'who: [$anyone]\nat: { x: 1, z: 2 }\nboth: [{a: 1}, [ b ]]\ntext: Hello.\n';
    expect(editYaml(flow, [{ path: ['text'], value: 'Bye.' }])).toBe(flow.replace('Hello.', 'Bye.'));
    expect(editYaml(flow, [{ path: ['who', 1], value: 'tal' }])).toBe(flow.replace('[$anyone]', '[$anyone, tal]'));
  });
});

describe('diffInto', () => {
  const diff = (was: unknown, now: unknown) => {
    const edits: YamlEdit[] = [];
    diffInto(['on'], was, now, edits);
    return edits;
  };

  it('edits only the leaves that changed', () => {
    expect(diff({ a: { b: 1, c: [1, 2] } }, { a: { b: 1, c: [1, 3] } })).toEqual([{ path: ['on', 'a', 'c', 1], value: 3 }]);
    expect(diff({ a: 1 }, { a: 1 })).toEqual([]);
  });

  it('deletes keys gone (or undefined) and trailing items, and appends new ones', () => {
    expect(diff({ a: 1, b: 2, c: 3 }, { a: 1, c: undefined, d: 4 })).toEqual([
      { path: ['on', 'b'], delete: true },
      { path: ['on', 'c'], delete: true },
      { path: ['on', 'd'], value: 4 },
    ]);
    expect(diff([1, 2, 3], [1])).toEqual([{ path: ['on', 2], delete: true }, { path: ['on', 1], delete: true }]);
    expect(diff([1], [1, 2])).toEqual([{ path: ['on', 1], value: 2 }]);
    expect(diff({ a: 1 }, undefined)).toEqual([{ path: ['on'], delete: true }]);
    expect(diff(undefined, { a: 1 })).toEqual([{ path: ['on'], value: { a: 1 } }]);
  });
});
