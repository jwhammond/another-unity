// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A lookbook: every character file in a folder, each drawn standing in every look, side by side with its reference picture
 * (art/characters/README.md, "Writing a character"). The folder can be anywhere, so a cast that is never committed can have one.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { blank, decodePng, encodePng, flatten, resize, type Rgba } from './pack';
import { finishOf, FIGURE_SCRIPT, frameReader, renderFrames } from './render';
import { characterSchema, jobsFor, loadCast, RENDER, stillAnim, type AnimJob, type Character } from './spec';

export const LOOKBOOK_LOOKS = ['lit', 'toon', 'comic', 'retro', 'afu'] as const;
export type LookbookLook = (typeof LOOKBOOK_LOOKS)[number];

/** The lookbook's ground: a blue-grey that neither a black uniform nor a pale skin vanishes into. */
export const LOOKBOOK_GROUND: [number, number, number] = [74, 80, 96];

/** The character drawn in a look: `retro` is `comic` with the retro finish (the file's own, or the schema's default). */
export function inLook(c: Character, look: LookbookLook): Character {
  const { retro, ...rest } = c;
  if (look === 'retro') return { ...rest, look: 'comic', retro: retro ?? { colours: 24, pixel: 2 } };
  return { ...rest, look };
}

/** The one frame a lookbook shows: the card's still (a crew member's front stand, an enemy's first idle frame). */
export function previewJob(c: Character): AnimJob {
  const jobs = jobsFor(c);
  const still = stillAnim(jobs);
  return { ...jobs.find(j => j.anim === still)!, frames: 1 };
}

/** What a render depends on: the character as drawn and the scripts that draw it. A render with the same stamp is kept. */
export function stampOf(c: Character, scripts: string[] = [FIGURE_SCRIPT, join(FIGURE_SCRIPT, '../../lib/mocap.py')]): string {
  const h = createHash('sha256').update(JSON.stringify(c));
  for (const s of scripts) h.update(readFileSync(s));
  return h.digest('hex');
}

/** `img` scaled to fit inside `width` x `height`, keeping its shape, centred on a clear picture of that size. */
export function fit(img: Rgba, width: number, height: number): Rgba {
  const k = Math.min(width / img.width, height / img.height);
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const out = blank(width, height);
  place(out, resize(img, w, h), Math.floor((width - w) / 2), Math.floor((height - h) / 2));
  return out;
}

/** Copies `src` into `dst` with its top left at (x, y); what falls outside is cut off. */
function place(dst: Rgba, src: Rgba, x: number, y: number): void {
  for (let yy = 0; yy < src.height; yy++) {
    const ty = y + yy;
    if (ty < 0 || ty >= dst.height) continue;
    const x0 = Math.max(0, -x);
    const x1 = Math.min(src.width, dst.width - x);
    if (x1 <= x0) continue;
    dst.data.set(src.data.subarray((yy * src.width + x0) * 4, (yy * src.width + x1) * 4), (ty * dst.width + x + x0) * 4);
  }
}

/** One character's column: its reference (if it has one) and a frame for each look (missing where a render failed). */
export interface LookbookColumn { ref?: Rgba; looks: (Rgba | undefined)[] }

/**
 * The sheet: a column of cells (RENDER.cell) for each character, the references along the top when any character has one, then a
 * row for each look, flattened onto LOOKBOOK_GROUND.
 */
export function lookbookSheet(columns: LookbookColumn[]): Rgba {
  const [w, h] = RENDER.cell;
  const refs = columns.some(c => c.ref);
  const rows = (refs ? 1 : 0) + Math.max(0, ...columns.map(c => c.looks.length));
  const sheet = blank(w * Math.max(1, columns.length), h * Math.max(1, rows));
  columns.forEach((c, i) => {
    if (c.ref) place(sheet, fit(c.ref, w, h), i * w, 0);
    c.looks.forEach((f, j) => f && place(sheet, f, i * w, ((refs ? 1 : 0) + j) * h));
  });
  return flatten(sheet, LOOKBOOK_GROUND);
}

export interface LookbookOptions { looks?: readonly LookbookLook[]; force?: boolean; log?: (line: string) => void }

/**
 * Renders every character in `dir` (its *.yaml) in each look into `dir`/renders/<id>-<look>/, keeping renders whose stamp still
 * matches, and writes `dir`/lookbook.png. A character that fails to render is logged and left blank, so one bad file doesn't stop
 * the rest. Returns the sheet's path.
 */
export async function lookbook(dir: string, opts: LookbookOptions = {}): Promise<string> {
  const looks = opts.looks ?? LOOKBOOK_LOOKS;
  const log = opts.log ?? (() => {});
  const read = (p: string) => new Uint8Array(readFileSync(p));
  const cast = loadCast(dir);
  if (cast.length === 0) throw new Error(`no character files (*.yaml) in ${dir}`);
  const columns: LookbookColumn[] = [];
  for (const c of cast) {
    const job = previewJob(c);
    const column: LookbookColumn = { looks: [] };
    if (c.ref) {
      const p = join(dir, c.ref);
      if (existsSync(p)) column.ref = decodePng(read(p));
      else log(`${c.id}: no reference at ${p}`);
    }
    for (const look of looks) {
      const drawn = inLook(c, look);
      const out = join(dir, 'renders', `${c.id}-${look}`);
      const stamp = stampOf(drawn);
      try {
        if (opts.force || !existsSync(join(out, 'stamp')) || readFileSync(join(out, 'stamp'), 'utf8') !== stamp) {
          const t0 = Date.now();
          await renderFrames(drawn, out, [job]);
          writeFileSync(join(out, 'stamp'), stamp);
          log(`${c.id} ${look}: rendered in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        }
        column.looks.push(frameReader(out, read, finishOf(drawn, out, [job], read))(job.anim, 0));
      } catch (e) {
        log(`${c.id} ${look}: ${(e as Error).message}`);
        column.looks.push(undefined);
      }
    }
    columns.push(column);
  }
  const sheet = join(dir, 'lookbook.png');
  writeFileSync(sheet, encodePng(lookbookSheet(columns)));
  log(`columns: ${cast.map(c => c.id).join(', ')}; rows: ${[...(columns.some(c => c.ref) ? ['reference'] : []), ...looks].join(', ')}`);
  return sheet;
}

/** A new character file's text: every field, with its choices in the comments. It parses as it is (characterSchema). */
export function characterTemplate(id: string): string {
  const name = id.split('-').map(w => w[0]!.toUpperCase() + w.slice(1)).join(' ');
  return `# A character (art/characters/README.md, "Writing a character"). Colours are '#rrggbb', sliders run from 0 to 1.
id: ${id}                       # lower case, digits and dashes: the file is ${id}.yaml
name: ${name}
role: away-team medic           # optional: a note for you
height: 1.75                    # metres, 1.2 to 2.4
skin: '#d9a88a'                 # the neck above the collar (and the whole skin, with a crest)
# crest: '#8fa89a'              # a ridge of plates over the crown, for a species of your own
# enemy: { clock: 7 }           # a scene's enemy facing clock 0-11 (6 is toward the camera) instead of a walking crew member
# ref: ref/${id}.png            # a PNG to compare against in the lookbook, relative to this file

human:                          # MakeHuman's body
  gender: 0.5                   # 0 female, 1 male
  age: 0.5                      # 0.5 is about 25 years, 1 about 90
  muscle: 0.5
  weight: 0.5
  proportions: 0.5              # towards 1, idealised
  race: { african: 0.33, asian: 0.33, caucasian: 0.33 }
  skin: young_caucasian_female  # young_, middleage_ or old_ + african_, asian_ or caucasian_ + female or male; or toon01
  hair: short02                 # none, afro01, bob01, bob02, braid01, long01, ponytail01, short01 to short04
  # hairTint: '#3a2418'         # darkens the hair's own colour
  eyebrows: eyebrow001          # eyebrow001 to eyebrow012

uniform:
  style: duty                   # duty (jumpsuit), hazard (away-team armour), borg (drone) or pulp (serial villain)
  department: '#1f6c7c'         # command '#8a1619', operations '#c08a1c', science '#1f6c7c'; a drone's lenses; pulp's trim
  pips: 0                       # rank pips on a duty collar, 0 to 5 in halves (a half is a hollow pip)
  # suit: '#1c1c1f'             # also undershirt, harness, boots and badge; pulp adds cape, cap and emblem

# look: lit                     # lit, toon, comic or afu: how its game card is drawn (a lookbook draws every look)
# retro: { colours: 24, pixel: 2 }  # a mid-90s finish over any look
`;
}

/** Writes a new character file from the template; refuses to overwrite one. */
export function newCharacter(path: string): string {
  const id = basename(path).replace(/\.yaml$/, '');
  if (!path.endsWith('.yaml')) throw new Error(`${path}: a character file is <id>.yaml`);
  if (!characterSchema.shape.id.safeParse(id).success) throw new Error(`${id}: an id is lower case letters, digits and dashes, starting with a letter`);
  if (existsSync(path)) throw new Error(`${path} already exists`);
  writeFileSync(path, characterTemplate(id));
  return path;
}
