// SPDX-License-Identifier: GPL-3.0-or-later
import { render } from 'preact';
import { DialogueScreen } from './dialogue/DialogueScreen';
import { Frame } from './frame/Frame';
import './frame/lcars.css';
import { ItemsScreen } from './items/ItemsScreen';
import { MapScreen } from './map/MapScreen';
import { SceneScreen } from './scene/SceneScreen';
import { load, useEditor, type Tab } from './store';

const SECTIONS: Record<Tab, string> = { map: 'Scene map', scene: 'Scene', dialogue: 'Dialogue', items: 'Items', stars: 'Stars', hails: 'Hails', battles: 'Battles' };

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
    </Frame>
  );
}

render(<App />, document.getElementById('app')!);
void load();
