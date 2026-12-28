// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Quake 3 format shader scripts, read as far as a render with baked lighting needs them: for each shader, the picture
 * drawn, how it blends, whether its lightmap lights it, and the glows added over it. No Node imports.
 */

/** A shader as its script writes it. */
export interface RawShader {
  /**
   * Each `{ … }` stage: its picture (the first frame of an animMap), its blendFunc and rgbGen lower-cased ('' when it
   * has none), and if it has an alphaFunc.
   */
  stages: { map: string | null; blend: string; alpha: boolean; rgbGen: string }[];
  /**
   * Never drawn: a surfaceparm says so (nodraw, or one of the compiler's tool surfaces), or it is a fog volume with no
   * stages.
   */
  nodraw: boolean;
  /** surfaceparm sky, or skyparms. */
  sky: boolean;
  /** False when `cull none` (or disable, twosided) draws both its sides. */
  cull: boolean;
}

/** How to draw a shader: absolute paths from the finder. */
export interface ShaderInfo {
  base: string;
  /** clip: an alpha test; blend: alpha blended; add: added to what's behind it. */
  mode: 'opaque' | 'clip' | 'blend' | 'add';
  /**
   * Lit: multiplied by its lightmap, or by its vertex colours when it is lit by them (usesLightmap) or its surface
   * has no lightmap.
   */
  lit: boolean;
  /** Pictures added over it. */
  glows: string[];
}

/** The surfaceparms of surfaces that are never drawn. */
const UNDRAWN = new Set(['nodraw', 'skip', 'hint', 'areaportal', 'clusterportal', 'origin', 'trigger', 'playerclip', 'monsterclip', 'botclip']);
const NO_CULL = new Set(['none', 'disable', 'twosided']);
/** The rgbGens that light a stage by its vertex colours. */
const VERTEX_LIT = new Set(['vertex', 'exactvertex', 'lightingdiffuse']);

/**
 * Every shader in the script text, keyed by its name lower-cased. A later definition of a name doesn't replace the
 * first. `//` and `/* … *\/` comments are left out.
 */
export function parseShaders(text: string): Map<string, RawShader> {
  const tokens = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ').match(/[{}]|[^\s{}]+/g) ?? [];
  const shaders = new Map<string, RawShader>();
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i] === '{' || tokens[i] === '}' || tokens[i + 1] !== '{') {
      i++;
      continue;
    }
    const name = tokens[i]!.toLowerCase();
    const shader: RawShader = { stages: [], nodraw: false, sky: false, cull: true };
    let stage: RawShader['stages'][number] | null = null;
    let fog = false;
    let depth = 0;
    for (i += 1; i < tokens.length; i++) {
      const t = tokens[i]!;
      const word = t.toLowerCase();
      const next = (k = 1) => tokens[i + k]?.toLowerCase() ?? '';
      if (t === '{') {
        depth++;
        if (depth === 2) stage = { map: null, blend: '', alpha: false, rgbGen: '' };
      } else if (t === '}') {
        depth--;
        if (depth === 1 && stage) {
          shader.stages.push(stage);
          stage = null;
        }
        if (depth === 0) break;
      } else if (depth === 1 && word === 'surfaceparm') {
        if (UNDRAWN.has(next())) shader.nodraw = true;
        if (next() === 'sky') shader.sky = true;
        if (next() === 'fog') fog = true;
      } else if (depth === 1 && word === 'skyparms') {
        shader.sky = true;
      } else if (depth === 1 && word === 'cull') {
        shader.cull = !NO_CULL.has(next());
      } else if (stage) {
        if (word === 'map' || word === 'clampmap') stage.map = tokens[i + 1] ?? null;
        else if (word === 'animmap') stage.map = tokens[i + 2] ?? null;
        else if (word === 'blendfunc') stage.blend = ['add', 'blend', 'filter'].includes(next()) ? next() : `${next()} ${next(2)}`;
        else if (word === 'alphafunc') stage.alpha = true;
        else if (word === 'rgbgen') stage.rgbGen = next();
      }
    }
    if (fog && shader.stages.length === 0) shader.nodraw = true;
    if (!shaders.has(name)) shaders.set(name, shader);
    i++;
  }
  return shaders;
}

/**
 * True for a shader left out on purpose: the compiler's own (`textures/common/`, caulk, `noshader`), and one whose
 * script marks it nodraw or sky. Anything else that shaderInfo leaves out is missing its picture.
 */
export function leftOut(name: string, shaders: Map<string, RawShader>): boolean {
  const key = name.toLowerCase();
  if (key.startsWith('textures/common/') || key.includes('caulk') || key === 'noshader') return true;
  const shader = shaders.get(key);
  return !!shader && (shader.nodraw || shader.sky);
}

/** Whether the surface's lightmap lights the shader: a plain texture, or a script with a `$lightmap` stage. */
export function usesLightmap(name: string, shaders: Map<string, RawShader>): boolean {
  const shader = shaders.get(name.toLowerCase());
  return !shader || shader.stages.some(s => s.map?.toLowerCase() === '$lightmap');
}

const isAdditive = (blend: string) => blend === 'add' || blend === 'gl_one gl_one';
const isBlended = (blend: string) => blend === 'blend' || blend === 'gl_src_alpha gl_one_minus_src_alpha';

/**
 * How to draw the shader `name`, or null to leave it out: one left out on purpose (`leftOut`), or one with nothing to
 * draw (no picture, or its base picture not found). The base is the first stage with a picture that isn't a `$` map.
 * An alphaFunc on it makes it clip; added, with no `$lightmap` stage, it adds (whatever its rgbGen: an add material
 * may be lit, and is drawn as unlit emission); alpha blended, it blends. Later added stages are
 * glows: one whose picture isn't found is dropped, and its path added to `missing`. It is lit when any stage maps
 * `$lightmap` or is lit by its vertex colours (rgbGen vertex, exactVertex or lightingDiffuse). A name with no script
 * is a plain texture, opaque and lit.
 */
export function shaderInfo(name: string, shaders: Map<string, RawShader>, find: (rel: string) => string | null, missing: string[] = []): ShaderInfo | null {
  if (leftOut(name, shaders)) return null;
  const shader = shaders.get(name.toLowerCase());
  if (!shader) {
    const base = find(name);
    return base ? { base, mode: 'opaque', lit: true, glows: [] } : null;
  }
  const lightmapped = usesLightmap(name, shaders);
  const lit = lightmapped || shader.stages.some(s => VERTEX_LIT.has(s.rgbGen));
  const pictures = shader.stages.filter(s => s.map && !s.map.startsWith('$'));
  const first = pictures[0];
  const base = first ? find(first.map!) : null;
  if (!first || !base) return null;
  const mode = first.alpha ? 'clip' : isAdditive(first.blend) && !lightmapped ? 'add' : isBlended(first.blend) ? 'blend' : 'opaque';
  const glows: string[] = [];
  for (const s of pictures.slice(1).filter(s => isAdditive(s.blend))) {
    const glow = find(s.map!);
    if (glow) glows.push(glow);
    else missing.push(s.map!);
  }
  return { base, mode, lit, glows };
}
