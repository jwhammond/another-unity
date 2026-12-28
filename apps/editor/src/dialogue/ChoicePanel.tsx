// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The picked choice (spec §6.3): who may say it, where it goes on to, whether it starts on, each speaker's wording, the
 * exchange or replies after it with their voice ids, the choices it turns on and off, its results, and the voice
 * ids with no recording.
 */
import type { JSX } from 'preact';
import { ANYONE, type ConversationDef, type ExchangeLine, type FlagDef, type Line, type ResponseState } from '@another-unity/engine';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import { VIEW_ONLY } from '../store';
import { Effects, optionsWith } from '../ui/flagEditors';
import { missingVoices } from '../model/voices';
import { choiceOf, choiceResults, menus, replierId, speakersOf, TURNS, type Choice, type DialogueEdit } from './dialogueModel';
import type { Voices } from './ScriptView';

const STATES: ResponseState[] = ['enabled', 'disabled', 'set', 'locked'];
const STARTS: Record<ResponseState, string> = { enabled: 'on', disabled: 'off', set: 'set (on when offered)', locked: 'locked' };

export function ChoicePanel({ conv, choice, crew, speakers, voices, flags, items, objects, cutscenes, media, apply }: {
  conv: ConversationDef;
  choice: Choice | undefined;
  crew: string[];
  /** Everyone who can say a line: the cast first, then the game's other objects that aren't items. */
  speakers: string[];
  voices: Voices;
  flags: Record<string, FlagDef>;
  /** The game's item ids. */
  items: string[];
  /** The game's objects, by id: the items' names. */
  objects: Record<string, { name: string }>;
  /** The game's cutscene ids. */
  cutscenes: string[];
  media: string[];
  apply(...edits: DialogueEdit[]): void;
}): JSX.Element {
  const actions = VIEW_ONLY || !choice ? [] : [
    { label: 'Add', onClick: () => apply({ type: 'addChoice', situation: choice.response.situation }) },
    { label: 'Delete', onClick: () => apply({ type: 'delete', index: choice.index }) },
  ];
  return (
    <Panel title="Choice" colour="#cc6666" actions={actions}>
      {choice
        ? <ChoiceRows conv={conv} choice={choice} crew={crew} speakers={speakers} voices={voices} flags={flags} items={items} objects={objects} cutscenes={cutscenes} media={media} apply={apply} />
        : <p class="empty">Pick a choice in the script.</p>}
    </Panel>
  );
}

function ChoiceRows({ conv, choice, crew, speakers, voices, flags, items, objects, cutscenes, media, apply }: {
  conv: ConversationDef;
  choice: Choice;
  crew: string[];
  speakers: string[];
  voices: Voices;
  flags: Record<string, FlagDef>;
  items: string[];
  objects: Record<string, { name: string }>;
  /** The game's cutscene ids. */
  cutscenes: string[];
  media: string[];
  apply(...edits: DialogueEdit[]): void;
}): JSX.Element {
  const { label, index, response: r } = choice;
  const name = (id: string) => voices[id]?.name ?? id;
  const colour = (id: string) => voices[id]?.colour ?? '#aaaeff';
  const situations = menus(conv).map(m => m.situation);
  const labels = menus(conv).flatMap(m => m.choices).map(ch => ch.label);
  const anyone = r.who.includes(ANYONE);
  const sayers = speakersOf(r, crew);
  const variants = r.variants ?? {};
  const results = choiceResults(r);
  const voicesOf = missingVoices(r, media);
  const replier = replierId(r);
  const replierChoices = r.replier && !('object' in r.replier) ? crew : speakers;

  const setExchange = (lines: ExchangeLine[]) => apply({ type: 'exchange', index, lines });
  const putLine = (i: number, line: ExchangeLine | null) =>
    setExchange(line ? (r.exchange ?? []).map((l, j) => (j === i ? line : l)) : (r.exchange ?? []).filter((_, j) => j !== i));
  const setReplies = (lines: Line[], who = replier ?? speakers.find(s => !crew.includes(s)) ?? speakers[0] ?? '') =>
    apply({ type: 'replies', index, replier: who, lines });
  const putReply = (i: number, line: Line | null) =>
    setReplies(line ? (r.replies ?? []).map((l, j) => (j === i ? line : l)) : (r.replies ?? []).filter((_, j) => j !== i));
  const toggleWho = (id: string, on: boolean) => {
    const named = anyone ? [] : r.who;
    const who = id === ANYONE ? (on ? [ANYONE] : crew.slice(0, 1)) : on ? [...named, id] : named.filter(w => w !== id);
    if (who.length > 0) apply({ type: 'who', index, who });
  };

  return (
    <div class="scene-panel choice-panel">
      <h4 class="scene-title">Choice {label}</h4>
      <p class="scene-sub">{conv.id} · menu {r.situation}</p>

      {VIEW_ONLY
        ? (
          <dl class="rows">
            <div><dt>Who can say it</dt><dd>{anyone ? 'anyone' : r.who.map(name).join(', ')}</dd></div>
            <div><dt>Goes on to</dt><dd>{r.next === undefined ? 'ends' : `menu ${r.next}`}</dd></div>
            <div><dt>Starts</dt><dd>{STARTS[r.state]}</dd></div>
          </dl>
        )
        : (
          <>
            <div class="hotspot-row choice-who" role="group" aria-label="Who can say it">
              <span>Who</span>
              <label><input type="checkbox" checked={anyone} onChange={e => toggleWho(ANYONE, e.currentTarget.checked)} />anyone</label>
              {!anyone && crew.map(id => (
                <label key={id} style={{ color: colour(id) }}>
                  {/* (someone has to be able to say it: the last one named stays) */}
                  <input type="checkbox" checked={r.who.includes(id)} disabled={r.who.length === 1 && r.who[0] === id}
                    onChange={e => toggleWho(id, e.currentTarget.checked)} />{name(id)}
                </label>
              ))}
            </div>
            <div class="hotspot-row">
              <span>Goes on to</span>
              <select aria-label="Goes on to" value={r.next ?? ''} onChange={e => apply({ type: 'next', index, situation: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
                <option value="">ends</option>
                {(r.next === undefined || situations.includes(r.next) ? situations : [...situations, r.next]).map(s => <option key={s} value={s}>menu {s}</option>)}
              </select>
            </div>
            <div class="hotspot-row">
              <span>Starts</span>
              <select aria-label="Starts" value={r.state} onChange={e => apply({ type: 'starts', index, state: e.currentTarget.value as ResponseState })}>
                {STATES.map(s => <option key={s} value={s}>{STARTS[s]}</option>)}
              </select>
            </div>
          </>
        )}

      <section aria-label="Wording by speaker">
        <h4 class="rule" style={{ '--colour': '#ffbb99' }}><span>Wording by speaker</span></h4>
        <Wording who="Menu" colour="#aaaeff" text={r.text ?? ''} label="Menu line" none="says nothing" onChange={text => apply({ type: 'text', index, text })}
          voice={r.voice} onVoice={voice => apply({ type: 'voice', index, voice: voice || null })} />
        {sayers.map(s => (
          <Wording key={s} who={name(s)} colour={colour(s)} text={variants[s]?.text ?? ''} label={`${name(s)}'s line`} none="uses the menu line"
            onChange={text => apply({ type: 'variant', index, speaker: s, line: text ? { ...variants[s], text } : null })}
            // (a variant's own voice: different words need their own recording)
            voice={variants[s]?.voice} onVoice={variants[s] ? voice => apply({ type: 'variant', index, speaker: s, line: withVoice(variants[s], voice) }) : undefined} />
        ))}
      </section>

      {/* (a choice has replies or an exchange, not both: each shows while the other is empty) */}
      {!r.replies?.length && (
        <section aria-label="Exchange after it">
          <h4 class="rule" style={{ '--colour': '#ffaa33' }}><span>Exchange after it</span></h4>
          {(r.exchange ?? []).length === 0 && <p class="empty">none</p>}
          {(r.exchange ?? []).map((line, i) => (VIEW_ONLY
            ? (
              <div key={i} class="choice-line">
                <span class="n">{i + 1}</span><span class="who" style={{ color: colour(line.speaker) }}>{name(line.speaker)}</span>
                <span class="note">{line.optional ? 'chimes in' : ''}</span><span class="voice">{line.voice ?? ''}</span>
              </div>
            )
            : (
              <div key={i} class="hotspot-use">
                <div class="hotspot-row">
                  <span class="hotspot-then">{i + 1}</span>
                  <select aria-label="Speaker" value={line.speaker} onChange={e => putLine(i, { ...line, speaker: e.currentTarget.value })}>
                    {optionsWith(speakers, line.speaker).map(id => <option key={id} value={id}>{name(id)}</option>)}
                  </select>
                  <label class="hotspot-then"><input type="checkbox" checked={line.optional === true}
                    onChange={e => { const { optional: _, ...rest } = line; putLine(i, e.currentTarget.checked ? { ...rest, optional: true } : rest); }} />chimes in</label>
                  <VoiceBox voice={line.voice} onChange={voice => putLine(i, withVoice(line, voice))} />
                  <button type="button" class="hotspot-remove" aria-label="Remove this line" onClick={() => putLine(i, null)}>×</button>
                </div>
                <textarea class="hotspot-text" rows={2} aria-label="Exchange line" value={line.text} onChange={e => putLine(i, { ...line, text: e.currentTarget.value.trim() })} />
              </div>
            )))}
          <EditOnly>
            <button type="button" class="hotspot-add"
              onClick={() => setExchange([...(r.exchange ?? []), { speaker: speakers.find(s => !crew.includes(s)) ?? speakers[0] ?? '', text: '' }])}>+ line</button>
          </EditOnly>
        </section>
      )}

      {!r.exchange?.length && (
        <section aria-label="Replies">
          <h4 class="rule" style={{ '--colour': '#ff9944' }}><span>{(r.replies ?? []).length > 1 && !r.joined ? 'Replies, one at random' : 'Reply'}</span></h4>
          {VIEW_ONLY
            ? <dl class="rows"><div><dt>Replier</dt><dd>{replier ? name(replier) : 'nobody'}</dd></div></dl>
            : (
              <div class="hotspot-row">
                <span>Replier</span>
                <select aria-label="Replier" value={replier ?? ''} onChange={e => e.currentTarget.value && setReplies(r.replies ?? [], e.currentTarget.value)}>
                  {!replier && <option value="">nobody</option>}
                  {optionsWith(replierChoices, replier ?? replierChoices[0] ?? '').map(id => <option key={id} value={id}>{name(id)}</option>)}
                </select>
              </div>
            )}
          {(r.replies ?? []).map((line, i) => (VIEW_ONLY
            ? <div key={i} class="choice-line"><span class="n">{i + 1}</span><span class="note">“{line.text}”</span><span class="voice">{line.voice ?? ''}</span></div>
            : (
              <div key={i} class="hotspot-use">
                <div class="hotspot-row">
                  <span class="hotspot-then">{i + 1}</span>
                  <VoiceBox voice={line.voice} onChange={voice => putReply(i, withVoice(line, voice))} />
                  <button type="button" class="hotspot-remove" aria-label="Remove this reply" onClick={() => putReply(i, null)}>×</button>
                </div>
                <textarea class="hotspot-text" rows={2} aria-label="Reply" value={line.text} onChange={e => putReply(i, { ...line, text: e.currentTarget.value.trim() })} />
              </div>
            )))}
          <EditOnly><button type="button" class="hotspot-add" onClick={() => setReplies([...(r.replies ?? []), { text: '' }])}>+ reply</button></EditOnly>
        </section>
      )}

      <section aria-label="Changes">
        <h4 class="rule" style={{ '--colour': '#99ccff' }}><span>Changes</span></h4>
        {(r.changes ?? []).length === 0 && <p class="empty">none</p>}
        {(r.changes ?? []).map((ch, i) => {
          const target = choiceOf(conv, ch.situation, ch.key)?.label ?? `${ch.situation}/${ch.key}`;
          if (VIEW_ONLY) return <dl key={i} class="rows"><div><dt>{TURNS[ch.to]}</dt><dd>{target}</dd></div></dl>;
          const known = labels.includes(target);
          return (
            <div key={i} class="hotspot-row">
              <select aria-label="Change" value={ch.to} disabled={!known} onChange={e => apply({ type: 'turns', index, target, to: e.currentTarget.value as ResponseState })}>
                {STATES.map(s => <option key={s} value={s}>{TURNS[s]}</option>)}
              </select>
              <select aria-label="Choice" value={target} disabled={!known}
                onChange={e => apply({ type: 'turns', index, target, to: null }, { type: 'turns', index, target: e.currentTarget.value, to: ch.to })}>
                {optionsWith(labels, target).map(l => <option key={l} value={l}>{l}</option>)}
              </select>
              {known && <button type="button" class="hotspot-remove" aria-label="Remove this change" onClick={() => apply({ type: 'turns', index, target, to: null })}>×</button>}
            </div>
          );
        })}
        <EditOnly>
          {labels.some(l => l !== label) && (
            <button type="button" class="hotspot-add"
              onClick={() => apply({ type: 'turns', index, target: labels.find(l => l !== label && !(r.changes ?? []).some(ch => choiceOf(conv, ch.situation, ch.key)?.label === l)) ?? labels.find(l => l !== label)!, to: 'enabled' })}>
              + change
            </button>
          )}
        </EditOnly>
      </section>

      <section aria-label="Results">
        <h4 class="rule" style={{ '--colour': '#cc99cc' }}><span>Results</span></h4>
        {results
          ? (results.length === 0 && VIEW_ONLY ? <p class="empty">none</p> : <Effects flags={flags} items={items} objects={objects} cutscenes={cutscenes} effects={results} onChange={effects => apply({ type: 'results', index, effects })} />)
          : <p class="empty">{VIEW_ONLY ? 'hand-written results, in the YAML' : 'hand-written results: edit them in the YAML'}</p>}
      </section>

      <section aria-label="Voices">
        <h4 class="rule" style={{ '--colour': '#cc9966' }}><span>Voices</span></h4>
        <dl class="rows"><div><dt>Recorded</dt><dd>{voicesOf.voices - voicesOf.missing.length} of {voicesOf.voices} voice ids</dd></div></dl>
        {voicesOf.missing.length > 0 && <p class="choice-missing">Missing: {voicesOf.missing.join(', ')} (no file under audio/voice/; the game shows text only)</p>}
      </section>
    </div>
  );
}

/** A line with its voice id set, or without one for ''. */
function withVoice<T extends { voice?: string }>(line: T, voice: string): T {
  const { voice: _, ...rest } = line;
  return (voice ? { ...rest, voice } : rest) as T;
}

function VoiceBox({ voice, label = 'Voice', onChange }: { voice: string | undefined; label?: string; onChange(voice: string): void }): JSX.Element {
  return <input class="choice-voice" aria-label={label} placeholder="voice id" value={voice ?? ''} onChange={e => onChange(e.currentTarget.value.trim())} />;
}

/** A speaker's wording and its voice id: boxes to type them in, or the line quoted in view mode. */
function Wording({ who, colour, text, label, none, onChange, voice, onVoice }: {
  who: string;
  colour: string;
  text: string;
  label: string;
  none: string;
  onChange(text: string): void;
  voice: string | undefined;
  /** Sets the voice id; without it (a speaker with no wording of their own), there is no voice to set. */
  onVoice?: (voice: string) => void;
}): JSX.Element {
  return (
    <div class="choice-wording">
      <span class="who" style={{ color: colour }}>{who}</span>
      {VIEW_ONLY
        ? <span class={text ? 'hotspot-line' : 'empty'}>{text ? `“${text}”` : none}</span>
        : <textarea class="hotspot-text" rows={1} aria-label={label} placeholder={none} value={text} onChange={e => onChange(e.currentTarget.value.trim())} />}
      {VIEW_ONLY
        ? voice && <span class="voice">{voice}</span>
        : onVoice && <VoiceBox voice={voice} label={`${label} voice`} onChange={onVoice} />}
    </div>
  );
}
