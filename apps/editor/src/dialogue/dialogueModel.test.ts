// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Effect } from '@another-unity/engine';
import { choice, conversation, game, object, screen } from '../model/testGame';
import { editYaml } from '../model/yamlEdit';
import { missingVoices } from '../model/voices';
import { cast, choiceResults, conversationEdits, editDialogue, menus, newConversation, playTarget } from './dialogueModel';

const archive = conversation('archive',
  choice(1, 2, { next: 2 }),
  choice(2, 1),
  choice(1, 1, { changes: [{ to: 'enabled', situation: 2, key: 1 }] }),
  choice(1, 5),
);

describe('the dialogue model', () => {
  it('labels choices by menu number and key order', () => {
    expect(menus(archive).map(m => [m.situation, m.choices.map(c => [c.label, c.index])])).toEqual([
      [1, [['1a', 2], ['1b', 0], ['1c', 3]]],
      [2, [['2a', 1]]],
    ]);
  });

  it('addChoice picks the next free key', () => {
    const after = editDialogue(archive, { type: 'addChoice', situation: 1 });
    expect(after.responses).toHaveLength(5);
    expect(after.responses[4]).toEqual({ situation: 1, key: 6, text: '', state: 'enabled', who: ['$anyone'] });
    expect(editDialogue(archive, { type: 'addMenu' }).responses[4]).toMatchObject({ situation: 3, key: 1 });
  });

  it('turning on another choice writes a change to enabled', () => {
    const after = editDialogue(archive, { type: 'turns', index: 0, target: '2a', to: 'enabled' });
    expect(after.responses[0].changes).toEqual([{ to: 'enabled', situation: 2, key: 1 }]);
    const off = editDialogue(after, { type: 'turns', index: 0, target: '2a', to: 'disabled' });
    expect(off.responses[0].changes).toEqual([{ to: 'disabled', situation: 2, key: 1 }]);
    expect(editDialogue(off, { type: 'turns', index: 0, target: '2a', to: null }).responses[0].changes).toBeUndefined();
  });

  it('setting replies clears the exchange', () => {
    const talky = editDialogue(archive, { type: 'exchange', index: 1, lines: [{ speaker: 'vashti', text: 'Explorers.' }] });
    expect(talky.responses[1].exchange).toEqual([{ speaker: 'vashti', text: 'Explorers.' }]);
    const replied = editDialogue(talky, { type: 'replies', index: 1, replier: 'vashti', lines: [{ text: 'Not yet.' }, { text: 'Ask again.' }] });
    expect(replied.responses[1]).toMatchObject({ replier: { object: 'vashti' }, replies: [{ text: 'Not yet.' }, { text: 'Ask again.' }] });
    expect(replied.responses[1].exchange).toBeUndefined();
    const back = editDialogue(replied, { type: 'exchange', index: 1, lines: [{ speaker: 'vashti', text: 'Look, then.' }] });
    expect(back.responses[1].replies).toBeUndefined();
  });

  it("sets and clears the menu line's voice and a variant's", () => {
    const voiced = editDialogue(archive, { type: 'voice', index: 0, voice: 'rey_001' });
    expect(voiced.responses[0].voice).toBe('rey_001');
    expect(editDialogue(voiced, { type: 'voice', index: 0, voice: null }).responses[0]).not.toHaveProperty('voice');
    const varied = editDialogue(archive, { type: 'variant', index: 0, speaker: 'tal', line: { text: 'Hi.', voice: 'tal_001' } });
    expect(varied.responses[0].variants).toEqual({ tal: { text: 'Hi.', voice: 'tal_001' } });
  });

  it('deleting a choice removes changes that point at it', () => {
    const after = editDialogue(archive, { type: 'delete', index: 1 });
    expect(after.responses.map(r => [r.situation, r.key])).toEqual([[1, 2], [1, 1], [1, 5]]);
    expect(after.responses[1].changes).toBeUndefined();
  });

  it('cast lists crew before repliers', () => {
    const c = game({
      screens: [screen('kessa.ruins')],
      objects: [
        object('vashti', 'kessa.ruins'),
        object('tal', null, [], { crew: true }),
        object('reyes', null, [], { crew: true }),
        object('lamp', 'kessa.ruins'),
        object('okafor', null, [], { crew: true }),
      ],
      conversations: [conversation('archive', choice(1, 1, { replier: { object: 'vashti' }, replies: [{ text: 'Hm.' }] }))],
    });
    c.start.awayTeam = ['reyes', 'tal'];
    expect(cast(c)).toEqual([
      { id: 'reyes', name: 'reyes', colour: '#ffbb99', crew: true },
      { id: 'tal', name: 'tal', colour: '#9999ff', crew: true },
      { id: 'okafor', name: 'okafor', colour: '#99ccff', crew: true },
      { id: 'vashti', name: 'vashti', colour: '#cc99cc', crew: false },
    ]);
  });

  it("writes only the changed response's keys, keeping the file's comments", () => {
    const text = 'id: archive\nresponses:\n  # the greeting\n  - { situation: 1, key: 1, text: Hello., state: enabled, who: [$anyone] }\n  - situation: 1\n    key: 2\n    text: Bye. # leaving\n    state: enabled\n    who: [$anyone]\n';
    const before = parse(text) as typeof archive;
    const after = editDialogue(before, { type: 'text', index: 1, text: 'Farewell.' });
    const edits = conversationEdits(before, after);
    expect(edits).toEqual([{ path: ['responses', 1, 'text'], value: 'Farewell.' }]);
    const written = editYaml(text, edits);
    expect(written).toContain('# the greeting');
    expect(parse(written)).toEqual(after);

    const deleted = editDialogue(after, { type: 'delete', index: 0 });
    const added = editDialogue(deleted, { type: 'addChoice', situation: 1 });
    expect(parse(editYaml(written, conversationEdits(after, added)))).toEqual(added);
  });

  it('edits inside nested values leaf by leaf, keeping their comments and flow style', () => {
    const text = [
      'id: archive',
      'responses:',
      '  - situation: 1',
      '    key: 1',
      '    text: We mean no harm.',
      '    state: enabled',
      '    who: [$anyone]',
      '    variants:',
      '      tal: { text: We are explorers., voice: tal_001 }',
      '      okafor: { text: We only want to learn. }',
      '    # what follows the choice',
      '    exchange:',
      '      - { speaker: vashti, text: Explorers. }',
      '      - { speaker: okafor, text: The vaults are empty., optional: true } # chimes in',
      '',
    ].join('\n');
    const before = parse(text) as typeof archive;
    const write = (e: Parameters<typeof editDialogue>[1]) => editYaml(text, conversationEdits(before, editDialogue(before, e)));

    const line = write({ type: 'exchange', index: 0, lines: [{ speaker: 'vashti', text: 'Explorers, again.' }, before.responses[0].exchange![1]] });
    expect(line).toBe(text.replace('text: Explorers. }', 'text: "Explorers, again." }'));
    expect(write({ type: 'who', index: 0, who: ['tal', 'okafor'] })).toBe(text.replace('who: [$anyone]', 'who: [tal, okafor]'));
    expect(write({ type: 'who', index: 0, who: [] })).toBe(text.replace('who: [$anyone]', 'who: []'));
    expect(write({ type: 'variant', index: 0, speaker: 'tal', line: { text: 'We are explorers.', voice: 'tal_002' } }))
      .toBe(text.replace('voice: tal_001', 'voice: tal_002'));
    expect(conversationEdits(before, editDialogue(before, { type: 'exchange', index: 0, lines: before.responses[0].exchange!.slice(0, 1) })))
      .toEqual([{ path: ['responses', 0, 'exchange', 1], delete: true }]);
  });

  it("reads a choice's give and take results, and leaves other effects hand-written", () => {
    const results = (...fx: Effect[]) => choiceResults(choice(1, 1, { results: [[{ do: fx }]] }));
    expect(results({ alter: { object: 'key', get: true, active: true } }, { flag: { set: 'met' } })).toEqual([{ give: 'key' }, { flag: { set: 'met' } }]);
    expect(results({ say: { who: 'kim', text: 'Hm.' } })).toBeNull();
    // (the panel writes no stop: one that has it is hand-written)
    expect(results({ alter: { object: 'key', active: false }, stop: true })).toBeNull();
  });

  it('writes give and take results as the engine reads them', () => {
    const after = editDialogue(archive, { type: 'results', index: 0, effects: [{ give: 'key' }, { take: 'rod' }] });
    expect(after.responses[0].results).toEqual([[{ do: [{ alter: { object: 'key', get: true, active: true } }, { alter: { object: 'rod', active: false } }] }]]);
  });

  it('a new conversation has one menu with one choice', () => {
    expect(newConversation('vashti_archive')).toEqual({ id: 'vashti_archive', responses: [{ situation: 1, key: 1, text: '', state: 'enabled', who: ['$anyone'] }] });
    expect(() => newConversation('Vashti')).toThrow(/a-z/);
  });

  it('a voice is missing when no file under audio/voice/ has it as its name', () => {
    const r = choice(1, 1, { voice: 'rey_001', variants: { tal: { text: 'Hi.', voice: 'tal_001' } }, exchange: [{ speaker: 'vashti', text: 'Hm.', voice: 'vsh_001' }] });
    expect(missingVoices(r, ['art/rooms/x.png', 'audio/voice/kessa/rey_001.ogg', 'audio/voice/vsh_001.wav'])).toEqual({ voices: 3, missing: ['tal_001'] });
  });

  it('plays a conversation from the scene of the hotspot that talks with it, at the start or its first entry', () => {
    const g = game({
      screens: [screen('kessa.ruins', ['arrival', 'gate']), screen('kessa.vault', ['vashti', 'from_ruins', 'from_ruins.1'])],
      objects: [
        object('note', null, [], { talk: '@archive,1' }),
        object('vashti', 'kessa.vault', [], { at: 'vashti', talk: '@archive,2' }),
        object('guard', 'kessa.ruins', [], { talk: '@watch,1' }),
      ],
      conversations: [archive, conversation('watch', choice(1, 1)), conversation('nobody', choice(1, 1))],
    });
    // (not the marker vashti stands at, nor a team slot)
    expect(playTarget(g, 'archive')).toEqual({ screen: 'kessa.vault', entry: 'from_ruins', object: 'vashti' });
    // (the start scene: from where the game starts)
    expect(playTarget({ ...g, start: { ...g.start, entrance: 'gate' } }, 'watch')).toEqual({ screen: 'kessa.ruins', entry: 'gate', object: 'guard' });
    expect(playTarget(g, 'nobody')).toBeUndefined();
    // (a talk string that only starts like the id's)
    expect(playTarget({ ...g, objects: { ...g.objects, guard: { ...g.objects.guard, talk: '@watchman,1' } } }, 'watch')).toBeUndefined();
    // (a scene with no entry can't be played)
    expect(playTarget({ ...g, screens: { ...g.screens, 'kessa.vault': screen('kessa.vault', ['vashti']) } }, 'archive')).toBeUndefined();
  });
});
