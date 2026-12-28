// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The picked item: its name, look text, icon, scene picture, height, whether the team starts with it, where it is, where
 * it's used, and Delete.
 */
import type { ComponentChildren, JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { parse } from 'yaml';
import type { GameFile } from '../api';
import { menus } from '../dialogue/dialogueModel';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import { LAYOUT } from '../map/gameView';
import { itemRefs, itemState, type ItemRef } from '../model/items';
import { presentationText } from '../model/presentation';
import { diffInto, editYaml, type YamlEdit } from '../model/yamlEdit';
import { importItemPicture } from '../scene/importPicture';
import { LineText } from '../scene/HotspotPanel';
import { resizedItemFiles } from '../scene/itemPlacement';
import { draftOf } from '../scene/sceneEdit';
import { useEditor, VIEW_ONLY } from '../store';
import { deleteRefusal, ITEM_ID, itemHeight, itemPicture, setCarried, setItemHeight, setItemPicture } from './itemEdits';

type Kind = 'icon' | 'picture';

const PRESENTATION = 'presentation.yaml';

const USES: Record<ItemRef['kind'], string> = { placed: 'lies in', use: 'used on', give: 'given by', take: 'taken by', carrying: 'needed by' };

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function ItemPanel({ id, path, files, icon, names, url, taken, onImported }: {
  id: string;
  /** The item's object file. */
  path: string;
  /** The game's files with the unsaved changes. */
  files: Map<string, GameFile>;
  /** Where the browser can load its icon. */
  icon: string | undefined;
  /** The scenes' names, by id. */
  names: Record<string, string>;
  /** Where the browser can load a file under art/. */
  url(media: string): string | undefined;
  /** Whether the id can't be had; `own` is the item asking. */
  taken(id: string, own?: string): boolean;
  onImported(): void;
}): JSX.Element | null {
  const { state, edit, write, remove, addMedia, textOf, select } = useEditor();
  const input = useRef<HTMLInputElement>(null);
  const kind = useRef<Kind>('icon');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = state.content;
  const def = c?.objects[id];
  if (!c || !def) return null;

  const refs = itemRefs(c, id);
  const lies = itemState(def) === 'placed' ? def.screen : null;
  const picture = itemPicture(state.media, textOf(LAYOUT), id);
  const height = itemHeight(textOf(LAYOUT), id);
  /** How the scene it lies in sizes it where its height doesn't: a click-only scene, or one with no scale yet. */
  const unscaled = lies === null ? undefined : unscaledKind(files, lies);

  /** Makes a change, showing why if it can't be made. */
  const attempt = (change: () => void) => {
    try {
      change();
      setError(null);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(e.message);
    }
  };
  /** Edits a file that may have nothing to change, or not be there. */
  const editIfThere = (file: string, edits: (parsed: unknown) => YamlEdit[]) => {
    const text = textOf(file);
    if (text === undefined) return;
    const found = edits(parse(text));
    if (found.length > 0) write(file, editYaml(text, found));
  };
  /** The item's entries in the map at `at` in a file, moved to `to`, or taken out. */
  const moveEntry = (file: string, at: string[], to?: string) => editIfThere(file, parsed => {
    const map = at.reduce<unknown>((m, key) => (m as Record<string, unknown> | null | undefined)?.[key], parsed) as Record<string, unknown> | undefined;
    if (map?.[id] === undefined) return [];
    return [{ path: [...at, id], delete: true }, ...(to ? [{ path: [...at, to], value: map[id] }] : [])];
  });

  const describe = (description: { text: string; voice?: string } | undefined) => attempt(() => {
    const edits: YamlEdit[] = [];
    diffInto(['description'], def.description, description, edits);
    if (edits.length > 0) edit(path, edits);
  });

  /** Renames a file never saved, with its entries; rules about the item would be left naming the old id. */
  const rename = (to: string) => {
    if (to === id) return;
    attempt(() => {
      if (!ITEM_ID.test(to)) throw new Error('an id is lowercase letters, digits and _, starting with a letter');
      if (taken(to, id)) throw new Error(`there is already an object ${to}`);
      const refusal = deleteRefusal(c, id);
      if (refusal) throw new Error(refusal);
      const text = editYaml(textOf(path)!, [{ path: ['id'], value: to }]);
      remove(path);
      write(`${path.slice(0, path.lastIndexOf('/') + 1)}${to}.yaml`, text);
      moveEntry(PRESENTATION, ['art', 'icons'], to);
      moveEntry(LAYOUT, ['items'], to);
      select({ item: to });
    });
  };

  const erase = () => attempt(() => {
    const refusal = deleteRefusal(c, id);
    if (refusal) throw new Error(refusal);
    remove(path);
    moveEntry(PRESENTATION, ['art', 'icons']);
    moveEntry(LAYOUT, ['items']);
    select({ item: undefined });
  });

  const choose = (k: Kind) => {
    kind.current = k;
    input.current?.click();
  };
  const imported = async (file: File | undefined) => {
    if (!file) return;
    const k = kind.current;
    setBusy(true);
    try {
      const result = await importItemPicture(id, k, file);
      if (!result.ok) throw new Error(result.problems.join('; '));
      addMedia(result.media);
      // (read now: the files may have changed while it was sent)
      if (result.presentationEdit) {
        const before = textOf(PRESENTATION);
        const text = presentationText(before, result.presentationEdit);
        if (text !== before) write(PRESENTATION, text);
      } else {
        write(LAYOUT, setItemPicture(textOf(LAYOUT), id, result.media));
      }
      onImported();
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const setHeight = (field: HTMLInputElement) => {
    const metres = Number(field.value);
    if (!(metres > 0 && Number.isFinite(metres))) {
      field.value = String(height);
      return;
    }
    attempt(() => {
      // (redrawn where it lies, on a walkable scene)
      const resized = resizedItemFiles(c, files, id, metres);
      write(LAYOUT, setItemHeight(textOf(LAYOUT), id, metres));
      for (const f of resized) {
        if (f.text === null) remove(f.path);
        else if (f.text !== files.get(f.path)?.text) write(f.path, f.text);
      }
    });
  };

  /** Opens the scene, rule or choice a ref is about, if a screen shows it. */
  const open = (ref: ItemRef): (() => void) | undefined => {
    if (ref.source === 'conversation') {
      // ('chat · menu 1, choice 2': the choice's key, which the dialogue screen knows by its place in the menu)
      const at = /menu (-?\d+), choice (-?\d+)$/.exec(ref.label);
      const choice = at && c.conversations[ref.id] && menus(c.conversations[ref.id])
        .find(m => m.situation === Number(at[1]))?.choices.find(ch => ch.response.key === Number(at[2]));
      return () => select({ tab: 'dialogue', conversation: ref.id, choice: choice ? choice.label : undefined });
    }
    if (ref.source === 'cutscene') return () => select({ tab: 'timeline', cutscene: ref.id });
    const scene = c.objects[ref.id]?.screen;
    return scene ? () => select({ tab: 'scene', scene, object: ref.id }) : undefined;
  };

  const givers = refs.filter(r => r.kind === 'give').map(r => r.label);
  const where = lies ? null : def.inventory ? 'carried at the start' : givers.length > 0 ? `given by ${givers.join(', ')}` : 'nowhere yet';

  return (
    <Panel title="Item" colour="#cc6666" actions={VIEW_ONLY || busy ? [] : [{ label: 'Delete', onClick: erase }]}>
      <div class="scene-panel item-panel">
        {VIEW_ONLY
          ? <h4 class="scene-title">{def.name}</h4>
          : <input class="scene-title hotspot-name" aria-label="Name" value={def.name}
              onChange={e => { const name = e.currentTarget.value.trim() || def.name; e.currentTarget.value = name; if (name !== def.name) attempt(() => edit(path, [{ path: ['name'], value: name }])); }} />}
        {!VIEW_ONLY && !state.files.has(path)
          ? (
            <div class="hotspot-row">
              <label class="scene-option">Id <input class="item-id" aria-label="Id" value={id} disabled={busy}
                onChange={e => { const to = e.currentTarget.value.trim(); e.currentTarget.value = id; rename(to); }} /></label>
              <span class="scene-sub">until first saved</span>
            </div>
          )
          : <p class="scene-sub">Item · {id}</p>}
        {error && <p class="bad" role="alert">{error}</p>}

        <Section title="Look" colour="#99ccff">
          <LineText line={def.description ?? null} label="Look text" none="no look text" onChange={line => describe(line ?? undefined)} />
        </Section>

        <Section title="Icon" colour="#c6c8ff">
          {icon ? <img class="item-picture" src={icon} height={48} alt="icon" /> : <p class="empty">no icon yet</p>}
          <EditOnly><button type="button" class="scene-button" disabled={busy} onClick={() => choose('icon')}>Import icon</button></EditOnly>
        </Section>

        <Section title="Scene picture" colour="#ffbb99">
          {picture
            ? (
              <>
                {url(picture) && <img class="item-picture" src={url(picture)} height={48} alt="scene picture" />}
                <p class="scene-sub">{fileName(picture)}</p>
              </>
            )
            : <p class="empty">uses the icon</p>}
          <EditOnly>
            <div class="background-buttons">
              <button type="button" class="scene-button" disabled={busy} onClick={() => choose('picture')}>Import scene picture</button>
              {picture && <button type="button" class="scene-button" disabled={busy} onClick={() => attempt(() => write(LAYOUT, setItemPicture(textOf(LAYOUT), id, null)))}>Use the icon</button>}
            </div>
            <input ref={input} type="file" hidden accept=".webp,.png,.jpg,.jpeg,image/webp,image/png,image/jpeg"
              onChange={e => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; void imported(f); }} />
          </EditOnly>
          {VIEW_ONLY
            ? <dl class="rows"><div><dt>Height</dt><dd>{height} m</dd></div></dl>
            : (
              <div class="hotspot-row">
                <label>Height <input type="number" aria-label="Height" min="0.01" step="0.05" value={height} onChange={e => setHeight(e.currentTarget)} /> m</label>
              </div>
            )}
          {!VIEW_ONLY && unscaled && (
            <p class="scene-sub item-height-note">
              {unscaled === 'click'
                ? "The height sizes it in a walkable scene. In a click-only scene like this one, it's sized by dragging its corner with Select."
                : `The height sizes it by a walkable scene's scale, and ${names[lies!] ?? lies} has none yet: it's sized by dragging its corner with Select.`}
            </p>
          )}
        </Section>

        <Section title="Start" colour="#77dd99">
          {VIEW_ONLY
            ? <dl class="rows"><div><dt>Carried at the start</dt><dd>{def.inventory ? 'yes' : 'no'}</dd></div></dl>
            : (
              <div class="hotspot-row">
                <label>
                  <input type="checkbox" aria-label="Carried at the start" checked={def.inventory === true} disabled={lies !== null}
                    onChange={e => { const on = e.currentTarget.checked; attempt(() => write(path, setCarried(textOf(path)!, on))); }} />
                  {' '}Carried at the start
                </label>
              </div>
            )}
        </Section>

        <Section title="Where it is" colour="#ffaa33">
          <p class="scene-sub">
            {lies
              ? <button type="button" class="item-link" onClick={() => select({ tab: 'scene', scene: lies, object: id })}>{names[lies] ?? lies}</button>
              : where}
          </p>
        </Section>

        <Section title="Used in" colour="#9999ff">
          {refs.length === 0 && <p class="empty">nothing yet</p>}
          <ul class="scene-items">
            {refs.map(r => {
              const go = open(r);
              const row = <><span>{USES[r.kind]}</span><span>{r.label}</span></>;
              return <li key={`${r.kind} ${r.source} ${r.id} ${r.label}`}>{go ? <button type="button" onClick={go}>{row}</button> : <p class="scene-sub item-ref">{row}</p>}</li>;
            })}
          </ul>
        </Section>
      </div>
    </Panel>
  );
}

/** 'click' for a click-only scene, 'none' for a walkable one with no scale; undefined for one with a scale, or that can't be read. */
function unscaledKind(files: Map<string, GameFile>, scene: string): 'click' | 'none' | undefined {
  try {
    const d = draftOf(files, scene);
    return d.kind === 'click' ? 'click' : d.scale ? undefined : 'none';
  } catch {
    return undefined;
  }
}

function Section({ title, colour, children }: { title: string; colour: string; children: ComponentChildren }): JSX.Element {
  return (
    <section aria-label={title}>
      <h4 class="rule" style={{ '--colour': colour }}><span>{title}</span></h4>
      {children}
    </section>
  );
}
