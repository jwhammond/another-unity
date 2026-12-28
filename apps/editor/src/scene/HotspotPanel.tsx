// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The picked hotspot (spec §6.2): its name and look text, the line each item used on it gets, where it leads with the
 * door it opens and the line while it's locked, who it talks as, a ship station's placeholder, and the scene's other
 * hotspots. An item's shows its look text (edited on the Items tab), the line said as it is picked up, and the line each
 * item used on it gets.
 */
import type { JSX } from 'preact';
import { TRANSITIONS, type GameContent, type Line, type ObjectDef, type TransitionKind } from '@another-unity/engine';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import { conditionText } from '../map/MapGraph';
import type { YamlEdit } from '../model/yamlEdit';
import { entryPoints, type DraftHotspot } from '../model/scene';
import { readPickup } from '../model/items';
import { VIEW_ONLY } from '../store';
import { CarryTests, Effects, FlagTests, optionsWith } from '../ui/flagEditors';
import { defaultDoor, doorMasks } from './doors';
import { ANYTHING, hotspotEdits, readHotspot, STATIONS, writeHotspot, type HotspotExit, type HotspotRules, type HotspotUse, type Station } from './hotspotRules';
import { pickupLineEdits } from './itemPlacement';
import type { MaskValue } from './mask';
import { TRANSITION_NAMES } from './transitionNames';

export function HotspotPanel({ c, scene, hotspot, hotspots, labels, names, walkable, file, items, masks, actions, onPick, onEdit, onPreview, onOpenItem }: {
  c: GameContent;
  scene: string;
  hotspot: DraftHotspot;
  /** The scene's hotspots, for its list. */
  hotspots: DraftHotspot[];
  labels: Record<string, string>;
  /** The scenes' names, by id. */
  names: Record<string, string>;
  walkable: boolean;
  /** The hotspot's object file, if the game has one. */
  file: string | undefined;
  /** The game's item ids. */
  items: string[];
  /** The scene's masks: those that open are the doors an exit can open. */
  masks: MaskValue[];
  actions: { label: string; onClick(): void }[];
  onPick(object: string): void;
  onEdit(path: string, edits: YamlEdit[]): void;
  /** Runs the exit's transition on the canvas. */
  onPreview(exit: HotspotExit): void;
  /** Opens the item on the Items tab. */
  onOpenItem(item: string): void;
}): JSX.Element {
  const def = c.objects[hotspot.object];
  const [x0, y0, x1, y1] = hotspot.rect;
  return (
    <Panel title="Hotspot" colour="#cc6666" actions={actions}>
      <div class="scene-panel">
        {def && file && !VIEW_ONLY
          ? <input class="scene-title hotspot-name" aria-label="Name" value={def.name} onChange={e => change(def, file, onEdit, { name: e.currentTarget.value.trim() || def.name })} />
          : <h4 class="scene-title">{labels[hotspot.object]}</h4>}
        <p class="scene-sub">Hotspot · {hotspot.kind} · {hotspot.object}</p>
        <dl class="rows">
          <div><dt>Box</dt><dd>{x0}, {y0} · {x1 - x0} × {y1 - y0}</dd></div>
          {walkable && <div><dt>Walk to</dt><dd>{hotspot.walkTo ? `${hotspot.walkTo.x}, ${hotspot.walkTo.y}` : 'none'}</dd></div>}
        </dl>
        {!def || !file
          ? <p class="empty">Its object isn't in the game yet.</p>
          : hotspot.kind === 'item'
            ? <ItemRules c={c} def={def} items={items} set={next => change(def, file, onEdit, next)} onEdit={edits => onEdit(file, edits)} onOpenItem={onOpenItem} />
            : <Rules c={c} scene={scene} hotspot={hotspot} def={def} names={names} items={items} masks={masks} set={next => change(def, file, onEdit, next)} onPreview={onPreview} />}
        <section aria-label="In this scene">
          <h4 class="rule" style={{ '--colour': '#9999ff' }}><span>In this scene</span></h4>
          <ul class="scene-items">
            {hotspots.map(h => (
              <li key={h.object}>
                <button type="button" aria-pressed={h.object === hotspot.object} onClick={() => onPick(h.object)}>
                  <span>{labels[h.object]}</span><span>{h.kind}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Panel>
  );
}

/** Writes the object with part of its rules changed, editing only the keys that change. */
function change(def: ObjectDef, file: string, onEdit: (path: string, edits: YamlEdit[]) => void, next: Partial<HotspotRules>): void {
  const edits = hotspotEdits(def, writeHotspot(def, { ...readHotspot(def), ...next }));
  if (edits.length > 0) onEdit(file, edits);
}

const nameOf = (c: GameContent, id: string) => c.objects[id]?.name ?? id;

function Rules({ c, scene, hotspot, def, names, items, masks, set, onPreview }: {
  c: GameContent;
  scene: string;
  hotspot: DraftHotspot;
  def: ObjectDef;
  names: Record<string, string>;
  items: string[];
  masks: MaskValue[];
  set(next: Partial<HotspotRules>): void;
  onPreview(exit: HotspotExit): void;
}): JSX.Element {
  const rules = readHotspot(def);
  const { crew, speaker } = voices(c);
  const goes = hotspot.kind === 'exit' || hotspot.kind === 'beam' || rules.exit !== null;

  return (
    <>
      <section aria-label="Look">
        <h4 class="rule" style={{ '--colour': '#99ccff' }}><span>Look</span></h4>
        <LineText line={rules.look} label="Look text" none="no look text" onChange={look => set({ look })} />
      </section>

      {goes && (
        <ExitRows c={c} scene={scene} rules={rules} beam={hotspot.kind === 'beam'} names={names} crew={crew} speaker={speaker} items={items}
          doors={doorMasks(masks).map(m => m.object)} firstDoor={defaultDoor(hotspot.rect, masks)} set={set} onPreview={onPreview} />
      )}

      <Uses c={c} rules={rules} items={items} set={set} />

      <section aria-label="Talk">
        <h4 class="rule" style={{ '--colour': '#cc99cc' }}><span>Talk</span></h4>
        <TalkRow c={c} talk={rules.talk} onChange={talk => set({ talk })} />
      </section>

      {!goes && (
        <section aria-label="Station">
          <h4 class="rule" style={{ '--colour': '#c6c8ff' }}><span>Station</span></h4>
          {VIEW_ONLY
            ? <p class="empty">{rules.station ?? 'none'}</p>
            : (
              <div class="hotspot-row">
                <select aria-label="Station" value={rules.station ?? ''} onChange={e => set({ station: (e.currentTarget.value || null) as Station | null })}>
                  <option value="">none</option>
                  {STATIONS.map(s => <option key={s} value={s}>{s} (placeholder)</option>)}
                </select>
              </div>
            )}
        </section>
      )}
    </>
  );
}

/** The crew who can speak a line, and who does unless picked otherwise (the leader). */
function voices(c: GameContent): { crew: string[]; speaker: string } {
  const crew = Object.values(c.objects).filter(o => o.crew).map(o => o.id).sort();
  return { crew, speaker: c.objects[c.start.leader]?.crew ? c.start.leader : crew[0] ?? c.start.leader };
}

/** The line each item used on it gets, and its effects. */
function Uses({ c, rules, items, set }: { c: GameContent; rules: HotspotRules; items: string[]; set(next: Partial<HotspotRules>): void }): JSX.Element {
  const { crew, speaker } = voices(c);
  const setUse = (i: number, u: HotspotUse | null) =>
    set({ uses: u ? rules.uses.map((x, j) => (j === i ? u : x)) : rules.uses.filter((_, j) => j !== i) });
  const addUse = () => {
    const free = items.find(id => !rules.uses.some(u => u.item === id)) ?? ANYTHING;
    set({ uses: [...rules.uses, { item: free, speaker, line: { text: '' }, effects: [] }] });
  };
  return (
    <section aria-label="When used">
      <h4 class="rule" style={{ '--colour': '#ffaa33' }}><span>When used</span></h4>
      {rules.uses.length === 0 && <p class="empty">nothing said</p>}
      {rules.uses.map((u, i) => (
        <div class="hotspot-use" key={i}>
          {VIEW_ONLY
            ? <dl class="rows"><div><dt>{u.item === ANYTHING ? 'Anything else' : nameOf(c, u.item)}</dt><dd>{nameOf(c, u.speaker)}</dd></div></dl>
            : (
              <div class="hotspot-row">
                <select aria-label="Item" value={u.item} onChange={e => setUse(i, { ...u, item: e.currentTarget.value })}>
                  {(u.item === ANYTHING ? items : optionsWith(items, u.item)).map(id => <option key={id} value={id}>{nameOf(c, id)}</option>)}
                  <option value={ANYTHING}>Anything else</option>
                </select>
                <Speaker crew={crew} c={c} value={u.speaker} onChange={s => setUse(i, { ...u, speaker: s })} />
                <button type="button" class="hotspot-remove" aria-label="Remove this use" onClick={() => setUse(i, null)}>×</button>
              </div>
            )}
          <LineText line={u.line} label="Line" none="" onChange={line => setUse(i, { ...u, line: line ?? { text: '' } })} />
          <Effects flags={c.flags} items={items} objects={c.objects} cutscenes={Object.keys(c.cutscenes ?? {}).sort()} effects={u.effects} onChange={effects => setUse(i, { ...u, effects })} />
        </div>
      ))}
      <EditOnly><button type="button" class="scene-button" onClick={addUse}>Add a use</button></EditOnly>
    </section>
  );
}

/** An item's rules: its look text (the Items tab's to edit), the line said as it is picked up, and its uses. */
function ItemRules({ c, def, items, set, onEdit, onOpenItem }: {
  c: GameContent;
  def: ObjectDef;
  items: string[];
  set(next: Partial<HotspotRules>): void;
  onEdit(edits: YamlEdit[]): void;
  onOpenItem(item: string): void;
}): JSX.Element {
  const { crew, speaker } = voices(c);
  const pickup = readPickup(def);
  const said = (next: { speaker: string; line: Line } | null) => {
    const edits = pickupLineEdits(def, next);
    if (edits && edits.length > 0) onEdit(edits);
  };
  return (
    <>
      <section aria-label="Look">
        <h4 class="rule" style={{ '--colour': '#99ccff' }}><span>Look</span></h4>
        {def.description?.text ? <p class="hotspot-line">“{def.description.text}”</p> : <p class="empty">no look text</p>}
        <button type="button" class="item-link" onClick={() => onOpenItem(def.id)}>Edit in Items</button>
      </section>

      <section aria-label="Picked up">
        <h4 class="rule" style={{ '--colour': '#ffcc66' }}><span>Picked up</span></h4>
        {!pickup ? <p class="empty">by hand-written rules</p> : (
          <>
            {pickup.said && (VIEW_ONLY
              ? <dl class="rows"><div><dt>Says</dt><dd>{nameOf(c, pickup.said.speaker)}</dd></div></dl>
              : <div class="hotspot-row"><Speaker c={c} crew={crew} value={pickup.said.speaker} onChange={s => said({ ...pickup.said!, speaker: s })} /></div>)}
            <LineText line={pickup.said?.line ?? null} label="Pick-up line" none="nothing said"
              onChange={line => said(line ? { speaker: pickup.said?.speaker ?? speaker, line } : null)} />
          </>
        )}
      </section>

      <Uses c={c} rules={readHotspot(def)} items={items} set={set} />
    </>
  );
}

/** A line's text: a box to type it in, or the line quoted in view mode. An emptied box clears an optional line. */
export function LineText({ line, label, none, onChange }: { line: Line | null; label: string; none: string; onChange(line: Line | null): void }): JSX.Element | null {
  if (VIEW_ONLY) return line?.text ? <p class="hotspot-line">“{line.text}”</p> : none ? <p class="empty">{none}</p> : null;
  return (
    <textarea class="hotspot-text" aria-label={label} rows={2} value={line?.text ?? ''}
      onChange={e => {
        const text = e.currentTarget.value.trim();
        // (a line's voice file stays with it)
        onChange(text ? { ...line, text } : null);
      }} />
  );
}

function Speaker({ c, crew, value, onChange }: { c: GameContent; crew: string[]; value: string; onChange(s: string): void }): JSX.Element {
  return (
    <select aria-label="Speaker" value={value} onChange={e => onChange(e.currentTarget.value)}>
      {optionsWith(crew, value).map(id => <option key={id} value={id}>{nameOf(c, id)}</option>)}
    </select>
  );
}

/**
 * Where the exit goes, the door it opens on the way, on which condition, and the line while it's locked. Until the exit
 * goes somewhere its door is `firstDoor` (the door its box covers), written with where it goes.
 */
function ExitRows({ c, scene, rules, beam, names, crew, speaker, items, doors, firstDoor, set, onPreview }: {
  c: GameContent;
  scene: string;
  rules: HotspotRules;
  beam: boolean;
  names: Record<string, string>;
  crew: string[];
  speaker: string;
  items: string[];
  /** The scene's doors: its masks that open. */
  doors: string[];
  firstDoor: string | null;
  set(next: Partial<HotspotRules>): void;
  onPreview(exit: HotspotExit): void;
}): JSX.Element {
  const exit = rules.exit;
  const door = exit ? exit.door : firstDoor;
  const entriesOf = (to: string) => (c.screens[to] ? entryPoints(c.screens[to], c.objects) : []);
  const scenes = Object.keys(c.screens).filter(s => s !== scene).sort();
  const goTo = (to: string) => {
    if (!to) return set({ exit: null });
    const entry = entriesOf(to)[0];
    // (the rest of the exit, its transition among it, stays as it is)
    if (entry) set({ exit: { onlyIf: [], carrying: [], locked: null, ...exit, to, entry, beam: exit?.beam ?? beam, door } });
  };

  const gated = exit !== null && exit.onlyIf.length + exit.carrying.length > 0;
  /** Changes what the exit waits on; with nothing left to wait on, there is no locked line. */
  const gate = (e: HotspotExit, next: Partial<HotspotExit>) => {
    const out = { ...e, ...next };
    set({ exit: out.onlyIf.length + out.carrying.length > 0 ? out : { ...out, locked: null } });
  };

  if (VIEW_ONLY) {
    const onlyIf = exit ? conditionText({ flags: exit.onlyIf, carrying: exit.carrying.map(t => t.item) }, c.objects) : '';
    return (
      <section aria-label="Goes to">
        <h4 class="rule" style={{ '--colour': '#ffbb99' }}><span>{beam ? 'Beams to' : 'Goes to'}</span></h4>
        <dl class="rows">
          <div><dt>Goes to</dt><dd>{exit ? `${names[exit.to] ?? exit.to} · ${exit.entry}` : 'nowhere yet'}</dd></div>
          {exit?.door && <div><dt>Door</dt><dd>{nameOf(c, exit.door)}</dd></div>}
          {onlyIf && <div><dt>Only if</dt><dd>{onlyIf}</dd></div>}
        </dl>
        {exit && <TransitionRow exit={exit} set={set} onPreview={onPreview} />}
        {exit?.locked && (
          <>
            <h4 class="rule" style={{ '--colour': '#cc6666' }}><span>While locked</span></h4>
            <dl class="rows"><div><dt>Says</dt><dd>{nameOf(c, exit.locked.speaker)}</dd></div></dl>
            <p class="hotspot-line">“{exit.locked.line.text}”</p>
          </>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Goes to">
      <h4 class="rule" style={{ '--colour': '#ffbb99' }}><span>{beam ? 'Beams to' : 'Goes to'}</span></h4>
      <div class="hotspot-row">
        <select aria-label="Scene" value={exit?.to ?? ''} onChange={e => goTo(e.currentTarget.value)}>
          <option value="">nowhere yet</option>
          {scenes.map(s => <option key={s} value={s} disabled={entriesOf(s).length === 0}>{names[s] ?? s}{entriesOf(s).length === 0 ? ' (no entry)' : ''}</option>)}
        </select>
        {exit && (
          <select aria-label="Entry" value={exit.entry} onChange={e => set({ exit: { ...exit, entry: e.currentTarget.value } })}>
            {optionsWith(entriesOf(exit.to), exit.entry).map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        )}
      </div>
      {(doors.length > 0 || door !== null) && (
        <div class="hotspot-row">
          {/* (until it goes somewhere there is no exit to write the door into: the one shown is written with where it goes) */}
          <select aria-label="Door" value={door ?? ''} disabled={!exit} title={exit ? undefined : 'the door it opens once it goes somewhere'}
            onChange={e => exit && set({ exit: { ...exit, door: e.currentTarget.value || null } })}>
            <option value="">none</option>
            {(door === null ? doors : optionsWith(doors, door)).map(id => <option key={id} value={id}>{nameOf(c, id)}</option>)}
          </select>
        </div>
      )}
      <TransitionRow exit={exit} set={set} onPreview={onPreview} />
      {exit && (
        <>
          <h4 class="rule" style={{ '--colour': '#ff9944' }}><span>Only if</span></h4>
          <FlagTests flags={c.flags} tests={exit.onlyIf} always={exit.carrying.length === 0} onChange={onlyIf => gate(exit, { onlyIf })} />
          <CarryTests items={items} objects={c.objects} tests={exit.carrying} checksElsewhere={0} onChange={carrying => gate(exit, { carrying })} />
          {gated && (
            <>
              <h4 class="rule" style={{ '--colour': '#cc6666' }}><span>While locked</span></h4>
              <div class="hotspot-row">
                <Speaker c={c} crew={crew} value={exit.locked?.speaker ?? speaker}
                  onChange={s => set({ exit: { ...exit, locked: { speaker: s, line: exit.locked?.line ?? { text: '' } } } })} />
              </div>
              <LineText line={exit.locked?.line ?? null} label="While locked" none=""
                onChange={line => set({ exit: { ...exit, locked: line ? { speaker: exit.locked?.speaker ?? speaker, line } : null } })} />
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * How the view changes screen as the team goes through: picked once the exit goes somewhere, and never for a beam, which has its
 * own effect. The view build shows it, disabled.
 */
function TransitionRow({ exit, set, onPreview }: {
  exit: HotspotExit | null;
  set(next: Partial<HotspotRules>): void;
  onPreview(exit: HotspotExit): void;
}): JSX.Element {
  const why = exit?.beam ? 'a beam has its own effect' : exit ? undefined : 'how the view changes once it goes somewhere';
  return (
    <div class="hotspot-row">
      <label class="scene-option">
        Transition
        <select aria-label="Transition" value={exit?.beam ? 'cut' : exit?.transition ?? 'cut'} disabled={VIEW_ONLY || !exit || exit.beam} title={why}
          onChange={e => {
            if (!exit || exit.beam) return;
            const v = e.currentTarget.value as TransitionKind;
            const { transition: _was, ...rest } = exit;
            set({ exit: v === 'cut' ? rest : { ...rest, transition: v } });
          }}>
          {TRANSITIONS.map(t => <option key={t} value={t}>{TRANSITION_NAMES[t]}</option>)}
        </select>
      </label>
      {/* (a cut and a beam have nothing to show; the view build previews too) */}
      <button type="button" class="scene-button" disabled={!exit || exit.beam || (exit.transition ?? 'cut') === 'cut'}
        onClick={() => exit && onPreview(exit)}>Preview</button>
    </div>
  );
}

/** Who it talks as: a conversation and the menu it opens on. */
function TalkRow({ c, talk, onChange }: { c: GameContent; talk: HotspotRules['talk']; onChange(talk: HotspotRules['talk']): void }): JSX.Element {
  const conversations = Object.keys(c.conversations).sort();
  const situations = (id: string) => [...new Set(c.conversations[id]?.responses.map(r => r.situation) ?? [])].sort((a, b) => a - b);
  if (VIEW_ONLY) return <p class="empty">{talk ? `${talk.conversation}, menu ${talk.situation}` : 'nobody to talk to'}</p>;
  if (conversations.length === 0) return <p class="empty">no conversations yet</p>;
  return (
    <div class="hotspot-row">
      <select aria-label="Conversation" value={talk?.conversation ?? ''}
        onChange={e => { const id = e.currentTarget.value; onChange(id ? { conversation: id, situation: situations(id)[0] ?? 0 } : null); }}>
        <option value="">nobody</option>
        {optionsWith(conversations, talk?.conversation ?? conversations[0]).map(id => <option key={id} value={id}>{id}</option>)}
      </select>
      {talk && (
        <select aria-label="Menu" value={talk.situation} onChange={e => onChange({ ...talk, situation: Number(e.currentTarget.value) })}>
          {(situations(talk.conversation).includes(talk.situation) ? situations(talk.conversation) : [...situations(talk.conversation), talk.situation])
            .map(s => <option key={s} value={s}>menu {s}</option>)}
        </select>
      )}
    </div>
  );
}
