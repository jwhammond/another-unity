// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The scene screen (spec §6.2): the selected scene's picture with its geometry tools, and a panel of what is on it.
 * With no scene selected, the scene list to pick one from.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { stringify } from 'yaml';
import { importMedia } from '../api';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import { LAYOUT, useGameView } from '../map/gameView';
import { playTeam, playUrl, type FileChange } from '../map/mapEdits';
import { SceneList } from '../map/SceneList';
import { mediaUrl } from '../media';
import { items, objectPaths } from '../model/items';
import { entryPoints, type Px, type SceneDraft } from '../model/scene';
import type { YamlEdit } from '../model/yamlEdit';
import { VIEW_ONLY } from '../store';
import { TeamPicker } from '../ui/TeamPicker';
import { BackgroundPanel } from './BackgroundPanel';
import { HotspotPanel } from './HotspotPanel';
import { PICTURE, presentationText, type PictureImport } from './importPicture';
import { ItemTool, useItemTool } from './ItemTool';
import { addMask, cutMask, maskEntry, maskName, maskObject, maskObjectPath, masksOf, removeMask, type MaskValue } from './mask';
import { SceneCanvas, type Picked } from './SceneCanvas';
import { applyScene, draftOf, objectFile, sceneFiles, unique, type SceneAction, type Tool } from './sceneEdit';
import { MASK_COLOUR, toolsFor, Tools, type ToolOptions } from './Tools';

const percent = (scale: number) => Math.round((scale * 100) / 256);

export function SceneScreen(): JSX.Element | null {
  const { state, edit, write, remove, select, play, addMedia, textOf, files, view } = useGameView();
  const c = state.content;
  const scene = state.selection.scene && c?.screens[state.selection.scene] ? state.selection.scene : undefined;
  const [tool, setTool] = useState<Tool>('select');
  const [options, setOptions] = useState<ToolOptions>({ hotspot: 'look', exit: 'exit', entry: 'arrival' });
  const [drawing, setDrawingState] = useState<Px[] | undefined>(undefined);
  /**
   * The polygon being drawn as of its last change, for whatever runs before the render after it: Enter in the same tick
   * as the last corner closes the polygon with that corner.
   */
  const drawingNow = useRef<Px[] | undefined>(undefined);
  const setDrawing = (d: Px[] | undefined) => {
    drawingNow.current = d;
    setDrawingState(d);
  };
  const [local, setLocal] = useState<Picked | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A closed mask polygon waiting for its name, and whether it is being cut. */
  const [mask, setMask] = useState<{ points: Px[]; name: string } | null>(null);
  const [cutting, setCutting] = useState(false);
  /** Counts the waiting masks dropped (Escape, Cancel, another tool or scene): a cut under way when one is writes nothing. */
  const dropped = useRef(0);
  const dropMask = () => {
    dropped.current++;
    setMask(null);
  };
  const [cursor, setCursor] = useState<Px | null>(null);
  /** Pictures imported this session: the plate's URL changes with it, so the browser loads the new file. */
  const [imports, setImports] = useState(0);

  const read = useMemo((): { draft: SceneDraft } | { error: string } | null => {
    if (!scene) return null;
    try {
      return { draft: draftOf(files, scene) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [files, scene]);

  const itemIds = useMemo(() => (c ? items(c, objectPaths(files)) : []), [c, files]);

  /** Writes the changes to the game's files (a null text deletes one). */
  const writeChanges = (changes: FileChange[]) => {
    for (const f of changes) {
      if (f.text === null) remove(f.path);
      else if (f.text !== files.get(f.path)?.text) write(f.path, f.text);
    }
  };
  const itemTool = useItemTool({
    c, files, scene, draft: read && 'draft' in read ? read.draft : undefined, media: state.media, layoutText: textOf(LAYOUT),
    presentation: view?.presentation, write: writeChanges, fail: setError,
    placed: item => { setLocal(null); select({ object: item }); },
  });

  // (a new scene starts with nothing picked or half drawn, and with a tool it has)
  useEffect(() => {
    setDrawing(undefined);
    dropMask();
    setLocal(null);
    setError(null);
  }, [scene]);
  const kind = read && 'draft' in read ? read.draft.kind : 'walkable';
  useEffect(() => {
    if (!toolsFor(kind).includes(tool)) setTool('select');
  }, [kind, tool]);

  const draft: SceneDraft | undefined = read && 'draft' in read ? { ...read.draft, ...(drawing ? { drawing } : {}) } : undefined;

  /** Makes the change and writes the scene's files; shows why if it can't be made. */
  const act = (a: SceneAction): SceneDraft | undefined => {
    if (VIEW_ONLY || !read || !('draft' in read) || !c) return undefined;
    const current: SceneDraft = { ...read.draft, ...(drawingNow.current ? { drawing: drawingNow.current } : {}) };
    try {
      const next = applyScene(current, a);
      if (a.type !== 'floorPoint' && a.type !== 'maskPoint') writeChanges(sceneFiles(next, c, files));
      setDrawing(next.drawing);
      setError(null);
      return next;
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(e.message);
      return undefined;
    }
  };

  const picked: Picked | null = local ?? (state.selection.object && draft?.hotspots.some(h => h.object === state.selection.object) ? { object: state.selection.object } : null);
  const pick = (p: Picked | null) => {
    if (p && 'object' in p) {
      setLocal(null);
      select({ object: p.object });
    } else {
      setLocal(p);
      if (state.selection.object) select({ object: undefined });
    }
  };
  const deletePicked = () => {
    if (!picked) return;
    if ('mask' in picked) {
      if (deleteMask(picked.mask)) pick(null);
      return;
    }
    if (act({ type: 'delete', target: picked })) pick(null);
  };

  /**
   * Takes the mask out of presentation.yaml, and deletes its object if it is one the Mask tool made (`<scene>.mask_…`,
   * with no hotspot of the scene's); its picture stays in art/ (the API deletes no media).
   */
  const deleteMask = (id: string): boolean => {
    if (VIEW_ONLY || !scene) return false;
    try {
      const text = textOf('presentation.yaml');
      const next = text === undefined ? text : removeMask(text, scene, id);
      if (next !== undefined && next !== text) write('presentation.yaml', next);
      const ours = id.startsWith(maskObject(scene, '')) && !draft?.hotspots.some(h => h.object === id);
      const file = ours ? objectFile(files, scene, id) : undefined;
      if (file) remove(file.path);
      setError(null);
      return true;
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(e.message);
      return false;
    }
  };

  /** Closes the mask polygon being drawn, to be named before it is cut. */
  const closeMask = () => {
    if (!scene || !c) return;
    const points = drawingNow.current ?? [];
    const name = unique('front', n => c.objects[maskObject(scene, n)] !== undefined);
    try {
      // (throws for a polygon with no area)
      maskEntry(scene, name, points, PICTURE);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(e.message);
      return;
    }
    setDrawing(undefined);
    setError(null);
    setMask({ points, name });
  };

  useEffect(() => {
    if (VIEW_ONLY) return;
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        setDrawing(undefined);
        dropMask();
        pick(null);
      } else if (e.key === 'Enter' && drawingNow.current) {
        if (tool === 'mask') closeMask();
        else act({ type: 'floorClose' });
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && picked) {
        e.preventDefault();
        deletePicked();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  if (!c || !view) return null;

  if (!scene) {
    return (
      <div class="scene-pick">
        <SceneList
          nodes={view.graph.nodes}
          places={view.places}
          names={view.names}
          problems={view.problems}
          exits={view.graph.edges.length}
          selected={undefined}
          onSelect={s => select({ scene: s, object: undefined })}
        />
      </div>
    );
  }

  const name = view.names[scene] ?? scene;
  if (!draft) return <p class="bad" role="alert">{name} can't be drawn: {read && 'error' in read ? read.error : ''}</p>;

  const entries = entryPoints({ id: scene, markers: draft.entries }, c.objects);
  const labels = Object.fromEntries(draft.hotspots.map(h => [h.object, c.objects[h.object]?.name ?? h.object]));
  const plate = view.plate(scene);
  const depth = (view.presentation as { art?: { rooms?: Record<string, { depth?: unknown }> } }).art?.rooms?.[scene]?.depth;
  const picture = plate ? mediaUrl(plate) : undefined;
  // (a new import of the plate keeps its name: the count makes the browser load it again)
  const plateUrl = picture && imports > 0 ? `${picture}?t=${imports}` : picture;
  const playFrom = picked && 'entry' in picked ? picked.entry : scene === c.start.screen ? c.start.entrance : entries[0];
  const own = view.problems.filter(p => p.screen === scene);
  const layers = masksOf(view.presentation, scene);
  // (a placed item's picture is drawn over the plate, not cut from it)
  const masks = layers.filter(m => !m.card);
  const cards = layers.filter(m => m.card).map(m => ({ object: m.object, rect: m.rect, url: state.media.includes(m.image) ? mediaUrl(m.image) : undefined }));
  const outlines = masks.map(m => ({ object: m.object, name: maskName(scene, m.object), rect: m.rect }));
  const walkable = draft.kind === 'walkable';

  const pickedHotspot = picked && 'object' in picked ? draft.hotspots.find(h => h.object === picked.object) : undefined;

  /** Changes the picked hotspot's object; shows why if it can't be changed. */
  const editObject = (path: string, edits: YamlEdit[]) => {
    try {
      edit(path, edits);
      setError(null);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(e.message);
    }
  };

  /** Names an imported picture in presentation.yaml, and shows it. */
  const imported = (kind: 'plate' | 'depth', result: PictureImport) => {
    addMedia(result.media);
    if (kind === 'plate') setImports(n => n + 1);
    try {
      const before = files.get('presentation.yaml')?.text;
      const text = presentationText(before, result.presentationEdit);
      if (text !== before) write('presentation.yaml', text);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(`presentation.yaml can't name ${result.media}: ${e.message}`);
    }
  };

  /**
   * Cuts the named mask from the plate: copies its image into the game's art/ (at once, as an imported picture is) and
   * writes its object and its presentation.yaml entry (saved with the rest).
   */
  const cut = async () => {
    if (!mask || !plateUrl) return;
    const run = dropped.current;
    /** Whether the mask was dropped while the cut waited. */
    const gone = () => dropped.current !== run;
    setCutting(true);
    try {
      const id = maskObject(scene, mask.name);
      if (c.objects[id]) throw new Error(`there is already an object ${id}: give the mask another name`);
      // (a bad name is refused before the picture is read)
      maskEntry(scene, mask.name, mask.points, PICTURE);
      const res = await fetch(plateUrl);
      if (!res.ok) throw new Error(`the scene's picture can't be read (${res.status})`);
      const bitmap = await createImageBitmap(await res.blob());
      const size = { width: bitmap.width, height: bitmap.height };
      const entry = maskEntry(scene, mask.name, mask.points, size);
      let png: Blob;
      try {
        png = await cutMask(bitmap, mask.points, size);
      } finally {
        bitmap.close();
      }
      if (gone()) return;
      const sent = await importMedia(entry.media, png);
      if (!sent.ok) throw new Error(sent.problems.join('; '));
      addMedia(entry.media);
      if (gone()) return;
      // (the files as they are now, not as they were when the cut began: a change made while it waited stays)
      const path = maskObjectPath(scene, mask.name);
      if (textOf(path) !== undefined) throw new Error(`there is already an object file ${path}: give the mask another name`);
      write(path, stringify(entry.object));
      write('presentation.yaml', addMask(textOf('presentation.yaml'), entry.presentationEdit));
      setMask(null);
      setError(null);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(`The mask can't be cut: ${e.message}`);
    } finally {
      setCutting(false);
    }
  };

  const actions = [
    { label: 'Scenes', onClick: () => select({ scene: undefined, object: undefined }) },
    ...(VIEW_ONLY || !playFrom ? [] : [{ label: 'Play', onClick: () => void play(playUrl(c.id, scene, playFrom, undefined, playTeam(c, state.selection.team))) }]),
    ...(VIEW_ONLY || !picked ? [] : [{ label: 'Delete', onClick: deletePicked }]),
  ];

  return (
    <div class="scene">
      <div class="scene-main">
        <Tools kind={draft.kind} tool={tool} options={options} cursor={cursor} onTool={t => { setTool(t); setDrawing(undefined); dropMask(); }} onOptions={setOptions} />
        {tool === 'item' && <ItemTool c={c} items={itemIds} scene={scene} names={view.names} tool={itemTool} />}
        <div class="scene-stage">
          <SceneCanvas
            draft={draft}
            plate={plateUrl}
            tool={tool}
            options={options}
            picked={picked}
            labels={labels}
            entries={entries}
            masks={outlines}
            cards={cards}
            editable={!VIEW_ONLY}
            cut={mask?.points}
            onAction={act}
            onPick={pick}
            onCursor={setCursor}
            onMaskClose={closeMask}
            onItemAt={itemTool.placeAt}
          />
        </div>
        <p class="scene-status">
          {error ? <span class="bad" role="alert">{error}</span> : VIEW_ONLY ? VIEW_HINT : hint(tool, draft, plateUrl !== undefined, mask !== null)}
          {walkable && draft.scale && <span class="scene-scale">near {percent(draft.scale.near.scale)}% · far {percent(draft.scale.far.scale)}%</span>}
        </p>
        {mask && !VIEW_ONLY && (
          <form class="scene-mask" aria-label="New mask" onSubmit={e => { e.preventDefault(); void cut(); }}>
            <label class="scene-option">
              Mask name
              <input aria-label="Mask name" value={mask.name} size={12} onInput={e => setMask({ ...mask, name: e.currentTarget.value })} />
            </label>
            <button type="submit" class="scene-button" disabled={cutting}>Cut mask</button>
            <button type="button" class="scene-button" onClick={dropMask}>Cancel</button>
          </form>
        )}
        <BackgroundPanel scene={scene} plate={plate} depth={typeof depth === 'string' ? depth : undefined} url={plateUrl} onImported={imported} />
      </div>
      <div class="scene-side">
        {pickedHotspot ? (
          <HotspotPanel
            c={c}
            scene={scene}
            hotspot={pickedHotspot}
            hotspots={draft.hotspots}
            labels={labels}
            names={view.names}
            walkable={walkable}
            file={objectFile(files, scene, pickedHotspot.object)?.path}
            items={itemIds}
            actions={actions}
            onPick={object => pick({ object })}
            onEdit={editObject}
            onOpenItem={item => select({ tab: 'items', item })}
          />
        ) : (
          <Panel title="Scene" colour="#cc6666" actions={actions}>
            <div class="scene-panel">
              <h4 class="scene-title">{name}</h4>
              <p class="scene-sub">{walkable ? 'Walkable' : 'Click-only'} · {scene}</p>
              {!VIEW_ONLY && playFrom && <TeamPicker c={c} />}
              <PickedDetails scene={scene} draft={draft} masks={masks} picked={picked} onAction={act} />
              <section aria-label="Hotspots">
                <h4 class="rule" style={{ '--colour': '#ffaa33' }}><span>Hotspots</span></h4>
                {draft.hotspots.length === 0 ? <p class="empty">none</p> : (
                  <ul class="scene-items">
                    {draft.hotspots.map(h => (
                      <li key={h.object}>
                        <button type="button" onClick={() => pick({ object: h.object })}>
                          <span>{labels[h.object]}</span><span>{h.kind}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-label="Masks">
                <h4 class="rule" style={{ '--colour': MASK_COLOUR }}><span>Masks</span></h4>
                {outlines.length === 0 ? <p class="empty">none{plate && !VIEW_ONLY ? ': draw one with Mask' : ''}</p> : (
                  <ul class="scene-items">
                    {outlines.map(m => (
                      <li key={m.object}>
                        <button type="button" aria-pressed={picked !== null && 'mask' in picked && picked.mask === m.object} onClick={() => pick({ mask: m.object })}>
                          <span>{m.name}</span><span>{m.rect[0]}, {m.rect[1]} · {m.rect[2]}×{m.rect[3]}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {walkable && (
                <>
                  <section aria-label="Floor">
                    <h4 class="rule" style={{ '--colour': '#77dd99' }}><span>Floor</span></h4>
                    {draft.floor.length === 0 ? <p class="empty">none{VIEW_ONLY ? '' : ': draw one with Floor'}</p> : (
                      <ul class="scene-items">
                        {draft.floor.map(f => (
                          <li key={f.region}>
                            <button type="button" aria-pressed={picked !== null && 'region' in picked && picked.region === f.region} onClick={() => pick({ region: f.region })}>
                              <span>{f.region}</span><span>{f.open ? 'open' : 'closed'}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  <section aria-label="Entries">
                    <h4 class="rule" style={{ '--colour': '#77dd99' }}><span>Entries</span></h4>
                    {entries.length === 0 ? <p class="empty">none</p> : (
                      <ul class="scene-items">
                        {entries.map(m => (
                          <li key={m}>
                            <button type="button" aria-pressed={picked !== null && 'entry' in picked && picked.entry === m} onClick={() => pick({ entry: m })}>
                              <span>{m}</span><span>{draft.entries[m].x}, {draft.entries[m].y}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  {draft.scale && <ScaleRows scale={draft.scale} onAction={act} />}
                </>
              )}
              <section aria-label="Check">
                <h4 class="rule" style={{ '--colour': '#cc6666' }}><span>Check</span></h4>
                {own.length === 0 ? <p class="empty">No problems.</p> : (
                  <ul class="scene-problems">
                    {own.map(p => <li key={`${p.object ?? ''}${p.message}`} class={p.severity}>{p.object ? `${c.objects[p.object]?.name ?? p.object}: ` : ''}{p.message}</li>)}
                  </ul>
                )}
              </section>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}

/** Under the picture in the view build, where nothing can be drawn, moved or deleted. */
const VIEW_HINT = 'Click to pick.';

/** What the tool does, under the picture. */
function hint(tool: Tool, d: SceneDraft, plate: boolean, naming: boolean): string {
  switch (tool) {
    case 'select': return "Click to pick; drag to move; drag a picked item's corner to size it. Delete removes what is picked.";
    case 'floor': return d.drawing ? 'Click to add a corner; click the first, double-click or press Enter to close; Escape to stop.' : 'Click to start a floor polygon.';
    case 'hotspot': return 'Drag a box over something to look at or talk to.';
    case 'exit': return 'Drag a box over a way out.';
    case 'entry': return 'Click where the team arrives.';
    case 'scale': return 'Drag a figure to the row it stands on; set its size beside.';
    case 'mask':
      if (!plate) return 'Import a picture first: a mask is cut from it.';
      if (naming) return 'Name the mask and cut it from the picture; characters below its lowest point walk in front of it.';
      return d.drawing ? 'Click to add a corner; click the first, double-click or press Enter to close; Escape to stop.' : 'Click around something characters walk behind.';
    case 'item':
      return d.kind === 'walkable'
        ? 'Pick an item, then click where it stands (its bottom middle): it is sized by the scale and its height on the Items tab. With Select, drag it to move it or its corner to size it.'
        : 'Pick an item, then click where it stands (its bottom middle). With Select, drag it to move it or its corner to size it.';
  }
}

/** The picked floor polygon's, entry's or mask's details (a picked hotspot has a panel of its own). */
function PickedDetails({ scene, draft, masks, picked, onAction }: {
  scene: string;
  draft: SceneDraft;
  masks: MaskValue[];
  picked: Picked | null;
  onAction(a: SceneAction): unknown;
}): JSX.Element | null {
  if (!picked || 'object' in picked) return null;
  if ('mask' in picked) {
    const m = masks.find(x => x.object === picked.mask);
    if (!m) return null;
    return (
      <section aria-label="Picked">
        <h4 class="rule" style={{ '--colour': MASK_COLOUR }}><span>Mask · {maskName(scene, m.object)}</span></h4>
        <dl class="rows">
          <div><dt>Rect</dt><dd>{m.rect[0]}, {m.rect[1]} · {m.rect[2]}×{m.rect[3]}</dd></div>
          <div><dt>Depth row (in front below it)</dt><dd>{m.depth}</dd></div>
          <div><dt>Picture</dt><dd>{m.image}</dd></div>
        </dl>
        <EditOnly>
          <p class="scene-note">Delete takes out its entry and its object; its picture stays in art/ (the editor can't delete files there).</p>
        </EditOnly>
      </section>
    );
  }
  if ('region' in picked) {
    const f = draft.floor.find(x => x.region === picked.region);
    if (!f) return null;
    return (
      <section aria-label="Picked">
        <h4 class="rule" style={{ '--colour': '#77dd99' }}><span>Floor · {f.region}</span></h4>
        <dl class="rows">
          <div><dt>Corners</dt><dd>{f.points.length}</dd></div>
          <div><dt>Walked on</dt><dd>{f.open ? 'yes (open)' : 'no (closed)'}</dd></div>
        </dl>
        <EditOnly>
          <button type="button" class="scene-button" onClick={() => onAction({ type: 'toggleRegion', region: f.region })}>{f.open ? 'Close it' : 'Open it'}</button>
        </EditOnly>
      </section>
    );
  }
  const p = draft.entries[picked.entry];
  if (!p) return null;
  const slots = Object.keys(draft.entries).filter(m => m.startsWith(`${picked.entry}.`)).length;
  return (
    <section aria-label="Picked">
      <h4 class="rule" style={{ '--colour': '#77dd99' }}><span>Entry · {picked.entry}</span></h4>
      <dl class="rows">
        <div><dt>At</dt><dd>{p.x}, {p.y}</dd></div>
        <div><dt>Team places</dt><dd>{slots + 1}</dd></div>
      </dl>
    </section>
  );
}

/** The near and far figures' rows and sizes. */
function ScaleRows({ scale, onAction }: { scale: NonNullable<SceneDraft['scale']>; onAction(a: SceneAction): unknown }): JSX.Element {
  const row = (which: 'near' | 'far') => {
    const f = scale[which];
    // (view mode shows the figures' values, with nothing to change them)
    if (VIEW_ONLY) {
      return (
        <div class="scene-scale-row" key={which}>
          <span>{which}</span>
          <span class="value">row {f.y}</span>
          <span class="value">size {percent(f.scale)}%</span>
        </div>
      );
    }
    return (
      <div class="scene-scale-row" key={which}>
        <span>{which}</span>
        <label>
          row
          <input type="number" min={0} max={480} value={f.y}
            onChange={e => onAction({ type: 'scale', which, y: Number(e.currentTarget.value), scale: f.scale })} />
        </label>
        <label>
          size %
          <input type="number" min={1} max={100} value={percent(f.scale)}
            onChange={e => onAction({ type: 'scale', which, y: f.y, scale: Math.max(1, Math.min(256, Math.round((Number(e.currentTarget.value) * 256) / 100))) })} />
        </label>
      </div>
    );
  };
  return (
    <section aria-label="Scale">
      <h4 class="rule" style={{ '--colour': '#99ccff' }}><span>Scale</span></h4>
      {row('near')}
      {row('far')}
    </section>
  );
}
