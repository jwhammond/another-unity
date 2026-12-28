// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A conversation as the dialogue screen shows it (spec §6.3): its menus of choices, each labelled by menu and key order
 * ('1a'), the changes the screen makes to them, and the YAML edits that write a change into the conversation's file.
 */
import { ANYONE, type ConversationDef, type ExchangeLine, type FlagFx, type GameContent, type Line, type ResponseDef, type ResponseState } from '@another-unity/engine';
import { effectFx, fxEffect, type EditorFx } from '../model/items';
import { entryPoints } from '../model/scene';
import { diffInto, type YamlEdit } from '../model/yamlEdit';

export interface Choice { label: string; index: number; response: ResponseDef }
export interface Menu { situation: number; choices: Choice[] }

export type DialogueEdit =
  | { type: 'addChoice'; situation: number } | { type: 'addMenu' }
  | { type: 'text'; index: number; text: string } | { type: 'variant'; index: number; speaker: string; line: Line | null }
  | { type: 'exchange'; index: number; lines: ExchangeLine[] } | { type: 'replies'; index: number; replier: string; lines: Line[] }
  | { type: 'who'; index: number; who: string[] } | { type: 'next'; index: number; situation: number | null }
  | { type: 'starts'; index: number; state: ResponseState } | { type: 'turns'; index: number; target: string; to: ResponseState | null }
  | { type: 'results'; index: number; effects: EditorFx[] } | { type: 'delete'; index: number }
  /** The menu line's voice id (a variant's goes with its line). */
  | { type: 'voice'; index: number; voice: string | null };

/** The LCARS colours the cast takes in turn. */
export const CAST_COLOURS = ['#ffbb99', '#9999ff', '#99ccff', '#cc99cc', '#ffaa33', '#cc6666', '#ff9944', '#cc9966', '#c6c8ff', '#77dd99'];

export const CONVERSATION_ID = /^[a-z][a-z0-9_]*$/;

/** 'a'…'z', then 'aa', 'ab'… */
const letter = (i: number): string => (i < 26 ? String.fromCharCode(97 + i) : letter(Math.floor(i / 26) - 1) + letter(i % 26));

/** The conversation's menus by number, each with its choices in key order. */
export function menus(conv: ConversationDef): Menu[] {
  const bySituation = new Map<number, Choice[]>();
  conv.responses.forEach((response, index) => {
    const list = bySituation.get(response.situation) ?? [];
    list.push({ label: '', index, response });
    bySituation.set(response.situation, list);
  });
  return [...bySituation.keys()].sort((a, b) => a - b).map(situation => {
    const choices = bySituation.get(situation)!.sort((a, b) => a.response.key - b.response.key || a.index - b.index);
    return { situation, choices: choices.map((c, i) => ({ ...c, label: `${situation}${letter(i)}` })) };
  });
}

/** The choice with the label, if the conversation has one. */
export function choiceAt(conv: ConversationDef, label: string): Choice | undefined {
  return menus(conv).flatMap(m => m.choices).find(c => c.label === label);
}

/** The choice a change names, if the conversation has it. */
export function choiceOf(conv: ConversationDef, situation: number, key: number): Choice | undefined {
  return menus(conv).flatMap(m => m.choices).find(c => c.response.situation === situation && c.response.key === key);
}

const blank = (situation: number, key: number): ResponseDef => ({ situation, key, text: '', state: 'enabled', who: [ANYONE] });

/** The response with the key set to the value, or without the key for undefined. */
function withKey<K extends keyof ResponseDef>(r: ResponseDef, key: K, value: ResponseDef[K] | undefined): ResponseDef {
  const out = { ...r };
  if (value === undefined) delete out[key];
  else out[key] = value;
  return out;
}

const orNone = <T>(list: T[]): T[] | undefined => (list.length > 0 ? list : undefined);

/** The conversation with the change made. */
export function editDialogue(conv: ConversationDef, e: DialogueEdit): ConversationDef {
  const responses = [...conv.responses];
  const put = (index: number, change: (r: ResponseDef) => ResponseDef) => {
    if (!responses[index]) throw new Error(`no response ${index} in conversation ${conv.id}`);
    responses[index] = change(responses[index]);
  };
  switch (e.type) {
    case 'addChoice': {
      const keys = conv.responses.filter(r => r.situation === e.situation).map(r => r.key);
      responses.push(blank(e.situation, keys.length > 0 ? Math.max(...keys) + 1 : 1));
      break;
    }
    case 'addMenu':
      responses.push(blank(conv.responses.length > 0 ? Math.max(...conv.responses.map(r => r.situation)) + 1 : 1, 1));
      break;
    case 'text':
      put(e.index, r => ({ ...r, text: e.text }));
      break;
    case 'voice':
      put(e.index, r => withKey(r, 'voice', e.voice || undefined));
      break;
    case 'variant':
      put(e.index, r => {
        const variants = { ...r.variants };
        if (e.line) variants[e.speaker] = e.line;
        else delete variants[e.speaker];
        return withKey(r, 'variants', Object.keys(variants).length > 0 ? variants : undefined);
      });
      break;
    case 'exchange':
      put(e.index, r => {
        const out = withKey(r, 'exchange', orNone(e.lines));
        // (the engine refuses replies with an exchange)
        if (e.lines.length > 0) {
          delete out.replies;
          delete out.joined;
        }
        return out;
      });
      break;
    case 'replies':
      put(e.index, r => {
        const out = withKey(r, 'replies', orNone(e.lines));
        if (e.lines.length < 2) delete out.joined;
        if (e.lines.length > 0) delete out.exchange;
        // (no replier named: whoever replied before still does)
        return e.replier ? withKey(out, 'replier', replierFor(r, e.replier)) : out;
      });
      break;
    case 'who':
      put(e.index, r => ({ ...r, who: e.who }));
      break;
    case 'next':
      put(e.index, r => withKey(r, 'next', e.situation ?? undefined));
      break;
    case 'starts':
      put(e.index, r => ({ ...r, state: e.state }));
      break;
    case 'turns': {
      const target = choiceAt(conv, e.target);
      if (!target) throw new Error(`no choice ${e.target} in conversation ${conv.id}`);
      const { situation, key } = target.response;
      put(e.index, r => {
        const changes = (r.changes ?? []).filter(c => c.situation !== situation || c.key !== key);
        if (e.to) changes.push({ to: e.to, situation, key });
        return withKey(r, 'changes', orNone(changes));
      });
      break;
    }
    case 'results':
      put(e.index, r => withKey(r, 'results', e.effects.length > 0 ? [[{ do: e.effects.map(fxEffect) }]] : undefined));
      break;
    case 'delete': {
      const gone = responses[e.index];
      if (!gone) throw new Error(`no response ${e.index} in conversation ${conv.id}`);
      responses.splice(e.index, 1);
      responses.forEach((r, i) => {
        if (!r.changes?.some(c => c.situation === gone.situation && c.key === gone.key)) return;
        responses[i] = withKey(r, 'changes', orNone(r.changes.filter(c => c.situation !== gone.situation || c.key !== gone.key)));
      });
      break;
    }
  }
  return { ...conv, responses };
}

/** Who replies, as the same kind of replier as before (a crew kind takes only crew: the panel offers no one else), else as an object. */
function replierFor(r: ResponseDef, id: string): ResponseDef['replier'] {
  const was = r.replier;
  if (!was || 'object' in was) return { object: id };
  return 'crew' in was ? { crew: id } : { teamCrew: id };
}

/** The id a replier names. */
export const replierId = (r: ResponseDef): string | undefined =>
  !r.replier ? undefined : 'object' in r.replier ? r.replier.object : 'crew' in r.replier ? r.replier.crew : r.replier.teamCrew;

/** A choice's results as the panel's effects, or null when they do anything else (hand-written: the panel leaves them be). */
export function choiceResults(r: ResponseDef): EditorFx[] | null {
  const out: EditorFx[] = [];
  for (const list of r.results ?? []) {
    for (const g of list) {
      if (Object.keys(g).some(k => k !== 'do')) return null;
      for (const fx of g.do) {
        const read = 'stop' in fx ? null : effectFx(fx);
        if (!read) return null;
        out.push(read);
      }
    }
  }
  return out;
}

/**
 * The YAML edits that turn the file of `before` into `after`: the changed values inside each changed response,
 * deletions, then the responses added at the end. Responses are matched by (situation, key), so only those that changed
 * are touched.
 */
export function conversationEdits(before: ConversationDef, after: ConversationDef): YamlEdit[] {
  const idOf = (r: ResponseDef) => `${r.situation}/${r.key}`;
  const unmatched = new Map<string, number[]>();
  before.responses.forEach((r, i) => unmatched.set(idOf(r), [...(unmatched.get(idOf(r)) ?? []), i]));
  const matchOf = after.responses.map(r => unmatched.get(idOf(r))?.shift());
  const kept = new Set(matchOf.filter((i): i is number => i !== undefined));

  const edits: YamlEdit[] = [];
  after.responses.forEach((r, j) => {
    const i = matchOf[j];
    if (i !== undefined) diffInto(['responses', i], before.responses[i], r, edits);
  });
  // (from the end, so each index is still the one read)
  for (let i = before.responses.length - 1; i >= 0; i--) if (!kept.has(i)) edits.push({ path: ['responses', i], delete: true });
  let end = kept.size;
  after.responses.forEach((r, j) => {
    if (matchOf[j] === undefined) edits.push({ path: ['responses', end++], value: r });
  });
  return edits;
}

/** A new conversation: one menu with one choice. */
export function newConversation(id: string): ConversationDef {
  if (!CONVERSATION_ID.test(id)) throw new Error(`"${id}": a conversation id starts with a-z, then a-z, 0-9 or _`);
  return { id, responses: [blank(1, 1)] };
}

/** Who speaks in the game's conversations: the crew (the away team's order first), then the other objects that reply or join an exchange. */
export function cast(c: GameContent): { id: string; name: string; colour: string; crew: boolean }[] {
  const team = c.start.awayTeam;
  const rank = (id: string) => (team.includes(id) ? team.indexOf(id) : team.length);
  const crew = Object.values(c.objects).filter(o => o.crew).map(o => o.id)
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  const others = new Set<string>();
  for (const conv of Object.values(c.conversations)) {
    for (const r of conv.responses) {
      for (const id of [replierId(r), ...(r.exchange ?? []).map(l => l.speaker)]) {
        if (id && c.objects[id] && !c.objects[id].crew) others.add(id);
      }
    }
  }
  return [...crew, ...[...others].sort()].map((id, i) => ({
    id,
    name: c.objects[id].name,
    colour: CAST_COLOURS[i % CAST_COLOURS.length],
    crew: c.objects[id].crew === true,
  }));
}

/** Where a choice leads: 'ends', 'stays' (on its own menu) or '→ <menu>'. */
export const nextText = (r: ResponseDef): string => (r.next === undefined ? 'ends' : r.next === r.situation ? 'stays' : `→ ${r.next}`);

/** Who may say a choice: the crew members it names, or the whole crew for $anyone. */
export const speakersOf = (r: ResponseDef, crew: string[]): string[] => (r.who.includes(ANYONE) ? crew : r.who.filter(w => w !== ANYONE));

/** What a change does, as the script's tags and the panel's rows put it. */
export const TURNS: Record<ResponseState, string> = { enabled: 'turns on', disabled: 'turns off', set: 'sets', locked: 'locks' };

/** A result in a few words: 'sets x', 'clears x', 'x +1', 'gives key', 'takes key', 'plays intro'. */
export function fxText(fx: EditorFx): string {
  if ('give' in fx) return `gives ${fx.give}`;
  if ('take' in fx) return `takes ${fx.take}`;
  if ('cutscene' in fx) return `plays ${fx.cutscene}`;
  const f: FlagFx = fx.flag;
  return 'set' in f ? `sets ${f.set}` : 'clear' in f ? `clears ${f.clear}` : `${f.add.flag} ${f.add.by < 0 ? '−' : '+'}${Math.abs(f.add.by)}`;
}

/**
 * Where "Play this conversation" starts the game: the scene of the first hotspot (by id) whose talk opens the conversation,
 * at the entry the game starts from if that is the start scene, or else its first entry point. Undefined if no hotspot on a
 * scene with an entry has it.
 */
export function playTarget(c: GameContent, id: string): { screen: string; entry: string; object: string } | undefined {
  const talkers = Object.values(c.objects)
    .filter(o => o.screen && c.screens[o.screen] && o.talk?.startsWith(`@${id},`))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const o of talkers) {
    const screen = o.screen!;
    const entry = screen === c.start.screen ? c.start.entrance : entryPoints(c.screens[screen], c.objects)[0];
    if (entry) return { screen, entry, object: o.id };
  }
  return undefined;
}
