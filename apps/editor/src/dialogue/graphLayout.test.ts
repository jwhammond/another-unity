// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { choice, conversation } from '../model/testGame';
import { dialogueGraph, routes, type DEdge } from './graphLayout';

const graph = dialogueGraph(conversation('archive',
  choice(1, 1, { next: 2, changes: [{ to: 'enabled', situation: 2, key: 1 }, { to: 'disabled', situation: 1, key: 2 }] }),
  choice(1, 2, { next: 1, results: [[{ do: [{ flag: { set: 'glyphs_read' } }] }]] }),
  choice(2, 1, { state: 'disabled', results: [[{ do: [{ flag: { set: 'glyphs_read' } }] }]] }),
));
const node = (id: string) => graph.nodes.find(n => n.id === id)!;
const edges = (kind: string) => graph.edges.filter(e => e.kind === kind).map(e => [e.from, e.to]);

describe('the dialogue graph', () => {
  it('puts each menu in its own column', () => {
    expect(node('c:1a').x).toBe(node('m:1').x);
    expect(node('c:1b').x).toBe(node('m:1').x);
    expect(node('c:2a').x).toBe(node('m:2').x);
    expect(node('m:2').x).toBeGreaterThan(node('m:1').x);
    expect(node('c:1a').y).toBeGreaterThan(node('m:1').y);
    expect(node('c:1b').y).toBeGreaterThan(node('c:1a').y);
    expect([node('c:1a').off, node('c:2a').off]).toEqual([false, true]);
  });

  it('a choice that goes on to menu 2 has a next edge to its header', () => {
    // (1b stays on its own menu: no arrow)
    expect(edges('next')).toEqual([['c:1a', 'm:2']]);
  });

  it('a change to enabled is a turnsOn edge', () => {
    expect(edges('turnsOn')).toEqual([['c:1a', 'c:2a']]);
  });

  it('a flag result is a does edge to an effect node', () => {
    const flag = graph.nodes.find(n => n.label === 'sets glyphs_read')!;
    const end = graph.nodes.find(n => n.label === 'End conversation')!;
    expect(edges('does')).toEqual([['c:1b', flag.id], ['c:2a', flag.id], ['c:2a', end.id]]);
    expect([flag.kind, end.kind]).toEqual(['effect', 'effect']);
    expect(flag.x).toBeGreaterThan(node('m:2').x);
    expect(end.y).toBeGreaterThan(flag.y);
  });

  it('a locked choice is off, a change to set is a turnsOn edge, and no edge comes twice', () => {
    const flag = [{ do: [{ flag: { set: 'x' } }] }];
    const g = dialogueGraph(conversation('c',
      choice(1, 1, { changes: [{ to: 'set', situation: 1, key: 2 }, { to: 'enabled', situation: 1, key: 2 }], results: [flag, flag] }),
      choice(1, 2, { state: 'locked' }),
    ));
    expect(g.nodes.find(n => n.id === 'c:1b')!.off).toBe(true);
    expect(g.edges.map(e => `${e.kind} ${e.from} ${e.to}`)).toEqual(['turnsOn c:1a c:1b', 'does c:1a e:sets x', 'does c:1a e:end', 'does c:1b e:end']);
  });
});

type Point = [number, number];
/** How long two lines of right-angled segments run along each other. */
function shared(a: Point[], b: Point[]): number {
  let total = 0;
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      for (const across of [0, 1]) {
        const along = 1 - across;
        const at = a[i - 1][across];
        if (a[i][across] !== at || b[j - 1][across] !== at || b[j][across] !== at) continue;
        const lo = Math.max(Math.min(a[i - 1][along], a[i][along]), Math.min(b[j - 1][along], b[j][along]));
        const hi = Math.min(Math.max(a[i - 1][along], a[i][along]), Math.max(b[j - 1][along], b[j][along]));
        total += Math.max(0, hi - lo);
      }
    }
  }
  return total;
}

describe('the arrows', () => {
  // every way an arrow can go, from same-row choices in neighbouring columns
  const on = (situation: number, key: number) => ({ to: 'enabled' as const, situation, key });
  const set = (name: string) => [[{ do: [{ flag: { set: name } }] }]];
  const g = dialogueGraph(conversation('c',
    choice(1, 1, { next: 2, changes: [on(2, 1), on(3, 1)], results: set('a') }),
    choice(1, 2, { next: 3, changes: [on(1, 1)], results: set('b') }),
    choice(2, 1, { next: 3, changes: [on(1, 1), on(3, 1)], results: set('c') }),
    choice(2, 2, { next: 1, changes: [on(3, 1)], results: set('d') }),
    choice(3, 1, { next: 1, changes: [on(1, 2), on(2, 2)], results: set('a') }),
    choice(3, 2, { next: 2, results: set('b') }),
  ));
  const lines = routes(g.nodes, g.edges);
  const name = (e: DEdge) => `${e.kind} ${e.from} → ${e.to}`;

  it('never run along each other unless they leave one card or arrive at one', () => {
    const merged: string[] = [];
    g.edges.forEach((a, i) => g.edges.forEach((b, j) => {
      if (j > i && a.from !== b.from && a.to !== b.to && shared(lines[i], lines[j]) > 0) merged.push(`${name(a)} | ${name(b)}`);
    }));
    expect(merged).toEqual([]);
  });

  it('take their own track in a gap for each kind', () => {
    const uprights = (kind: DEdge['kind']) => g.edges.flatMap((e, i) => (e.kind === kind
      ? lines[i].slice(1).flatMap(([x, y], k) => (x === lines[i][k][0] && y !== lines[i][k][1] ? [x] : []))
      : []));
    expect(uprights('turnsOn').filter(x => uprights('does').includes(x))).toEqual([]);
  });
});
