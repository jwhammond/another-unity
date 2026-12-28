// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A scene's look on the canvas (Plan 45), over its picture: the film filter or the CRT, and an exit's transition to where it
 * goes. The pixels are the engine's own CPU looks (filmLook.ts, transitionLook.ts), which its shaders are written from, in the
 * 640×480 view. On a wide scene it covers the view the canvas is scrolled to.
 */
import '@another-unity/engine/ui/crt.css';
import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { TransitionKind } from '@another-unity/engine';
import { applyFilm, filmFrame, type Pixels } from '@another-unity/engine/view/filmLook';
import type { SceneFilter } from '@another-unity/engine/view/package';
import { composeTransition, dissolveRows, transitionLook } from '@another-unity/engine/view/transitionLook';
import { CrtOverlay } from '@another-unity/engine/ui/crt';
import { HEIGHT, WIDTH } from '../map/mapEdits';

/** An exit's transition to run: where it goes, as the preview draws it. */
export interface PreviewTransition {
  kind: TransitionKind;
  /** The destination's plate; grey without one. */
  to: string | undefined;
  /** The destination's width in pixels; absent, 640. */
  toWidth?: number;
  /** The destination's filter; absent, none. */
  toFilter?: SceneFilter;
  /** The doors' picture of the scene being left; plain panels without one. */
  doorPanel: string | undefined;
  /** Which press of Preview this is: a new one starts the transition again, even mid-run. */
  run?: number;
}

const GREY = '#808080';
/** The dissolve's mask rows are picked by this; the game's is its count of screen changes. */
const SEED = 1;

/** The picture at `url`, or null if there is none or it fails to load. */
function load(url: string | undefined): Promise<HTMLImageElement | null> {
  if (url === undefined) return Promise.resolve(null);
  return new Promise(done => {
    const img = new Image();
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = url;
  });
}

/** A 640×480 2D context of its own, off the page. */
function offscreen(): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  return canvas.getContext('2d', { willReadFrequently: true })!;
}

/**
 * The 640 view of a plate as pixels, from `x` of its scene's `width` columns; grey without a picture.
 */
function plateView(img: HTMLImageElement | null, x: number, width: number): ImageData {
  const ctx = offscreen();
  ctx.fillStyle = GREY;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (img) {
    const k = img.naturalWidth / width;
    ctx.drawImage(img, x * k, 0, WIDTH * k, img.naturalHeight, 0, 0, WIDTH, HEIGHT);
  }
  return ctx.getImageData(0, 0, WIDTH, HEIGHT);
}

/** The door panel as pixels, its own transparency kept; undefined without one. */
function panelPixels(img: HTMLImageElement | null): ImageData | undefined {
  if (!img) return undefined;
  const ctx = offscreen();
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  ctx.drawImage(img, 0, 0, WIDTH, HEIGHT);
  return ctx.getImageData(0, 0, WIDTH, HEIGHT);
}

export function LookPreview({ filter, transition, plate, width = WIDTH, x = 0, onDone }: {
  filter: SceneFilter;
  transition: PreviewTransition | null;
  plate: string | undefined;
  /** The scene's width in pixels. */
  width?: number;
  /** The column the 640 view starts at. */
  x?: number;
  /** The transition has run to its end. */
  onDone(): void;
}): JSX.Element | null {
  const canvas = useRef<HTMLCanvasElement>(null);
  // (read by the loop: a scroll or a new callback doesn't start it again)
  const live = useRef({ x, onDone });
  live.current = { x, onDone };
  /** The plate once loaded, so a transition's end doesn't flash an unfilmed picture while it loads again. */
  const [loaded, setLoaded] = useState<{ url: string | undefined; img: HTMLImageElement | null } | null>(null);
  const kind = transition?.kind;
  const to = transition?.to;
  const toWidth = transition?.toWidth ?? WIDTH;
  const toFilter = transition?.toFilter ?? 'none';
  const panel = kind === 'doors' ? transition?.doorPanel : undefined;
  const run = transition?.run;
  const drawing = filter === 'film' || transition !== null;

  useEffect(() => {
    if (!drawing) return;
    let gone = false;
    void load(plate).then(img => { if (!gone) setLoaded({ url: plate, img }); });
    return () => { gone = true; };
  }, [drawing, plate]);
  const from = loaded && loaded.url === plate ? loaded : null;

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !drawing) return;
    // (a new plate loading: the picture of the one before it doesn't stay up meanwhile)
    if (!from) {
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      return;
    }
    let gone = false;
    let frame = 0;
    const out = ctx.createImageData(WIDTH, HEIGHT);
    /** `px` as it is seen through `look` at `t` seconds: filmed in a copy. */
    const seen = (px: Pixels, look: SceneFilter, copy: Pixels, t: number): Pixels => {
      if (look !== 'film') return px;
      copy.data.set(px.data);
      applyFilm(copy, t);
      return copy;
    };
    const run = (step: (ms: number) => boolean) => {
      const start = performance.now();
      const next = () => {
        if (step(performance.now() - start)) frame = requestAnimationFrame(next);
      };
      frame = requestAnimationFrame(next);
    };

    if (kind === undefined) {
      let at = live.current.x;
      let view = plateView(from.img, at, width);
      let shown = '';
      run(ms => {
        if (live.current.x !== at) {
          at = live.current.x;
          view = plateView(from.img, at, width);
        }
        const t = ms / 1000;
        const now = `${filmFrame(t).f}:${at}`;
        if (now !== shown) {
          shown = now;
          out.data.set(view.data);
          applyFilm(out, t);
          ctx.putImageData(out, 0, 0);
        }
        return true;
      });
    } else {
      void Promise.all([load(to), load(panel)]).then(([toImg, panelImg]) => {
        if (gone) return;
        const left = plateView(from.img, live.current.x, width);
        const entered = plateView(toImg, 0, toWidth);
        const doors = panelPixels(panelImg);
        const copies = [ctx.createImageData(WIDTH, HEIGHT), ctx.createImageData(WIDTH, HEIGHT)] as const;
        let level = NaN;
        let rows: Uint8Array = new Uint8Array();
        run(ms => {
          // (the destination is on show at once: there is nothing to wait for)
          const look = transitionLook(kind, ms, 0);
          if (look.dissolve !== level) {
            level = look.dissolve;
            rows = dissolveRows(SEED, level);
          }
          const t = ms / 1000;
          composeTransition(look, seen(left, filter, copies[0], t), seen(entered, toFilter, copies[1], t), rows, out, doors);
          ctx.putImageData(out, 0, 0);
          if (look.phase !== 'done') return true;
          live.current.onDone();
          return false;
        });
      });
    }
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
    };
  }, [from, drawing, filter, kind, to, toWidth, toFilter, panel, width, run]);

  // (the game's CRT follows the screen it has changed to; its film follows what is drawn)
  const crt = transition ? toFilter === 'crt' : filter === 'crt';
  if (!drawing && !crt) return null;
  return (
    <div class={`scene-look${width > WIDTH ? ' wide' : ''}`} style={{ left: `${(x / width) * 100}%`, width: `${(WIDTH / width) * 100}%` }}>
      {drawing && <canvas ref={canvas} width={WIDTH} height={HEIGHT} aria-label={transition ? 'Transition preview' : 'Film preview'} />}
      <CrtOverlay on={crt} />
    </div>
  );
}
