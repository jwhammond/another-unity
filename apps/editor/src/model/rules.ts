// SPDX-License-Identifier: GPL-3.0-or-later
/** Every rule list in a game, for the map, the flags table and the checks. */
import { cueEffect, type FlagTest, type GameContent, type RuleGroup } from '@another-unity/engine';
import { checkCarry } from './items';

export interface RuleSource {
  kind: 'object' | 'conversation' | 'cutscene';
  id: string;
  /** For people: which list this is. */
  label: string;
  groups: RuleGroup[];
}

export function ruleSources(c: GameContent): RuleSource[] {
  const out: RuleSource[] = [];
  for (const o of Object.values(c.objects)) {
    const add = (list: string, groups: RuleGroup[] | undefined) => {
      if (groups) out.push({ kind: 'object', id: o.id, label: `${o.name} (${list})`, groups });
    };
    for (const [verb, groups] of Object.entries(o.on ?? {})) add(verb, groups);
    for (const [shot, groups] of Object.entries(o.phaser?.on ?? {})) add(`phaser ${shot}`, groups);
  }
  for (const conv of Object.values(c.conversations)) {
    for (const r of conv.responses) {
      for (const groups of r.results ?? []) {
        out.push({ kind: 'conversation', id: conv.id, label: `${conv.id}: menu ${r.situation}, choice ${r.key}`, groups });
      }
    }
  }
  for (const { id, cues } of Object.values(c.cutscenes ?? {})) {
    out.push({ kind: 'cutscene', id, label: `cutscene ${id}`, groups: [{ do: cues.flatMap(cue => cueEffect(cue.do) ?? []) }] });
  }
  return out;
}

/** The groups and those inside their `choose` options, each with every flag test and item carried on the way to it. */
export function* ruleGroups(groups: RuleGroup[], outer: FlagTest[] = [], held: string[] = []): Generator<{ group: RuleGroup; flags: FlagTest[]; carrying: string[] }> {
  for (const group of groups) {
    const flags = [...outer, ...(group.when?.flags ?? [])];
    const carrying = [...held, ...(group.when?.checks ?? []).flatMap(check => checkCarry(check)?.item ?? [])];
    yield { group, flags, carrying };
    for (const fx of group.do) {
      if ('choose' in fx) for (const option of fx.choose.options) yield* ruleGroups(option.do, flags, carrying);
    }
  }
}
