// SPDX-License-Identifier: GPL-3.0-or-later
/** The items (spec 2026-12-26-editor-items): every item in the game with its icon | the picked one's panel. */
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { parse } from 'yaml';
import { Panel } from '../frame/Panel';
import { LAYOUT, useGameView } from '../map/gameView';
import { mediaUrl } from '../media';
import { items, objectPaths } from '../model/items';
import { VIEW_ONLY } from '../store';
import { itemId, newItemFile } from './itemEdits';
import { ItemPanel } from './ItemPanel';

export function ItemsScreen(): JSX.Element | null {
  const { state, write, select, textOf, files, view } = useGameView();
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false);
  /** Pictures imported since the screen opened: their URLs change with it, so the browser loads the new file. */
  const [imports, setImports] = useState(0);
  const c = state.content;
  const paths = useMemo(() => objectPaths(files), [files]);
  const ids = useMemo(() => (c ? items(c, paths) : []), [c, paths]);

  if (!c || !view) return null;

  const icons = (view.presentation as { art?: { icons?: Record<string, unknown> } }).art?.icons ?? {};
  const url = (path: string): string | undefined => {
    const base = state.media.includes(path) ? mediaUrl(path) : undefined;
    return base && imports > 0 ? `${base}?t=${imports}` : base;
  };
  const iconOf = (id: string): string | undefined => {
    const path = icons[id];
    return typeof path === 'string' ? url(path) : undefined;
  };
  const name = (id: string) => c.objects[id].name;
  const selected = state.selection.item && ids.includes(state.selection.item) ? state.selection.item : ids[0];
  const wanted = filter.trim().toLowerCase();
  const shown = ids.filter(id => name(id).toLowerCase().includes(wanted) || id.includes(wanted));

  /** Whether an id is some object's, or would take over its file or its art folder; `own` is the item being renamed. */
  const taken = (id: string, own?: string): boolean => {
    if (c.objects[id] || textOf(`objects/items/${id}.yaml`) !== undefined) return true;
    // (a renamed item's pictures stay under its old id)
    const settings = (parse(textOf(LAYOUT) ?? '') as { items?: Record<string, { picture?: unknown }> } | null)?.items ?? {};
    // (not the renamed item's own: it may go back to the id its pictures are under)
    const others = <T,>(map: Record<string, T>) => Object.entries(map).filter(([item]) => item !== own).map(([, v]) => v);
    return [...others(icons), ...others(settings).map(s => s?.picture)]
      .some(path => typeof path === 'string' && path.startsWith(`art/items/${id}/`));
  };
  const add = (called: string) => {
    const id = itemId(called, to => taken(to));
    const file = newItemFile(id, called);
    write(file.path, file.text);
    select({ item: id });
    setFilter('');
    setAdding(false);
  };

  return (
    <div class="items">
      <div class="item-list">
        <Panel title="Items" colour="#ffaa33" actions={VIEW_ONLY ? [] : [{ label: 'New item', onClick: () => setAdding(true) }]}>
          <input type="search" aria-label="Filter" placeholder="filter" value={filter} onInput={e => setFilter(e.currentTarget.value)} />
          {shown.length === 0 && <p class="empty">{ids.length === 0 ? 'no items yet' : 'no item matches'}</p>}
          <ul class="scene-items">
            {shown.map(id => (
              <li key={id}>
                <button type="button" aria-pressed={id === selected} onClick={() => select({ item: id })}>
                  <span class="item-icon">{iconOf(id) && <img src={iconOf(id)} alt="" />}</span>
                  <span class="name">{name(id)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <div class="item-detail">
        {selected && paths[selected] && (
          <ItemPanel key={selected} id={selected} path={paths[selected]} files={files} icon={iconOf(selected)} names={view.names}
            url={url} taken={taken} onImported={() => setImports(n => n + 1)} />
        )}
      </div>
      {adding && <AddItemDialog onAdd={add} onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddItemDialog({ onAdd, onClose }: { onAdd(name: string): void; onClose(): void }): JSX.Element {
  const [name, setName] = useState('');
  return (
    <div class="map-dialog" role="dialog" aria-label="New item">
      <form onSubmit={e => { e.preventDefault(); if (name.trim()) onAdd(name.trim()); }}>
        <h4>New item</h4>
        <label>
          Name
          <input aria-label="Item name" value={name} onInput={e => setName(e.currentTarget.value)} placeholder="Isolinear rod" autoFocus />
        </label>
        <div class="buttons">
          <button type="submit" disabled={!name.trim()}>Add</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
