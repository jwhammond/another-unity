// SPDX-License-Identifier: GPL-3.0-or-later
/** The scene map's model: the game's scenes and the ways between them. */
import { cueEffect, CURRENT, SHIP, type Effect, type FlagTest, type GameContent } from '@another-unity/engine';
import { ruleGroups } from './rules';

export interface SceneNode {
  id: string;
  world: string;
  kind: 'walkable' | 'click';
  /** In the engine's pixels: 640, or more for a scene the view pans across. */
  width: number;
  /** Objects on the scene, and those of them that can be talked to. */
  hotspots: number;
  talks: number;
}

/** What a way through waits on: story flags, and items the team carries. */
export interface EdgeCondition { flags: FlagTest[]; carrying: string[] }

export interface SceneEdge {
  from: string;
  to: string;
  /** The entry point on `to`. */
  entry: string;
  /** The object whose `use` rules lead there, themselves or by a cutscene they play. */
  via: string;
  kind: 'exit' | 'beam';
  /** What guards it; null if some rule leads there unguarded. */
  condition: EdgeCondition | null;
  twoWay: boolean;
}

/** Where the editor keeps the map as it was arranged (editor.yaml's `layout`). */
export interface EditorLayout {
  positions: Record<string, { x: number; y: number }>;
  places: Record<string, { label: string; colour: string }>;
}

/** Where an effect takes the team: another screen's entry, or nowhere. */
function destination(fx: Effect, from: string): Pick<SceneEdge, 'to' | 'entry' | 'kind'> | null {
  if ('screen' in fx) {
    const { to, entrance } = fx.screen;
    return to === SHIP || to === CURRENT || entrance === undefined ? null : { to, entry: entrance, kind: 'exit' };
  }
  if ('react' in fx && typeof fx.react.do === 'object' && 'beamTo' in fx.react.do) {
    const { screen, entrance } = fx.react.do.beamTo;
    // (without a screen, or with its own, a beam stays in the scene: no connection)
    return screen === undefined || screen === from ? null : { to: screen, entry: entrance, kind: 'beam' };
  }
  return null;
}

export function sceneGraph(c: GameContent): { nodes: SceneNode[]; edges: SceneEdge[] } {
  const objects = Object.values(c.objects);
  const nodes = Object.values(c.screens).map((s): SceneNode => {
    const here = objects.filter(o => o.screen === s.id);
    return {
      id: s.id,
      world: s.world ?? c.id,
      kind: s.startup?.closeup ? 'click' : 'walkable',
      width: s.width ?? 640,
      hotspots: here.length,
      talks: here.filter(o => o.talk).length,
    };
  });

  const edges = new Map<string, SceneEdge>();
  for (const o of objects) {
    if (o.screen === null) continue;
    for (const { group, flags, carrying } of ruleGroups(o.on?.use ?? [])) {
      for (const effect of group.do) {
        // (a cutscene's cues take the team on from its own screen)
        const def = 'cutscene' in effect ? c.cutscenes?.[effect.cutscene] : undefined;
        const from = def?.screen ?? o.screen;
        for (const fx of def ? def.cues.flatMap(cue => cueEffect(cue.do) ?? []) : [effect]) {
          const d = destination(fx, from);
          if (!d) continue;
          const key = JSON.stringify([o.id, from, d.kind, d.to, d.entry]);
          const condition = flags.length + carrying.length > 0 ? { flags, carrying } : null;
          const known = edges.get(key);
          if (!known) edges.set(key, { from, ...d, via: o.id, condition, twoWay: false });
          else if (condition === null) known.condition = null;
        }
      }
    }
  }
  const list = [...edges.values()];
  for (const e of list) e.twoWay = list.some(back => back.from === e.to && back.to === e.from);
  return { nodes, edges: list };
}
