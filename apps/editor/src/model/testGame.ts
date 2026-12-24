// SPDX-License-Identifier: GPL-3.0-or-later
/** Small games for the model's tests. */
import type { ConversationDef, GameContent, ObjectDef, ResponseDef, RuleGroup, ScreenDef } from '@another-unity/engine';

export const screen = (id: string, markers: string[] = ['arrival']): ScreenDef => ({
  id,
  world: id.split('.')[0],
  markers: Object.fromEntries(markers.map(m => [m, { x: 0, z: 0 }])),
});

export const object = (id: string, on: string | null, use: RuleGroup[] = [], more: Partial<ObjectDef> = {}): ObjectDef =>
  ({ id, name: id, screen: on, ...(use.length ? { on: { use } } : {}), ...more });

export const exit = (to: string, entrance = 'arrival', flag?: string): RuleGroup =>
  ({ ...(flag ? { when: { flags: [{ flag, is: true }] } } : {}), do: [{ screen: { to, entrance } }] });

export const beam = (to: string, entrance = 'arrival'): RuleGroup =>
  ({ do: [{ react: { who: 'team', do: { beamTo: { screen: to, entrance } } } }] });

export const choice = (situation: number, key: number, more: Partial<ResponseDef> = {}): ResponseDef =>
  ({ situation, key, text: 'Hello.', state: 'enabled', who: ['$anyone'], ...more });

export const conversation = (id: string, ...responses: ResponseDef[]): ConversationDef => ({ id, responses });

/** A game starting at the first screen given. */
export function game(parts: { screens: ScreenDef[]; objects?: ObjectDef[]; conversations?: ConversationDef[]; flags?: GameContent['flags'] }): GameContent {
  const byId = <T extends { id: string }>(list: T[]) => Object.fromEntries(list.map(x => [x.id, x]));
  return {
    id: 'test',
    start: { screen: parts.screens[0].id, entrance: 'arrival', awayTeam: [], leader: 'captain' },
    screens: byId(parts.screens),
    objects: byId(parts.objects ?? []),
    triggers: [],
    rules: { items: {}, lines: {} },
    conversations: byId(parts.conversations ?? []),
    advice: {},
    flags: parts.flags ?? {},
  };
}
