// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The scene screen (spec §6.2): the selected scene's picture with its geometry tools, and a panel of what is on it.
 * With no scene selected, the scene list to pick one from.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { MAX_SCALE } from '@another-unity/engine';
import type { SceneFilter } from '@another-unity/engine/view/package';
import { stringify } from 'yaml';
import { importMedia } from '../api';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import { currentFiles, LAYOUT, useGameView } from '../map/gameView';
import { playEntry, playTeam, playUrl, WIDTH, type FileChange } from '../map/mapEdits';
import { ProblemItems } from '../map/ProblemItems';
import { SceneList } from '../map/SceneList';
import { mediaUrl } from '../media';
import { items, objectPaths } from '../model/items';
import { entryPoints, type Px, type SceneDraft } from '../model/scene';
import type { YamlEdit } from '../model/yamlEdit';
import { editorState, VIEW_ONLY } from '../store';
import { TeamPicker } from '../ui/TeamPicker';
import { BackgroundPanel, type RoomReport } from './BackgroundPanel';
import { doorFiles, stripImage } from './doors';
import { depthProjection, fitWarning } from './frontMap';
import { useFrontMap } from './frontView';
import { HotspotPanel } from './HotspotPanel';
import type { HotspotExit } from './hotspotRules';
import { importDepth, type DepthImport } from './importDepth';
import { presentationText } from '../model/presentation';
import { importPicture, PICTURE, type PictureImport, type ScenePictureImport } from './importPicture';
import { filterText, sceneLook } from './sceneLook';
import { sceneWidthOf } from './sceneWidth';
import { ItemTool, useItemTool } from './ItemTool';
import type { PreviewTransition } from './LookPreview';
import { routeOf, RouteTool, useRouteTool } from './RouteTool';
import { addMask, cutMask, maskEntry, maskName, maskObject, maskObjectPath, masksOf, removeMask, type MaskValue } from './mask';
import { depthDraft, planRoomImport, readRoomFolder } from './roomImport';
import { SceneCanvas, type FrontView, type Picked, type RouteOverlay } from './SceneCanvas';
import { applyScene, draftOf, foot, objectFile, objectPath, sceneFiles, unique, type SceneAction, type Tool } from './sceneEdit';
import { MASK_COLOUR, toolsFor, Tools, type ToolOptions } from './Tools';

const percent = (scale: number) => Math.round((scale * 100) / 256);
/** What a room import's `readable` check says didn't happen. */
const STOPPED = 'the import stopped';

export function SceneScreen(): JSX.Element | null {
  const { state, edit, write, remove, select, play, addMedia, frontMade, textOf, files, view } = useGameView();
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
  const [showFront, setShowFront] = useState(false);
  /** The exit's transition being previewed on `scene`'s picture. */
  const [preview, setPreview] = useState<{ scene: string; transition: PreviewTransition } | null>(null);
  /** Presses of an exit's Preview: each starts its run again. */
  const previews = useRef(0);
  /**
   * The floor a room import proposes for `scene`, until it is taken or dismissed, and the exits that import added, each with
   * the walk-to point it gave them on the scene's floor then.
   */
  const [proposal, setProposal] = useState<{ scene: string; polygons: Px[][]; exits: { object: string; walkTo: Px }[] } | null>(null);

  const read = useMemo((): { draft: SceneDraft } | { error: string } | null => {
    if (!scene) return null;
    try {
      return { draft: draftOf(files, scene) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [files, scene]);

  const itemIds = useMemo(() => (c ? items(c, objectPaths(files)) : []), [c, files]);

  // (the scene's front map, used where the engine uses it: a walkable scene whose scale gives a perspective fit)
  const room = scene ? (view?.presentation as { art?: { rooms?: Record<string, { depth?: unknown; front?: unknown }> } } | undefined)?.art?.rooms?.[scene] : undefined;
  const frontFile = typeof room?.front === 'string' ? mediaUrl(room.front) : undefined;
  // (a new URL for each front map made, as `imports` is for the plate's)
  const frontMap = useFrontMap(frontFile && state.frontsMade > 0 ? `${frontFile}?t=${state.frontsMade}` : frontFile);
  const horizonY = useMemo(() => {
    if (!read || !('draft' in read)) return undefined;
    const fit = depthProjection(read.draft);
    return 'projection' in fit ? fit.projection.params.horizonY : undefined;
  }, [read]);
  const front = useMemo((): FrontView | null => (frontMap && horizonY !== undefined ? { map: frontMap, horizonY } : null), [frontMap, horizonY]);

  /** Writes the changes to the game's files (a null text deletes one), but none that leaves a file as `from`, the files they were made from, has it. */
  const writeChanges = (changes: FileChange[], from = files) => {
    for (const f of changes) {
      if (f.text === null) remove(f.path);
      else if (f.text !== from.get(f.path)?.text) write(f.path, f.text);
    }
  };
  const itemTool = useItemTool({
    c, files, scene, draft: read && 'draft' in read ? read.draft : undefined, media: state.media, layoutText: textOf(LAYOUT),
    presentation: view?.presentation, write: writeChanges, fail: setError,
    placed: item => { setLocal(null); select({ object: item }); },
  });
  const routeTool = useRouteTool({ c, files, scene, draft: read && 'draft' in read ? read.draft : undefined, write: writeChanges, fail: setError });

  // (a new scene starts with nothing picked or half drawn, and with a tool it has)
  useEffect(() => {
    setDrawing(undefined);
    dropMask();
    setLocal(null);
    setError(null);
    setProposal(null);
    setPreview(null);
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

  /**
   * Makes the changes on the scene `target` as its files are now, not as the render saw them (for code that waited: a change
   * made meanwhile stays), and writes the scene's files; throws why one can't be made, saying what `stopped` (as `readable`).
   * `change` is the actions, or gives them from the scene as it is now (none: nothing is written or checked, and the scene
   * is returned as it is). The polygon being drawn counts, as it does in act, when `target` is the scene on screen.
   */
  const actNow = (target: string, change: SceneAction[] | ((d: SceneDraft) => SceneAction[]), stopped: string): SceneDraft => {
    const now = editorState();
    if (!now.content) throw new Error('the game has not loaded');
    const current = currentFiles(now);
    let draft: SceneDraft;
    try {
      draft = draftOf(current, target);
    } catch (e) {
      // (a scene the files no longer have, or can't read: the files not parsing, if they don't, says why)
      if (!(e instanceof Error)) throw e;
      readable(stopped);
      throw new Error(`${target} can't be written: ${e.message}`);
    }
    const actions = typeof change === 'function' ? change(draft) : change;
    if (actions.length === 0) return draft;
    readable(stopped);
    if (target === scene && drawingNow.current) draft = { ...draft, drawing: drawingNow.current };
    const next = actions.reduce(applyScene, draft);
    writeChanges(sceneFiles(next, now.content, current), current);
    return next;
  };

  /**
   * Throws while the game's files don't parse: the store then keeps the content it last read, and a step run on that could
   * write over a change it can't see. `stopped` says what didn't happen, as the caller words it ("the import stopped").
   */
  const readable = (stopped: string) => {
    const { problems } = editorState();
    if (problems.length > 0) throw new Error(`the game's files don't read, so ${stopped}: ${problems.join('; ')}`);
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
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && tool === 'route') {
        // (the Route tool's Delete is for its stops, not for what Select picked)
        if (routeTool.picked === null) return;
        e.preventDefault();
        routeTool.remove(routeTool.picked);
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
  const depth = room?.depth;
  // (a new import of a picture keeps its name: the count makes the browser load it again)
  const fresh = (path: string | undefined) => {
    const url = path ? mediaUrl(path) : undefined;
    return url && imports > 0 ? `${url}?t=${imports}` : url;
  };
  const plateUrl = fresh(plate);
  const playFrom = picked && 'entry' in picked ? picked.entry : playEntry(c, scene, entries);
  const own = view.problems.filter(p => p.screen === scene);
  const layers = masksOf(view.presentation, scene);
  const look = sceneLook(view.presentation, scene);
  // (a placed item's picture is drawn over the plate, not cut from it)
  const masks = layers.filter(m => !m.card);
  const cards = layers.filter(m => m.card).map(m => ({ object: m.object, rect: m.rect, depth: m.depth, url: state.media.includes(m.image) ? mediaUrl(m.image) : undefined }));
  const outlines = masks.map(m => ({ object: m.object, name: maskName(scene, m.object), rect: m.rect }));
  const walkable = draft.kind === 'walkable';
  const shownProposal = proposal?.scene === scene ? proposal.polygons : undefined;

  const pickedHotspot = picked && 'object' in picked ? draft.hotspots.find(h => h.object === picked.object) : undefined;
  /** The Route tool's route, or with Select a picked character's (shown, not edited). */
  const shownRoute = ((): RouteOverlay | undefined => {
    if (tool === 'route') {
      const r = routeTool.route;
      return r ? { points: r.points, loop: r.loop, picked: routeTool.picked, preview: routeTool.preview } : undefined;
    }
    if (tool !== 'select' || pickedHotspot?.kind !== 'character') return undefined;
    const r = routeOf(files, scene, pickedHotspot.object);
    return r ? { points: r.points, loop: r.loop, picked: null, preview: null } : undefined;
  })();

  /** Runs the exit's transition on the canvas, from this scene to where it goes. */
  const previewExit = (exit: HotspotExit) => {
    const to = view.plate(exit.to);
    setPreview({
      scene,
      transition: {
        kind: exit.transition ?? 'cut',
        to: fresh(to),
        toWidth: c.screens[exit.to]?.width ?? WIDTH,
        toFilter: sceneLook(view.presentation, exit.to).filter,
        // (the doors close over the scene being left, with its panel)
        doorPanel: fresh(look.doorPanel),
        run: ++previews.current,
      },
    });
  };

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

  /**
   * Names an imported picture in presentation.yaml, and shows it. A walkable scene takes the picture's width (a click scene
   * stays 640 wide); a width it can't take is refused with the screen's error, and the picture stays.
   */
  const imported = (result: ScenePictureImport) => {
    addMedia(result.media);
    setImports(n => n + 1);
    try {
      const before = textOf('presentation.yaml');
      const text = presentationText(before, result.presentationEdit);
      if (text !== before) write('presentation.yaml', text);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(`presentation.yaml can't name ${result.media}: ${e.message}`);
      return;
    }
    // (a walkable scene takes the picture's width)
    const width = sceneWidthOf(result);
    actAfterImport(result.scene, d => (d.kind === 'walkable' && width !== (d.width ?? WIDTH) ? { type: 'width', width } : null), "the picture's width wasn't set");
  };

  /**
   * Makes the change `change` gives for the scene `target` (null: none) and writes its files, as act does, for an import that
   * ended after the render it began in (actNow): the scene is read from the files as they are now, not as the render had them.
   * presentation.yaml has just named what was imported (an item's layer the change moves would otherwise be written back over
   * it), and the screen may since have moved on to another scene. `target` is the scene the import was for. A change that
   * can't be made is shown as the screen's error, saying what `stopped`; the import itself stays. With no change, the screen's
   * error stays as it is.
   */
  const actAfterImport = (target: string, change: (d: SceneDraft) => SceneAction | null, stopped: string) => {
    if (VIEW_ONLY) return;
    try {
      let changed = false;
      actNow(target, d => {
        const a = change(d);
        changed = a !== null;
        return a ? [a] : [];
      }, stopped);
      if (changed) setError(null);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(e.message);
    }
  };

  /** Names an imported door panel in presentation.yaml. It covers the 640 view, so the scene's width stays as it is (Plan 43's). */
  const doorPanelImported = (result: ScenePictureImport) => {
    addMedia(result.media);
    setImports(n => n + 1);
    try {
      namePresentation([result.presentationEdit]);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(`presentation.yaml can't name ${result.media}: ${e.message}`);
    }
  };

  /** Names the scene's filter in presentation.yaml (none takes it out). */
  const setFilter = (filter: SceneFilter) => {
    if (VIEW_ONLY) return;
    try {
      const before = textOf('presentation.yaml');
      const text = filterText(before, scene, filter);
      if (text !== (before ?? '')) write('presentation.yaml', text);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(`presentation.yaml can't name the filter: ${e.message}`);
    }
  };

  /** Names an imported depth map and the front map made from it in presentation.yaml, keeps its notes in the room, and shows it. */
  const depthImported = (result: DepthImport) => {
    for (const m of result.media) addMedia(m);
    frontMade();
    try {
      const before = textOf('presentation.yaml');
      const text = result.edits.reduce<string | undefined>((t, e) => presentationText(t, e), before);
      if (text !== undefined && text !== before) write('presentation.yaml', text);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(`presentation.yaml can't name ${result.media.join(' and ')}: ${e.message}`);
      return;
    }
    actAfterImport(result.scene, () => ({ type: 'depth', depth: result.notes }), "the depth map's notes weren't kept");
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
        png = await cutMask(bitmap, mask.points, size, draft.width ?? WIDTH);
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

  /**
   * Imports the room bundle in the chosen folder (Plan 42), in order: the camera, the scale figures and the doors' exits; the
   * picture; on a walkable scene the depth, fitted on the floor the import proposes (its problems are reported and the
   * import goes on); each door's mask, its still cut from the picture and its opening as strip 1; then the floor, proposed
   * to take or dismiss. A failure is reported with its own message and stops the import there. Each step after a wait
   * reads the files as they are then, so a change made meanwhile stays, and stops if they no longer parse. The proposal
   * is dropped if the author has gone to another scene by the end.
   */
  const importRoom = async (chosen: File[]): Promise<RoomReport> => {
    const target = scene;
    const report: RoomReport = { warnings: [], problems: [] };
    if (VIEW_ONLY) return report;
    setProposal(null);
    try {
      const bundle = await readRoomFolder(chosen);
      const before = draftOf(currentFiles(editorState()), target);
      const plan = planRoomImport(before, bundle);
      const made = actNow(target, [plan.action], STOPPED);
      // (once the scene has taken the import: one it refuses leaves only why)
      report.warnings.push(...plan.warnings.map(w => `Room: ${w}`));
      readable(STOPPED);
      // (the exits this import added, where it put their walk-to points: taking the floor moves only those still there)
      const exits = made.hotspots.flatMap(h => (
        h.walkTo && plan.action.exits.some(e => e.object === h.object) && !before.hotspots.some(b => b.object === h.object) ? [{ object: h.object, walkTo: h.walkTo }] : []
      ));

      const picture = await importPicture(target, 'plate', new File([new Uint8Array(bundle.plate)], 'plate.png', { type: 'image/png' }));
      if (!picture.ok) throw new Error(picture.problems.join('; '));
      addMedia(picture.media);
      setImports(n => n + 1);
      readable(STOPPED);
      namePresentation([picture.presentationEdit]);
      readable(STOPPED);
      report.size = { width: picture.width, height: picture.height };

      if (plan.depth) {
        const depth = await importDepth(target, depthDraft(before, plan), 'metric', plan.depth);
        if (depth.ok) {
          for (const m of depth.media) addMedia(m);
          frontMade();
          readable(STOPPED);
          namePresentation(depth.edits);
          actNow(target, [{ type: 'depth', depth: depth.notes }], STOPPED);
        }
        // (the fit's warning is its row's, once the notes are the scene's)
        const fit = depth.ok && depth.notes ? fitWarning(depth.notes) : null;
        report.warnings.push(...depth.warnings.filter(w => w !== fit).map(w => `Depth map: ${w}`));
        report.problems.push(...depth.problems.map(p => `Depth map: ${p}`));
      }

      if (plan.doors.length > 0) {
        const plate = await createImageBitmap(new Blob([new Uint8Array(bundle.plate)], { type: 'image/png' }));
        try {
          for (const door of plan.doors) {
            const out = doorFiles(target, door);
            const [x0, y0, x1, y1] = door.rect;
            // (the plate's pixels to a scene pixel are its width over the scene's, which the import has just set)
            const still = await cutMask(plate, [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], bundle.plateSize, made.width ?? WIDTH);
            const strip = await stripImage(door.frames.map(f => new Blob([new Uint8Array(f)], { type: 'image/png' })), [door.plateRect[2], door.plateRect[3]]);
            for (const [path, png] of [[out.still, still], [out.strip, strip]] as const) {
              const sent = await importMedia(path, png);
              if (!sent.ok) throw new Error(sent.problems.join('; '));
              addMedia(path);
            }
            // (the files as they are now: one already there, perhaps renamed since, stays)
            readable(STOPPED);
            const path = objectPath(target, door.mask);
            if (textOf(path) === undefined && !editorState().content?.objects[door.mask]) write(path, stringify(out.object));
            write('presentation.yaml', addMask(textOf('presentation.yaml'), { path: ['art', 'rooms', target, 'masks'], value: out.mask }));
            readable(STOPPED);
          }
        } finally {
          plate.close();
        }
      }

      // (the files as they are at the end, even when no step above read them after its wait)
      readable(STOPPED);
      if (plan.floor.length > 0 && editorState().selection.scene === target) setProposal({ scene: target, polygons: plan.floor, exits });
    } catch (e) {
      report.problems.push(e instanceof Error ? e.message : String(e));
    }
    return report;
  };

  /** Makes the edits in presentation.yaml as it is now. */
  const namePresentation = (edits: PictureImport['presentationEdit'][]) => {
    const before = textOf('presentation.yaml');
    const text = edits.reduce<string | undefined>((t, e) => presentationText(t, e), before);
    if (text !== undefined && text !== before) write('presentation.yaml', text);
  };

  /** Takes the proposed floor, and puts the exits the import added back onto it, those whose walk-to points haven't moved. */
  const takeProposal = () => {
    if (!proposal || VIEW_ONLY) return;
    try {
      const now = draftOf(currentFiles(editorState()), proposal.scene);
      const walks = proposal.exits.flatMap(({ object, walkTo }): SceneAction[] => {
        const h = now.hotspots.find(x => x.object === object);
        if (!h?.walkTo || h.walkTo.x !== walkTo.x || h.walkTo.y !== walkTo.y) return [];
        // (the door's foot, as the import placed it)
        return [{ type: 'walkTo', object, at: foot(h.rect) }];
      });
      actNow(proposal.scene, [{ type: 'setFloor', polygons: proposal.polygons }, ...walks], "the proposed floor wasn't taken");
      setProposal(null);
      setError(null);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      setError(e.message);
    }
  };

  const chooseTool = (t: Tool) => {
    setTool(t);
    setDrawing(undefined);
    dropMask();
    routeTool.stopPreview();
    // (the Route tool starts on the character picked with Select)
    if (t === 'route' && pickedHotspot?.kind === 'character') routeTool.choose(pickedHotspot.object);
  };

  const actions = [
    { label: 'Scenes', onClick: () => select({ scene: undefined, object: undefined }) },
    ...(VIEW_ONLY || !playFrom ? [] : [{ label: 'Play', onClick: () => void play(playUrl(c.id, scene, playFrom, undefined, playTeam(c, state.selection.team))) }]),
    // (the Route tool's deletes are its stops': Remove point, or the Delete key)
    ...(VIEW_ONLY || !picked || tool === 'route' ? [] : [{ label: 'Delete', onClick: deletePicked }]),
  ];

  return (
    <div class="scene">
      <div class="scene-main">
        <Tools kind={draft.kind} width={draft.width} tool={tool} options={options} cursor={cursor} onTool={chooseTool} onOptions={setOptions} />
        {tool === 'item' && <ItemTool c={c} items={itemIds} scene={scene} names={view.names} tool={itemTool} />}
        {tool === 'route' && <RouteTool c={c} tool={routeTool} />}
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
            front={front}
            showFront={showFront}
            look={{ filter: look.filter, transition: preview?.scene === scene ? preview.transition : null, onDone: () => setPreview(null) }}
            editable={!VIEW_ONLY}
            cut={mask?.points}
            proposal={shownProposal}
            onAction={act}
            onPick={pick}
            onCursor={setCursor}
            onMaskClose={closeMask}
            onItemAt={itemTool.placeAt}
            route={shownRoute}
            onRouteAt={routeTool.at}
            onRoutePick={routeTool.pick}
            onRouteMove={routeTool.move}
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
        <BackgroundPanel
          scene={scene}
          draft={draft}
          plate={plate}
          depth={typeof depth === 'string' ? depth : undefined}
          notes={draft.depth}
          url={plateUrl}
          canShowFront={front !== null}
          showFront={showFront}
          proposal={shownProposal !== undefined}
          filter={look.filter}
          doorPanel={look.doorPanel}
          onImported={imported}
          onDepthImported={depthImported}
          onDoorPanelImported={doorPanelImported}
          onFilter={setFilter}
          onImportRoom={importRoom}
          onUseProposal={takeProposal}
          onDismissProposal={() => setProposal(null)}
          onShowFront={setShowFront}
        />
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
            masks={masks}
            actions={actions}
            onPick={object => pick({ object })}
            onEdit={editObject}
            onPreview={previewExit}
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
                  {draft.scale && <ScaleRows key={scene} scale={draft.scale} camera={draft.camera} onAction={act} />}
                </>
              )}
              <section aria-label="Check">
                <h4 class="rule" style={{ '--colour': '#cc6666' }}><span>Check</span></h4>
                {own.length === 0 ? <p class="empty">No problems.</p> : <ProblemItems c={c} problems={own} onCutscene={cutscene => select({ tab: 'timeline', cutscene })} />}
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
    case 'route':
      return d.hotspots.some(h => h.kind === 'character')
        ? 'Click where the character walks: each click adds a stop. Drag a stop to move it; pick one to set its wait, animation and facing.'
        : 'A route is a character\'s: draw one with Hotspot (Kind: Character) first.';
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

/** The near and far figures' rows and sizes, and the scene's camera. */
function ScaleRows({ scale, camera, onAction }: {
  scale: NonNullable<SceneDraft['scale']>;
  camera: SceneDraft['camera'];
  onAction(a: SceneAction): SceneDraft | undefined;
}): JSX.Element {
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
          <input type="number" min={1} max={200} value={percent(f.scale)}
            onChange={e => onAction({ type: 'scale', which, y: f.y, scale: Math.max(1, Math.min(MAX_SCALE, Math.round((Number(e.currentTarget.value) * 256) / 100))) })} />
        </label>
      </div>
    );
  };
  return (
    <section aria-label="Scale">
      <h4 class="rule" style={{ '--colour': '#99ccff' }}><span>Scale</span></h4>
      {row('near')}
      {row('far')}
      <CameraRow camera={camera} onAction={onAction} />
    </section>
  );
}

/** A camera as its two fields hold it. */
const cameraText = (camera: SceneDraft['camera']) => ({ focalPx: String(camera?.focalPx ?? ''), pitch: String(camera?.pitch ?? '') });

/**
 * The scene's camera: its focal length in the picture's pixels and its pitch in degrees down. It is set once both fields
 * hold numbers; with either empty the scene has none (a level one).
 */
function CameraRow({ camera, onAction }: { camera: SceneDraft['camera']; onAction(a: SceneAction): SceneDraft | undefined }): JSX.Element {
  const [typed, setTyped] = useState(() => cameraText(camera));
  const given = JSON.stringify(cameraText(camera));
  /** The camera the fields were last read from or wrote: one field alone stays typed until it changes from elsewhere. */
  const seen = useRef(given);
  useEffect(() => {
    if (seen.current === given) return;
    seen.current = given;
    setTyped(cameraText(camera));
  }, [given]);

  if (VIEW_ONLY) {
    return (
      <div class="scene-scale-row">
        <span>camera</span>
        <span class="value">{camera ? `${camera.focalPx} px · ${camera.pitch}° down` : 'level'}</span>
      </div>
    );
  }

  const commit = (which: keyof typeof typed, value: string) => {
    const next = { ...typed, [which]: value };
    setTyped(next);
    const whole = next.focalPx !== '' && next.pitch !== '';
    if (!whole && !camera) return;
    const made = onAction({ type: 'camera', camera: whole ? { focalPx: Number(next.focalPx), pitch: Number(next.pitch) } : null });
    if (made) seen.current = JSON.stringify(cameraText(made.camera));
  };
  const input = (which: keyof typeof typed, label: string) => (
    <input type="number" step="any" aria-label={label} value={typed[which]}
      onInput={e => setTyped({ ...typed, [which]: e.currentTarget.value })}
      onChange={e => commit(which, e.currentTarget.value)} />
  );
  return (
    <div class="scene-scale-row">
      <span>camera</span>
      <label>
        focal px
        {input('focalPx', 'Camera focal length')}
      </label>
      <label>
        ° down
        {input('pitch', 'Camera pitch')}
      </label>
    </div>
  );
}
