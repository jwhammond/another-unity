// SPDX-License-Identifier: GPL-3.0-or-later
/** Editors for story flags: the tests a rule waits on and the changes it makes; in view mode, the changes as text. */
import type { JSX } from 'preact';
import type { FlagDef, FlagFx, FlagTest } from '@another-unity/engine';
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
export function FlagTests({ flags, tests, onChange }: { flags: Record<string, FlagDef>; tests: FlagTest[]; onChange(tests: FlagTest[]): void }): JSX.Element {
  const ids = Object.keys(flags).sort();
  const put = (i: number, t: FlagTest | null) => onChange(t ? tests.map((x, j) => (j === i ? t : x)) : tests.filter((_, j) => j !== i));
  return (
    <>
      {tests.length === 0 && <p class="empty">always</p>}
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

/** What a rule does to the story flags. */
export function FlagEffects({ flags, effects, onChange }: { flags: Record<string, FlagDef>; effects: FlagFx[]; onChange(effects: FlagFx[]): void }): JSX.Element | null {
  const ids = Object.keys(flags).sort();
  const put = (i: number, fx: FlagFx | null) => onChange(fx ? effects.map((x, j) => (j === i ? fx : x)) : effects.filter((_, j) => j !== i));
  if (VIEW_ONLY) {
    return effects.length === 0 ? null : (
      <p class="hotspot-effects">then {effects.map(fx => ('set' in fx ? `set ${fx.set}` : 'clear' in fx ? `clear ${fx.clear}` : `add ${fx.add.by} to ${fx.add.flag}`)).join(', ')}</p>
    );
  }
  return (
    <>
      {effects.map((fx, i) => {
        const flag = fxFlag(fx);
        const counter = flags[flag]?.kind === 'counter';
        return (
          <div class="hotspot-row" key={i}>
            <span class="hotspot-then">then</span>
            {counter
              ? <span class="hotspot-then">add</span>
              : (
                <select aria-label="Flag change" value={'clear' in fx ? 'clear' : 'set'} onChange={e => put(i, e.currentTarget.value === 'clear' ? { clear: flag } : { set: flag })}>
                  <option value="set">set</option>
                  <option value="clear">clear</option>
                </select>
              )}
            {counter && 'add' in fx && <input type="number" aria-label="By" value={fx.add.by} onChange={e => put(i, { add: { flag, by: Number(e.currentTarget.value) } })} />}
            <select aria-label="Flag" value={flag} onChange={e => { const f = flags[e.currentTarget.value]; if (f) put(i, firstFx(f)); }}>
              {optionsWith(ids, flag).map(id => <option key={id} value={id}>{id}</option>)}
            </select>
            <button type="button" class="hotspot-remove" aria-label="Remove this change" onClick={() => put(i, null)}>×</button>
          </div>
        );
      })}
      {ids.length > 0 && <button type="button" class="hotspot-add" onClick={() => onChange([...effects, firstFx(flags[ids[0]])])}>+ flag change</button>}
    </>
  );
}
