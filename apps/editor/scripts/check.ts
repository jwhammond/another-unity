// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `npm run editor:check -- <id>`: what is wrong with games/<id>; exits 1 if anything is an error. It only reads the game's
 * files (it builds no models): a CI checkout stays as it was.
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { ContentError, parseGame } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import { checkGame, type Problem } from '../src/model/checks';
import { objectPaths } from '../src/model/items';
import { openGame, roomProblem, viewFileProblems } from '../src/server/gameApi';

function line({ severity, screen, object, conversation, message }: Problem): string {
  const where = object ?? screen ?? conversation;
  return `${severity}: ${where ? `${where}: ` : ''}${message}`;
}

/**
 * Each problem with games/<id> as a line ('error: …' or 'warning: …'), and how many are errors: as a save refuses them, each
 * room file that isn't JSON or that greybox can't build, a presentation.yaml or voices.yaml the game app couldn't read, the
 * engine's parse of the YAML; then (if it reads) the editor's checks of the whole game.
 */
export function check(repo: string, id: string): { lines: string[]; errors: number } {
  const { files, media } = openGame(repo, id, { build: false }).load();
  const lines: string[] = [];
  const rooms: Record<string, RoomFile> = {};
  for (const f of files.filter(f => f.path.endsWith('.json'))) {
    const problem = roomProblem(f.path, f.text);
    if (problem) lines.push(`error: ${problem}`);
    else {
      const room = JSON.parse(f.text) as RoomFile;
      rooms[room.screen] = room;
    }
  }
  const yaml = files.filter(f => f.path.endsWith('.yaml'));
  let presentation: unknown = {};
  for (const f of yaml) {
    const problems = viewFileProblems(f.path, f.text);
    lines.push(...problems.map(p => `error: ${p}`));
    if (f.path === 'presentation.yaml' && problems.length === 0) presentation = parseYaml(f.text) ?? {};
  }
  try {
    const paths = objectPaths(new Map(yaml.map(f => [f.path, f])));
    lines.push(...checkGame(parseGame(yaml), media, rooms, presentation, paths).map(line));
  } catch (e) {
    if (!(e instanceof ContentError)) throw e;
    lines.push(...e.problems.map(p => `error: ${p}`));
  }
  return { lines, errors: lines.filter(l => l.startsWith('error: ')).length };
}

function main(id: string | undefined): void {
  if (!id) throw new Error('usage: npm run editor:check -- <id>');
  const { lines, errors } = check(fileURLToPath(new URL('../../..', import.meta.url)), id);
  for (const l of lines) console.log(l);
  console.log(`games/${id}: ${errors} error(s), ${lines.length - errors} warning(s)`);
  if (errors > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv[2]);
  } catch (e) {
    console.error(`editor:check: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
