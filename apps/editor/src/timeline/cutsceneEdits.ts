// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Timeline's edits to a cutscene's file (cutscenes/<id>.yaml): its cues and its length, each changing only what it
 * edits, the file's comments and the order of its cues kept. A file the engine would refuse is never made.
 */
import { checkRefs, CUTSCENE_ID, cutsceneFileSchema, type Cue, type CueDo, type CutsceneDef, type GameContent } from '@another-unity/engine';
import { Document, isMap, isSeq, parse, stringify, YAMLSeq } from 'yaml';
import { idFromName } from '../items/itemEdits';
import { ruleGroups, ruleSources } from '../model/rules';
import { diffInto, editYaml, readYaml, type YamlEdit } from '../model/yamlEdit';

export class CutsceneError extends Error {}

/** Where a cutscene's file is: its id is the file's name. */
export const cutscenePath = (id: string) => `cutscenes/${id}.yaml`;

/** An id from the cutscene's name ('The opening' → the_opening), numbered from _2 past any taken. */
export function cutsceneId(name: string, taken: (id: string) => boolean): string {
  return idFromName(name, taken, 'cutscene');
}

/** A new cutscene's file: five seconds on the screen, with no cues yet. */
export function newCutsceneFile(id: string, screen: string): { path: string; text: string } {
  if (!CUTSCENE_ID.test(id)) throw new CutsceneError(`not a cutscene id: ${id}`);
  return { path: cutscenePath(id), text: checked(stringify({ screen, length: 5, cues: [] }, { lineWidth: 0 })) };
}

/**
 * Why cutscene `id` can't be deleted: the rules that play it, which the game would no longer read without it ('<id> is played by
 * Panel (use), chat: menu 1, choice 2'); null if nothing does.
 */
export function deleteRefusal(c: GameContent, id: string): string | null {
  const { [id]: _, ...rest } = c.cutscenes ?? {};
  // (what the engine's own reference check would refuse once it is gone)
  const unknown = `: unknown cutscene "${id}"`;
  const refs = checkRefs({ ...c, cutscenes: rest }).filter(p => p.endsWith(unknown));
  if (refs.length === 0) return null;
  const plays = (groups: Parameters<typeof ruleGroups>[0]) =>
    [...ruleGroups(groups)].some(({ group }) => group.do.some(fx => 'cutscene' in fx && fx.cutscene === id));
  const labels = ruleSources(c).filter(source => plays(source.groups)).map(source => source.label);
  return `${id} is played by ${(labels.length > 0 ? labels : refs.map(p => p.slice(0, -unknown.length))).join(', ')}`;
}

/** The file with the cue added after the others, its `do` written on one line. */
export function addCue(text: string, cue: Cue): string {
  const doc = readYaml(text);
  const cues = doc.get('cues', true);
  const node = new Document().createNode(cue);
  const what = node.get('do', true);
  if (isMap(what)) what.flow = true;
  if (isSeq(cues) && cues.items.length > 0) {
    cues.items.push(node);
  } else {
    // (the first cue opens up a new file's `cues: []` into a block list, a fresh one: the one read keeps the `[]`'s padding;
    // a comment after the `[]` goes above the cues, where the library writes one after a block list's key)
    const list = new YAMLSeq();
    list.items.push(node);
    if (isSeq(cues)) list.commentBefore = [cues.commentBefore, cues.comment].filter(Boolean).join('\n') || undefined;
    doc.set('cues', list);
  }
  return checked(doc.toString({ lineWidth: 0 }));
}

/** The file with what the cue at `index` does changed, leaf by leaf. */
export function setCue(text: string, index: number, d: CueDo): string {
  const edits: YamlEdit[] = [];
  diffInto(['cues', index, 'do'], cueAt(text, index).do, d, edits);
  return checked(editYaml(text, edits));
}

/** The file with the cue at `index` at `t` seconds, where it is in the file. */
export function moveCue(text: string, index: number, t: number): string {
  cueAt(text, index);
  return checked(editYaml(text, [{ path: ['cues', index, 't'], value: t }]));
}

/** The file without the cue at `index`. */
export function removeCue(text: string, index: number): string {
  cueAt(text, index);
  return checked(editYaml(text, [{ path: ['cues', index], delete: true }]));
}

/** The file with the cutscene `length` seconds long. */
export function setLength(text: string, length: number): string {
  return checked(editYaml(text, [{ path: ['length'], value: length }]));
}

function cueAt(text: string, index: number): Cue {
  const cue = (parse(text) as Partial<CutsceneDef> | null)?.cues?.[index];
  if (!cue) throw new CutsceneError(`the cutscene has no cue ${index}`);
  return cue;
}

/** The text, if the engine reads it as a cutscene's file. */
function checked(text: string): string {
  const result = cutsceneFileSchema.safeParse(parse(text));
  if (!result.success) {
    const issue = result.error.issues[0]!;
    throw new CutsceneError(`not a cutscene: ${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`);
  }
  return text;
}
