// SPDX-License-Identifier: GPL-3.0-or-later
/** The conversation as a graph (spec §6.3): cards as dialogueGraph places them, over one drawing of the arrows. */
import type { JSX } from 'preact';
import { ANYONE, type ConversationDef, type ResponseDef } from '@another-unity/engine';
import { Panel } from '../frame/Panel';
import { menus, nextText, replierId, type Choice } from './dialogueModel';
import { CARD_H, dialogueGraph, GAP_X, GAP_Y, HEAD_H, NODE_W, routes, type DEdge, type DNode } from './graphLayout';
import type { Voices } from './ScriptView';

const KINDS: Record<DEdge['kind'], { colour: string; text: string }> = {
  next: { colour: '#9999ff', text: 'goes on to' },
  turnsOn: { colour: '#77dd99', text: 'turns on' },
  does: { colour: '#cc99cc', text: 'does' },
};

export function GraphView({ conv, voices, selected, onSelect }: {
  conv: ConversationDef;
  voices: Voices;
  /** The picked choice's label. */
  selected: string | undefined;
  onSelect(label: string): void;
}): JSX.Element {
  const { nodes, edges } = dialogueGraph(conv);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const ways = routes(nodes, edges);
  const choices = new Map(menus(conv).flatMap(m => m.choices).map(c => [c.label, c]));
  const width = Math.max(0, ...nodes.map(n => n.x + NODE_W)) + GAP_X / 2;
  const height = Math.max(0, ...nodes.map(n => n.y + CARD_H)) + GAP_Y;
  const name = (n: DNode) => (n.kind === 'menu' ? n.label.toLowerCase() : n.label);

  return (
    <Panel title={conv.id} colour="#ffbb99">
      {nodes.length === 0 ? <p class="empty">no menus yet</p> : (
        <>
          <ul class="graph-legend">
            {Object.entries(KINDS).map(([kind, k]) => <li key={kind} class={kind} style={{ '--colour': k.colour }}>{k.text}</li>)}
            <li class="off">off at start</li>
          </ul>
          <div class="graph-canvas" style={{ width: `${width}px`, height: `${height}px` }}>
            <svg class="graph-edges" width={width} height={height}>
              <defs>
                {Object.entries(KINDS).map(([kind, k]) => (
                  <marker key={kind} id={`graph-head-${kind}`} orient="auto" markerWidth="5" markerHeight="5" refX="4" refY="2">
                    <path d="M0 0 L4 2 L0 4 Z" fill={k.colour} />
                  </marker>
                ))}
              </defs>
              {edges.map((e, i) => {
                const from = byId.get(e.from)!;
                const to = byId.get(e.to)!;
                return (
                  <path key={`${e.kind} ${e.from} ${e.to}`} class={`graph-edge ${e.kind}`} d={ways[i].map(([x, y], k) => `${k ? 'L' : 'M'} ${x} ${y}`).join(' ')} stroke={KINDS[e.kind].colour} marker-end={`url(#graph-head-${e.kind})`}>
                    <title>{`${name(from)} ${KINDS[e.kind].text} ${name(to)}`}</title>
                  </path>
                );
              })}
            </svg>
            {nodes.map(n => {
              const at = { left: `${n.x}px`, top: `${n.y}px`, width: `${NODE_W}px`, height: `${n.kind === 'menu' ? HEAD_H : CARD_H}px` };
              if (n.kind !== 'choice') return <div key={n.id} class={`graph-${n.kind}`} style={at} title={n.label}>{n.label}</div>;
              const ch = choices.get(n.label)!;
              const line = ch.response.text || 'says nothing';
              const { reply, tags } = summary(ch, voices);
              return (
                <button key={n.id} type="button" class={n.off ? 'graph-choice off' : 'graph-choice'} style={at}
                  title={[line, reply, tags].filter(Boolean).join('\n')}
                  aria-current={n.label === selected ? 'true' : undefined} onClick={() => onSelect(n.label)}>
                  <b>{n.label}</b>
                  <span>
                    <span class="graph-text">{line}</span>
                    {reply && <small class="graph-reply">{reply}</small>}
                    <small class="graph-tags">{tags}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </Panel>
  );
}

/** A choice's card in words: what's said back, and whether it starts off, where it goes and who alone may say it. */
function summary({ response: r }: Choice, voices: Voices): { reply: string; tags: string } {
  const name = (id: string | undefined) => (id ? voices[id]?.name ?? id : 'nobody');
  const reply = replyOf(r);
  return {
    reply: reply ? `${name(reply.speaker)}: “${reply.text}”` : '',
    tags: [
      r.state === 'locked' && 'locked',
      r.state === 'disabled' && 'off at start',
      nextText(r),
      !r.who.includes(ANYONE) && `${r.who.map(name).join(' or ')} only`,
    ].filter(Boolean).join(' · '),
  };
}

/** The first thing said after the choice. */
function replyOf(r: ResponseDef): { speaker: string | undefined; text: string } | undefined {
  if (r.exchange?.length) return r.exchange[0];
  return r.replies?.length ? { speaker: replierId(r), text: r.replies[0].text } : undefined;
}
