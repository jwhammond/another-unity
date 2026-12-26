// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `npm run editor:new -- <id>`: a new game under games/<id> that plays as it is, with a click scene (ship.bridge), a walkable one
 * (away.landing, where it starts) and the example crew (art/characters) as its away team: with their cards, when
 * `npm run characters -- render` has made them.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import { applyCast, exampleCrew, haveCards, RENDERS_DIR } from '@another-unity/characters/cast';
import { newGameIdProblem } from '@another-unity/engine/gameId';
import { buildScene, type SceneDraft } from '../src/model/scene';
import { openGame } from '../src/server/gameApi';

const BRIDGE: SceneDraft = { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: {}, hotspots: [] };
const LANDING: SceneDraft = {
  id: 'away.landing',
  world: 'away',
  kind: 'walkable',
  scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
  // (arrival.1 and arrival.2 are the second's and third's places in the team, beside the first's)
  entries: { arrival: { x: 320, y: 400 }, 'arrival.1': { x: 380, y: 400 }, 'arrival.2': { x: 260, y: 400 } },
  hotspots: [],
};

/**
 * Writes games/<id>'s files and returns their paths within it. Their room models are built when the game is next opened. The crew's
 * cards are copied from `renders` (art/characters/renders) when all of them are there.
 */
export function newGame(repo: string, id: string, renders: string = RENDERS_DIR): string[] {
  const crew = exampleCrew();
  const problem = newGameIdProblem(id);
  if (problem) throw new Error(problem);
  const dir = resolve(repo, 'games', id);
  if (existsSync(dir)) throw new Error(`games/${id} already exists`);

  const files: Record<string, string> = {
    'game.yaml': stringify({
      id,
      public: true,
      start: { screen: LANDING.id, entrance: 'arrival', awayTeam: crew.map(c => c.id), leader: crew[0]!.id },
    }),
    'flags.yaml': '{}\n',
    'presentation.yaml': '{}\n',
    // (each speaker's byte in voice file names)
    'voices.yaml': stringify({ speakers: Object.fromEntries(crew.map((c, i) => [c.id, i.toString(16).padStart(2, '0')])), other: 'ff', lines: {} }),
    'editor.yaml': 'layout: {}\n',
    // (the media is too big for git)
    '.gitignore': '/art/\n/audio/\n/models/\n/movies/\n/space/\n',
  };
  for (const c of crew) files[`objects/crew/${c.id}.yaml`] = stringify({ id: c.id, name: c.name, screen: null, crew: true });
  for (const draft of [BRIDGE, LANDING]) {
    const { screen, room } = buildScene(draft);
    const path = draft.id.replace('.', '/');
    files[`screens/${path}.yaml`] = stringify(screen);
    files[`rooms/${path}.json`] = `${JSON.stringify(room, null, 2)}\n`;
  }

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const ids = crew.map(c => c.id);
  const cards = haveCards(renders, ids) ? applyCast(dir, Object.fromEntries(ids.map(c => [c, c])), renders).filter(p => p !== 'presentation.yaml') : [];
  return [...Object.keys(files), ...cards];
}

async function main(id: string | undefined): Promise<void> {
  if (!id) throw new Error('usage: npm run editor:new -- <id>');
  const repo = fileURLToPath(new URL('../../..', import.meta.url));
  const written = newGame(repo, id);
  // (opening the game builds its rooms' models)
  const models = await openGame(repo, id).ready;
  for (const path of [...written, ...models]) console.log(`games/${id}/${path}`);
  if (!written.some(p => p.startsWith('art/cards/'))) console.log('the crew are capsules until their cards are made: npm run characters -- render, then npm run characters -- apply ' + id);
  console.log(`play it: npm run dev, then http://localhost:5173/?game=${id}&dev`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((e: unknown) => {
    console.error(`editor:new: ${(e as Error).message}`);
    process.exit(1);
  });
}
