// SPDX-License-Identifier: GPL-3.0-or-later
/** The story-flags table: where each flag is set and where it is tested. */
import type { FlagDef, FlagFx, GameContent } from '@another-unity/engine';
import { ruleGroups, ruleSources } from './rules';

export interface FlagRef {
  kind: 'object' | 'conversation' | 'cutscene' | 'trigger';
  id: string;
  label: string;
}

const flagOf = (f: FlagFx): string => ('set' in f ? f.set : 'clear' in f ? f.clear : f.add.flag);

export function flagsIndex(c: GameContent): Record<string, { def: FlagDef; setBy: FlagRef[]; usedBy: FlagRef[] }> {
  const index: ReturnType<typeof flagsIndex> = Object.fromEntries(Object.values(c.flags).map(def => [def.id, { def, setBy: [], usedBy: [] }]));
  const add = (list: FlagRef[] | undefined, { kind, id, label }: FlagRef) => {
    if (list && !list.some(r => r.kind === kind && r.id === id && r.label === label)) list.push({ kind, id, label });
  };
  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      for (const t of group.when?.flags ?? []) add(index[t.flag]?.usedBy, source);
      for (const fx of group.do) {
        if ('flag' in fx) add(index[flagOf(fx.flag)]?.setBy, source);
      }
    }
  }
  return index;
}
