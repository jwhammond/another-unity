// SPDX-License-Identifier: GPL-3.0-or-later
/** Editors for what a rule waits on (story flags, items carried) and what it does (flags, items given and taken). */
import type { JSX } from 'preact';
import type { FlagDef, FlagFx, FlagTest } from '@another-unity/engine';
import { MAX_CHECKS, type CarryTest, type EditorFx } from '../model/items';
import { VIEW_ONLY } from '../store';

/** The ids to pick from: those given, and the current one if it isn't among them. */
export const optionsWith = (ids: string[], current: string): string[] => (ids.includes(current) ? ids : [...ids, current]);

/** A flag test's operator, by the flag's kind. */
type TestOp = 'set' | 'clear' | 'equals' | 'atLeast' | 'atMost';
const opOf = (t: FlagTest): TestOp => (t.is === false ? 'clear' : t.is === true ? 'set' : t.atLeast !== undefined ? 'atLeast' : t.atMost !== undefined ? 'atMost' : 'equals');
const numberOf = (t: FlagTest): number => t.equals ?? t.atLeast ?? t.atMost ?? 0;
function testOf(flag: string, op: TestOp, n: number): FlagTest {
  if (op === 'set' || op === 'clear') return { flag, is: op === 'set' };
  return { flag, [op]: n };
}
const firstTest = (f: FlagDef): FlagTest => (f.kind === 'bool' ? { flag: f.id, is: true } : { flag: f.id, atLeast: 1 });

/** The story flags that must hold: a row each. */
export function FlagTests({ flags, tests, always = true, onChange }: {
  flags: Record<string, FlagDef>;
  tests: FlagTest[];
  /** Whether no tests means the rule always runs (not when it waits on something else). */
  always?: boolean;
  onChange(tests: FlagTest[]): void;
}): JSX.Element {
  const ids = Object.keys(flags).sort();
  const put = (i: number, t: FlagTest | null) => onChange(t ? tests.map((x, j) => (j === i ? t : x)) : tests.filter((_, j) => j !== i));
  return (
    <>
      {tests.length === 0 && always && <p class="empty">always</p>}
      {tests.map((t, i) => {
        const counter = flags[t.flag]?.kind === 'counter';
        const op = opOf(t);
        return (
          <div class="hotspot-row" key={i}>
            <select aria-label="Flag" value={t.flag} onChange={e => { const f = flags[e.currentTarget.value]; if (f) put(i, firstTest(f)); }}>
              {optionsWith(ids, t.flag).map(id => <option key={id} value={id}>{id}</option>)}
            </select>
            <select aria-label="Test" value={op} onChange={e => put(i, testOf(t.flag, e.currentTarget.value as TestOp, numberOf(t)))}>
              {counter
                ? <><option value="equals">=</option><option value="atLeast">≥</option><option value="atMost">≤</option></>
                : <><option value="set">is set</option><option value="clear">is clear</option></>}
            </select>
            {counter && <input type="number" aria-label="Value" value={numberOf(t)} onChange={e => put(i, testOf(t.flag, op, Number(e.currentTarget.value)))} />}
            <button type="button" class="hotspot-remove" aria-label="Remove this test" onClick={() => put(i, null)}>×</button>
          </div>
        );
      })}
      {ids.length > 0
        ? <button type="button" class="scene-button" onClick={() => onChange([...tests, firstTest(flags[ids[0]])])}>Add a flag test</button>
        : <p class="empty">flags.yaml has no flags to test</p>}
    </>
  );
}

const fxFlag = (fx: FlagFx): string => ('set' in fx ? fx.set : 'clear' in fx ? fx.clear : fx.add.flag);
const firstFx = (f: FlagDef): FlagFx => (f.kind === 'bool' ? { set: f.id } : { add: { flag: f.id, by: 1 } });

/** The objects to name items by: each one's name, by id. */
type Objects = Record<string, { name: string }>;

const nameIn = (objects: Objects, id: string): string => objects[id]?.name ?? id;

/** An effect in view mode's words. */
function effectText(fx: EditorFx, objects: Objects): string {
  if ('give' in fx) return `give ${nameIn(objects, fx.give)}`;
  if ('take' in fx) return `take ${nameIn(objects, fx.take)}`;
  if ('cutscene' in fx) return `play cutscene ${fx.cutscene}`;
  const f = fx.flag;
  return 'set' in f ? `set ${f.set}` : 'clear' in f ? `clear ${f.clear}` : `add ${f.add.by} to ${f.add.flag}`;
}

/** What a rule does to the story flags and the items the team carries, and the cutscenes it plays: a row each. */
export function Effects({ flags, items, objects, cutscenes, effects, onChange }: {
  flags: Record<string, FlagDef>;
  items: string[];
  /** The game's objects: the items' names. */
  objects: Objects;
  /** The game's cutscene ids. */
  cutscenes: string[];
  effects: EditorFx[];
  onChange(effects: EditorFx[]): void;
}): JSX.Element | null {
  const ids = Object.keys(flags).sort();
  const put = (i: number, fx: EditorFx | null) => onChange(fx ? effects.map((x, j) => (j === i ? fx : x)) : effects.filter((_, j) => j !== i));
  if (VIEW_ONLY) return effects.length === 0 ? null : <p class="hotspot-effects">then {effects.map(fx => effectText(fx, objects)).join(', ')}</p>;

  const flagRow = (i: number, fx: FlagFx) => {
    const flag = fxFlag(fx);
    const counter = flags[flag]?.kind === 'counter';
    return (
      <>
        {counter
          ? <span class="hotspot-then">add</span>
          : (
            <select aria-label="Flag change" value={'clear' in fx ? 'clear' : 'set'} onChange={e => put(i, { flag: e.currentTarget.value === 'clear' ? { clear: flag } : { set: flag } })}>
              <option value="set">set</option>
              <option value="clear">clear</option>
            </select>
          )}
        {counter && 'add' in fx && <input type="number" aria-label="By" value={fx.add.by} onChange={e => put(i, { flag: { add: { flag, by: Number(e.currentTarget.value) } } })} />}
        <select aria-label="Flag" value={flag} onChange={e => { const f = flags[e.currentTarget.value]; if (f) put(i, { flag: firstFx(f) }); }}>
          {optionsWith(ids, flag).map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      </>
    );
  };
  const itemRow = (i: number, kind: 'give' | 'take', item: string) => {
    const of = (k: string, id: string): EditorFx => (k === 'take' ? { take: id } : { give: id });
    return (
      <>
        <select aria-label="Item change" value={kind} onChange={e => put(i, of(e.currentTarget.value, item))}>
          <option value="give">give</option>
          <option value="take">take</option>
        </select>
        <select aria-label="Item" value={item} onChange={e => put(i, of(kind, e.currentTarget.value))}>
          {optionsWith(items, item).map(id => <option key={id} value={id}>{nameIn(objects, id)}</option>)}
        </select>
      </>
    );
  };

  const cutsceneRow = (i: number, cutscene: string) => (
    <>
      <span class="hotspot-then">play cutscene</span>
      <select aria-label="Play cutscene" value={cutscene} onChange={e => put(i, { cutscene: e.currentTarget.value })}>
        {optionsWith(cutscenes, cutscene).map(id => <option key={id} value={id}>{id}</option>)}
      </select>
    </>
  );

  return (
    <>
      {effects.map((fx, i) => (
        <div class="hotspot-row" key={i}>
          <span class="hotspot-then">then</span>
          {'flag' in fx ? flagRow(i, fx.flag)
            : 'cutscene' in fx ? cutsceneRow(i, fx.cutscene)
              : 'give' in fx ? itemRow(i, 'give', fx.give) : itemRow(i, 'take', fx.take)}
          <button type="button" class="hotspot-remove" aria-label="Remove this change" onClick={() => put(i, null)}>×</button>
        </div>
      ))}
      {ids.length > 0 && <button type="button" class="hotspot-add" onClick={() => onChange([...effects, { flag: firstFx(flags[ids[0]]) }])}>+ flag change</button>}
      {items.length > 0 && (
        <>
          <button type="button" class="hotspot-add" onClick={() => onChange([...effects, { give: items[0] }])}>+ give item</button>
          <button type="button" class="hotspot-add" onClick={() => onChange([...effects, { take: items[0] }])}>+ take item</button>
        </>
      )}
      {cutscenes.length > 0 && <button type="button" class="hotspot-add" onClick={() => onChange([...effects, { cutscene: cutscenes[0] }])}>+ play cutscene</button>}
    </>
  );
}

/** The items that must be carried: a row each. */
export function CarryTests({ items, objects, tests, checksElsewhere, onChange }: {
  items: string[];
  /** The game's objects: the items' names. */
  objects: Objects;
  tests: CarryTest[];
  /** The condition's other checks: they count towards the engine's limit. */
  checksElsewhere: number;
  onChange(tests: CarryTest[]): void;
}): JSX.Element {
  const put = (i: number, t: CarryTest | null) => onChange(t ? tests.map((x, j) => (j === i ? t : x)) : tests.filter((_, j) => j !== i));
  const untested = items.find(id => !tests.some(t => t.item === id));
  return (
    <>
      {tests.map((t, i) => (
        <div class="hotspot-row" key={i}>
          <span class="hotspot-then">carrying</span>
          <select aria-label="Carried item" value={t.item} onChange={e => put(i, { item: e.currentTarget.value })}>
            {optionsWith(items, t.item).map(id => <option key={id} value={id}>{nameIn(objects, id)}</option>)}
          </select>
          <button type="button" class="hotspot-remove" aria-label="Remove this carrying test" onClick={() => put(i, null)}>×</button>
        </div>
      ))}
      {checksElsewhere + tests.length >= MAX_CHECKS
        ? <p class="empty">at most {MAX_CHECKS} checks</p>
        : items.length === 0
          ? <p class="empty">no items to carry yet</p>
          // (none once every item is tested)
          : untested !== undefined && <button type="button" class="scene-button" onClick={() => onChange([...tests, { item: untested }])}>Add a carrying test</button>}
    </>
  );
}
