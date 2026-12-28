// SPDX-License-Identifier: GPL-3.0-or-later
/** The editor's LCARS frame: the title bar, the bent frame with the game's name, the tab column and the bottom bar. */
import type { ComponentChildren, JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { unsavedCount, useEditor, VIEW_ONLY, type Tab } from '../store';
import { EditOnly } from './EditOnly';

const TABS: { tab: Tab; label: string; colour: string; later?: boolean }[] = [
  { tab: 'map', label: 'Map', colour: '#ffbb99' },
  { tab: 'scene', label: 'Scene', colour: '#cc6666' },
  { tab: 'dialogue', label: 'Dialogue', colour: '#9999ff' },
  { tab: 'items', label: 'Items', colour: '#ffaa33' },
  { tab: 'timeline', label: 'Timeline', colour: '#ff9966' },
  { tab: 'stars', label: 'Stars', colour: '#c6c8ff', later: true },
  { tab: 'hails', label: 'Hails', colour: '#cc9966', later: true },
  { tab: 'battles', label: 'Battles', colour: '#cc99cc', later: true },
];

export function Frame({ section, children }: { section: string; children: ComponentChildren }): JSX.Element {
  const { state, select, save } = useEditor();
  useEffect(() => {
    if (VIEW_ONLY) return;
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
    };
    // (a reload or a closed tab drops what is unsaved: the browser asks first)
    const leave = (e: BeforeUnloadEvent) => {
      if (unsavedCount() === 0) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('keydown', key);
    window.addEventListener('beforeunload', leave);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('beforeunload', leave);
    };
  }, []);
  const unsaved = state.pending.size;
  return (
    <div class="frame">
      <header class="frame-title">
        <span class="cap-left" />
        <span class="fill" />
        <EditOnly>
          <button type="button" class="save" disabled={unsaved === 0} title="Save (Cmd/Ctrl+S)" onClick={() => void save()}>
            {unsaved > 0 ? `Save · ${unsaved}` : 'Saved'}
          </button>
        </EditOnly>
        <h1>Scene editor</h1>
        <span class="cap-right" />
      </header>
      <div class="frame-body">
        <div class="frame-rail">
          <div class="frame-corner"><span>{state.id}</span></div>
          <nav class="frame-tabs">
            {TABS.map(t => (
              <button
                key={t.tab}
                type="button"
                style={{ '--colour': t.colour }}
                disabled={t.later}
                aria-current={state.selection.tab === t.tab ? 'page' : undefined}
                onClick={() => select({ tab: t.tab })}
              >
                {t.label}{t.later && <small>later</small>}
              </button>
            ))}
          </nav>
          <div class="frame-mode">
            <span class={VIEW_ONLY ? 'off' : undefined}>Edit · local</span>
            <span class={VIEW_ONLY ? undefined : 'off'}>View · site</span>
          </div>
          <div class="frame-fill" />
          <div class="frame-foot" />
        </div>
        <div class="frame-main">
          <div class="frame-head">
            <span class="head-a" />
            <span class="head-b" />
            <span class="fill" />
            <h2>{section}</h2>
            <span class="cap-right" />
          </div>
          <main>{children}</main>
          <div class="frame-base">
            <span class="base-a" />
            <span class="fill" />
            <span class="base-b" />
            <span class="cap-right" />
          </div>
        </div>
      </div>
    </div>
  );
}
