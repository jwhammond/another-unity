// SPDX-License-Identifier: GPL-3.0-or-later
/** The dialogue screen's left column: the game's conversations by where they're talked to, the open one's outline, and who speaks. */
import type { JSX } from 'preact';
import type { ConversationDef, GameContent } from '@another-unity/engine';
import { Panel } from '../frame/Panel';
import { VIEW_ONLY } from '../store';
import { menus, nextText, type cast } from './dialogueModel';

/** The ship's conversations, then those by the world of an object whose talk string opens them, then the rest. */
function groupsOf(c: GameContent): { label: string; ids: string[] }[] {
  const worldOf = new Map<string, string>();
  for (const o of Object.values(c.objects)) {
    const id = o.talk?.match(/^@([^,]+),/)?.[1];
    // (as the scene graph places a screen)
    const world = o.screen && c.screens[o.screen] ? c.screens[o.screen].world ?? c.id : undefined;
    if (id && world && !worldOf.has(id)) worldOf.set(id, world);
  }
  const groups = new Map<string, string[]>();
  for (const id of Object.keys(c.conversations).sort()) {
    const label = c.conversations[id].ship ? 'Ship' : worldOf.get(id) ?? 'Not talked to';
    groups.set(label, [...(groups.get(label) ?? []), id]);
  }
  const order = (label: string) => (label === 'Ship' ? 0 : label === 'Not talked to' ? 2 : 1);
  return [...groups].map(([label, ids]) => ({ label, ids })).sort((a, b) => order(a.label) - order(b.label) || (a.label < b.label ? -1 : 1));
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function ConversationList({ c, conv, speakers, onPick, onAdd }: {
  c: GameContent;
  conv: ConversationDef | undefined;
  /** The cast who speak in the open conversation. */
  speakers: ReturnType<typeof cast>;
  onPick(id: string): void;
  onAdd(): void;
}): JSX.Element {
  const outline = conv ? menus(conv) : [];
  return (
    <Panel title="Talks" colour="#9999ff" actions={VIEW_ONLY ? [] : [{ label: 'New', onClick: onAdd }]}>
      <div class="scene-list talk-list">
        {groupsOf(c).map(g => (
          <section key={g.label} aria-label={g.label}>
            <h4 class="rule" style={{ '--colour': g.label === 'Ship' ? '#cc9966' : '#ffaa33' }}><span>{g.label}</span></h4>
            <ul>
              {g.ids.map(id => (
                <li key={id}>
                  <button type="button" aria-pressed={conv?.id === id} onClick={() => onPick(id)}>
                    <span class="name">{id}</span>
                    <span class="kind">{plural(menus(c.conversations[id]).length, 'menu')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {Object.keys(c.conversations).length === 0 && <p class="empty">no conversations yet</p>}
        {conv && (
          <section aria-label="Outline">
            <h4 class="rule" style={{ '--colour': '#ffbb99' }}><span>Outline</span></h4>
            {outline.map(m => (
              <div key={m.situation} class="talk-outline">
                <dl class="rows"><div><dt>Menu {m.situation}</dt><dd>{plural(m.choices.length, 'choice')}</dd></div></dl>
                <p>{m.choices.map(ch => `${ch.label} ${nextText(ch.response)}`).join(' · ')}</p>
              </div>
            ))}
          </section>
        )}
        {conv && (
          <section aria-label="Speakers">
            <h4 class="rule" style={{ '--colour': '#cc99cc' }}><span>Speakers</span></h4>
            <ul class="talk-cast">
              {speakers.map(s => (
                <li key={s.id} style={{ '--colour': s.colour }}>
                  <span class="dot" /><span class="who">{s.name}</span><span class="role">{s.crew ? 'crew' : 'replies'}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Panel>
  );
}
