// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * One cue of a cutscene, opened from its key: its time and each field of what it does, written as it changes. An effect it has
 * no fields for shows as its hand-written YAML, read-only, with Delete. What a track's "+" adds is here too (starterDo).
 */
import type { JSX } from 'preact';
import { stringify } from 'yaml';
import {
  CREW_ACTIONS, CUE_STYLES, CUE_WEAPONS, FADE_TO, isCueFx, TRANSITIONS,
  type CrewAction, type CueDo, type CuePoint, type CueStyle, type CueWeapon, type CutsceneDef, type FadeTo, type GameContent, type ScreenFx,
  type TransitionKind,
} from '@another-unity/engine';
import { entryPoints } from '../model/scene';
import { TRANSITION_NAMES } from '../scene/transitionNames';
import type { TrackId } from './timelineModel';

/** What a track's "+" can add. */
export type AddKind = 'walk' | 'anim' | 'fire' | 'beam' | 'say' | 'sound' | 'caption' | 'card' | 'pan' | 'fade' | 'set' | 'clear' | 'screen';

export const KIND_LABELS: Record<AddKind, string> = {
  walk: 'Walk', anim: 'Anim', fire: 'Fire', beam: 'Beam', say: 'Say', sound: 'Sound', caption: 'Caption', card: 'Card',
  pan: 'Pan', fade: 'Fade', set: 'Set flag', clear: 'Clear flag', screen: 'Screen change',
};

/** The kinds of cue each track takes. */
export function kindsOf(track: TrackId): AddKind[] {
  if (track.startsWith('actor:')) return ['walk', 'anim', 'fire', 'beam', 'say'];
  if (track === 'sound') return ['sound'];
  if (track === 'caption') return ['caption', 'card'];
  if (track === 'camera') return ['pan', 'fade'];
  return ['set', 'clear', 'screen'];
}

/** Who a cue can be about: whatever is on the cutscene's screen, and the away team (`crew`) it plays with. */
export function castOf(c: GameContent, def: CutsceneDef, crew: string[]): string[] {
  return Object.values(c.objects).filter(o => o.screen === def.screen || crew.includes(o.id)).map(o => o.id).sort();
}

/**
 * A new cue of `kind` (on the actor `who`'s track for an actor's), with what it needs filled in from the game: the screen's
 * first marker for a walk, someone else to fire at, the first flag, another scene's first entry. Undefined if the game has
 * nothing it needs (no one to fire at, no flag, no other scene with an entry).
 */
export function starterDo(kind: AddKind, c: GameContent, def: CutsceneDef, crew: string[], who: string | null, pan: number): CueDo | undefined {
  const screen = c.screens[def.screen];
  const flag = Object.keys(c.flags).sort()[0];
  switch (kind) {
    case 'walk': {
      const marker = screen ? Object.keys(screen.markers)[0] : undefined;
      return who === null ? undefined : { walk: { who, to: marker ?? { x: 320, y: 400 } } };
    }
    case 'anim': return who === null ? undefined : { anim: { who, play: c.objects[who]?.crew ? 'point' : 0 } };
    case 'fire': {
      const at = castOf(c, def, crew).find(id => id !== who);
      return who === null || at === undefined ? undefined : { fire: { who, at } };
    }
    case 'beam': return who === null ? undefined : { beam: { who, in: true } };
    case 'say': return who === null ? undefined : { say: { who, text: 'Line' } };
    case 'sound': return { play: { sound: 'sound' } };
    case 'caption': return { caption: { text: 'Caption' } };
    case 'card': return { card: { lines: ['Card'] } };
    case 'pan': return { pan: { x: Math.round(pan) } };
    case 'fade': return { fade: { to: 'black', seconds: 1 } };
    case 'set': return flag === undefined ? undefined : { flag: { set: flag } };
    case 'clear': return flag === undefined ? undefined : { flag: { clear: flag } };
    case 'screen': {
      const to = Object.values(c.screens).map(s => ({ id: s.id, entry: entryPoints(s, c.objects)[0] }))
        .find(s => s.id !== def.screen && s.entry !== undefined);
      return to ? { screen: { to: to.id, entrance: to.entry } } : undefined;
    }
  }
}

export function CuePanel({ c, def, crew, index, readOnly, picking, onChange, onTime, onDelete, onPick, onClose }: {
  c: GameContent;
  def: CutsceneDef;
  /** The away team it plays with. */
  crew: string[];
  index: number;
  readOnly: boolean;
  /** Whether the preview waits for a click to pick a point. */
  picking: boolean;
  /** Writes what the cue does; false if it was refused, and the field goes back. */
  onChange(d: CueDo): boolean;
  onTime(t: number): boolean;
  onDelete(): void;
  /** Takes the next click on the preview as a point in scene pixels. */
  onPick(take: (p: { x: number; y: number }) => void): void;
  onClose(): void;
}): JSX.Element | null {
  const cue = def.cues[index];
  if (!cue) return null;
  const d = cue.do;
  const name = (id: string) => c.objects[id]?.name ?? id;
  const fields = readOnly ? null : cueFields(d, { c, def, crew, picking, onChange, onPick, name });
  return (
    <section class="cue-panel" aria-label="Cue">
      <h4 class="rule" style={{ '--colour': '#ff9966' }}><span>Cue {index + 1}</span></h4>
      <div class="hotspot-row">
        {readOnly ? <span>at {cue.t} s</span> : (
          <label class="scene-option">Time <input aria-label="Time" type="number" min={0} max={def.length} step={0.1} value={cue.t}
            onChange={e => { const t = Number(e.currentTarget.value); if (!Number.isFinite(t) || !onTime(t)) e.currentTarget.value = String(cue.t); }} /> s</label>
        )}
        <span class="fill" />
        {!readOnly && <button type="button" class="background-button" style={{ '--colour': '#cc6666' }} onClick={onDelete}>Delete cue</button>}
        <button type="button" class="background-button" style={{ '--colour': '#9999ff' }} onClick={onClose}>Close</button>
      </div>
      {fields ?? (
        <>
          {!readOnly && <p class="scene-note">Hand-written: edit it in the file.</p>}
          <pre class="cue-yaml">{stringify(d, { lineWidth: 0 }).trimEnd()}</pre>
        </>
      )}
    </section>
  );
}

interface Ctx {
  c: GameContent;
  def: CutsceneDef;
  crew: string[];
  picking: boolean;
  onChange(d: CueDo): boolean;
  onPick(take: (p: { x: number; y: number }) => void): void;
  name(id: string): string;
}

/** The fields for what a cue does, or null for an effect the panel has none for. */
function cueFields(d: CueDo, x: Ctx): JSX.Element | null {
  const { c, def, onChange: set } = x;
  const markers = Object.keys(c.screens[def.screen]?.markers ?? {});
  const who = (value: string, to: (who: string) => CueDo) => <Who x={x} value={value} onChange={w => set(to(w))} />;
  if (isCueFx(d)) {
    if ('walk' in d) {
      const w = d.walk;
      return (
        <div class="cue-fields">
          {who(w.who, v => ({ walk: { ...w, who: v } }))}
          <label class="scene-option">To <Point value={w.to} markers={markers} label="Walk to" onChange={to => set({ walk: { ...w, to } })} /></label>
          <button type="button" class="background-button" style={{ '--colour': '#77dd99' }} aria-pressed={x.picking}
            onClick={() => x.onPick(p => set({ walk: { ...w, to: p } }))}>{x.picking ? 'Click the picture…' : 'Pick on the picture'}</button>
          <NumberField label="Speed" value={w.speed} min={0.1} unit="m/s" onChange={speed => set({ walk: { ...w, speed } })} />
        </div>
      );
    }
    if ('anim' in d) {
      const a = d.anim;
      return (
        <div class="cue-fields">
          {who(a.who, v => ({ anim: { ...a, who: v } }))}
          <TextField label="Play" value={String(a.play)} onChange={play => {
            // (a sprite animation's number, or a crew action)
            const n = Number(play);
            if (/^\d+$/.test(play.trim()) && Number.isInteger(n)) return set({ anim: { ...a, play: n } });
            if ((CREW_ACTIONS as readonly string[]).includes(play.trim())) return set({ anim: { ...a, play: play.trim() as CrewAction } });
            return false;
          }} hint={`a number, or ${CREW_ACTIONS.join(', ')}`} />
        </div>
      );
    }
    if ('fire' in d) {
      const f = d.fire;
      return (
        <div class="cue-fields">
          {who(f.who, v => ({ fire: { ...f, who: v } }))}
          <label class="scene-option">At <Who x={x} value={f.at} label="Fire at" onChange={at => set({ fire: { ...f, at } })} /></label>
          <Choice label="Weapon" value={f.weapon ?? 'phaser'} options={CUE_WEAPONS} onChange={v => set({ fire: { ...f, weapon: v as CueWeapon } })} />
        </div>
      );
    }
    if ('beam' in d) {
      const b = d.beam;
      return (
        <div class="cue-fields">
          {who(b.who, v => ({ beam: { ...b, who: v } }))}
          <Choice label="Beam" value={b.in ? 'in' : 'out'} options={['in', 'out']}
            onChange={v => set({ beam: v === 'in' ? { who: b.who, in: true } : { who: b.who, out: true } })} />
          {b.in && (
            <label class="scene-option">At <select aria-label="Beam at" value={b.at ?? ''} onChange={e => { if (!set({ beam: { ...b, at: e.currentTarget.value || undefined } })) e.currentTarget.value = b.at ?? ''; }}>
              <option value="">where it stands</option>
              {markers.map(m => <option key={m} value={m}>{m}</option>)}
            </select></label>
          )}
        </div>
      );
    }
    if ('caption' in d) {
      const q = d.caption;
      return (
        <div class="cue-fields">
          <TextField label="Caption text" value={q.text} onChange={text => set({ caption: { ...q, text } })} />
          <Choice label="Style" value={q.style ?? 'plain'} options={CUE_STYLES} onChange={v => set({ caption: { ...q, style: v as CueStyle } })} />
          <NumberField label="Seconds" value={q.seconds} min={0} unit="s" onChange={seconds => set({ caption: { ...q, seconds } })} />
        </div>
      );
    }
    if ('card' in d) {
      const q = d.card;
      return (
        <div class="cue-fields">
          <label class="scene-option">Lines <textarea aria-label="Card lines" rows={3} value={q.lines.join('\n')}
            onChange={e => { if (!set({ card: { ...q, lines: e.currentTarget.value.split('\n') } })) e.currentTarget.value = q.lines.join('\n'); }} /></label>
          <Choice label="Style" value={q.style ?? 'plain'} options={CUE_STYLES} onChange={v => set({ card: { ...q, style: v as CueStyle } })} />
          <NumberField label="Seconds" value={q.seconds} min={0} unit="s" onChange={seconds => set({ card: { ...q, seconds } })} />
        </div>
      );
    }
    if ('pan' in d) {
      const p = d.pan;
      return (
        <div class="cue-fields">
          <NumberField label="Pan to" value={p.x} required unit="px" onChange={v => set({ pan: { ...p, x: Math.round(v!) } })} />
          <NumberField label="Seconds" value={p.seconds} min={0} unit="s" onChange={seconds => set({ pan: { ...p, seconds } })} />
        </div>
      );
    }
    const f = d.fade;
    return (
      <div class="cue-fields">
        <Choice label="Fade to" value={f.to} options={FADE_TO} onChange={v => set({ fade: { ...f, to: v as FadeTo } })} />
        <NumberField label="Seconds" value={f.seconds} min={0} required unit="s" onChange={seconds => set({ fade: { ...f, seconds: seconds! } })} />
      </div>
    );
  }
  if ('say' in d) {
    const s = d.say;
    return (
      <div class="cue-fields">
        {who(s.who, v => ({ ...d, say: { ...s, who: v } }))}
        <TextField label="Line" value={s.text} onChange={text => set({ ...d, say: { ...s, text } })} />
      </div>
    );
  }
  if ('play' in d && d.play.movie === undefined && d.play.sound !== undefined) {
    return (
      <div class="cue-fields">
        <TextField label="Sound" value={d.play.sound} onChange={sound => sound.trim() !== '' && set({ ...d, play: { sound: sound.trim() } })} />
      </div>
    );
  }
  if ('flag' in d && !('add' in d.flag)) {
    const on = 'set' in d.flag;
    const flag = 'set' in d.flag ? d.flag.set : d.flag.clear;
    const flags = [...new Set([...Object.keys(c.flags), flag])].sort();
    return (
      <div class="cue-fields">
        <Choice label="Flag" value={flag} options={flags} onChange={v => set({ ...d, flag: on ? { set: v } : { clear: v } })} />
        <Choice label="To" value={on ? 'set' : 'clear'} options={['set', 'clear']} onChange={v => set({ ...d, flag: v === 'set' ? { set: flag } : { clear: flag } })} />
      </div>
    );
  }
  if ('screen' in d && d.screen.gather === undefined && d.screen.to !== '$ship') {
    const s = d.screen;
    const screens = Object.keys(c.screens).sort();
    const entries = c.screens[s.to] ? entryPoints(c.screens[s.to], c.objects) : [];
    return (
      <div class="cue-fields">
        <Choice label="Screen" value={s.to} options={screens.includes(s.to) ? screens : [s.to, ...screens]}
          onChange={to => set({ ...d, screen: { ...s, to, entrance: c.screens[to] ? entryPoints(c.screens[to], c.objects)[0] : undefined } })} />
        <Choice label="Entrance" value={s.entrance ?? ''} options={s.entrance === undefined || entries.includes(s.entrance) ? entries : [s.entrance, ...entries]}
          onChange={entrance => set({ ...d, screen: { ...s, entrance } })} />
        <Choice label="Transition" value={s.transition ?? 'cut'} options={TRANSITIONS} names={TRANSITION_NAMES}
          onChange={v => set({ ...d, screen: withTransition(s, v as TransitionKind) })} />
      </div>
    );
  }
  return null;
}

/** The screen change with this transition: a cut, the default, is written as none. */
function withTransition(s: ScreenFx, transition: TransitionKind): ScreenFx {
  const { transition: _was, ...rest } = s;
  return transition === 'cut' ? rest : { ...rest, transition };
}

/** Someone the cue is about, from the cast (with the one it names, if that is someone else). */
function Who({ x, value, label = 'Who', onChange }: { x: Ctx; value: string; label?: string; onChange(who: string): boolean }): JSX.Element {
  const cast = castOf(x.c, x.def, x.crew);
  const ids = cast.includes(value) ? cast : [value, ...cast];
  const select = (
    <select aria-label={label} value={value} onChange={e => { if (!onChange(e.currentTarget.value)) e.currentTarget.value = value; }}>
      {ids.map(id => <option key={id} value={id}>{x.name(id)}</option>)}
    </select>
  );
  return label === 'Who' ? <label class="scene-option">Who {select}</label> : select;
}

/** A marker of the screen, or a point in scene pixels (shown, not typed: pick it on the picture). */
function Point({ value, markers, label, onChange }: { value: CuePoint; markers: string[]; label: string; onChange(to: CuePoint): boolean }): JSX.Element {
  const point = typeof value === 'string' ? null : value;
  const named = typeof value === 'string' ? value : '';
  return (
    <select aria-label={label} value={point ? '' : named} onChange={e => { if (!e.currentTarget.value || !onChange(e.currentTarget.value)) e.currentTarget.value = point ? '' : named; }}>
      {point && <option value="">{point.x}, {point.y}</option>}
      {typeof value === 'string' && !markers.includes(value) && <option value={value}>{value}</option>}
      {markers.map(m => <option key={m} value={m}>{m}</option>)}
    </select>
  );
}

function Choice({ label, value, options, names, onChange }: {
  label: string; value: string; options: readonly string[]; names?: Readonly<Record<string, string>>; onChange(v: string): boolean;
}): JSX.Element {
  return (
    <label class="scene-option">{label} <select aria-label={label} value={value} onChange={e => { if (!onChange(e.currentTarget.value)) e.currentTarget.value = value; }}>
      {options.map(o => <option key={o} value={o}>{names?.[o] ?? o}</option>)}
    </select></label>
  );
}

/** Text written on change; `onChange` says whether it took it (else the field goes back). */
function TextField({ label, value, hint, onChange }: { label: string; value: string; hint?: string; onChange(v: string): boolean }): JSX.Element {
  return (
    <label class="scene-option cue-text">{label} <input aria-label={label} value={value} title={hint}
      onChange={e => { const v = e.currentTarget.value; if (v === value || !onChange(v)) e.currentTarget.value = value; }} /></label>
  );
}

/** A number written on change: blank takes an optional one out (undefined); one out of range, or refused, goes back. */
function NumberField({ label, value, min, unit, required = false, onChange }: {
  label: string; value: number | undefined; min?: number; unit: string; required?: boolean; onChange(v: number | undefined): boolean;
}): JSX.Element {
  return (
    <label class="scene-option">{label} <input aria-label={label} type="number" step="any" min={min} value={value ?? ''} placeholder={required ? undefined : 'default'}
      onChange={e => {
        const text = e.currentTarget.value.trim();
        const v = text === '' ? undefined : Number(text);
        const ok = v === undefined ? !required : Number.isFinite(v) && (min === undefined || v >= min);
        if (!ok || !onChange(v)) e.currentTarget.value = value === undefined ? '' : String(value);
      }} /> {unit}</label>
  );
}
