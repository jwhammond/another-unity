// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The dev server's game API (spec §5.1): GET /api/game, POST /api/save {changes}, POST /api/import?path=… (the raw file).
 * Dev only (`apply: 'serve'`): no build has a way to write the game.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { openGame } from './gameApi';

function body(req: IncomingMessage): Promise<Buffer> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => done(Buffer.concat(chunks)));
    req.on('error', fail);
  });
}

function reply(res: ServerResponse, status: number, value: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(value));
}

/** Hosts the API answers on: loopback, plus whatever the dev server was told to allow (Vite's `server.allowedHosts`). */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function hostAllowed(host: string | undefined, allowed: string[] | true | undefined): boolean {
  if (!host) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  if (LOOPBACK.has(hostname) || allowed === true) return true;
  // (as Vite reads the list: a leading '.' allows the domain and its subdomains)
  return (allowed ?? []).some(a => a === hostname || (a.startsWith('.') && (a.slice(1) === hostname || hostname.endsWith(a))));
}

/**
 * Why a request may not read or write the game, or undefined. A page on another site is refused by its Origin; a page that
 * reaches the server through a rebound DNS name (its Origin matching its Host) is refused by its Host. Vite's own host check
 * runs only after this middleware, so it can't be relied on here.
 */
function refusal(req: IncomingMessage, allowed: string[] | true | undefined): string | undefined {
  if (!hostAllowed(req.headers.host, allowed)) return `requests to host ${JSON.stringify(req.headers.host ?? '')} are refused`;
  const origin = req.headers.origin;
  if (!origin) return undefined;
  try {
    if (new URL(origin).host === req.headers.host) return undefined;
  } catch {
    // (refused below)
  }
  return 'requests from other sites are refused';
}

/** Serves games/<game> under repo; opening it (and so refusing games/unity) happens when the dev server starts. */
export function gameApi(opts: { repo: string; game: string }): Plugin {
  return {
    name: 'au-editor-game-api',
    apply: 'serve',
    configureServer(server) {
      const game = openGame(opts.repo, opts.game);
      const log = server.config.logger;
      game.ready.then(
        built => { if (built.length > 0) log.info(`[editor] built ${built.join(', ')}`); },
        (e: Error) => log.error(`[editor] building the rooms failed: ${e.message}`),
      );
      server.middlewares.use('/api', (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://editor');
        const route = `${req.method} ${url.pathname}`;
        if (route !== 'GET /game' && route !== 'POST /save' && route !== 'POST /import') return next();
        const refused = refusal(req, server.config.server.allowedHosts);
        if (refused) return reply(res, 403, { ok: false, problems: [refused] });
        (async () => {
          if (route === 'GET /game') return reply(res, 200, game.load());
          if (route === 'POST /save') {
            let changes: unknown;
            try {
              changes = (JSON.parse((await body(req)).toString('utf8')) as { changes?: unknown }).changes;
            } catch {
              return reply(res, 400, { ok: false, status: 400, problems: ['the body is not JSON'] });
            }
            const result = await game.save(changes as Parameters<typeof game.save>[0]);
            return reply(res, result.ok ? 200 : result.status, result);
          }
          const result = game.importMedia(url.searchParams.get('path') ?? '', new Uint8Array(await body(req)));
          return reply(res, result.ok ? 200 : 400, result.ok ? { ok: true, problems: [] } : result);
        })().catch((e: Error) => {
          log.error(`[editor] ${route}: ${e.stack ?? e.message}`);
          reply(res, 500, { ok: false, problems: [e.message] });
        });
      });
    },
  };
}
