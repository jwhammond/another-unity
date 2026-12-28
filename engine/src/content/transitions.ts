// SPDX-License-Identifier: GPL-3.0-or-later
import type { GameContent } from './types';

const named = new WeakMap<GameContent, boolean>();

/**
 * Whether a game's content names a transition other than a cut on any screen effect (Plan 45), wherever the effect is: the rules, the
 * triggers, the conversations, the advice, the screens' startups and the cutscenes (the ship's data is not walked). Worked out once a content.
 */
export function namesTransitions(content: GameContent): boolean {
  let found = named.get(content);
  if (found === undefined) {
    const { objects, triggers, conversations, advice, screens, cutscenes } = content;
    found = namesIn([objects, triggers, conversations, advice, screens, cutscenes], new Set());
    named.set(content, found);
  }
  return found;
}

function namesIn(node: unknown, seen: Set<object>): boolean {
  if (node === null || typeof node !== 'object' || ArrayBuffer.isView(node) || seen.has(node)) return false;
  seen.add(node);
  // (a screen effect's `screen` is an object; an object's own `screen` is the id of the one it is on)
  const screen = (node as { screen?: unknown }).screen;
  if (screen !== null && typeof screen === 'object' && 'transition' in screen && screen.transition !== undefined && screen.transition !== 'cut') return true;
  return Object.values(node).some(v => namesIn(v, seen));
}
