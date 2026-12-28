// SPDX-License-Identifier: GPL-3.0-or-later
/** Values set in presentation.yaml, keeping the rest of the file: pure, so the model and the checks can use it. */
import { isMap, parseDocument } from 'yaml';

/** A value set in presentation.yaml (a YamlEdit). */
export interface PresentationEdit { path: string[]; value: string }

/**
 * presentation.yaml (its text, or undefined without one) with the edit made, art.rooms made if it isn't there, and the
 * maps on the way to it that the edit made, or that were empty, in block style (the new game's `{}` would otherwise keep the
 * whole file on one line); a map with something in it written in flow style stays so.
 */
export function presentationText(text: string | undefined, edit: PresentationEdit): string {
  const doc = parseDocument(text ?? '');
  if (doc.errors.length > 0) throw doc.errors[0];
  const prefixes = edit.path.map((_, i) => edit.path.slice(0, i));
  const keepFlow = prefixes.map(p => {
    const map = doc.getIn(p, true);
    return isMap(map) && map.flow === true && map.items.length > 0;
  });
  doc.setIn(edit.path, edit.value);
  prefixes.forEach((p, i) => {
    const map = doc.getIn(p, true);
    if (isMap(map) && !keepFlow[i]) map.flow = false;
  });
  return doc.toString({ lineWidth: 0 });
}
