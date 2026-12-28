// SPDX-License-Identifier: GPL-3.0-or-later
/** The connections graph: a card per scene in its place's band, arrows for the exits and beams between them. */
import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { FlagTest, GameContent } from '@another-unity/engine';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import type { EdgeCondition, EditorLayout, SceneEdge, SceneNode } from '../model/graph';
import { VIEW_ONLY } from '../store';

export const CARD_W = 136;
export const CARD_H = 40;
const GAP_X = 56;
const GAP_Y = 36;
const PAD = 16;
/** Room for a band's label above its first row of cards. */
const LABEL = 28;
const COLUMNS = 4;
const BAND_GAP = 16;
/** A press that moves less than this (in pixels) is a click. */
const DRAG = 3;

/** Each place's colour, in the order the places come, unless editor.yaml's layout.places gives one. */
const COLOURS = ['#cc6666', '#ffaa33', '#99ccff', '#cc99cc', '#cc9966', '#9999ff'];
const EXIT = '#9999ff';
const CONDITIONAL = '#ffaa33';
const BEAM = '#99ccff';

export interface Place {
  world: string;
  label: string;
  colour: string;
}

export interface Band extends Place {
  top: number;
  height: number;
}

/** The places in the order their scenes come, with their labels and colours. */
export function placesOf(nodes: SceneNode[], layout: EditorLayout): Place[] {
  const worlds = [...new Set(nodes.map(n => n.world))];
  return worlds.map((world, i) => ({
    world,
    label: layout.places[world]?.label ?? world,
    colour: layout.places[world]?.colour ?? COLOURS[i % COLOURS.length],
  }));
}

/**
 * Where each card goes: where it was saved, or else the next free slot in its place's band, in the nodes' order; and the
 * bands, around their cards.
 */
export function placeCards(nodes: SceneNode[], layout: EditorLayout): { cards: Record<string, { x: number; y: number }>; bands: Band[]; width: number; height: number } {
  const saved = Object.entries(layout.positions).filter(([id]) => nodes.some(n => n.id === id)).map(([, at]) => at);
  const taken = (x: number, y: number) => saved.some(s => Math.abs(s.x - x) < CARD_W + PAD && Math.abs(s.y - y) < CARD_H + PAD);
  const cards: Record<string, { x: number; y: number }> = {};
  const bands: Band[] = [];
  let top = 0;
  for (const place of placesOf(nodes, layout)) {
    let slot = 0;
    for (const n of nodes.filter(n => n.world === place.world)) {
      const at = layout.positions[n.id];
      if (at) {
        cards[n.id] = { x: at.x, y: at.y };
        continue;
      }
      let x: number;
      let y: number;
      do {
        x = PAD + (slot % COLUMNS) * (CARD_W + GAP_X);
        y = top + LABEL + Math.floor(slot / COLUMNS) * (CARD_H + GAP_Y);
        slot++;
      } while (taken(x, y));
      cards[n.id] = { x, y };
    }
    const ys = nodes.filter(n => n.world === place.world).map(n => cards[n.id].y);
    const bandTop = Math.min(...ys) - LABEL;
    const bottom = Math.max(...ys) + CARD_H + PAD;
    bands.push({ ...place, top: bandTop, height: bottom - bandTop });
    top = Math.max(top, bottom + BAND_GAP);
  }
  const all = Object.values(cards);
  return {
    cards,
    bands,
    width: Math.max(0, ...all.map(c => c.x + CARD_W)) + PAD * 2,
    height: Math.max(0, ...bands.map(b => b.top + b.height)),
  };
}

const testText = (t: FlagTest): string =>
  t.equals !== undefined ? `${t.flag} = ${t.equals}`
    : t.atLeast !== undefined ? `${t.flag} ≥ ${t.atLeast}`
      : t.atMost !== undefined ? `${t.flag} ≤ ${t.atMost}`
        : t.is === false ? `not ${t.flag}` : t.flag;

/** A condition for people: 'door_open and not alarm and carrying Brass key'. */
export const conditionText = ({ flags, carrying }: EdgeCondition, objects: GameContent['objects']): string =>
  [...flags.map(testText), ...carrying.map(id => `carrying ${objects[id]?.name ?? id}`)].join(' and ');

/** One arrow on the map: the edges between two scenes of one kind, with heads where they lead. */
interface Arrow {
  from: string;
  to: string;
  back: boolean;
  kind: SceneEdge['kind'];
  condition: EdgeCondition | null;
  /** How far to one side it is drawn, beside another arrow between the same scenes. */
  offset: number;
}

/** Arrows between the same two scenes (an exit one way, a beam back) are drawn this far apart, in pixels. */
const SPREAD = 8;

function arrowsOf(edges: SceneEdge[]): Arrow[] {
  const arrows = new Map<string, Arrow>();
  for (const e of edges) {
    const key = JSON.stringify([...[e.from, e.to].sort(), e.kind]);
    const known = arrows.get(key);
    if (!known) arrows.set(key, { from: e.from, to: e.to, back: false, kind: e.kind, condition: e.condition, offset: 0 });
    else {
      if (known.from !== e.from) known.back = true;
      // (any way through without a condition makes the arrow unconditional)
      if (e.condition === null) known.condition = null;
    }
  }
  const list = [...arrows.values()];
  for (const a of list) {
    const pair = list.filter(b => (b.from === a.from && b.to === a.to) || (b.from === a.to && b.to === a.from));
    // (measured from the pair's first scene to its second, so arrows pointing either way spread apart)
    const sign = a.from < a.to ? 1 : -1;
    a.offset = sign * (pair.indexOf(a) - (pair.length - 1) / 2) * SPREAD;
  }
  return list;
}

/** Where the line from a card's centre (moved by nx, ny) towards a point leaves the card. */
function edgeOf(at: { x: number; y: number }, toward: { x: number; y: number }, nx = 0, ny = 0): { x: number; y: number } {
  const cx = at.x + CARD_W / 2 + nx;
  const cy = at.y + CARD_H / 2 + ny;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  const t = Math.min(dx === 0 ? Infinity : (CARD_W / 2 + 4) / Math.abs(dx), dy === 0 ? Infinity : (CARD_H / 2 + 4) / Math.abs(dy));
  return Number.isFinite(t) ? { x: cx + dx * t, y: cy + dy * t } : { x: cx, y: cy };
}

const centre = (at: { x: number; y: number }) => ({ x: at.x + CARD_W / 2, y: at.y + CARD_H / 2 });

type Press =
  | { mode: 'move'; scene: string; dx: number; dy: number; startX: number; startY: number; at: { x: number; y: number }; moved: boolean }
  | { mode: 'link'; scene: string; to: { x: number; y: number } };

export function MapGraph({ nodes, edges, objects, layout, names, start, unreachable, selected, onSelect, onMove, onLink, onLinkButton }: {
  nodes: SceneNode[];
  edges: SceneEdge[];
  /** The game's objects, to name the items an exit waits on. */
  objects: GameContent['objects'];
  layout: EditorLayout;
  /** People's names for scenes, by id. */
  names: Record<string, string>;
  start: string;
  unreachable: Set<string>;
  selected: string | undefined;
  onSelect(scene: string): void;
  onMove(scene: string, at: { x: number; y: number }): void;
  /** A link dragged from one card's handle to another card. */
  onLink(from: string, to: string): void;
  onLinkButton(): void;
}): JSX.Element {
  const { cards, bands, width, height } = placeCards(nodes, layout);
  const [press, setPress] = useState<Press | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  /** A drag just ended on a card: the click that follows it is not a selection. */
  const dragged = useRef(false);
  /** Ends the press under way, if any (when unmounted mid-drag). */
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const local = (e: PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** Follows the pointer until it is let go: listening from the press itself, as a quick click can end before a render. */
  const begin = (first: Press) => {
    let p = first;
    setPress(p);
    const move = (e: PointerEvent) => {
      const at = local(e);
      if (p.mode === 'link') p = { ...p, to: at };
      else {
        const moved = p.moved || Math.abs(e.clientX - p.startX) > DRAG || Math.abs(e.clientY - p.startY) > DRAG;
        // (kept below the first band's label)
        p = { ...p, moved, at: { x: Math.max(0, at.x - p.dx), y: Math.max(LABEL, at.y - p.dy) } };
      }
      setPress(p);
    };
    const up = (e: PointerEvent) => {
      stop.current?.();
      if (p.mode === 'move') {
        dragged.current = p.moved;
        if (p.moved) onMove(p.scene, p.at);
        return;
      }
      const target = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-scene]')?.dataset.scene;
      if (target && target !== p.scene) onLink(p.scene, target);
    };
    stop.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      stop.current = null;
      setPress(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const cardAt = (id: string) => (press?.mode === 'move' && press.scene === id ? press.at : cards[id]);

  const pressCard = (e: PointerEvent, scene: string) => {
    if (VIEW_ONLY || e.button !== 0) return;
    e.preventDefault();
    // (a drag let go off its card had no click to clear this)
    dragged.current = false;
    const p = local(e);
    begin({ mode: 'move', scene, dx: p.x - cards[scene].x, dy: p.y - cards[scene].y, startX: e.clientX, startY: e.clientY, at: cards[scene], moved: false });
  };
  const pressHandle = (e: PointerEvent, scene: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    begin({ mode: 'link', scene, to: local(e) });
  };

  return (
    <Panel title="Connections" colour="#ffbb99" actions={VIEW_ONLY ? [] : [{ label: 'Link', onClick: onLinkButton }]}>
      <div class="map-graph">
        <div class="map-canvas" ref={canvas} style={{ width: `${width}px`, height: `${height}px` }}>
          {bands.map(b => (
            <div key={b.world} class="map-band" style={{ top: `${b.top}px`, height: `${b.height}px`, '--colour': b.colour }}>
              <span>{b.label === b.world ? b.label : `${b.label} · ${b.world}`}</span>
            </div>
          ))}
          <svg class="map-edges" width={width} height={height} aria-label="Exits between scenes">
            <defs>
              {[EXIT, CONDITIONAL, BEAM].map(colour => (
                <marker key={colour} id={`map-head-${colour.slice(1)}`} orient="auto-start-reverse" markerWidth="5" markerHeight="5" refX="2" refY="2" overflow="visible">
                  <path d="M0 0 L4 2 L0 4 Z" fill={colour} />
                </marker>
              ))}
            </defs>
            {arrowsOf(edges).filter(a => cards[a.from] && cards[a.to]).map(a => {
              const from = cardAt(a.from);
              const to = cardAt(a.to);
              const a0 = centre(from);
              const b0 = centre(to);
              const length = Math.hypot(b0.x - a0.x, b0.y - a0.y) || 1;
              // (to the arrow's left)
              const nx = ((a0.y - b0.y) / length) * a.offset;
              const ny = ((b0.x - a0.x) / length) * a.offset;
              const p = edgeOf(from, { x: b0.x + nx, y: b0.y + ny }, nx, ny);
              const q = edgeOf(to, { x: a0.x + nx, y: a0.y + ny }, nx, ny);
              const colour = a.kind === 'beam' ? BEAM : a.condition ? CONDITIONAL : EXIT;
              const head = `url(#map-head-${colour.slice(1)})`;
              const when = a.condition ? conditionText(a.condition, objects) : '';
              const label = `${a.back ? `Two-way ${a.kind} between` : `${a.kind === 'beam' ? 'Beam' : 'Exit'} from`} ${names[a.from]} ${a.back ? 'and' : 'to'} ${names[a.to]}${when ? `, when ${when}` : ''}`;
              return (
                <g key={`${a.from}-${a.to}-${a.kind}`} class="map-edge" role="img" aria-label={label}>
                  <path
                    d={`M ${p.x} ${p.y} L ${q.x} ${q.y}`}
                    stroke={colour}
                    stroke-dasharray={a.kind === 'beam' || a.condition ? '5 5' : undefined}
                    marker-end={head}
                    marker-start={a.back ? head : undefined}
                  />
                  {(when || a.kind === 'beam') && <text x={(p.x + q.x) / 2 + 6} y={(p.y + q.y) / 2 - 4} fill={colour}>{when || 'beam'}</text>}
                </g>
              );
            })}
            {press?.mode === 'link' && (() => {
              const p = centre(cards[press.scene]);
              return <path class="map-linking" d={`M ${p.x} ${p.y} L ${press.to.x} ${press.to.y}`} />;
            })()}
          </svg>
          {nodes.map(n => {
            const at = cardAt(n.id);
            const what = n.id === start ? 'start' : unreachable.has(n.id) ? 'no way in' : `${n.hotspots} ${n.hotspots === 1 ? 'hotspot' : 'hotspots'}`;
            const sub = n.width > 640 ? `${what} · ${n.width} wide` : what;
            return (
              <div
                key={n.id}
                class="map-card"
                data-scene={n.id}
                role="button"
                aria-label={`${names[n.id]}, ${sub}`}
                tabIndex={0}
                aria-pressed={selected === n.id}
                style={{ left: `${at.x}px`, top: `${at.y}px` }}
                onPointerDown={e => pressCard(e, n.id)}
                onClick={() => {
                  if (dragged.current) dragged.current = false;
                  else onSelect(n.id);
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(n.id);
                  }
                }}
              >
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24">
                  {n.kind === 'click'
                    ? <path d="M5 3l14 8-6 2-2 6z" />
                    : <><circle cx="12" cy="4.5" r="2.5" /><path d="M12 8v7l-3 6m3-6l3 6M7 11h10" /></>}
                </svg>
                <span>
                  {names[n.id]}
                  <small class={unreachable.has(n.id) && n.id !== start ? 'bad' : undefined}>{sub}</small>
                </span>
                <EditOnly>
                  <span class="map-handle" title={`Drag to a scene to link ${names[n.id]} to it`} onPointerDown={e => pressHandle(e, n.id)} />
                </EditOnly>
              </div>
            );
          })}
        </div>
      </div>
      <p class="map-legend">
        <span style={{ color: EXIT }}>— exit</span>
        <span style={{ color: CONDITIONAL }}>- - exit with a condition</span>
        <span style={{ color: BEAM }}>- - beam</span>
      </p>
    </Panel>
  );
}
