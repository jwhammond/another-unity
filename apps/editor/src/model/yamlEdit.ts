// SPDX-License-Identifier: GPL-3.0-or-later
/** Changes to a YAML file that keep everything else in it: its comments, its key order and its untouched formatting. */
import { parseDocument, visit, type Document, type YAMLMap, type YAMLSeq } from 'yaml';

/** A value to set at a path (a new key goes at the end of its map), or a key or sequence item to remove. */
export type YamlEdit = { path: (string | number)[]; value: unknown } | { path: (string | number)[]; delete: true };

type Stringify = (ctx?: { flowCollectionPadding?: string }, onComment?: () => void, onChompKeep?: () => void) => string;

/** The text with each edit applied in turn. */
export function editYaml(text: string, edits: YamlEdit[]): string {
  const doc = readYaml(text);
  for (const edit of edits) {
    if ('delete' in edit) doc.deleteIn(edit.path);
    else doc.setIn(edit.path, edit.value);
  }
  // (as the lifter writes: no folding of long lines)
  return doc.toString({ lineWidth: 0 });
}

/** The text's document, to change and write back with toString({ lineWidth: 0 }); throws for text that isn't YAML. */
export function readYaml(text: string): Document {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw doc.errors[0];
  // each flow collection read keeps its own padding ('[a]' or '[ a ]'): the library pads them all one way
  visit(doc, {
    Collection(_, node: YAMLMap | YAMLSeq) {
      if (!node.flow || !node.range) return;
      const padding = text[node.range[0] + 1] === ' ' ? ' ' : '';
      const own = (Object.getPrototypeOf(node) as { toString: Stringify }).toString;
      (node as unknown as { toString: Stringify }).toString = (ctx, onComment, onChompKeep) =>
        own.call(node, ctx && { ...ctx, flowCollectionPadding: padding }, onComment, onChompKeep);
    },
  });
  return doc;
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Adds the edits that turn `was` at `path` into `now`, leaf by leaf, so the nodes around a change keep their comments and
 * style: maps key by key, lists item by item (then the extra items deleted from the end, or the new ones appended). An
 * undefined `now` (or key) deletes.
 */
export function diffInto(path: (string | number)[], was: unknown, now: unknown, edits: YamlEdit[]): void {
  if (equal(was, now)) return;
  if (now === undefined) {
    edits.push({ path, delete: true });
  } else if (isObject(was) && isObject(now)) {
    for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) diffInto([...path, key], was[key], now[key], edits);
  } else if (Array.isArray(was) && Array.isArray(now)) {
    const shared = Math.min(was.length, now.length);
    for (let i = 0; i < shared; i++) diffInto([...path, i], was[i], now[i], edits);
    for (let i = was.length - 1; i >= now.length; i--) edits.push({ path: [...path, i], delete: true });
    for (let i = was.length; i < now.length; i++) edits.push({ path: [...path, i], value: now[i] });
  } else {
    edits.push({ path, value: now });
  }
}
