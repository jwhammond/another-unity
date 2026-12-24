// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { artWord, type ArtSet } from '../web/settings';
import type { SettingsPort } from '../web/settingsPort';
import { ART_NEXT_START } from './admin/parts';
import type { UiStore } from './store';
import { useStore } from './useStore';

/**
 * Where the play page's ART pill sits (base.css .au-artpill): at the foot of the page under the frame, in the letterbox; at the foot of
 * the pillarbox beside the frame; or, with no room outside the frame, at the page's top right, clear of the bars along its foot.
 */
export type ArtPillPlace = 'below' | 'side' | 'corner';

interface Box { left: number; top: number; right: number; bottom: number }

/** How long, in ms, the pill says a kept choice waits for the next start. */
const NOTE_MS = 4000;

/**
 * The first place where the pill, put there, lies wholly on the page and clear of the frame; else the corner. `put` places it and
 * measures it, so the page's own CSS (the safe-area insets too) decides where each place is.
 */
export function placeArtPill(put: (place: ArtPillPlace) => Box, frame: Box, page: { width: number; height: number }): ArtPillPlace {
  for (const place of ['below', 'side'] as const) {
    const r = put(place);
    const onPage = r.left >= 0 && r.top >= 0 && r.right <= page.width && r.bottom <= page.height;
    const clear = r.top >= frame.bottom || r.bottom <= frame.top || r.left >= frame.right || r.right <= frame.left;
    if (onPage && clear) return place;
  }
  put('corner');
  return 'corner';
}

/**
 * The play page's ART pill (Plan 36): which set is shown, REPAINTED or ORIGINAL, and a press for the other, through the settings port as
 * the PADD's ART does (no OFF here: with the art off it shows the set loaded, and a press turns the art on with the other). A change
 * the page can't reload for yet says so beside it for a moment. Hidden without the original's pictures and while a movie plays. The app
 * mounts it once Start is pressed: the title has its own.
 */
export function ArtButton({ settings, store, loaded, frame }: { settings: SettingsPort; store: UiStore; loaded: ArtSet; frame?: HTMLElement | null }) {
  const state = useStore(store);
  // (a count of the presses kept for later, so a second one shows the note for its own full time)
  const [kept, setKept] = useState(0);
  const [reloading, setReloading] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const hidden = settings.originalArt !== true || state.dialog?.kind === 'movie';
  useEffect(() => {
    if (kept === 0) return;
    const timer = setTimeout(() => setKept(0), NOTE_MS);
    return () => clearTimeout(timer);
  }, [kept]);
  // (placed by trying each place on the page itself, again as the window changes size)
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !frame) return;
    const place = () => {
      el.dataset.place = placeArtPill(p => {
        el.dataset.place = p;
        return el.getBoundingClientRect();
      }, frame.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [hidden, frame]);
  if (hidden) return null;
  const now = settings.get();
  const shown: ArtSet = now.art ? now.artSet : loaded;
  const press = () => {
    const answer = settings.set({ art: true, artSet: shown === 'original' ? 'repainted' : 'original' });
    setReloading(answer === 'reloading');
    setKept(n => (answer === 'later' ? n + 1 : 0));
    // (a reload that stays, the game not written down: the pill again, and the change kept, as a 'later' one)
    if (answer === 'reloading') {
      void settings.reloaded?.().then(going => {
        if (going) return;
        setReloading(false);
        setKept(n => n + 1);
      });
    }
  };
  return (
    <div class="au-artpill" ref={box}>
      {/* (a pointer press never takes the focus: the game's Enter and Space would press it again, and change the art mid-game. Tab still reaches it) */}
      <button type="button" disabled={reloading} title="The repainted art, or the original game's own pictures" onMouseDown={e => e.preventDefault()} onClick={press}>{`ART: ${artWord({ art: true, artSet: shown })}`}</button>
      {kept > 0 && <span class="au-artpill-note" role="status">{ART_NEXT_START}</span>}
    </div>
  );
}
