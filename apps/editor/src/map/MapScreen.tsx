// SPDX-License-Identifier: GPL-3.0-or-later
/** The scene map (spec §6.1): the scene list, the connections graph, the story flags and the selected scene. */
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { entryPoints } from '../model/scene';
import { FlagsTable } from './FlagsTable';
import { LAYOUT, useGameView } from './gameView';
import type { FlagDef } from '@another-unity/engine';
import { addFlag, addScene, linkScenes, moveCard, playTeam, playUrl, type FileText } from './mapEdits';
import { MapGraph } from './MapGraph';
import { SceneList } from './SceneList';
import { ScenePanel } from './ScenePanel';

type Dialog = { kind: 'add' } | { kind: 'link'; from: string; to: string } | { kind: 'flag' };

export function MapScreen(): JSX.Element | null {
  const { state, write, select, play, textOf, files, view: seen } = useGameView();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const c = state.content;

  if (!c || !seen) return null;

  const { graph, layout, problems, places, names } = seen;
  const selected = state.selection.scene && c.screens[state.selection.scene] ? state.selection.scene : c.start.screen;
  const node = graph.nodes.find(n => n.id === selected);
  const writeAll = (changes: FileText[]) => { for (const f of changes) write(f.path, f.text); };
  const plate = seen.plate(selected);
  const entry = node && (selected === c.start.screen ? c.start.entrance : entryPoints(c.screens[selected], c.objects)[0]);

  return (
    <div class="map">
      <div class="map-list">
        <SceneList
          nodes={graph.nodes}
          places={places}
          names={names}
          problems={problems}
          exits={graph.edges.length}
          selected={selected}
          onSelect={scene => select({ scene })}
          onAdd={() => setDialog({ kind: 'add' })}
        />
      </div>
      <div class="map-connections">
        <MapGraph
          nodes={graph.nodes}
          edges={graph.edges}
          objects={c.objects}
          layout={layout}
          names={names}
          start={c.start.screen}
          unreachable={seen.unreachable}
          selected={selected}
          onSelect={scene => select({ scene })}
          onMove={(scene, at) => write(LAYOUT, moveCard(files.get(LAYOUT)?.text ?? '', scene, at))}
          onLink={(from, to) => setDialog({ kind: 'link', from, to })}
          onLinkButton={() => setDialog({ kind: 'link', from: selected, to: graph.nodes.find(n => n.id !== selected)?.id ?? '' })}
        />
      </div>
      <div class="map-flags">
        <FlagsTable flags={seen.flags} onAdd={() => setDialog({ kind: 'flag' })} />
      </div>
      <div class="map-scene">
        {node && (
          <ScenePanel
            c={c}
            node={node}
            place={places.find(p => p.world === node.world)}
            names={names}
            edges={graph.edges}
            problems={problems}
            plate={plate}
            onOpen={() => select({ tab: 'scene', scene: selected })}
            onPlay={entry ? () => void play(playUrl(c.id, selected, entry, undefined, playTeam(c, state.selection.team))) : undefined}
            onCutscene={cutscene => select({ tab: 'timeline', cutscene })}
          />
        )}
      </div>
      {dialog?.kind === 'flag' && (
        <AddFlagDialog
          onAdd={(id, kind, start) => write('flags.yaml', addFlag(textOf('flags.yaml'), c.flags, id, kind, start))}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'add' && (
        <AddSceneDialog
          worlds={places.map(p => p.world)}
          onAdd={(id, kind) => {
            writeAll(addScene(c, id, kind));
            select({ scene: id });
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'link' && (
        <LinkDialog
          scenes={graph.nodes.map(n => n.id)}
          names={names}
          from={dialog.from}
          to={dialog.to}
          onLink={(from, to, kind) => writeAll(linkScenes(c, files, from, to, kind))}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/** Runs the change, closing the dialog, or shows why it couldn't be made. */
function useAttempt(onClose: () => void): [string | null, (change: () => void) => void] {
  const [error, setError] = useState<string | null>(null);
  return [error, change => {
    try {
      change();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  }];
}

function AddSceneDialog({ worlds, onAdd, onClose }: {
  worlds: string[];
  onAdd(id: string, kind: 'walkable' | 'click'): void;
  onClose(): void;
}): JSX.Element {
  const [id, setId] = useState(worlds.length > 0 ? `${worlds[0]}.` : '');
  const [kind, setKind] = useState<'walkable' | 'click'>('walkable');
  const [error, attempt] = useAttempt(onClose);
  return (
    <div class="map-dialog" role="dialog" aria-label="Add scene">
      <form onSubmit={e => { e.preventDefault(); attempt(() => onAdd(id.trim(), kind)); }}>
        <h4>Add scene</h4>
        <label>
          Id <small>world.name</small>
          <input value={id} onInput={e => setId(e.currentTarget.value)} placeholder="kessa.ruins" autoFocus />
        </label>
        <label>
          Kind
          <select value={kind} onChange={e => setKind(e.currentTarget.value as 'walkable' | 'click')}>
            <option value="walkable">Walkable</option>
            <option value="click">Click-only</option>
          </select>
        </label>
        {error && <p class="bad" role="alert">{error}</p>}
        <div class="buttons">
          <button type="submit">Add</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

function AddFlagDialog({ onAdd, onClose }: {
  onAdd(id: string, kind: FlagDef['kind'], start: number): void;
  onClose(): void;
}): JSX.Element {
  const [id, setId] = useState('');
  const [kind, setKind] = useState<FlagDef['kind']>('bool');
  const [start, setStart] = useState('0');
  const [error, attempt] = useAttempt(onClose);
  return (
    <div class="map-dialog" role="dialog" aria-label="Add flag">
      <form onSubmit={e => { e.preventDefault(); attempt(() => onAdd(id.trim(), kind, Number(start))); }}>
        <h4>Add flag</h4>
        <label>
          Id <small>lowercase, digits, _</small>
          <input value={id} onInput={e => setId(e.currentTarget.value)} placeholder="door_open" autoFocus />
        </label>
        <label>
          Kind
          <select value={kind} onChange={e => { setKind(e.currentTarget.value as FlagDef['kind']); setStart('0'); }}>
            <option value="bool">Bool (set or not)</option>
            <option value="counter">Counter</option>
          </select>
        </label>
        <label>
          Starts at
          {kind === 'bool'
            ? (
              <select value={start} onChange={e => setStart(e.currentTarget.value)}>
                <option value="0">0 (not set)</option>
                <option value="1">1 (set)</option>
              </select>
            )
            : <input type="number" step={1} value={start} onInput={e => setStart(e.currentTarget.value)} />}
        </label>
        {error && <p class="bad" role="alert">{error}</p>}
        <div class="buttons">
          <button type="submit">Add</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

function LinkDialog({ scenes, names, from: first, to: second, onLink, onClose }: {
  scenes: string[];
  names: Record<string, string>;
  from: string;
  to: string;
  onLink(from: string, to: string, kind: 'exit' | 'beam'): void;
  onClose(): void;
}): JSX.Element {
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(second);
  const [error, attempt] = useAttempt(onClose);
  const choose = (value: string, set: (s: string) => void, label: string) => (
    <label>
      {label}
      <select value={value} onChange={e => set(e.currentTarget.value)}>
        {scenes.map(s => <option key={s} value={s}>{names[s]} ({s})</option>)}
      </select>
    </label>
  );
  return (
    <div class="map-dialog" role="dialog" aria-label="Link scenes">
      <form onSubmit={e => e.preventDefault()}>
        <h4>Link scenes</h4>
        {choose(from, setFrom, 'From')}
        {choose(to, setTo, 'To')}
        {error && <p class="bad" role="alert">{error}</p>}
        <div class="buttons">
          <button type="button" onClick={() => attempt(() => onLink(from, to, 'exit'))}>Exit</button>
          <button type="button" onClick={() => attempt(() => onLink(from, to, 'beam'))}>Beam</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
