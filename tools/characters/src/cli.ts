// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `npm run characters -- <command>`: the example crew's cards (art/characters/README.md).
 *
 *   setup                      install Blender's MPFB extension and MakeHuman's CC0 assets (once)
 *   render [id...]             render the characters (all by default) with Blender and pack their cards into art/characters/renders/
 *   comfy [id...]              write each strip flattened onto grey, for art/workflows/character-strip-i2i.json, to renders/<id>/comfy/
 *   restyle <id> <dir>         repack a card with the restyled strips in <dir> (ComfyUI's output, named <anything>_<anim>_<n>_.png or <anim>.png)
 *   apply <game> [crew=character...]  put cards into games/<game> (each crew member's own card by default)
 *   sheet [id...]              a contact sheet of each card's frames: renders/<id>/sheet.png
 *   new <path/id.yaml>         a new character file from the template, every field explained
 *   lookbook <dir> [look...] [--force]  every character file in <dir> standing in each look (lit toon comic retro afu): <dir>/lookbook.png
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyCast, cardDir, RENDERS_DIR } from './cast';
import { blank, decodePng, encodePng, flatten, strip, withShadow, type Rgba } from './pack';
import { LOOKBOOK_LOOKS, lookbook, newCharacter, type LookbookLook } from './lookbook';
import { comfyInputs, frameReader, packCard, renderFrames, finishOf, writeCard, writeExtras } from './render';
import { setup } from './setup';
import { CAST_DIR, jobsFor, loadAll, loadCast, RENDER, withStride, type AnimJob, type Character } from './spec';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));

/** The named characters (any set's), or with none the example crew; `<set>/` names a whole set (art/characters/<set>/). */
function pick(ids: string[]): Character[] {
  const dir = fileURLToPath(CAST_DIR);
  if (ids.length === 0) return loadCast(dir);
  const cast = loadAll(dir);
  ids = ids.flatMap(id => (id.endsWith('/') ? loadCast(join(dir, id)).map(c => c.id) : [id]));
  return ids.map(id => {
    const c = cast.find(x => x.id === id);
    if (!c) throw new Error(`no character ${id} in art/characters (there are ${cast.map(x => x.id).join(', ')})`);
    return c;
  });
}

const framesDir = (id: string) => join(RENDERS_DIR, id, 'frames');
const read = (p: string) => new Uint8Array(readFileSync(p));

/** A character's jobs as its last render timed them: a walk's delays by the stride figure.py measured. */
function renderedJobs(c: Character): AnimJob[] {
  const done = join(framesDir(c.id), 'done.json');
  const strides = existsSync(done) ? (JSON.parse(readFileSync(done, 'utf8')) as { walkStride?: number; runStride?: number }) : {};
  return withStride(jobsFor(c), strides.walkStride, strides.runStride);
}

/** A restyled strip's anim from its file name: `<anim>.png`, or ComfyUI's `<prefix>_<anim>_00001_.png`. */
export function styledAnim(file: string): number | undefined {
  const m = /^(?:.*_)?(\d+)(?:_\d+_?)?\.png$/.exec(file);
  return m ? Number(m[1]) : undefined;
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'setup':
      await setup();
      return;
    case 'render': {
      for (const c of pick(rest)) {
        const t0 = Date.now();
        await renderFrames(c, framesDir(c.id));
        const jobs = renderedJobs(c);
        await writeCard(cardDir(RENDERS_DIR, c.id), packCard(frameReader(framesDir(c.id), read, finishOf(c, framesDir(c.id), jobs, read)), jobs), jobs);
        await writeExtras(framesDir(c.id), cardDir(RENDERS_DIR, c.id));
        console.log(`${c.id}: ${jobs.reduce((n, j) => n + j.frames, 0)} frames, ${jobs.length} strips in ${((Date.now() - t0) / 1000).toFixed(1)} s -> ${cardDir(RENDERS_DIR, c.id)}`);
      }
      return;
    }
    case 'comfy': {
      for (const c of pick(rest)) {
        const jobs = jobsFor(c);
        const out = join(RENDERS_DIR, c.id, 'comfy');
        mkdirSync(out, { recursive: true });
        for (const [anim, img] of comfyInputs(frameReader(framesDir(c.id), read), jobs)) writeFileSync(join(out, `${c.id}_${anim}.png`), encodePng(img));
        console.log(`${c.id}: ${jobs.length} strips -> ${out}`);
      }
      return;
    }
    case 'restyle': {
      const [id, dir] = rest;
      if (!id || !dir) throw new Error('usage: restyle <id> <dir>');
      const [c] = pick([id]);
      const jobs = renderedJobs(c!);
      const styled = new Map<number, Rgba>();
      for (const f of readdirSync(dir).sort()) {
        const anim = styledAnim(f);
        if (anim !== undefined && jobs.some(j => j.anim === anim)) styled.set(anim, decodePng(read(join(dir, f))));
      }
      if (styled.size === 0) throw new Error(`no restyled strips in ${dir}`);
      await writeCard(cardDir(RENDERS_DIR, c!.id), packCard(frameReader(framesDir(c!.id), read, finishOf(c!, framesDir(c!.id), jobs, read)), jobs, styled), jobs);
      console.log(`${c!.id}: ${styled.size} of ${jobs.length} strips restyled; the rest as rendered`);
      return;
    }
    case 'apply': {
      const [game, ...pairs] = rest;
      if (!game) throw new Error('usage: apply <game> [crew=character...]');
      if (game === 'unity') throw new Error('the example crew is for the new game, never games/unity');
      const dir = resolve(REPO, 'games', game);
      if (!existsSync(join(dir, 'game.yaml'))) throw new Error(`no game at games/${game}`);
      const crew = pairs.length > 0
        ? Object.fromEntries(pairs.map(p => { const [k, v] = p.split('='); if (!k || !v) throw new Error(`${p}: crew=character`); return [k, v]; }))
        : Object.fromEntries(pick([]).filter(c => existsSync(join(dir, 'objects/crew', `${c.id}.yaml`))).map(c => [c.id, c.id]));
      if (Object.keys(crew).length === 0) throw new Error(`games/${game} has none of the example crew: name them, crew=character`);
      for (const p of applyCast(dir, crew)) console.log(`games/${game}/${p}`);
      return;
    }
    case 'sheet': {
      for (const c of pick(rest)) {
        const frame = frameReader(framesDir(c.id), read, finishOf(c, framesDir(c.id), jobsFor(c), read));
        const rows = jobsFor(c).map(j => strip(Array.from({ length: j.frames }, (_, i) => withShadow(frame(j.anim, i), [0.5, RENDER.feet])), 8));
        const width = Math.max(...rows.map(r => r.width));
        const sheet = blank(width, rows.reduce((h, r) => h + r.height, 0));
        let y = 0;
        for (const r of rows) {
          for (let yy = 0; yy < r.height; yy++) sheet.data.set(r.data.subarray(yy * r.width * 4, (yy + 1) * r.width * 4), ((y + yy) * width) * 4);
          y += r.height;
        }
        const out = join(RENDERS_DIR, c.id, 'sheet.png');
        writeFileSync(out, encodePng(flatten(sheet, [107, 122, 104])));
        console.log(out);
      }
      return;
    }
    case 'new': {
      const [path] = rest;
      if (!path) throw new Error('usage: new <path/id.yaml>');
      console.log(newCharacter(resolve(process.env.INIT_CWD ?? process.cwd(), path)));
      return;
    }
    case 'lookbook': {
      const args = rest.filter(a => a !== '--force');
      const [dir, ...looks] = args;
      if (!dir) throw new Error(`usage: lookbook <dir> [${LOOKBOOK_LOOKS.join('|')}...] [--force]`);
      const bad = looks.filter(l => !(LOOKBOOK_LOOKS as readonly string[]).includes(l));
      if (bad.length) throw new Error(`no look ${bad.join(', ')} (there are ${LOOKBOOK_LOOKS.join(', ')})`);
      const out = await lookbook(resolve(process.env.INIT_CWD ?? process.cwd(), dir), {
        looks: looks.length ? (looks as LookbookLook[]) : LOOKBOOK_LOOKS, force: rest.includes('--force'), log: console.log,
      });
      console.log(out);
      return;
    }
    default:
      throw new Error('usage: npm run characters -- setup|render|comfy|restyle|apply|sheet|new|lookbook (art/characters/README.md)');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`characters: ${(e as Error).message}`);
    process.exit(1);
  });
}
