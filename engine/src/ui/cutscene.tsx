// SPDX-License-Identifier: GPL-3.0-or-later
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { CutsceneView } from './store';

export type { CutsceneView };

const COLOURS = { black: '#000', white: '#fff' } as const;

/**
 * The fade's look: its colour, how opaque it is and how it gets there, linearly over the fade's seconds. None is clear, and a fade to
 * clear keeps the colour it had and goes to opacity 0 (the session's view of it).
 */
export function fadeStyle(fade: CutsceneView['fade']): { background: string; opacity: string; transition: string } {
  if (fade === null) return { background: COLOURS.black, opacity: '0', transition: 'none' };
  return { background: COLOURS[fade.colour], opacity: String(fade.opacity), transition: fade.seconds > 0 ? `opacity ${fade.seconds}s linear` : 'none' };
}

/**
 * What a cutscene shows (cutscene.css): the fade over the room, the card over the whole frame, and the caption at its foot, each in its
 * style. It takes no pointer: a click still reaches the room, which skips the line being said. Nothing while no cutscene plays.
 */
export function CutsceneOverlay({ view }: { view: CutsceneView | null }) {
  if (view === null) return null;
  const { caption, card, fade } = view;
  return (
    <>
      <Fade fade={fade} />
      {card && (
        <div class="au-card" data-style={card.style}>
          <div class="au-card-lines">
            {card.lines.map((line, i) => <div key={i} class="au-card-line">{line === '' ? '\u00a0' : line}</div>)}
          </div>
        </div>
      )}
      {caption && <div class="au-caption" role="status" data-style={caption.style}>{caption.text}</div>}
    </>
  );
}

/**
 * The fade. It is drawn clear first and given its own look only once that has been laid out: a fade the cutscene starts with comes in
 * the same render as the cutscene, and would otherwise have nothing to fade from.
 */
function Fade({ fade }: { fade: CutsceneView['fade'] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [laidOut, setLaidOut] = useState(false);
  useLayoutEffect(() => {
    // (reading the layout makes the browser take the clear look as where the transition starts)
    void ref.current?.offsetWidth;
    setLaidOut(true);
  }, []);
  return <div class="au-fade" ref={ref} aria-hidden="true" style={fadeStyle(laidOut ? fade : null)} />;
}
