// SPDX-License-Identifier: GPL-3.0-or-later
import { packageFromGlobs, type GamePackage } from '@another-unity/engine/web';
import { contentChanged } from '../hot';

// (every game under games/ but unity, which unity.ts loads. A deploy build never loads this module: gamePlugin.ts stubs it, as
// Vite would otherwise emit these games' media)
const yaml = import.meta.glob<string>(['../../../../games/*/**/*.yaml', '!../../../../games/unity/**'], { query: '?raw', import: 'default', eager: true });
const assets = import.meta.glob<string>(['../../../../games/*/{art,audio,models,movies,space}/**/*', '!../../../../games/unity/**'], { query: '?url', import: 'default', eager: true });

/** The game last loaded: the one a hot reload builds again. */
let loaded: string | undefined;

export function devPackage(id: string): GamePackage {
  loaded = id;
  return packageFromGlobs({ id, base: `../../../../games/${id}/`, yaml, assets });
}

if (import.meta.hot) {
  import.meta.hot.accept(next => {
    const fresh = (next as { devPackage?: (id: string) => GamePackage } | undefined)?.devPackage;
    const id = loaded;
    if (fresh && id !== undefined) contentChanged(() => fresh(id));
  });
}
