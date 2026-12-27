// SPDX-License-Identifier: GPL-3.0-or-later
/** The selected scene: its picture, its ways out and in, who can be talked to there, and its problems. */
import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';
import type { GameContent } from '@another-unity/engine';
import { Panel } from '../frame/Panel';
import { mediaUrl } from '../media';
import type { Problem } from '../model/checks';
import type { SceneEdge, SceneNode } from '../model/graph';
import { entryPoints } from '../model/scene';
import { VIEW_ONLY } from '../store';
import { TeamPicker } from '../ui/TeamPicker';
import { conditionText, type Place } from './MapGraph';

export function ScenePanel({ c, node, place, names, edges, problems, plate, onOpen, onPlay }: {
  c: GameContent;
  node: SceneNode;
  place: Place | undefined;
  names: Record<string, string>;
  edges: SceneEdge[];
  problems: Problem[];
  /** The scene's picture under art/, if presentation.yaml names one the game has. */
  plate: string | undefined;
  onOpen(): void;
  /** Plays from the entry, or undefined if the scene has none. */
  onPlay: (() => void) | undefined;
}): JSX.Element {
  const checks = useRef<HTMLElement>(null);
  const screen = c.screens[node.id];
  const here = Object.values(c.objects).filter(o => o.screen === node.id);
  const entries = entryPoints(screen, c.objects);
  const talk = here.filter(o => o.talk);
  const exits = edges.filter(e => e.from === node.id);
  const own = problems.filter(p => p.screen === node.id);
  const picture = plate ? mediaUrl(plate) : undefined;

  const actions = [
    { label: 'Open', onClick: onOpen },
    ...(VIEW_ONLY || !onPlay ? [] : [{ label: 'Play', onClick: onPlay }]),
    { label: 'Check', onClick: () => { checks.current?.scrollIntoView?.({ block: 'nearest' }); checks.current?.focus(); } },
  ];
  return (
    <Panel title="Scene" colour="#cc6666" actions={actions}>
      <div class="scene-panel">
        <h4 class="scene-title">{names[node.id]}</h4>
        <p class="scene-sub">{node.kind === 'click' ? 'Click-only' : 'Walkable'} · {place?.label ?? node.world} · {node.id}</p>
        <div class="scene-thumb">
          {picture ? <img src={picture} alt={`${names[node.id]}'s picture`} /> : <span>no picture</span>}
        </div>
        <dl class="rows">
          <div><dt>Background</dt><dd>{plate ? plate.slice(plate.lastIndexOf('/') + 1) : 'none'}</dd></div>
          <div><dt>Hotspots</dt><dd>{here.length}</dd></div>
          <div><dt>Entry points</dt><dd>{entries.length > 0 ? entries.join(', ') : 'none'}</dd></div>
          <div><dt>Talk</dt><dd>{talk.length > 0 ? talk.map(o => o.name).join(', ') : 'nobody'}</dd></div>
        </dl>
        {!VIEW_ONLY && onPlay && <TeamPicker c={c} />}
        <section aria-label="Exits">
          <h4 class="rule" style={{ '--colour': '#ffaa33' }}><span>Exits</span></h4>
          {exits.length === 0 ? <p class="empty">none</p> : (
            <dl class="rows">
              {exits.map(e => (
                <div key={`${e.via}-${e.to}-${e.entry}`}>
                  <dt>{c.objects[e.via]?.name ?? e.via}</dt>
                  <dd>{names[e.to] ?? e.to}{e.kind === 'beam' ? ' · beam' : ''}{e.condition ? ` · if ${conditionText(e.condition, c.objects)}` : ''}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
        <section aria-label="Check" ref={checks} tabIndex={-1}>
          <h4 class="rule" style={{ '--colour': '#cc6666' }}><span>Check</span></h4>
          {own.length === 0 ? <p class="empty">No problems.</p> : (
            <ul class="scene-problems">
              {own.map(p => <li key={`${p.object ?? ''}${p.message}`} class={p.severity}>{p.object ? `${c.objects[p.object]?.name ?? p.object}: ` : ''}{p.message}</li>)}
            </ul>
          )}
        </section>
      </div>
    </Panel>
  );
}
