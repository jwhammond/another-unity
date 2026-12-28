// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The conversation as a script (spec §6.3): its menus in turn, each choice with who says it, each speaker's wording, the
 * random replies or the exchange after it, and tags for where it leads, what it turns on and off, the flags it sets and
 * the items it gives and takes.
 * Lines are edited where they stand.
 */
import type { JSX } from 'preact';
import { ANYONE, type ConversationDef, type ResponseDef } from '@another-unity/engine';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import { VIEW_ONLY } from '../store';
import { CAST_COLOURS, choiceOf, choiceResults, fxText, menus, nextText, replierId, speakersOf, TURNS, type Choice, type DialogueEdit } from './dialogueModel';

/** A speaker's name and colour. */
export type Voices = Record<string, { name: string; colour: string }>;

const MUTED = '#aaaeff';

export function ScriptView({ conv, crew, voices, selected, onSelect, apply }: {
  conv: ConversationDef;
  /** The crew's ids, in cast order. */
  crew: string[];
  voices: Voices;
  /** The picked choice's label. */
  selected: string | undefined;
  onSelect(label: string): void;
  apply(e: DialogueEdit): void;
}): JSX.Element {
  const list = menus(conv);
  return (
    <Panel title={conv.id} colour="#ffbb99" actions={VIEW_ONLY ? [] : [{ label: 'Add menu', onClick: () => apply({ type: 'addMenu' }) }]}>
      <div class="script">
        {list.map((m, i) => (
          <section key={m.situation} aria-label={`Menu ${m.situation}`} class="script-menu" style={{ '--colour': CAST_COLOURS[i % CAST_COLOURS.length] }}>
            <h4 class="script-head"><span>Menu {m.situation}</span></h4>
            {m.choices.map(ch => (
              <ChoiceCard key={ch.label} conv={conv} choice={ch} crew={crew} voices={voices} picked={ch.label === selected} onSelect={onSelect} apply={apply} />
            ))}
            <EditOnly>
              <button type="button" class="script-add" onClick={() => apply({ type: 'addChoice', situation: m.situation })}>+ choice</button>
            </EditOnly>
          </section>
        ))}
        {list.length === 0 && <p class="empty">no menus yet</p>}
      </div>
    </Panel>
  );
}

function ChoiceCard({ conv, choice, crew, voices, picked, onSelect, apply }: {
  conv: ConversationDef;
  choice: Choice;
  crew: string[];
  voices: Voices;
  picked: boolean;
  onSelect(label: string): void;
  apply(e: DialogueEdit): void;
}): JSX.Element {
  const { label, index, response: r } = choice;
  const speakers = speakersOf(r, crew);
  const variants = r.variants ?? {};
  const varied = Object.keys(variants).length > 0;
  const replier = replierId(r);
  const replies = r.replies ?? [];
  const random = replies.length > 1 && !r.joined;
  const voice = (id: string | undefined) => (id ? voices[id] ?? { name: id, colour: MUTED } : { name: 'nobody', colour: MUTED });
  const lead = r.who.includes(ANYONE) ? 'Anyone' : r.who.map(w => voice(w).name).join(' or ') + (r.who.length === 1 ? ' only' : '');

  return (
    <article class="script-choice" aria-label={`Choice ${label}`} aria-current={picked ? 'true' : undefined} onClick={() => onSelect(label)}>
      {/* (a click on it reaches the card) */}
      <button type="button" class="script-label">{label}</button>
      <div class="script-body">
        <div class="script-who">
          {lead}
          {varied && ' · each says it their own way'}
          {random && ` · ${voice(replier).name} answers one at random`}
        </div>

        {varied
          ? (
            <>
              <Said who={{ name: 'Menu', colour: MUTED }} text={r.text ?? ''} label={`${label} menu line`} onChange={text => apply({ type: 'text', index, text })} />
              {speakers.map(s => (variants[s]
                ? <Said key={s} who={voice(s)} text={variants[s].text} label={`${label} ${voice(s).name}'s line`}
                    onChange={text => apply({ type: 'variant', index, speaker: s, line: text ? { ...variants[s], text } : null })} />
                : <div key={s} class="script-line" style={{ '--colour': voice(s).colour }}><span class="speaker">{voice(s).name}</span><span class="script-note">uses the menu line</span></div>))}
            </>
          )
          : (
            <Said who={r.who.includes(ANYONE) ? { name: 'Anyone', colour: MUTED } : voice(speakers[0])} text={r.text ?? ''} label={`${label} line`}
              note={r.who.includes(ANYONE) ? 'whoever leads' : speakers.length > 1 ? `or ${speakers.slice(1).map(s => voice(s).name).join(', ')}` : undefined}
              onChange={text => apply({ type: 'text', index, text })} />
          )}

        {replies.length > 0 && (
          <>
            <div class="script-cue">{random ? 'One of' : 'Then'}</div>
            {replies.map((line, i) => (
              <Said key={i} who={voice(replier)} text={line.text} label={`${label} reply ${i + 1}`}
                onChange={text => apply({ type: 'replies', index, replier: replier ?? '', lines: replies.map((l, j) => (j === i ? { ...l, text } : l)) })} />
            ))}
          </>
        )}

        {(r.exchange ?? []).length > 0 && (
          <>
            <div class="script-cue">Then</div>
            {r.exchange!.map((line, i) => (
              <Said key={i} who={voice(line.speaker)} text={line.text} label={`${label} exchange ${i + 1}`} note={line.optional ? 'chimes in' : undefined}
                onChange={text => apply({ type: 'exchange', index, lines: r.exchange!.map((l, j) => (j === i ? { ...l, text } : l)) })} />
            ))}
          </>
        )}

        <Tags conv={conv} r={r} />
      </div>
    </article>
  );
}

/** A line and who says it: in edit mode, a box to rewrite it in. */
function Said({ who, text, label, note, onChange }: {
  who: { name: string; colour: string };
  text: string;
  label: string;
  note?: string;
  onChange(text: string): void;
}): JSX.Element {
  return (
    <div class="script-line" style={{ '--colour': who.colour }}>
      <span class="speaker">{who.name}</span>
      {VIEW_ONLY
        ? <span class="script-text">{text ? `“${text}”` : <span class="script-note">says nothing</span>}</span>
        : <textarea class="script-text" rows={1} aria-label={label} value={text} onChange={e => onChange(e.currentTarget.value.trim())} />}
      {note && <span class="script-note">{note}</span>}
    </div>
  );
}

function Tags({ conv, r }: { conv: ConversationDef; r: ResponseDef }): JSX.Element {
  const results = choiceResults(r);
  return (
    <div class="script-tags">
      <span style={{ '--colour': '#9999ff' }}>{nextText(r)}</span>
      {r.state !== 'enabled' && <span style={{ '--colour': '#cc6666' }}>starts {r.state === 'disabled' ? 'off' : r.state}</span>}
      {(r.changes ?? []).map((ch, i) => (
        <span key={i} style={{ '--colour': '#99ccff' }}>{TURNS[ch.to]} {choiceOf(conv, ch.situation, ch.key)?.label ?? `${ch.situation}/${ch.key}`}</span>
      ))}
      {results
        ? results.map((fx, i) => <span key={`f${i}`} style={{ '--colour': '#cc99cc' }}>{fxText(fx)}</span>)
        : <span style={{ '--colour': '#cc99cc' }}>results</span>}
    </div>
  );
}
