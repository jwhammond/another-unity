// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The cutscene's tracks under a ruler: the playhead, clicked or dragged on the ruler (or a track's empty row) to scrub; each cue a
 * key at its time, as wide as it runs (a thin mark for an instant one), dragged sideways to move it or clicked to open it; and each
 * track's "+", which adds a cue it takes at the playhead.
 */
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { kindsOf, KIND_LABELS, type AddKind } from './CuePanel';
import { snapTime, type Key, type Track, type TrackId } from './timelineModel';

/** A press that moves less than this, in pixels, is a click. */
const CLICK = 3;

/** Percent of the row for `t` seconds of a cutscene `length` long. */
const percent = (t: number, length: number) => `${(t / length) * 100}%`;

/**
 * Follows a press on the page until it is let go: each move (the release's too), then the end; or, if the browser takes the
 * pointer away (pointercancel), `onCancel` instead of the end.
 */
function follow(onMove: (e: PointerEvent) => void, onUp: () => void, onCancel: () => void = () => {}): void {
  const done = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
  };
  const move = (e: PointerEvent) => onMove(e);
  const up = (e: PointerEvent) => {
    done();
    onMove(e);
    onUp();
  };
  const cancel = () => {
    done();
    onCancel();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
}

/** The ruler's step in seconds: the smallest that keeps it to a dozen ticks or so. */
export function tickStep(length: number): number {
  return [1, 2, 5, 10, 15, 30, 60, 120, 300].find(step => length / step <= 12) ?? 600;
}

export function TrackView({ tracks, length, t, editable, open, onScrub, onMove, onOpen, onAdd, canAdd }: {
  tracks: Track[];
  length: number;
  t: number;
  editable: boolean;
  /** The cue open in the panel. */
  open: number | null;
  onScrub(t: number): void;
  onMove(index: number, t: number): void;
  onOpen(index: number): void;
  onAdd(track: TrackId, kind: AddKind): void;
  /** Whether the game has what a new cue of the kind needs. */
  canAdd(track: TrackId, kind: AddKind): boolean;
}): JSX.Element {
  /** A key being dragged, where it is now. */
  const [drag, setDrag] = useState<{ index: number; t: number } | null>(null);
  const [menu, setMenu] = useState<TrackId | null>(null);

  /** The time at a point along a row. */
  const timeAt = (row: HTMLElement, x: number) => {
    const box = row.getBoundingClientRect();
    return snapTime(box.width > 0 ? ((x - box.left) / box.width) * length : 0, length);
  };

  /** Scrubs from a press on the ruler or a row, while it is held. */
  const scrub = (e: JSX.TargetedPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const row = e.currentTarget;
    onScrub(timeAt(row, e.clientX));
    follow(m => onScrub(timeAt(row, m.clientX)), () => {});
  };

  /** A press on a key: a drag moves its cue (in the edit build), a click opens it. */
  const press = (e: JSX.TargetedPointerEvent<HTMLElement>, key: Key) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const row = e.currentTarget.parentElement!;
    const from = e.clientX;
    const width = row.getBoundingClientRect().width;
    let moved = false;
    let to = key.t;
    follow(m => {
      if (!editable || width <= 0) return;
      if (Math.abs(m.clientX - from) >= CLICK) moved = true;
      if (!moved) return;
      to = snapTime(key.t + ((m.clientX - from) / width) * length, length);
      setDrag({ index: key.index, t: to });
    }, () => {
      setDrag(null);
      if (!moved) onOpen(key.index);
      else if (to !== key.t) onMove(key.index, to);
    }, () => setDrag(null));
  };

  const step = tickStep(length);
  const ticks = Array.from({ length: Math.floor(length / step) + 1 }, (_, i) => i * step);
  return (
    <div class="cutscene-tracks">
      <div class="cutscene-track cutscene-ruler-row">
        <span class="cutscene-track-head" />
        <div class="cutscene-ruler" aria-label="Ruler" onPointerDown={scrub}>
          {ticks.map(s => <span key={s} class="cutscene-tick" style={{ left: percent(s, length) }}>{s}</span>)}
          <span class="cutscene-playhead" style={{ left: percent(t, length) }} />
        </div>
      </div>
      {tracks.map(track => (
        <div key={track.id} class="cutscene-track" data-track={track.id}>
          <span class="cutscene-track-head">
            <span class="cutscene-track-label">{track.label}</span>
            {editable && (
              <button type="button" class="cutscene-add" aria-label={`Add to ${track.label}`} aria-expanded={menu === track.id}
                onClick={() => setMenu(menu === track.id ? null : track.id)}>+</button>
            )}
            {editable && menu === track.id && (
              <span class="cutscene-add-menu" role="menu">
                {kindsOf(track.id).filter(kind => canAdd(track.id, kind)).map(kind => (
                  <button key={kind} type="button" role="menuitem" onClick={() => { setMenu(null); onAdd(track.id, kind); }}>{KIND_LABELS[kind]}</button>
                ))}
              </span>
            )}
          </span>
          <div class="cutscene-lane" onPointerDown={scrub}>
            {track.keys.map(key => {
              const at = drag?.index === key.index ? drag.t : key.t;
              return (
                <button
                  key={key.index}
                  type="button"
                  class={`cutscene-key${key.seconds > 0 ? '' : ' instant'}`}
                  data-cue={key.index}
                  data-draggable={editable ? 'true' : undefined}
                  aria-pressed={open === key.index}
                  title={`${key.label} · ${key.t} s${key.seconds > 0 ? `, ${Math.round(key.seconds * 10) / 10} s long` : ''}`}
                  style={{ left: percent(at, length), ...(key.seconds > 0 ? { width: percent(Math.min(key.seconds, length - at), length) } : {}) }}
                  onPointerDown={e => press(e, key)}
                >
                  {key.seconds > 0 && <span>{key.label}</span>}
                </button>
              );
            })}
            <span class="cutscene-playhead" style={{ left: percent(t, length) }} />
          </div>
        </div>
      ))}
    </div>
  );
}
