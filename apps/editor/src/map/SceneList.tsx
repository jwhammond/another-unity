// SPDX-License-Identifier: GPL-3.0-or-later
/** The scene list: the game's scenes by place, each with its kind and its problems, and the game's totals. */
import type { JSX } from 'preact';
import { Panel } from '../frame/Panel';
import type { Problem } from '../model/checks';
import type { SceneNode } from '../model/graph';
import { VIEW_ONLY } from '../store';
import type { Place } from './MapGraph';

export function SceneList({ nodes, places, names, problems, exits, selected, onSelect, onAdd }: {
  nodes: SceneNode[];
  places: Place[];
  names: Record<string, string>;
  problems: Problem[];
  exits: number;
  selected: string | undefined;
  onSelect(scene: string): void;
  /** Adds a scene; without it, the list has no Add scene. */
  onAdd?: () => void;
}): JSX.Element {
  return (
    <Panel title="Scenes" colour="#9999ff" actions={VIEW_ONLY || !onAdd ? [] : [{ label: 'Add scene', onClick: onAdd }]}>
      <div class="scene-list">
        {places.map(place => (
          <section key={place.world} aria-label={place.label}>
            <h4 class="rule" style={{ '--colour': place.colour }}><span>{place.label}</span></h4>
            <ul>
              {nodes.filter(n => n.world === place.world).map(n => {
                const own = problems.filter(p => p.screen === n.id);
                const errors = own.filter(p => p.severity === 'error').length;
                return (
                  <li key={n.id}>
                    <button type="button" aria-pressed={selected === n.id} onClick={() => onSelect(n.id)}>
                      <span class="name">{names[n.id]}</span>
                      {own.length > 0 && (
                        <span class={errors > 0 ? 'count error' : 'count'} title={own.map(p => p.message).join('\n')}>
                          {own.length}
                        </span>
                      )}
                      <span class="kind">{n.kind === 'click' ? 'click' : 'walk'}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <section aria-label="Totals">
          <h4 class="rule" style={{ '--colour': '#cc9966' }}><span>Totals</span></h4>
          <dl class="rows">
            <div><dt>Scenes</dt><dd>{nodes.length}</dd></div>
            <div><dt>Exits</dt><dd>{exits}</dd></div>
            <div><dt>Problems</dt><dd class={problems.length > 0 ? 'bad' : undefined}>{problems.length}</dd></div>
          </dl>
        </section>
      </div>
    </Panel>
  );
}
