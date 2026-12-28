// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The cutscene as its recording has it at the playhead (poseAt): the scene's picture with each actor seen there drawn as a labelled
 * figure, sized by the scene's scale at its row; the caption, card and fade in the game's own styles over the view; and the line
 * being said under the picture. A wide scene (Plan 43) shows its whole width, the 640-pixel view a window over it at the pose's pan.
 */
import '@another-unity/engine/ui/cutscene.css';
import type { JSX } from 'preact';
import { poseAt, type CutsceneRecording } from '@another-unity/engine';
import { HEIGHT, WIDTH } from '../map/mapEdits';
import type { SceneDraft } from '../model/scene';
import { FIGURE, scaleAt, stickFigure } from '../scene/figure';

const FADE = { black: '#000', white: '#fff' } as const;

export function CutscenePreview({ rec, recorded, t, width, plate, draft, name, drawn, picking, onPick, warnings }: {
  /** The latest recording, if there is one (it may be a change behind). */
  rec: CutsceneRecording | null;
  /** Whether the recording is of the cutscene as it is now. */
  recorded: boolean;
  t: number;
  /** The scene's width in pixels. */
  width: number;
  plate: string | undefined;
  /** The scene as the editor reads it, for its scale; undefined if it can't. */
  draft: SceneDraft | undefined;
  name(id: string): string;
  /** Whether an object is drawn as a figure (an actor, not a hotspot). */
  drawn(id: string): boolean;
  /** Whether the next click on the picture is a point picked. */
  picking: boolean;
  onPick(p: { x: number; y: number }): void;
  warnings: string[];
}): JSX.Element {
  const pose = rec ? poseAt(rec, t) : null;
  const pan = pose?.pan ?? 0;
  const pick = (e: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (!picking || e.button !== 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    onPick({ x: Math.round(((e.clientX - box.left) / box.width) * width), y: Math.round(((e.clientY - box.top) / box.height) * HEIGHT) });
  };
  return (
    <div class="cutscene-preview" data-recorded={rec && recorded ? 'true' : 'false'}>
      <div class={`cutscene-picture${picking ? ' picking' : ''}`} style={{ '--scene-width': width, aspectRatio: `${width} / ${HEIGHT}` }} onPointerDown={pick}>
        {plate ? <img src={plate} alt="" draggable={false} /> : <div class="scene-blank">no picture</div>}
        {pose && Object.entries(pose.actors).filter(([id, a]) => a.visible && drawn(id)).map(([id, a]) => {
          const h = (FIGURE * (draft ? scaleAt(draft, a.y) : 256)) / 256;
          return (
            <div key={id} class="cutscene-actor" data-actor={id}
              style={{ left: `${(a.x / width) * 100}%`, top: `${(a.y / HEIGHT) * 100}%`, height: `${(h / HEIGHT) * 100}%` }}>
              <svg viewBox="-30 -100 60 100" aria-hidden="true">{stickFigure(0, 0, 100)}</svg>
              <span class="cutscene-actor-name">{name(id)}</span>
            </div>
          );
        })}
        <div class={`cutscene-view${width > WIDTH ? ' wide' : ''}`} style={{ left: `${(pan / width) * 100}%`, width: `${(WIDTH / width) * 100}%` }}>
          {pose?.fade && <div class="au-fade" style={{ background: FADE[pose.fade.colour], opacity: String(pose.fade.opacity) }} />}
          {pose?.card && (
            <div class="au-card" data-style={pose.card.style}>
              <div class="au-card-lines">
                {pose.card.lines.map((line, i) => <div key={i} class="au-card-line">{line === '' ? '\u00a0' : line}</div>)}
              </div>
            </div>
          )}
          {pose?.caption && <div class="au-caption" data-style={pose.caption.style}>{pose.caption.text}</div>}
        </div>
      </div>
      <p class="cutscene-line">{pose?.line ? <><b>{name(pose.line.who)}</b> {pose.line.text}</> : '\u00a0'}</p>
      {warnings.length > 0 && (
        <ul class="scene-problems cutscene-warnings" aria-label="Recording warnings">
          {warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}
    </div>
  );
}
