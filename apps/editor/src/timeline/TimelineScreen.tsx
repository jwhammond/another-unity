// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Timeline (Plan 44): the game's cutscenes | the picked one's preview over its tracks, and the cue opened from a key. The
 * preview is the cutscene played by the engine off the screen (recordCutscene), made again 300 ms after the last change.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { channelFlush, cueWho, poseAt, recordCutscene, type CueDo, type CutsceneRecording, type GameContent } from '@another-unity/engine';
import { Panel } from '../frame/Panel';
import { useGameView } from '../map/gameView';
import { playEntry, playTeam, playUrl, WIDTH } from '../map/mapEdits';
import { mediaUrl } from '../media';
import { entryPoints } from '../model/scene';
import { draftOf } from '../scene/sceneEdit';
import { VIEW_ONLY } from '../store';
import { TeamPicker } from '../ui/TeamPicker';
import { castOf, CuePanel, starterDo, type AddKind } from './CuePanel';
import { addCue, CutsceneError, cutsceneId, cutscenePath, deleteRefusal, moveCue, newCutsceneFile, removeCue, setCue, setLength } from './cutsceneEdits';
import { CutscenePreview } from './CutscenePreview';
import { snapTime, tracksOf, type TrackId } from './timelineModel';
import { TrackView } from './TrackView';

/** How long after the last change the recording is made again. */
const RECORD_DELAY = 300;

export function TimelineScreen(): JSX.Element | null {
  const { state, write, select, textOf, view } = useGameView();
  const [adding, setAdding] = useState(false);
  const c = state.content;
  if (!c || !view) return null;

  const cutscenes = c.cutscenes ?? {};
  const ids = Object.keys(cutscenes).sort();
  const selected = state.selection.cutscene && Object.hasOwn(cutscenes, state.selection.cutscene) ? state.selection.cutscene : ids[0];
  const sceneName = (id: string) => view.names[id] ?? id;
  const add = (name: string, scene: string) => {
    const id = cutsceneId(name, to => Object.hasOwn(cutscenes, to) || textOf(cutscenePath(to)) !== undefined);
    const file = newCutsceneFile(id, scene);
    write(file.path, file.text);
    select({ cutscene: id });
    setAdding(false);
  };

  return (
    <div class="timeline">
      <div class="cutscene-list">
        <Panel title="Cutscenes" colour="#ff9966" actions={VIEW_ONLY ? [] : [{ label: 'New cutscene', onClick: () => setAdding(true) }]}>
          {ids.length === 0 && <p class="empty">no cutscenes yet</p>}
          <ul class="scene-items">
            {ids.map(id => (
              <li key={id}>
                <button type="button" aria-pressed={id === selected} onClick={() => select({ cutscene: id })}>
                  <span class="name">{id}</span>
                  <span class="where">{sceneName(cutscenes[id].screen)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <div class="cutscene-detail">
        {selected && <CutsceneEditor key={selected} id={selected} />}
      </div>
      {adding && (
        <NewCutsceneDialog scenes={view.graph.nodes.map(n => n.id)} first={selected ? cutscenes[selected].screen : c.start.screen}
          sceneName={sceneName} onAdd={add} onClose={() => setAdding(false)} />
      )}
    </div>
  );
}

/** Thrown into a recording a change has made out of date, which stops it. */
class Stale extends Error {}

/**
 * The recording of cutscene `id` as the game would play it from `entrance` with `team`, made RECORD_DELAY after the last change to
 * any of them (a recording still running when one comes is stopped); `fresh` is false from a change until it is made again (the
 * one before is kept meanwhile), and `failure` says why it couldn't be made.
 */
function useRecording(c: GameContent, id: string, entrance: string | undefined, team: string[] | undefined) {
  const of = useMemo(() => ({}), [c, id, entrance, team?.join(',')]);
  const [made, setMade] = useState<{ rec: CutsceneRecording | null; failure: string | null; of: object | null }>({ rec: null, failure: null, of: null });
  useEffect(() => {
    let live = true;
    // (between its steps: once out of date it throws, and the recording stops there)
    const flush = async () => {
      await channelFlush();
      if (!live) throw new Stale('the cutscene changed: this recording is out of date');
    };
    const timer = setTimeout(() => {
      const recording = entrance === undefined
        ? Promise.reject(new Error(`${c.cutscenes?.[id]?.screen ?? id} has no entry to start the game from: no preview`))
        : recordCutscene(c, id, { entrance, team, flush });
      recording.then(
        rec => { if (live) setMade({ rec, failure: null, of }); },
        (e: unknown) => { if (live && !(e instanceof Stale)) setMade({ rec: null, failure: e instanceof Error ? e.message : String(e), of }); },
      );
    }, RECORD_DELAY);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [of]);
  return { rec: made.rec, failure: made.failure, fresh: made.of === of };
}

/** The picked cutscene: its preview, its length and Play, its tracks, and its open cue. */
function CutsceneEditor({ id }: { id: string }): JSX.Element | null {
  const { state, write, remove, select, play, textOf, files, view } = useGameView();
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Actors added with "Add actor": tracks without cues yet. */
  const [actors, setActors] = useState<string[]>([]);
  /** What takes the next click on the preview, while a point is being picked. */
  const [picking, setPicking] = useState<{ take(p: { x: number; y: number }): void } | null>(null);
  const c = state.content!;
  const def = c.cutscenes?.[id];
  const path = cutscenePath(id);
  const screen = def ? c.screens[def.screen] : undefined;
  const entry = def && screen ? playEntry(c, def.screen, entryPoints(screen, c.objects)) : undefined;
  const team = playTeam(c, state.selection.team);
  const { rec, failure, fresh } = useRecording(c, id, entry, team);
  /** The away team picked (the start's without one): with the scene's objects, who a cue can be about. */
  const crew = team ?? c.start.awayTeam;
  const draft = useMemo(() => {
    try {
      return def ? draftOf(files, def.screen) : undefined;
    } catch {
      return undefined;
    }
  }, [files, def?.screen]);

  // (▶ Preview: the playhead runs on in real time to the end)
  const now = useRef(t);
  now.current = t;
  const length = def?.length ?? 0;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(at: number) {
      const next = Math.min(length, now.current + Math.max(0, at - last) / 1000);
      last = at;
      setT(next);
      if (next >= length) setPlaying(false);
      else frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, length]);

  if (!def || !view) return null;
  const tracks = tracksOf(def, c, fresh ? rec : null, actors, crew);
  const plate = view.plate(def.screen);
  const width = rec?.width ?? draft?.width ?? WIDTH;
  const name = (who: string) => c.objects[who]?.name ?? who;
  // (a new pan cue starts where the view is at the playhead)
  const pan = rec ? poseAt(rec, t).pan : 0;
  // (the figures drawn: who the stage draws as a character, the crew and the routed, and whoever a cue walks, animates, beams or has
  // fire or speak; not the hotspots and masks, which the picture shows, nor an object a cue only alters)
  const named = new Set([
    ...def.cues.flatMap(cue => ('alter' in cue.do ? [] : [cueWho(cue.do)])).filter(who => who !== null),
    ...(rec?.events ?? []).flatMap(e => (e.kind === 'walk' ? [e.who] : [])),
  ]);
  const drawn = (who: string) => named.has(who) || c.objects[who]?.crew === true || c.objects[who]?.route !== undefined;

  /** Writes a change to the file, or shows why the engine would refuse it. */
  const attempt = (change: (text: string) => string): boolean => {
    const text = textOf(path);
    if (text === undefined) return false;
    try {
      write(path, change(text));
      setError(null);
      return true;
    } catch (e) {
      if (!(e instanceof CutsceneError)) throw e;
      setError(e.message);
      return false;
    }
  };
  const scrub = (to: number) => {
    setPlaying(false);
    setT(snapTime(to, def.length));
  };
  const addTo = (track: TrackId, kind: AddKind) => {
    const d = starterDo(kind, c, def, crew, track.startsWith('actor:') ? track.slice('actor:'.length) : null, pan);
    if (!d) return;
    const at = snapTime(t, def.length);
    if (attempt(text => addCue(text, { t: at, do: d }))) setOpen(def.cues.length);
  };
  const others = castOf(c, def, crew).filter(who => !tracks.some(track => track.id === `actor:${who}`));
  const actions = [
    ...(VIEW_ONLY || entry === undefined ? [] : [{ label: 'Play', onClick: () => void play(playUrl(c.id, def.screen, entry, undefined, team, id)) }]),
    playing
      ? { label: '■ Stop', onClick: () => setPlaying(false) }
      : { label: '▶ Preview', onClick: () => { if (t >= def.length) setT(0); setPlaying(true); } },
    ...(VIEW_ONLY ? [] : [{ label: 'Delete', onClick: () => {
      // (as the items screen refuses an item in use: the game wouldn't read the rules that play it)
      const refusal = deleteRefusal(c, id);
      if (refusal) return setError(refusal);
      remove(path);
      select({ cutscene: undefined });
    } }]),
  ];

  return (
    <Panel title={id} colour="#ff9966" actions={actions}>
      <div class="cutscene-editor">
        <div class="cutscene-head hotspot-row">
          <span class="scene-sub">{view.names[def.screen] ?? def.screen} · from {entry ?? 'no entry'}</span>
          {VIEW_ONLY ? <span class="scene-sub">{def.length} s long</span> : (
            <label class="scene-option">Length <input aria-label="Length" type="number" min={0.1} step={0.1} value={def.length}
              onChange={e => {
                const to = Number(e.currentTarget.value);
                if (!(to > 0) || !attempt(text => setLength(text, to))) e.currentTarget.value = String(def.length);
              }} /> s</label>
          )}
          <span class="cutscene-time">{t.toFixed(1)} s</span>
          {error && <span class="bad" role="alert">{error}</span>}
        </div>
        {!VIEW_ONLY && <TeamPicker c={c} />}
        <div class="cutscene-stage">
          <CutscenePreview
            rec={rec}
            recorded={fresh}
            t={t}
            width={width}
            plate={plate ? mediaUrl(plate) : undefined}
            draft={draft}
            name={name}
            drawn={drawn}
            picking={picking !== null}
            onPick={p => { picking?.take(p); setPicking(null); }}
            warnings={fresh ? [...(failure ? [failure] : []), ...(rec ? rec.warnings : [])] : []}
          />
          <div class="cutscene-side">
            {open !== null && def.cues[open] ? (
              <CuePanel
                key={open}
                c={c}
                def={def}
                crew={crew}
                index={open}
                readOnly={VIEW_ONLY}
                picking={picking !== null}
                onChange={(d: CueDo) => attempt(text => setCue(text, open, d))}
                onTime={to => attempt(text => moveCue(text, open, snapTime(to, def.length)))}
                onDelete={() => { if (attempt(text => removeCue(text, open))) setOpen(null); }}
                onPick={take => setPicking({ take })}
                onClose={() => { setOpen(null); setPicking(null); }}
              />
            ) : <p class="scene-note">{VIEW_ONLY ? 'Click a key to see its cue.' : 'Click a key to edit its cue; a track\'s + adds one at the playhead.'}</p>}
          </div>
        </div>
        <TrackView
          tracks={tracks}
          length={def.length}
          t={t}
          editable={!VIEW_ONLY}
          open={open}
          onScrub={scrub}
          onMove={(index, to) => attempt(text => moveCue(text, index, to))}
          onOpen={index => { setOpen(index); setPicking(null); }}
          onAdd={addTo}
          canAdd={(track, kind) => starterDo(kind, c, def, crew, track.startsWith('actor:') ? track.slice('actor:'.length) : null, 0) !== undefined}
        />
        {!VIEW_ONLY && others.length > 0 && (
          <label class="scene-option cutscene-add-actor">Add actor <select aria-label="Add actor" value=""
            onChange={e => { const who = e.currentTarget.value; if (who) setActors([...actors, who]); }}>
            <option value="">…</option>
            {others.map(who => <option key={who} value={who}>{name(who)}</option>)}
          </select></label>
        )}
      </div>
    </Panel>
  );
}

function NewCutsceneDialog({ scenes, first, sceneName, onAdd, onClose }: {
  scenes: string[];
  first: string;
  sceneName(id: string): string;
  onAdd(name: string, scene: string): void;
  onClose(): void;
}): JSX.Element {
  const [name, setName] = useState('');
  const [scene, setScene] = useState(scenes.includes(first) ? first : scenes[0] ?? '');
  return (
    <div class="map-dialog" role="dialog" aria-label="New cutscene">
      <form onSubmit={e => { e.preventDefault(); if (name.trim() && scene) onAdd(name.trim(), scene); }}>
        <h4>New cutscene</h4>
        <label>
          Name
          <input aria-label="Cutscene name" value={name} onInput={e => setName(e.currentTarget.value)} placeholder="The opening" autoFocus />
        </label>
        <label>
          Scene
          <select aria-label="Scene" value={scene} onChange={e => setScene(e.currentTarget.value)}>
            {scenes.map(s => <option key={s} value={s}>{sceneName(s)}</option>)}
          </select>
        </label>
        <div class="buttons">
          <button type="submit" disabled={!name.trim() || !scene}>Add</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
