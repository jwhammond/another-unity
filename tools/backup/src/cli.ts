// SPDX-License-Identifier: GPL-3.0-or-later
// npm run backup [-- --with-runs | --check | --restore <dir> [--target local|r2]]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runBackup } from './run';

const code = runBackup(process.argv.slice(2), process.env, {
  run: (cmd, args, env) => {
    const r = spawnSync(cmd, args, { stdio: 'inherit', env: env as NodeJS.ProcessEnv });
    if (r.error) {
      console.error(`could not run ${cmd}: ${(r.error as NodeJS.ErrnoException).code ?? 'error'}`);
      return 1;
    }
    return r.status ?? 1;
  },
  mkdir: (d) => mkdirSync(d, { recursive: true }),
  log: (l) => console.log(l),
  games: (repo) => {
    const dir = join(repo, 'games');
    if (!existsSync(dir)) return {};
    const ids = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    return Object.fromEntries(ids.map((id) => [id, readdirSync(join(dir, id))]));
  },
});
process.exit(code);
