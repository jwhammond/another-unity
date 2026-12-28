// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * How a scene is drawn (Plan 45), as presentation.yaml's art.rooms.<scene> names it: the filter it is seen through, and the
 * picture its doors transition closes over the view (its left half the left door, its right half the right).
 */
import { isMap } from 'yaml';
import { SCENE_FILTERS, type SceneFilter } from '@another-unity/engine/view/package';
import { presentationText } from '../model/presentation';
import { readYaml } from '../model/yamlEdit';

export interface SceneLook {
  filter: SceneFilter;
  doorPanel: string | undefined;
}

/** The scene's look in the parsed presentation.yaml: a filter it doesn't name (or the game doesn't take) is none. */
export function sceneLook(presentation: unknown, scene: string): SceneLook {
  const rooms = (presentation as { art?: { rooms?: unknown } } | undefined)?.art?.rooms;
  const room = rooms && typeof rooms === 'object' && Object.hasOwn(rooms, scene) ? (rooms as Record<string, unknown>)[scene] : undefined;
  const { filter, doorPanel } = (room && typeof room === 'object' ? room : {}) as { filter?: unknown; doorPanel?: unknown };
  return {
    filter: (SCENE_FILTERS as readonly unknown[]).includes(filter) ? (filter as SceneFilter) : 'none',
    doorPanel: typeof doorPanel === 'string' ? doorPanel : undefined,
  };
}

/**
 * presentation.yaml (its text, or undefined without one) with the scene's filter set; `none`, the default, takes the key out,
 * and the scene's entry, art.rooms and art if that leaves them empty (setting a filter makes them when they aren't there, so a
 * filter set then taken out leaves the file as it was). The rest of the file, its comments included, stays as it is.
 */
export function filterText(text: string | undefined, scene: string, filter: SceneFilter): string {
  const path = ['art', 'rooms', scene];
  if (filter !== 'none') return presentationText(text, { path: [...path, 'filter'], value: filter });
  const doc = readYaml(text ?? '');
  if (!doc.hasIn([...path, 'filter'])) return text ?? '';
  doc.deleteIn([...path, 'filter']);
  for (let i = path.length; i > 0; i--) {
    const map = doc.getIn(path.slice(0, i), true);
    if (!isMap(map) || map.items.length > 0) break;
    doc.deleteIn(path.slice(0, i));
  }
  return doc.toString({ lineWidth: 0 });
}
