// SPDX-License-Identifier: GPL-3.0-or-later
/** The dialogue screen (spec §6.3): the conversations and who speaks | the open one as a script or a graph | the picked choice. */
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { parse, stringify } from 'yaml';
import { currentFiles } from '../map/gameView';
import { playTeam, playUrl } from '../map/mapEdits';
import { items, objectPaths } from '../model/items';
import { useEditor, VIEW_ONLY, type EditorState } from '../store';
import { TeamPicker } from '../ui/TeamPicker';
import { ChoicePanel } from './ChoicePanel';
import { ConversationList } from './ConversationList';
import { cast, choiceAt, conversationEdits, editDialogue, menus, newConversation, playTarget, replierId, type DialogueEdit } from './dialogueModel';
import { GraphView } from './GraphView';
import { ScriptView, type Voices } from './ScriptView';

/** The file a conversation is in, with the unsaved changes: conversations/<id>.yaml, or else whichever has its id. */
function fileOf(state: EditorState, id: string): string | undefined {
  const textOf = (path: string) => (state.pending.has(path) ? state.pending.get(path) : state.files.get(path)?.text);
  const paths = [...new Set([...state.files.keys(), ...state.pending.keys()])].filter(p => p.startsWith('conversations/') && p.endsWith('.yaml') && textOf(p) != null);
  const direct = `conversations/${id}.yaml`;
  if (paths.includes(direct)) return direct;
  return paths.find(p => {
    try {
      return (parse(textOf(p)!) as { id?: unknown } | null)?.id === id;
    } catch {
      return false;
    }
  });
}

export function DialogueScreen(): JSX.Element | null {
  const { state, edit, write, select, play } = useEditor();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [view, setView] = useState<'script' | 'graph'>('script');
  const c = state.content;
  const everyone = useMemo(() => (c ? cast(c) : []), [c]);
  const itemIds = useMemo(() => (c ? items(c, objectPaths(currentFiles(state))) : []), [c, state.files, state.pending]);
  if (!c) return null;

  const ids = Object.keys(c.conversations).sort();
  const id = state.selection.conversation && c.conversations[state.selection.conversation] ? state.selection.conversation : ids[0];
  const conv = id ? c.conversations[id] : undefined;
  const choice = conv && ((state.selection.choice && choiceAt(conv, state.selection.choice)) || menus(conv)[0]?.choices[0]);

  const crew = everyone.filter(s => s.crew).map(s => s.id);
  const voices: Voices = Object.fromEntries(Object.values(c.objects).map(o => [o.id, { name: o.name, colour: '#aaaeff' }]));
  for (const s of everyone) voices[s.id] = { name: s.name, colour: s.colour };
  const castIds = everyone.map(s => s.id);
  const speakers = [...castIds, ...Object.values(c.objects).filter(o => !itemIds.includes(o.id) && !castIds.includes(o.id)).map(o => o.id).sort()];
  const inConv = new Set(conv?.responses.flatMap(r => [replierId(r), ...(r.exchange ?? []).map(l => l.speaker)]) ?? []);

  const apply = (...edits: DialogueEdit[]) => {
    if (!conv) return;
    try {
      const path = fileOf(state, conv.id);
      if (!path) throw new Error(`no file for conversation ${conv.id}`);
      const after = edits.reduce(editDialogue, conv);
      const yamlEdits = conversationEdits(conv, after);
      if (yamlEdits.length > 0) edit(path, yamlEdits);
      const last = edits[edits.length - 1];
      if (last?.type === 'addChoice' || last?.type === 'addMenu') {
        select({ choice: menus(after).flatMap(m => m.choices).find(ch => ch.index === after.responses.length - 1)?.label });
      } else if (last?.type === 'delete') {
        select({ choice: undefined });
      }
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const pick = (label: string) => select({ conversation: conv?.id, choice: label });
  const target = conv && playTarget(c, conv.id);

  return (
    <div class="dialogue">
      <div class="dialogue-list">
        <ConversationList c={c} conv={conv} speakers={everyone.filter(s => s.crew || inConv.has(s.id))}
          onPick={pick => select({ conversation: pick, choice: undefined })} onAdd={() => setAdding(true)} />
      </div>
      <div class="dialogue-script">
        {error && <p class="bad dialogue-error" role="alert">{error}</p>}
        {conv && (
          <div class="dialogue-bar">
            {!VIEW_ONLY && <TeamPicker c={c} />}
            {!VIEW_ONLY && (
              <button type="button" class="dialogue-play" disabled={!target}
                title={target ? `From ${target.screen}, talking to ${c.objects[target.object]?.name ?? target.object}` : `No hotspot on a scene with an entry talks with ${conv.id}`}
                onClick={() => { if (target) void play(playUrl(c.id, target.screen, target.entry, target.object, playTeam(c, state.selection.team))); }}>
                Play this conversation
              </button>
            )}
            <div class="dialogue-view" role="group" aria-label="View">
              {(['script', 'graph'] as const).map(v => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{v === 'script' ? 'Script' : 'Graph'}</button>
              ))}
            </div>
          </div>
        )}
        {!conv ? <p class="empty">No conversations yet.</p>
          : view === 'graph' ? <GraphView conv={conv} voices={voices} selected={choice?.label} onSelect={pick} />
            : <ScriptView conv={conv} crew={crew} voices={voices} selected={choice?.label} onSelect={pick} apply={apply} />}
      </div>
      <div class="dialogue-choice">
        {conv && <ChoicePanel conv={conv} choice={choice} crew={crew} speakers={speakers} voices={voices} flags={c.flags} items={itemIds} objects={c.objects} cutscenes={Object.keys(c.cutscenes ?? {}).sort()} media={state.media} apply={apply} />}
      </div>
      {adding && (
        <AddConversationDialog
          onAdd={newId => {
            if (c.conversations[newId] || fileOf(state, newId)) throw new Error(`there is already a conversation ${newId}`);
            write(`conversations/${newId}.yaml`, stringify(newConversation(newId)));
            select({ conversation: newId, choice: undefined });
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

function AddConversationDialog({ onAdd, onClose }: { onAdd(id: string): void; onClose(): void }): JSX.Element {
  const [id, setId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    try {
      onAdd(id.trim());
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div class="map-dialog" role="dialog" aria-label="Add conversation">
      <form onSubmit={e => { e.preventDefault(); submit(); }}>
        <h4>Add conversation</h4>
        <label>
          Id <small>a-z, 0-9 and _</small>
          <input value={id} onInput={e => setId(e.currentTarget.value)} placeholder="vashti_archive" autoFocus />
        </label>
        {error && <p class="bad" role="alert">{error}</p>}
        <div class="buttons">
          <button type="submit">Add</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
