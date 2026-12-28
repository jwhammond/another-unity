// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Items as the editor handles them (spec 2026-12-26-editor-items): the give and take effects, the carrying tests, an
 * item's state and pick-up rules, and where each is used; all in the engine's own format.
 */
import { NONE, type Check, type Effect, type FlagFx, type GameContent, type Line, type ObjectDef, type RuleGroup } from '@another-unity/engine';
import { parse } from 'yaml';
import { ruleGroups, ruleSources, type RuleSource } from './rules';
import { sceneName } from './scene';
import { diffInto, type YamlEdit } from './yamlEdit';

export type ItemFx = { give: string } | { take: string };
export type EditorFx = { flag: FlagFx } | ItemFx | { cutscene: string };

/** Whether two plain values are the same, key order aside. */
function same(a: unknown, b: unknown): boolean {
  const edits: YamlEdit[] = [];
  diffInto([], a, b, edits);
  return edits.length === 0;
}

export function fxEffect(fx: EditorFx): Effect {
  if ('flag' in fx) return { flag: fx.flag };
  if ('cutscene' in fx) return { cutscene: fx.cutscene };
  // (`active`, so an item taken earlier comes back)
  if ('give' in fx) return { alter: { object: fx.give, get: true, active: true } };
  return { alter: { object: fx.take, active: false } };
}

/** The effect as the editor's effects list has it, or null for any it can't show; `stop` is ignored. */
export function effectFx(e: Effect): EditorFx | null {
  const { stop: _, ...fx } = e;
  let read: EditorFx | null = null;
  if ('flag' in fx) read = { flag: fx.flag };
  else if ('cutscene' in fx) read = { cutscene: fx.cutscene };
  else if ('alter' in fx) {
    const { object, get } = fx.alter;
    read = get ? { give: object } : { take: object };
  }
  // (only exactly what the editor writes)
  return read && same(fx, fxEffect(read)) ? read : null;
}

/** An item the team must be carrying. (There is no "not carrying": no check passes both a taken item and one never had.) */
export interface CarryTest { item: string }

/** The most checks a condition may have (content/schema.ts). */
export const MAX_CHECKS = 4;

export function carryCheck({ item }: CarryTest): Check {
  return { object: item, status: 'inInventory' };
}

export function checkCarry(c: Check): CarryTest | null {
  if ('emptyAt' in c) return null;
  const test = { item: c.object };
  return same(c, carryCheck(test)) ? test : null;
}

export type ItemState = 'carried' | 'placed' | 'none';

export function itemState(def: ObjectDef): ItemState {
  if (def.inventory) return 'carried';
  return def.screen !== null ? 'placed' : 'none';
}

/** Object id → the file it is in. */
export function objectPaths(files: Map<string, { path: string; text: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { path, text } of files.values()) {
    if (!path.startsWith('objects/') || !path.endsWith('.yaml')) continue;
    let id: unknown;
    try {
      id = (parse(text) as { id?: unknown } | null)?.id;
    } catch {
      continue;
    }
    if (typeof id === 'string') out[id] = path;
  }
  return out;
}

export interface ItemRef {
  kind: 'placed' | 'use' | 'give' | 'take' | 'carrying';
  source: RuleSource['kind'];
  id: string;
  label: string;
}

const KINDS: ItemRef['kind'][] = ['placed', 'use', 'give', 'take', 'carrying'];

/** Everywhere the item lies or a rule is about it, one entry per kind and rule list, in KINDS' order. */
export function itemRefs(c: GameContent, item: string): ItemRef[] {
  const out: ItemRef[] = [];
  const add = (ref: ItemRef) => {
    if (!out.some(r => r.kind === ref.kind && r.source === ref.source && r.id === ref.id && r.label === ref.label)) out.push(ref);
  };
  const def = c.objects[item];
  if (def && itemState(def) === 'placed') add({ kind: 'placed', source: 'object', id: item, label: sceneName(def.screen!) });

  for (const source of ruleSources(c)) {
    const { kind: from, id } = source;
    // (ruleSources words these '<name> (<list>)', '<id>: menu n, choice k' and 'cutscene <id>')
    const label = from === 'object'
      ? `${c.objects[id].name} · ${source.label.slice(c.objects[id].name.length + 2, -1)}`
      : from === 'conversation' ? `${id} · ${source.label.slice(id.length + 2)}` : source.label;
    const found = (kind: ItemRef['kind']) => add({ kind, source: from, id, label });
    for (const { group } of ruleGroups(source.groups)) {
      if (group.when?.other === item) found('use');
      if (group.when?.checks?.some(check => checkCarry(check)?.item === item)) found('carrying');
      for (const effect of group.do) {
        const fx = effectFx(effect);
        if (!fx) continue;
        if ('give' in fx && fx.give === item) found('give');
        if ('take' in fx && fx.take === item) found('take');
      }
    }
  }
  return out.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
}

/** Every object some rule gives or tests as carried. (Not takes: hand-written rules switch doors and figures off that way.) */
function handled(c: GameContent): Set<string> {
  const out = new Set<string>();
  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      for (const check of group.when?.checks ?? []) {
        const test = checkCarry(check);
        if (test) out.add(test.item);
      }
      for (const effect of group.do) {
        const fx = effectFx(effect);
        if (fx && 'give' in fx) out.add(fx.give);
      }
    }
  }
  return out;
}

const marked = (c: GameContent, id: string, path: string | undefined): boolean =>
  path?.startsWith('objects/items/') || path?.startsWith('objects/inventory/') || c.objects[id]?.inventory === true;

/** By its folder, its flag, or a rule that gives it or tests it as carried. */
export function isItem(c: GameContent, id: string, path?: string): boolean {
  return marked(c, id, path) || handled(c).has(id);
}

/** The game's item ids, sorted; `paths` is object id → file path. */
export function items(c: GameContent, paths: Record<string, string>): string[] {
  const ruled = handled(c);
  return Object.keys(c.objects).filter(id => marked(c, id, paths[id]) || ruled.has(id)).sort();
}

/** How near a crew member walks before picking an item up, in metres. */
export const PICKUP_REACH = 0.6;

type Said = { speaker: string; line: Line };
type Near = { dist: number; at: string };

/**
 * The rules that pick an item up: `get` for dragging it to the inventory, `use` (put ahead of any others) for a click.
 * `near` walks up to it first; `said` is the line spoken as it is taken.
 */
export function pickupGroups(id: string, near: Near | null, said: Said | null): { get: RuleGroup[]; use: RuleGroup[] } {
  const take = (): Effect[] => [
    ...(said
      ? [{ say: { who: said.speaker, text: said.line.text, ...(said.line.voice !== undefined ? { voice: said.line.voice } : {}) } }]
      : []),
    { alter: { object: id, get: true }, stop: true },
  ];
  return {
    get: [{ ...(near ? { when: { near: { ...near } } } : {}), do: take() }],
    use: [{ when: { other: NONE, ...(near ? { near: { ...near } } : {}) }, do: take() }],
  };
}

/**
 * The item's pick-up rules as pickupGroups writes them with PICKUP_REACH, or null if it has none or they are
 * hand-written. `at` is the marker walked to, null without a walk.
 */
export function readPickup(def: ObjectDef): { said: Said | null; walks: boolean; at: string | null } | null {
  const get = def.on?.get;
  const use = def.on?.use?.[0];
  if (get?.length !== 1 || !use) return null;
  const first = get[0].do[0];
  const said = first && 'say' in first
    ? { speaker: first.say.who, line: { text: first.say.text, ...(first.say.voice !== undefined ? { voice: first.say.voice } : {}) } }
    : null;
  const near = get[0].when?.near;
  if (near && (near.dist !== PICKUP_REACH || typeof near.at !== 'string')) return null;
  const at = near?.at ?? null;
  const written = pickupGroups(def.id, at === null ? null : { dist: PICKUP_REACH, at }, said);
  return same(get, written.get) && same(use, written.use[0]) ? { said, walks: at !== null, at } : null;
}
