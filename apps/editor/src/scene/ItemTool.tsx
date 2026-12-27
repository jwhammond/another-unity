// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Item tool (spec 2026-12-26-editor-items): the game's items to pick one from, beside the tools; a click on the
 * picture puts the picked one there, sized by the scene's scale and its picture's shape, after asking in the page if it
 * lies in another scene.
 */
import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { GameContent } from '@another-unity/engine';
import type { GameFile } from '../api';
import { itemHeight } from '../items/itemEdits';
import type { FileChange } from '../map/mapEdits';
import { mediaUrl } from '../media';
import type { Px, SceneDraft } from '../model/scene';
import { itemHeightPx, itemImage, itemRect, placing } from './itemPlacement';

/** The picture's width over its height, read as the mask cut reads the plate; an Error if it can't be read. */
function usePictureAspect(url: string | undefined): number | Error | undefined {
  const [read, setRead] = useState<{ url: string; aspect: number | Error } | null>(null);
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    const done = (aspect: number | Error) => { if (live) setRead({ url, aspect }); };
    pictureAspect(url).then(done, (e: unknown) => done(e instanceof Error ? e : new Error(String(e))));
    return () => { live = false; };
  }, [url]);
  return read && read.url === url ? read.aspect : undefined;
}

async function pictureAspect(url: string): Promise<number> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`can't be read (${res.status})`);
  const bitmap = await createImageBitmap(await res.blob());
  try {
    if (!(bitmap.width > 0 && bitmap.height > 0)) throw new Error('has no size');
    return bitmap.width / bitmap.height;
  } finally {
    bitmap.close();
  }
}

/** The Item tool's state and what a click on the picture does with it. */
export function useItemTool({ c, files, draft, scene, media, layoutText, presentation, write, fail, placed }: {
  c: GameContent | null;
  files: Map<string, GameFile>;
  draft: SceneDraft | undefined;
  scene: string | undefined;
  media: string[];
  layoutText: string | undefined;
  presentation: unknown;
  /** Writes the changes to the game's files. */
  write(changes: FileChange[]): void;
  /** Shows why the item can't be put there; null clears it. */
  fail(why: string | null): void;
  /** After the item is put in the scene. */
  placed(item: string): void;
}) {
  const [picked, setPicked] = useState<string | undefined>(undefined);
  /** A placement waiting for "Move" (the item lies in another scene). */
  const [ask, setAsk] = useState<{ scene: string; item: string; at: Px } | null>(null);
  const image = (id: string) => itemImage(media, layoutText, presentation, id);
  const pickedImage = picked ? image(picked) : undefined;
  const aspect = usePictureAspect(pickedImage ? mediaUrl(pickedImage) : undefined);

  const place = (item: string, at: Px, moving: boolean) => {
    if (!c || !draft || !scene) return;
    const def = c.objects[item];
    const name = def?.name ?? item;
    const picture = image(item);
    if (!picture) return fail(`${name} has no picture yet: import an icon first`);
    if (!moving && def && def.screen !== null && def.screen !== scene) {
      setAsk({ scene, item, at });
      return fail(null);
    }
    if (aspect === undefined) return fail(`${name}'s picture is still being read: click again in a moment`);
    if (aspect instanceof Error) return fail(`${name}'s picture ${aspect.message}`);
    try {
      const rect = itemRect(at, itemHeightPx(draft, at.y, itemHeight(layoutText, item)), aspect);
      write(placing(draft, c, files, item, rect, picture).changes);
      setAsk(null);
      fail(null);
      placed(item);
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      fail(e.message);
    }
  };

  return {
    picked,
    pick(id: string) {
      setPicked(id);
      setAsk(null);
    },
    /** The placement waiting for "Move", in this scene. */
    ask: ask && ask.scene === scene ? ask : null,
    /** A click on the picture: the picked item put there. */
    placeAt(at: Px) {
      if (picked) place(picked, at, false);
      else fail('Pick an item to place first.');
    },
    move() {
      if (ask) place(ask.item, ask.at, true);
    },
    cancel() {
      setAsk(null);
    },
  };
}

export function ItemTool({ c, items, scene, names, tool }: {
  c: GameContent;
  /** The game's item ids. */
  items: string[];
  scene: string;
  /** The scenes' names, by id. */
  names: Record<string, string>;
  tool: ReturnType<typeof useItemTool>;
}): JSX.Element {
  const where = (id: string): string => {
    const def = c.objects[id];
    if (!def) return '';
    if (def.inventory) return 'carried';
    if (def.screen === null) return '';
    return def.screen === scene ? 'here' : names[def.screen] ?? def.screen;
  };
  const nameOf = (id: string) => c.objects[id]?.name ?? id;
  return (
    <div class="scene-item-tool">
      {items.length === 0 ? <p class="empty">No items yet: make one on the Items tab.</p> : (
        <ul class="scene-item-picks" aria-label="Items to place">
          {items.map(id => (
            <li key={id}>
              <button type="button" class="scene-item-pick" aria-pressed={id === tool.picked} onClick={() => tool.pick(id)}>
                {nameOf(id)}{where(id) && ` · ${where(id)}`}
              </button>
            </li>
          ))}
        </ul>
      )}
      {tool.ask && (
        <form class="scene-mask" aria-label="Move item" onSubmit={e => { e.preventDefault(); tool.move(); }}>
          <span>Move {nameOf(tool.ask.item)} from {names[c.objects[tool.ask.item]?.screen ?? ''] ?? c.objects[tool.ask.item]?.screen}?</span>
          <button type="submit" class="scene-button">Move</button>
          <button type="button" class="scene-button" onClick={tool.cancel}>Cancel</button>
        </form>
      )}
    </div>
  );
}
