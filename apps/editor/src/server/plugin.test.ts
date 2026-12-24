// SPDX-License-Identifier: GPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gameApi } from './plugin';

const PORT = 5291;
const GAME = {
  'game.yaml': 'id: demo\nstart: { screen: room, entrance: door, awayTeam: [picard], leader: picard }\n',
  'screens/room.yaml': 'id: room\nmarkers: { door: { x: 0, z: 0 } }\n',
  'objects/crew/picard.yaml': 'id: picard\nname: Picard\nscreen: room\ncrew: true\n',
};

let repo: string;
let server: ViteDevServer;

/** A request with exactly these headers (fetch won't send a Host of its own choosing). */
function send(method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; json: { ok: boolean; problems?: string[] } }> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: PORT, method, path, headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', fail);
    req.end(body);
  });
}

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'au-editor-plugin-'));
  for (const [path, text] of Object.entries(GAME)) {
    const file = join(repo, 'games', 'mine', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  server = await createServer({
    configFile: false, root: repo, logLevel: 'silent', plugins: [gameApi({ repo, game: 'mine' })],
    server: { port: PORT, strictPort: true, host: '127.0.0.1', hmr: false, watch: null },
  });
  await server.listen();
});

afterAll(async () => {
  await server.close();
  rmSync(repo, { recursive: true, force: true });
});

const local = `localhost:${PORT}`;

describe('the game API plugin', () => {
  it('serves a same-origin localhost request', async () => {
    const r = await send('GET', '/api/game', { Host: local, Origin: `http://${local}` });
    expect(r.status).toBe(200);
    expect((r.json as unknown as { id: string }).id).toBe('mine');
    expect((await send('GET', '/api/game', { Host: `127.0.0.1:${PORT}` })).status).toBe(200);
  });

  it('refuses a page on another site', async () => {
    const r = await send('POST', '/api/save', { Host: local, Origin: 'http://evil.example', 'Content-Type': 'application/json' }, '{"changes":[]}');
    expect(r.status).toBe(403);
    expect(r.json.problems?.join('\n')).toMatch(/other sites/);
  });

  it('refuses a host that is not loopback, even when the origin matches it (DNS rebinding)', async () => {
    const rebound = `evil.example:${PORT}`;
    for (const [method, path] of [['GET', '/api/game'], ['POST', '/api/save'], ['POST', '/api/import?path=art%2Fa.png']]) {
      const r = await send(method, path, { Host: rebound, Origin: `http://${rebound}` }, method === 'POST' ? '{}' : undefined);
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.json.problems?.join('\n')).toMatch(/evil\.example/);
    }
  });

  it('refuses a save whose body is not JSON', async () => {
    const r = await send('POST', '/api/save', { Host: local, Origin: `http://${local}` }, '{');
    expect(r.status).toBe(400);
    expect(r.json.problems).toEqual(['the body is not JSON']);
  });
});
