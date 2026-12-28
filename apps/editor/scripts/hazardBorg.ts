// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `npm run example:hazard-borg`: builds the Hazard Team example's generated files and media (games/hazard-borg). Its script (game.yaml,
 * objects/, conversations/, flags.yaml) is written by hand; this makes the rest, all original:
 *
 *   - the chamber's screen and room (the editor's buildScene, from the draft below), and its glTF;
 *   - the plate and the relay node's layers, rendered by art/blender/scenes/borg_chamber.py through the screen's own camera;
 *   - the away team's cards and portraits (art/characters, rendered by `npm run characters -- render security hazard-team/`), the
 *     drones' layers placed at their rows' scale, and the phaser table from the renders' measured muzzles;
 *   - the kit's icons (art/blender/props/item_icons.py: the phaser, the tricorder, the medkit, the rifle, the grenade and the baton), shown in the inventory and in a
 *     crew member's hand;
 *   - the sound effects (tools/sounds/synth.py) and every line's voice (macOS `say`, through ffmpeg).
 *
 * --force re-renders the plate and the icons; --no-voices skips the voices. The media is git-ignored, as all the new game's art and sound are.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { parse, parseDocument, stringify } from 'yaml';
import { applyCast, cardDir, RENDERS_DIR } from '@another-unity/characters/cast';
import { buildScene, type SceneDraft } from '../src/model/scene';
import { openGame } from '../src/server/gameApi';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));
const GAME = 'hazard-borg';
const DIR = join(REPO, 'games', GAME);
const SCENE_RENDERS = join(REPO, 'art/scenes/renders', GAME);
const BLENDER = process.env.BLENDER ?? '/Applications/Blender.app/Contents/MacOS/Blender';

/** The card's metres: a 2.1 m cell 200 of the scene's pixels tall at full scale (tools/characters RENDER), so the plate's camera matches the sprites. */
const SPRITE_METRES_PER_PIXEL = 2.1 / 200;

/** The away team: crew id → the character whose card it wears (art/characters). */
const TEAM: Record<string, string> = { teague: 'security', kesh: 'kesh', voss: 'voss', okafor: 'okafor' };

/** The drones: where each stands (its feet, in the scene's pixels), the card it wears, and the animation it starts on. */
const DRONES = [
  { id: 'borg1', card: 'drone', feet: [135, 315], anim: 6 },
  { id: 'borg2', card: 'drone-big', feet: [531, 333], anim: 6 },
  { id: 'borg3', card: 'drone', feet: [418, 306], anim: 0 },
] as const;

/** The relay node, in the plate's metres (the camera at x 0, looking down +y): borg_chamber.py's `node`. */
const NODE = { x: 0.6, d: 12, height: 2.4, radius: 0.45 };

const DRAFT: SceneDraft = {
  id: 'away.chamber',
  world: 'away',
  kind: 'walkable',
  // (full scale on row 440, a little over half at the floor's back edge: the horizon falls near row 150)
  scale: { near: { y: 440, scale: 256 }, far: { y: 300, scale: 132 } },
  floor: [{ region: 'deck', open: true, points: [{ x: 103, y: 300 }, { x: 537, y: 300 }, { x: 620, y: 358 }, { x: 620, y: 470 }, { x: 20, y: 470 }, { x: 20, y: 358 }] }],
  entries: {
    arrival: { x: 320, y: 440 }, 'arrival.1': { x: 376, y: 448 }, 'arrival.2': { x: 264, y: 448 }, 'arrival.3': { x: 432, y: 458 },
    ...Object.fromEntries(DRONES.map(d => [`spot.${d.id}`, { x: d.feet[0], y: d.feet[1] }])),
  },
  hotspots: [
    { object: 'node', kind: 'look', rect: [322, 180, 374, 292], walkTo: { x: 348, y: 310 } },
    { object: 'alcoves', kind: 'look', rect: [0, 150, 70, 330] },
    // (a drone is picked where its body is: the middle of its card's cell, at its row's scale)
    ...DRONES.map(d => {
      const [x, y] = d.feet;
      const h = 200 * (0.885 * (y - 150)) / 256;
      return { object: d.id, kind: 'look' as const, rect: [Math.round(x - 0.16 * h), Math.round(y - 0.86 * h), Math.round(x + 0.16 * h), y] as [number, number, number, number] };
    }),
  ],
};

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(DIR, path)), { recursive: true });
  writeFileSync(join(DIR, path), text);
};
const webp = (png: string, out: string, args: string[] = ['-q', '92', '-m', '6', '-alpha_q', '100', '-exact', '-quiet']) => {
  mkdirSync(dirname(out), { recursive: true });
  execFileSync('cwebp', [...args, png, '-o', out]);
};

/** The screen and room from the draft, the director's startup, the drones' spots; returns the screen's fitted pixel metric. */
async function scene(): Promise<{ slope: number; horizonY: number }> {
  const { screen, room } = buildScene(DRAFT);
  write('screens/away/chamber.yaml', stringify({ ...screen, startup: { action: { verb: 'use', target: 'director' } } }));
  write('rooms/away/chamber.json', `${JSON.stringify(room, null, 2)}\n`);
  await openGame(REPO, GAME).ready;
  const pm = screen.pixelMetric!;
  return { slope: pm.slope, horizonY: pm.horizonY };
}

/** The plate and the node's frames (rendered once; --force again), and the node's layer: its frames cropped to their joint bounds. */
function plate(fit: { slope: number; horizonY: number }, force: boolean): Record<string, unknown> {
  if (force || !existsSync(join(SCENE_RENDERS, 'done.json'))) {
    rmSync(SCENE_RENDERS, { recursive: true, force: true });
    const params = { horizonY: fit.horizonY, slope: fit.slope, metersPerPixel: SPRITE_METRES_PER_PIXEL, size: [1280, 960], samples: 96, node: NODE };
    const r = spawnSync(BLENDER, ['-b', '--factory-startup', '-noaudio', '--python-exit-code', '1', '-P', join(REPO, 'art/blender/scenes/borg_chamber.py'), '--', '--out', SCENE_RENDERS, '--params', JSON.stringify(params)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`borg_chamber.py: ${(r.stdout + r.stderr).split('\n').filter(l => /Error|Traceback/.test(l)).slice(-4).join(' | ')}`);
  }
  webp(join(SCENE_RENDERS, 'plate.png'), join(DIR, 'art/rooms/away/chamber/plate.webp'));
  const done = JSON.parse(readFileSync(join(SCENE_RENDERS, 'done.json'), 'utf8')) as { node_frames: Record<string, number> };
  const frames = Object.entries(done.node_frames).map(([a, n]) => [Number(a), Array.from({ length: n }, (_, f) => PNG.sync.read(readFileSync(join(SCENE_RENDERS, `node_${a}_${f}.png`))))] as const);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
  for (const [, fs] of frames) for (const f of fs) for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) if (f.data[(y * f.width + x) * 4 + 3]! > 8) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  // (an even box, so the scene's pixels are whole halves)
  x0 -= x0 % 2; y0 -= y0 % 2; x1 += 2 - (x1 % 2); y1 += 2 - (y1 % 2);
  const [w, h] = [x1 - x0, y1 - y0];
  const rect = [x0 / 2, y0 / 2, w / 2, h / 2];
  const strips: Record<string, unknown> = {};
  const delays: Record<number, number[]> = { 0: [260, 260, 260, 260], 1: [90, 70, 110, 70, 120, 80, 160, 300], 2: [1000] };
  for (const [anim, fs] of frames) {
    const strip = new PNG({ width: w * fs.length, height: h });
    fs.forEach((f, i) => PNG.bitblt(f, strip, x0, y0, w, h, i * w, 0));
    const png = join(SCENE_RENDERS, `node.${anim}.png`);
    writeFileSync(png, PNG.sync.write(strip));
    webp(png, join(DIR, `art/rooms/away/chamber/node.${anim}.webp`));
    strips[String(anim)] = { image: `art/rooms/away/chamber/node.${anim}.webp`, frames: fs.length, cell: [w, h], rect, delays: delays[anim], loop: anim !== 1, ...(anim === 1 ? { next: 2 } : {}) };
  }
  return { object: 'node', image: 'art/rooms/away/chamber/node.0.webp', rect, depth: Math.round(y1 / 2), card: true, anim: 0, aim: [rect[0]! + rect[2]! / 2, rect[1]! + rect[3]! * 0.5], strips };
}

/** The kit the team carries (rules.items), by object: its icon, rendered by art/blender/props/item_icons.py. */
const ITEMS = ['phaser', 'tricorder', 'medkit', 'rifle', 'grenade', 'baton'] as const;

/** The items' icons (rendered once; --force again), as art/icons/<item>.webp: art.icons, also drawn in a crew member's hand. */
function icons(force: boolean): Record<string, string> {
  const out = join(SCENE_RENDERS, 'icons');
  if (force || !ITEMS.every(i => existsSync(join(out, `${i}.png`)))) {
    rmSync(out, { recursive: true, force: true });
    const r = spawnSync(BLENDER, ['-b', '--factory-startup', '-noaudio', '--python-exit-code', '1', '-P', join(REPO, 'art/blender/props/item_icons.py'), '--', '--out', out, '--items', ITEMS.join(',')], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`item_icons.py: ${(r.stdout + r.stderr).split('\n').filter(l => /Error|Traceback/.test(l)).slice(-4).join(' | ')}`);
  }
  const table: Record<string, string> = {};
  for (const i of ITEMS) {
    webp(join(out, `${i}.png`), join(DIR, `art/icons/${i}.webp`), ['-lossless', '-exact', '-quiet']);
    table[i] = `art/icons/${i}.webp`;
  }
  return table;
}

/** A drone's layer: its card's strips drawn at its row's scale, feet on its spot. */
function droneMask(d: (typeof DRONES)[number], fit: { slope: number; horizonY: number }): Record<string, unknown> {
  const card = JSON.parse(readFileSync(join(cardDir(RENDERS_DIR, d.card), 'card.json'), 'utf8')) as { anims: Record<string, { frames: number; columns?: number; cell: [number, number]; delays: number[]; loop: boolean; next?: number }> };
  const [x, y] = d.feet;
  const s = fit.slope * (y - fit.horizonY);
  const [cw, ch] = card.anims['0']!.cell;
  const w = (cw / 2) * s / 256;
  const h = (ch / 2) * s / 256;
  const rect = [x - w / 2, y - 0.94 * h, w, h].map(v => Math.round(v * 10) / 10);
  const strips = Object.fromEntries(Object.entries(card.anims).map(([anim, a]) => [anim, {
    image: `art/cards/${d.card}/${anim}.webp`, frames: a.frames, ...(a.columns ? { columns: a.columns } : {}), cell: a.cell, rect, delays: a.delays, loop: a.loop, ...(a.next !== undefined ? { next: a.next } : {}),
  }]));
  return { object: d.id, image: `art/cards/${d.card}/still.webp`, rect, depth: y, card: true, anim: d.anim, aim: [x, Math.round(y - 0.94 * h * 0.62)], strips };
}

/** presentation.yaml: the cards (applyCast), then the plate, the layers, the portraits, the icons, the phaser table and the sounds. */
function presentation(fit: { slope: number; horizonY: number }, nodeMask: Record<string, unknown>, icons: Record<string, string>): void {
  applyCast(DIR, TEAM);
  for (const c of new Set(DRONES.map(d => d.card))) {
    const to = join(DIR, 'art/cards', c);
    rmSync(to, { recursive: true, force: true });
    mkdirSync(to, { recursive: true });
    for (const f of readdirSync(cardDir(RENDERS_DIR, c)).filter(f => f.endsWith('.webp'))) copyFileSync(join(cardDir(RENDERS_DIR, c), f), join(to, f));
  }
  const doc = parseDocument(readFileSync(join(DIR, 'presentation.yaml'), 'utf8'));
  const muzzles = Object.values(TEAM).flatMap(c => JSON.parse(readFileSync(join(cardDir(RENDERS_DIR, c), 'muzzles.json'), 'utf8')) as [number, number, number][]);
  // (the rifle's, from the cards that have it: all or none)
  const rifleFiles = Object.values(TEAM).map(c => join(cardDir(RENDERS_DIR, c), 'rifle_muzzles.json'));
  const rifleMuzzles = rifleFiles.every(f => existsSync(f)) ? rifleFiles.flatMap(f => JSON.parse(readFileSync(f, 'utf8')) as [number, number, number][]) : undefined;
  doc.setIn(['art', 'rooms'], doc.createNode({ 'away.chamber': { plate: 'art/rooms/away/chamber/plate.webp', masks: [nodeMask, ...DRONES.map(d => droneMask(d, fit))] } }));
  doc.setIn(['art', 'portraits'], doc.createNode({
    ...Object.fromEntries(Object.keys(TEAM).map(id => [id, `art/cards/${id}/portrait.webp`])),
    ...Object.fromEntries(['collective', ...DRONES.map(d => d.id)].map(id => [id, 'art/cards/drone/portrait.webp'])),
  }));
  doc.setIn(['art', 'icons'], doc.createNode(icons));
  doc.setIn(['art', 'phaser'], doc.createNode({
    muzzles, crew: Object.keys(TEAM), colours: { beam: '#ffb050', beamEdge: '#e0601c', pulse: '#fff0c0', pulseEdge: '#ff8a30' },
    // (the rifle's beam: whiter at its core and redder at its edge)
    ...(rifleMuzzles ? { rifleMuzzles, rifleColours: { beam: '#ffe0a0', beamEdge: '#d03818', pulse: '#ffffff', pulseEdge: '#ff6020' } } : {}),
    // (the drones' weapons: Borg green)
    otherColours: { beam: '#a0ffb0', beamEdge: '#20b040', pulse: '#e8fff0', pulseEdge: '#40e060' },
  }));
  doc.set('sounds', doc.createNode({ phaserCrew: 'phaser', phaserOther: 'borg_weapon', combadge: 'combadge', tricorderChirp: 'tricorder', beamIn: 'beam_in', beamOut: 'beam_out', rifle: 'rifle', grenade: 'grenade', strike: 'baton' }));
  doc.set('ambience', doc.createNode({ 'away.chamber': 'borg_hum' }));
  // (the header replaces whatever comment lines lead the file, so a second run doesn't add another)
  const body = doc.toString({ lineWidth: 0 }).replace(/^(?:#.*\n|\s*\n)*/, '');
  writeFileSync(join(DIR, 'presentation.yaml'), `# SPDX-License-Identifier: GPL-3.0-or-later\n# Generated by apps/editor/scripts/hazardBorg.ts.\n${body}`);
}

/** Every voiced line in the script: its stem, who speaks it and its text. */
export function voicedLines(dir: string, leader: string): { stem: string; speaker: string; text: string }[] {
  const out = new Map<string, { stem: string; speaker: string; text: string }>();
  const add = (stem: unknown, speaker: string, text: unknown) => {
    if (typeof stem === 'string' && typeof text === 'string' && !out.has(stem)) out.set(stem, { stem, speaker, text });
  };
  const walkYaml = (sub: string, fn: (doc: unknown) => void) => {
    const root = join(dir, sub);
    if (!existsSync(root)) return;
    for (const e of readdirSync(root, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && e.name.endsWith('.yaml')) fn(parse(readFileSync(join(e.parentPath, e.name), 'utf8'), { merge: true }));
    }
  };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (o.say && typeof o.say === 'object') {
      const s = o.say as Record<string, unknown>;
      add(s.voice, String(s.who ?? leader), s.text);
    }
    for (const v of Object.values(o)) visit(v);
  };
  walkYaml('objects', doc => {
    const o = doc as Record<string, unknown>;
    const d = o.description as { text?: string; voice?: string } | undefined;
    add(d?.voice, leader, d?.text);
    for (const v of Object.values((o.descriptions ?? {}) as Record<string, { text?: string; voice?: string }>)) add(v.voice, leader, v.text);
    visit(o);
  });
  walkYaml('conversations', doc => {
    for (const r of ((doc as { responses?: Record<string, unknown>[] }).responses ?? [])) {
      for (const [speaker, stem] of Object.entries((r.voices ?? {}) as Record<string, string>)) add(stem, speaker, r.text);
      add(r.voice, leader, r.text);
      const replier = (r.replier as { object?: string; crew?: string } | undefined);
      for (const rep of (r.replies ?? []) as { text?: string; voice?: string }[]) add(rep.voice, replier?.object ?? replier?.crew ?? leader, rep.text);
      for (const e of (r.exchange ?? []) as { speaker: string; text?: string; voice?: string }[]) add(e.voice, e.speaker, e.text);
    }
  });
  return [...out.values()].sort((a, b) => a.stem.localeCompare(b.stem));
}

/** How each speaker sounds: a macOS voice and its rate (words a minute), or a chorus of them, and an ffmpeg filter after. */
const TTS: Record<string, { voices: string[]; rate: number; filter?: string }> = {
  teague: { voices: ['Daniel'], rate: 178 },
  kesh: { voices: ['Tessa'], rate: 172, filter: 'aecho=0.8:0.7:18:0.12' },
  voss: { voices: ['Karen'], rate: 188 },
  okafor: { voices: ['Reed (English (US))'], rate: 176 },
  // (a voice over the comm: a narrow band)
  rowan: { voices: ['Samantha'], rate: 170, filter: 'highpass=f=320,lowpass=f=3300,volume=1.5' },
  // (the Collective: four voices at once, pitched down, flanged and doubled)
  collective: { voices: ['Fred', 'Ralph', 'Albert', 'Kathy'], rate: 140, filter: 'asetrate=22050*0.92,aresample=22050,flanger=delay=4:depth=3:speed=0.4,aecho=0.8:0.6:55:0.35,highpass=f=140,lowpass=f=5200,volume=2.2' },
};

/** Renders each line with `say` (and ffmpeg's filters) to audio/voice/<stem>.opus; returns the transcripts for voices.yaml. */
function voices(lines: { stem: string; speaker: string; text: string }[]): Record<string, string> {
  const out = join(DIR, 'audio/voice');
  const tmp = join(SCENE_RENDERS, 'tts');
  mkdirSync(out, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  for (const l of lines) {
    const tts = TTS[l.speaker] ?? TTS.teague!;
    const parts = tts.voices.map((v, i) => {
      const aiff = join(tmp, `${l.stem}.${i}.aiff`);
      execFileSync('say', ['-v', v, '-r', String(tts.rate), '-o', aiff, l.text.replace(/\.\.\./g, '. ')]);
      return aiff;
    });
    const inputs = parts.flatMap(p => ['-i', p]);
    const mix = parts.length > 1 ? `${parts.map((_, i) => `[${i}:a]aresample=22050[a${i}];`).join('')}${parts.map((_, i) => `[a${i}]`).join('')}amix=inputs=${parts.length}:normalize=0[m];[m]` : '[0:a]aresample=22050,';
    const chain = `${mix}${tts.filter ? `${tts.filter},` : ''}loudnorm=I=-18:TP=-2[o]`;
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', chain, '-map', '[o]', '-ac', '1', '-c:a', 'libopus', '-b:a', '48k', join(out, `${l.stem}.opus`)]);
  }
  rmSync(tmp, { recursive: true, force: true });
  return Object.fromEntries(lines.map(l => [l.stem, `${l.speaker}: ${l.text}`]));
}

async function main(argv: string[]): Promise<void> {
  const fit = await scene();
  console.log(`scene: horizon ${fit.horizonY.toFixed(2)}, slope ${fit.slope.toFixed(4)}`);
  const nodeMask = plate(fit, argv.includes('--force'));
  console.log('plate and node layers');
  const table = icons(argv.includes('--force'));
  console.log('item icons');
  presentation(fit, nodeMask, table);
  console.log('presentation: cards, layers, portraits, icons, phaser table, sounds');
  execFileSync('python3', [join(REPO, 'tools/sounds/synth.py'), join(DIR, 'audio/sfx')], { stdio: 'ignore' });
  console.log('sound effects');
  const lines = voicedLines(DIR, 'teague');
  const transcripts = argv.includes('--no-voices') ? {} : voices(lines);
  write('voices.yaml', stringify({ speakers: Object.fromEntries(Object.keys(TEAM).map((id, i) => [id, i.toString(16).padStart(2, '0')])), other: 'ff', lines: transcripts }));
  console.log(`voices: ${Object.keys(transcripts).length} lines`);
  console.log(`play it: npm run dev -w apps/web, then http://localhost:5173/?game=${GAME}&dev`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`example:hazard-borg: ${(e as Error).stack ?? e}`);
    process.exit(1);
  });
}
