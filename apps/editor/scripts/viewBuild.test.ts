// SPDX-License-Identifier: GPL-3.0-or-later
// The editor's view-only build (VITE_EDITOR_VIEW=1), which the deploy puts at /design: what it refuses and what its output holds.
// Each case runs the real build (vite.config.ts) on a game made under games/ for the test.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { checkNames, checkText } from '../../web/scripts/deploy/check';
import { newGame } from './newGame';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const editor = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = `view-test-${process.pid}`;
const PRIVATE = `view-test-private-${process.pid}`;
/** A 1×1 PNG: the scene's picture. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function viewBuild(game: string, outDir: string): { status: number | null; output: string } {
  // (with NODE_ENV=development, as a shell might have it: the build must make a production bundle all the same, with no source paths)
  const r = spawnSync('npx', ['vite', 'build', '--outDir', outDir], {
    cwd: editor,
    env: { ...process.env, NODE_ENV: 'development', AU_EDITOR_GAME: game, VITE_EDITOR_VIEW: '1' },
    encoding: 'utf8',
  });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

/** The test's own temporary folder: the builds' outputs. */
let scratch = '';
let out = '';
let built: { status: number | null; output: string };
/** A new empty output folder under scratch. */
const outDir = (name: string) => join(scratch, name);

/** Takes out what the test made, whether or not it got far. */
function cleanUp() {
  for (const id of [PUBLIC, PRIVATE]) rmSync(join(repo, 'games', id), { recursive: true, force: true });
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}

beforeAll(() => {
  try {
    newGame(repo, PUBLIC);
    const dir = join(repo, 'games', PUBLIC);
    // (a picture: under art/ (bundled) and named in presentation.yaml, and a voice file, whose name the view has and whose bytes it leaves out)
    mkdirSync(join(dir, 'art/rooms/away/landing'), { recursive: true });
    writeFileSync(join(dir, 'art/rooms/away/landing/plate.png'), PNG);
    mkdirSync(join(dir, 'audio/voice'), { recursive: true });
    writeFileSync(join(dir, 'audio/voice/v00000001.opus'), Buffer.alloc(8192, 1));
    // (an item with an icon, for the Items tab)
    mkdirSync(join(dir, 'objects/items'), { recursive: true });
    writeFileSync(join(dir, 'objects/items/rod.yaml'), stringify({ id: 'rod', name: 'Isolinear rod', screen: null }));
    mkdirSync(join(dir, 'art/items/rod'), { recursive: true });
    writeFileSync(join(dir, 'art/items/rod/icon.png'), PNG);
    writeFileSync(join(dir, 'presentation.yaml'), stringify({
      art: { rooms: { 'away.landing': { plate: 'art/rooms/away/landing/plate.png' } }, icons: { rod: 'art/items/rod/icon.png' } },
    }));
    // (a conversation with a voiced line)
    mkdirSync(join(dir, 'conversations'), { recursive: true });
    writeFileSync(join(dir, 'conversations/hello.yaml'), stringify({
      id: 'hello',
      responses: [{ situation: 1, key: 1, text: 'Report.', state: 'enabled', who: ['captain'], voice: 'v00000001' }],
    }));

    newGame(repo, PRIVATE);
    const game = parse(readFileSync(join(repo, 'games', PRIVATE, 'game.yaml'), 'utf8')) as Record<string, unknown>;
    delete game.public;
    writeFileSync(join(repo, 'games', PRIVATE, 'game.yaml'), stringify(game));

    scratch = mkdtempSync(join(tmpdir(), 'au-view-'));
    out = outDir('out');
    built = viewBuild(PUBLIC, out);
  } catch (e) {
    cleanUp();
    throw e;
  }
}, 180_000);

afterAll(cleanUp);

describe('the view build', () => {
  it('view build refuses a game without public: true', () => {
    const r = viewBuild(PRIVATE, outDir('private'));
    expect(r.status).not.toBe(0);
    expect(r.output).toContain(`games/${PRIVATE} is not public`);
  }, 60_000);

  it('view build refuses unity', () => {
    const r = viewBuild('unity', outDir('unity'));
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('the view build never shows games/unity');
  }, 60_000);

  it('view build refuses a missing game', () => {
    const r = viewBuild(`view-test-missing-${process.pid}`, outDir('missing'));
    expect(r.status).not.toBe(0);
    expect(r.output).toContain(`no game at games/view-test-missing-${process.pid}`);
  }, 60_000);

  it("builds the page under /design/, with the game, its pictures and its voice files' names but not their bytes", () => {
    expect(built.status, built.output).toBe(0);
    const files = filesUnder(out).map(f => relative(out, f));
    const index = readFileSync(join(out, 'index.html'), 'utf8');
    expect(index).toMatch(/src="\/design\/assets\/index-[\w-]+\.js"/);
    const code = files.filter(f => f.endsWith('.js')).map(f => readFileSync(join(out, f), 'utf8')).join('\n');
    // (the game's files, bundled: its id and its start scene)
    expect(code).toContain(PUBLIC);
    expect(code).toContain('away.landing');
    // (the picture, as an asset or (small) a data: URL, under its path in the game)
    expect(code).toContain('art/rooms/away/landing/plate.png');
    // (the voice file's name, so the dialogue's Voices count it as recorded, and not its bytes)
    expect(code).toContain('audio/voice/v00000001.opus');
    expect(files.some(f => f.endsWith('.opus'))).toBe(false);
  });

  it("bundles the items and their icons, for the Items tab", () => {
    expect(built.status, built.output).toBe(0);
    const code = filesUnder(out).filter(f => f.endsWith('.js')).map(f => readFileSync(f, 'utf8')).join('\n');
    expect(code).toContain('Isolinear rod');
    expect(code).toContain('art/items/rod/icon.png');
  });

  it('view output contains no "/api/" string', () => {
    expect(built.status, built.output).toBe(0);
    for (const f of filesUnder(out)) expect(readFileSync(f, 'utf8').includes('/api/'), relative(out, f)).toBe(false);
  });

  it('view output contains no "games/unity" path', () => {
    expect(built.status, built.output).toBe(0);
    for (const f of filesUnder(out)) expect(readFileSync(f, 'utf8').includes('games/unity'), relative(out, f)).toBe(false);
  });

  it('passes the deploy checks on names and text (no source maps, raw yaml, local paths or dev hooks), whatever NODE_ENV says', () => {
    expect(built.status, built.output).toBe(0);
    expect(readFileSync(join(out, filesUnder(out).map(f => relative(out, f)).find(f => /^assets\/index-.*\.js$/.test(f))!), 'utf8')).not.toContain(repo);
    const files = filesUnder(out).map(f => ({ path: `design/${relative(out, f)}`, size: statSync(f).size }));
    expect(checkNames(files)).toEqual([]);
    for (const f of files.filter(f => /\.(m?js|css|html?|json|svg)$/.test(f.path))) {
      expect(checkText(f.path, readFileSync(join(out, f.path.slice('design/'.length)), 'utf8'))).toEqual([]);
    }
  });
});
