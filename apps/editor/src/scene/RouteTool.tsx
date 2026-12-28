// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Route tool (Plan 40): a background character's route, beside the tools. A click on the picture adds a stop to the
 * picked character's route; each stop's wait, animation and facing, and the route's loop, speed and start, are set here,
 * and Preview walks it by the engine's own stepping.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { parse } from 'yaml';
import {
  CREW_ACTIONS, CREW_POSE_NAMES, ROUTE_SPEED, routeSchema, type CrewAction, type CrewPose, type GameContent, type ObjectDef, type RouteDef, type RoutePoint,
} from '@another-unity/engine';
import type { GameFile } from '../api';
import type { FileChange } from '../map/mapEdits';
import type { Px, SceneDraft } from '../model/scene';
import { VIEW_ONLY } from '../store';
import { applyRoute, routeFiles, routePreviewer, type RouteAction } from './routeEdit';
import { objectFile } from './sceneEdit';
import { ROUTE_COLOUR } from './Tools';

/**
 * The object's route as its file has it (null for none), or why it isn't one the editor can show or change: a file that
 * doesn't parse, or a route the engine's files can't hold (a hand edit; the game's content stays as it was until fixed).
 */
export function readRoute(files: Map<string, GameFile>, scene: string, object: string): { route: RouteDef | null } | { bad: string } {
  const text = objectFile(files, scene, object)?.text;
  if (text === undefined) return { route: null };
  let route: unknown;
  try {
    route = (parse(text) as Partial<ObjectDef> | null)?.route;
  } catch (e) {
    return { bad: `its file doesn't parse (${(e as Error).message.split('\n')[0]})` };
  }
  if (route === undefined || route === null) return { route: null };
  const checked = routeSchema.safeParse(route);
  return checked.success ? { route: checked.data } : { bad: `its route isn't one (${checked.error.issues[0]?.message})` };
}

/** The object's route, or null for none or one that can't be read. */
export function routeOf(files: Map<string, GameFile>, scene: string, object: string): RouteDef | null {
  const read = readRoute(files, scene, object);
  return 'route' in read ? read.route : null;
}

/** The Route tool's state, and what clicks and drags on the picture do with it. */
export function useRouteTool({ c, files, draft, scene, write, fail }: {
  c: GameContent | null;
  files: Map<string, GameFile>;
  draft: SceneDraft | undefined;
  scene: string | undefined;
  /** Writes the changes to the game's files. */
  write(changes: FileChange[]): void;
  /** Shows why the change can't be made; null clears it. */
  fail(why: string | null): void;
}) {
  const characters = draft?.hotspots.filter(h => h.kind === 'character').map(h => h.object) ?? [];
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  /** The character chosen, or the scene's first. */
  const character = chosen !== undefined && characters.includes(chosen) ? chosen : characters[0];
  const text = scene && character ? objectFile(files, scene, character)?.text : undefined;
  const read = useMemo(() => (scene && character ? readRoute(files, scene, character) : { route: null }), [text, scene, character]);
  const route = 'route' in read ? read.route : null;
  /** Why the character's route in its file can't be changed here; null when it can. */
  const bad = 'bad' in read ? `${c?.objects[character!]?.name ?? character} can't be given a route here: ${read.bad}. Fix its file first.` : null;
  const [pickedAt, setPicked] = useState<number | null>(null);
  const picked = pickedAt !== null && route?.points[pickedAt] ? pickedAt : null;
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<Px | null>(null);

  // (another scene or character starts with no point picked and no preview)
  useEffect(() => {
    setPicked(null);
    setPreviewing(false);
  }, [scene, character]);

  // (the draft is read again only when the files change: the scene, its floor and the path are made once for each)
  const previewer = useMemo(() => {
    if (!previewing || !draft || !route) return null;
    try {
      return routePreviewer(draft, route);
    } catch {
      return null;
    }
  }, [previewing, draft, route]);
  /** When the preview started (the route's screen opening). */
  const began = useRef(0);
  useEffect(() => {
    if (!previewing) return undefined;
    began.current = performance.now();
    return undefined;
  }, [previewing]);
  useEffect(() => {
    if (!previewer) {
      setPreview(null);
      return undefined;
    }
    let frame = 0;
    const step = () => {
      setPreview(previewer((performance.now() - began.current) / 1000).at);
      frame = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [previewer]);

  /** Makes the change to the character's route and writes its file; shows why if it can't be made. */
  const act = (a: RouteAction): RouteDef | null | undefined => {
    if (VIEW_ONLY || !c || !draft || !scene) return undefined;
    if (!character) {
      fail('Draw a character first (Hotspot, Kind: Character): a route is a character\'s.');
      return undefined;
    }
    // (a click would write over the hand edit)
    if (bad) {
      fail(bad);
      return undefined;
    }
    try {
      const next = applyRoute(draft, route, a);
      write(routeFiles(files, scene, character, next));
      fail(null);
      return next;
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      fail(e.message);
      return undefined;
    }
  };

  return {
    characters,
    character,
    route,
    bad,
    picked,
    /** Where the preview has the character now; null when there is no preview. */
    preview: previewing ? preview : null,
    previewing,
    choose(object: string) {
      setChosen(object);
    },
    act,
    /** A click on the picture: a stop added there, and picked. */
    at(p: Px) {
      const next = act({ type: 'add', at: p });
      if (next) setPicked(next.points.length - 1);
    },
    pick(i: number) {
      setPicked(i);
    },
    move(i: number, to: Px) {
      act({ type: 'move', index: i, to });
    },
    remove(i: number) {
      if (act({ type: 'remove', index: i }) !== undefined) setPicked(null);
    },
    clear() {
      if (VIEW_ONLY || !scene || !character) return;
      if (bad) return fail(bad);
      try {
        write(routeFiles(files, scene, character, null));
        setPicked(null);
        setPreviewing(false);
        fail(null);
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        fail(e.message);
      }
    },
    /** Starts the preview, or stops it. */
    togglePreview() {
      if (previewing) return setPreviewing(false);
      if (!draft || !route) return;
      let can = false;
      try {
        can = routePreviewer(draft, route) !== null;
      } catch (e) {
        if (!(e instanceof Error)) throw e;
      }
      if (!can) return fail('There is nothing to preview on: draw an open floor with Floor first.');
      fail(null);
      setPreviewing(true);
    },
    stopPreview() {
      setPreviewing(false);
    },
  };
}

/** A facing's label: the clock, with the four ways round named. */
const FACINGS: Record<number, string> = { 0: '0 · up', 3: '3 · right', 6: '6 · toward you', 9: '9 · left' };

export function RouteTool({ c, tool }: { c: GameContent; tool: ReturnType<typeof useRouteTool> }): JSX.Element {
  const { route, picked } = tool;
  const nameOf = (id: string) => c.objects[id]?.name ?? id;
  /**
   * A number field's change: blank clears the field; applyRoute refuses one that isn't a number it can hold, and the field
   * shows the route's value again.
   */
  const number = (field: HTMLInputElement, was: number | undefined, set: (n: number | null) => RouteAction) => {
    const text = field.value;
    if (tool.act(set(text.trim() === '' ? null : Number(text))) === undefined) field.value = was === undefined ? '' : String(was);
  };
  if (tool.characters.length === 0) {
    return (
      <div class="scene-route-tool">
        <p class="empty">No characters here yet: draw one with Hotspot (Kind: Character), then give it a route.</p>
      </div>
    );
  }
  const point = picked !== null ? route?.points[picked] : undefined;
  const anim = point?.anim;
  return (
    <div class="scene-route-tool">
      {tool.bad && <p class="bad scene-note">{tool.bad}</p>}
      <div class="scene-route-options">
        <label class="scene-option">
          Character
          <select aria-label="Character" value={tool.character} onChange={e => tool.choose(e.currentTarget.value)}>
            {tool.characters.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}
          </select>
        </label>
        <label class="scene-option">
          Loop
          <input type="checkbox" aria-label="Loop" disabled={!route} checked={route?.loop ?? true}
            onChange={e => tool.act({ type: 'options', loop: e.currentTarget.checked })} />
        </label>
        <label class="scene-option">
          Speed (m/s)
          <input type="number" aria-label="Speed (m/s)" min={0} step={0.1} size={4} disabled={!route} placeholder={String(ROUTE_SPEED)}
            value={route?.speed ?? ''} onChange={e => number(e.currentTarget, route?.speed, speed => ({ type: 'options', speed }))} />
        </label>
        <label class="scene-option">
          Starts at
          <select aria-label="Starts at" disabled={!route} value={String(route?.start ?? 0)}
            onChange={e => tool.act({ type: 'options', start: Number(e.currentTarget.value) })}>
            {(route?.points ?? []).map((_, i) => <option key={i} value={String(i)}>Point {i + 1}</option>)}
          </select>
        </label>
        <button type="button" class="scene-button" disabled={!route} onClick={tool.togglePreview}>{tool.previewing ? 'Stop preview' : 'Preview'}</button>
        <button type="button" class="scene-button" disabled={!route} onClick={tool.clear}>Clear route</button>
      </div>
      {route && (
        <ul class="scene-items scene-route-points" aria-label="Route points">
          {route.points.map((p, i) => (
            <li key={i}>
              <button type="button" aria-pressed={i === picked} onClick={() => tool.pick(i)}>
                <span>Point {i + 1} · {p.x}, {p.y}</span>
                <span>{[p.wait ? `wait ${p.wait}s` : '', p.anim !== undefined ? String(p.anim) : ''].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {point && picked !== null && (
        <section aria-label="Route point">
          <h4 class="rule" style={{ '--colour': ROUTE_COLOUR }}><span>Point {picked + 1}</span></h4>
          <dl class="rows">
            <div>
              <dt>Wait (s)</dt>
              <dd>
                <input type="number" aria-label="Wait (s)" min={0} step={0.5} size={4} placeholder="0" value={point.wait ?? ''}
                  onChange={e => number(e.currentTarget, point.wait, wait => ({ type: 'point', index: picked, wait }))} />
              </dd>
            </div>
            <div>
              <dt>Animation</dt>
              <dd>
                <select aria-label="Animation" value={anim === undefined ? '' : String(anim)}
                  onChange={e => tool.act({ type: 'point', index: picked, anim: e.currentTarget.value === '' ? null : animOf(e.currentTarget.value) })}>
                  <option value="">none</option>
                  {ROUTE_ANIMS.map(a => <option key={a} value={a}>{a}</option>)}
                  {/* (a card's own animation, by its number, as the file has it) */}
                  {anim !== undefined && !(ROUTE_ANIMS as readonly unknown[]).includes(anim) && <option value={String(anim)}>{String(anim)}</option>}
                </select>
              </dd>
            </div>
            <div>
              <dt>Facing</dt>
              <dd>
                <select aria-label="Facing" value={point.face === undefined ? '' : String(point.face)}
                  onChange={e => tool.act({ type: 'point', index: picked, face: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
                  <option value="">none</option>
                  {Array.from({ length: 12 }, (_, f) => <option key={f} value={String(f)}>{FACINGS[f] ?? String(f)}</option>)}
                </select>
              </dd>
            </div>
          </dl>
          <button type="button" class="scene-button" onClick={() => tool.remove(picked)}>Remove point</button>
        </section>
      )}
    </div>
  );
}

/** A point's animations by name: the crew's actions, then the poses that aren't also actions (seated, kneeling, …). */
const ROUTE_ANIMS: readonly (CrewAction | CrewPose)[] = [...new Set<CrewAction | CrewPose>([...CREW_ACTIONS, ...CREW_POSE_NAMES])];

/** An Animation choice as a route point holds it: a card animation's index is a number. */
function animOf(value: string): NonNullable<RoutePoint['anim']> {
  return /^\d+$/.test(value) ? Number(value) : (value as CrewAction | CrewPose);
}
