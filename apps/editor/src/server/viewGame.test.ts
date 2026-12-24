// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { viewGameDir, viewGameMedia } from './viewGame';

let repo = '';
/** A repo with games/unity (a picture, a screen) and the given files under games/ ('->' makes a link to the path after it). */
function fixture(files: Record<string, string>): string {
  repo = mkdtempSync(join(tmpdir(), 'au-viewgame-'));
  const all = { 'unity/game.yaml': 'id: unity\n', 'unity/art/rooms/a/plate.png': 'png', 'unity/screens/a/b.yaml': 'id: a.b\n', ...files };
  for (const [path, text] of Object.entries(all)) {
    const at = join(repo, 'games', path);
    mkdirSync(dirname(at), { recursive: true });
    if (text.startsWith('->')) symlinkSync(text.slice(2), at);
    else writeFileSync(at, text);
  }
  return repo;
}
afterEach(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
  repo = '';
});

const PUBLIC = 'id: mine\npublic: true\n';

describe('the game the view build may show', () => {
  it('takes a public game, and refuses one that is not public, unity or a missing one', () => {
    fixture({ 'mine/game.yaml': PUBLIC, 'shy/game.yaml': 'id: shy\n' });
    expect(viewGameDir(repo, 'mine')).toBe(join(repo, 'games', 'mine'));
    expect(() => viewGameDir(repo, 'shy')).toThrow('games/shy is not public');
    expect(() => viewGameDir(repo, 'unity')).toThrow('never shows games/unity');
    expect(() => viewGameDir(repo, 'gone')).toThrow('no game at games/gone');
  });

  it('refuses a game that is a link to games/unity', () => {
    fixture({ 'alias': '->unity' });
    expect(() => viewGameDir(repo, 'alias')).toThrow("games/alias is games/unity's, through a link");
  });

  it('refuses a game whose art, voices or files reach into games/unity through a link', () => {
    fixture({
      'art/game.yaml': PUBLIC, 'art/art': '->../unity/art',
      'voice/game.yaml': PUBLIC, 'voice/audio/voice': '->../../unity/art',
      'deep/game.yaml': PUBLIC, 'deep/screens/a/b.yaml': '->../../../unity/screens/a/b.yaml',
    });
    expect(() => viewGameDir(repo, 'art')).toThrow("games/art/art is games/unity's, through a link");
    expect(() => viewGameDir(repo, 'voice')).toThrow("games/voice/audio/voice is games/unity's, through a link");
    expect(() => viewGameDir(repo, 'deep')).toThrow("games/deep/screens/a/b.yaml is games/unity's, through a link");
  });

  it("isn't fooled by a link that spells unity in another case, on a disk that doesn't mind case", ({ skip }) => {
    fixture({ 'mine/game.yaml': PUBLIC, 'mine/art': '->../Unity/art', 'alias': '->UNITY' });
    if (!existsSync(join(repo, 'games', 'UNITY'))) skip();
    expect(() => viewGameDir(repo, 'mine')).toThrow("games/mine/art is games/unity's, through a link");
    expect(() => viewGameDir(repo, 'alias')).toThrow("games/alias is games/unity's, through a link");
  });

  it('lists the names of the pictures and voice files, as the dev server does', () => {
    fixture({ 'mine/game.yaml': PUBLIC, 'mine/art/rooms/a/plate.png': 'p', 'mine/art/rooms/a/old.gif': 'g', 'mine/audio/voice/v01.opus': 'o', 'mine/audio/music/m.opus': 'm', 'mine/art/.hidden.png': 'h' });
    expect(viewGameMedia(viewGameDir(repo, 'mine'))).toEqual(['art/rooms/a/old.gif', 'art/rooms/a/plate.png', 'audio/voice/v01.opus']);
  });
});
