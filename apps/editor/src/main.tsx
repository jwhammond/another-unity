// SPDX-License-Identifier: GPL-3.0-or-later
import { render } from 'preact';
import { importMedia } from './api';
import { DialogueScreen } from './dialogue/DialogueScreen';
import { Frame } from './frame/Frame';
import './frame/lcars.css';
import { ItemsScreen } from './items/ItemsScreen';
import { MapScreen } from './map/MapScreen';
import { mediaUrl } from './media';
import { refitSaveStep } from './scene/frontRefit';
import { browserDepthIO } from './scene/importDepth';
import { SceneScreen } from './scene/SceneScreen';
import { addSaveStep, load, useEditor, VIEW_ONLY, type Tab } from './store';
import { TimelineScreen } from './timeline/TimelineScreen';

const SECTIONS: Record<Tab, string> = { map: 'Scene map', scene: 'Scene', dialogue: 'Dialogue', items: 'Items', timeline: 'Timeline', stars: 'Stars', hails: 'Hails', battles: 'Battles' };

function App() {
  const { state } = useEditor();
  const problems = [...state.serverErrors, ...state.problems];
  return (
    <Frame section={SECTIONS[state.selection.tab]}>
      {problems.length > 0 && <ul class="problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
      {state.selection.tab === 'map' && <MapScreen />}
      {state.selection.tab === 'scene' && <SceneScreen />}
      {state.selection.tab === 'dialogue' && <DialogueScreen />}
      {state.selection.tab === 'items' && <ItemsScreen />}
      {state.selection.tab === 'timeline' && <TimelineScreen />}
    </Frame>
  );
}

/** A file of the game's from the dev server; it throws if the game hasn't it. */
async function loadMedia(path: string): Promise<Uint8Array> {
  const url = mediaUrl(path);
  if (!url) throw new Error(`nowhere to load ${path} from`);
  // (never the browser's copy, which an import may have replaced)
  const res = await fetch(url, { cache: 'no-store' });
  // (the dev server answers a file it hasn't with the editor's page)
  if (!res.ok || res.headers.get('content-type')?.startsWith('text/html')) throw new Error(`no ${path} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

// (before each save, the front maps out of date with their scene's floor, scale or camera are made again: frontRefit.ts)
if (!VIEW_ONLY) addSaveStep(refitSaveStep({ load: loadMedia, pixels: browserDepthIO.pixels, send: importMedia }));
render(<App />, document.getElementById('app')!);
void load();
