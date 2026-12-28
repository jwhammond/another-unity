// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A conversation as a graph (spec §6.3): a column per menu with its choices under a header, what choices do in a last
 * column, and arrows for where a choice goes on to, what it turns on and what it does.
 */
import type { ConversationDef, ResponseDef } from '@another-unity/engine';
import { choiceOf, choiceResults, fxText, menus } from './dialogueModel';

export interface DNode { id: string; kind: 'menu' | 'choice' | 'effect'; label: string; x: number; y: number; off: boolean }
export interface DEdge { from: string; to: string; kind: 'next' | 'turnsOn' | 'does' }

export const NODE_W = 232;
export const HEAD_H = 32;
export const CARD_H = 64;
/** Between columns, and between rows: the arrows run in these. */
export const GAP_X = 72;
export const GAP_Y = 24;
/** Above the headers and left of the first column, for the arrows that go round. */
export const TOP = 28;
export const LEFT = 40;

const column = (i: number): number => LEFT + i * (NODE_W + GAP_X);
const row = (i: number): number => TOP + HEAD_H + GAP_Y + i * (CARD_H + GAP_Y);

/** What a choice does besides turning others on: its flag changes, items given and taken, anything hand-written, and ending the conversation. */
function effectsOf(label: string, r: ResponseDef): { id: string; label: string }[] {
  const results = choiceResults(r);
  // (hand-written results can differ from choice to choice: a node each)
  const out = results ? results.map(fx => ({ id: `e:${fxText(fx)}`, label: fxText(fx) })) : [{ id: `e:results:${label}`, label: 'results' }];
  if (r.next === undefined) out.push({ id: 'e:end', label: 'End conversation' });
  return out;
}

export function dialogueGraph(conv: ConversationDef): { nodes: DNode[]; edges: DEdge[] } {
  const list = menus(conv);
  const nodes: DNode[] = [];
  const edges: DEdge[] = [];
  const drawn = new Set<string>();
  const link = (from: string, to: string, kind: DEdge['kind']) => {
    const key = `${kind} ${from} ${to}`;
    if (!drawn.has(key)) edges.push({ from, to, kind });
    drawn.add(key);
  };
  const effects = new Map<string, { label: string; row: number }>();

  list.forEach((m, i) => {
    nodes.push({ id: `m:${m.situation}`, kind: 'menu', label: `Menu ${m.situation}`, x: column(i), y: TOP, off: false });
    m.choices.forEach(({ label, response: r }, j) => {
      const id = `c:${label}`;
      nodes.push({ id, kind: 'choice', label, x: column(i), y: row(j), off: r.state === 'disabled' || r.state === 'locked' });
      // (one that stays on its own menu says so on its card instead)
      if (r.next !== undefined && r.next !== r.situation && list.some(other => other.situation === r.next)) {
        link(id, `m:${r.next}`, 'next');
      }
      for (const change of r.changes ?? []) {
        if (change.to !== 'enabled' && change.to !== 'set') continue;
        const target = choiceOf(conv, change.situation, change.key);
        if (target && target.label !== label) link(id, `c:${target.label}`, 'turnsOn');
      }
      for (const e of effectsOf(label, r)) {
        link(id, e.id, 'does');
        const seen = effects.get(e.id);
        effects.set(e.id, { label: e.label, row: seen ? Math.min(seen.row, j) : j });
      }
    });
  });

  // each effect level with the first choice that does it, or else the next free row
  let free = 0;
  for (const [id, e] of [...effects].sort((a, b) => a[1].row - b[1].row)) {
    const at = Math.max(e.row, free);
    free = at + 1;
    nodes.push({ id, kind: 'effect', label: e.label, x: column(list.length), y: row(at), off: false });
  }
  return { nodes, edges };
}

/** How far down a card arrows leave and arrive by each side, so cards side by side never draw one line between them. */
const PORTS = { outRight: 14, outLeft: 26, inLeft: 38, inRight: 50 };
/** And arrive at a menu header by each side. */
const HEAD_PORTS = { inLeft: HEAD_H / 3, inRight: (HEAD_H * 2) / 3 };

/**
 * Each edge's way as the corners of a right-angled line, through the gaps between cards: up or down the gap between two
 * neighbouring columns, or else from the gap beside the source, along the gap under its row (over the headers, for a
 * menu header), to the gap beside the target. Every gap gives each (kind, target) a track of its own, so only arrows
 * to one target run together there.
 */
export function routes(nodes: DNode[], edges: DEdge[]): [number, number][][] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const tracks = new Map<string, string[]>();
  /** Claims the edge's track in a gap; what it returns places the track once every edge has claimed its own. */
  const claim = (gap: string, start: number, size: number, e: DEdge): (() => number) => {
    const list = tracks.get(gap) ?? [];
    tracks.set(gap, list);
    const key = `${e.kind} ${e.to}`;
    if (!list.includes(key)) list.push(key);
    return () => start + (size * (list.indexOf(key) + 1)) / (list.length + 1);
  };
  const columnOf = (n: DNode) => Math.round((n.x - LEFT) / (NODE_W + GAP_X));
  // (gap -1 is the margin left of the first column)
  const upright = (gap: number, e: DEdge) => (gap < 0 ? claim('x -1', 0, LEFT, e) : claim(`x ${gap}`, column(gap) + NODE_W, GAP_X, e));

  const ways = edges.map(e => {
    const from = byId.get(e.from)!;
    const to = byId.get(e.to)!;
    const forward = columnOf(to) > columnOf(from);
    // (within one column: out of the left side and back into it)
    const same = columnOf(to) === columnOf(from);
    const outGap = columnOf(from) - (forward ? 0 : 1);
    const inGap = columnOf(to) - (forward || same ? 1 : 0);
    const sx = forward ? from.x + NODE_W : from.x;
    const sy = from.y + (forward ? PORTS.outRight : PORTS.outLeft);
    const tx = forward || same ? to.x : to.x + NODE_W;
    const ty = to.y + (to.kind === 'menu' ? HEAD_PORTS : PORTS)[forward || same ? 'inLeft' : 'inRight'];
    const out = upright(outGap, e);
    if (outGap === inGap) return (): [number, number][] => [[sx, sy], [out(), sy], [out(), ty], [tx, ty]];
    if (to.kind === 'menu') {
      const over = claim('over', 0, TOP, e);
      const middle = to.x + NODE_W / 2;
      return (): [number, number][] => [[sx, sy], [out(), sy], [out(), over()], [middle, over()], [middle, to.y]];
    }
    const under = claim(`y ${from.y}`, from.y + CARD_H, GAP_Y, e);
    const into = upright(inGap, e);
    return (): [number, number][] => [[sx, sy], [out(), sy], [out(), under()], [into(), under()], [into(), ty], [tx, ty]];
  });
  return ways.map(way => way());
}
