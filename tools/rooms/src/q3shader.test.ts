// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { leftOut, parseShaders, shaderInfo, usesLightmap } from './q3shader';

const SHADER_TEXT = `
// a panel lit by its lightmap, its picture multiplied over it, a glow added on top
textures/test/panel
{
  qer_editorimage textures/test/panel_base.tga
  {
    map $lightmap
    rgbGen identity
  }
  {
    map textures/test/panel_base
    blendFunc filter
  }
  {
    map textures/test/panel_glow
    blendFunc add   // drawn over the rest
  }
}

textures/test/grate
{
  cull none
  {
    map textures/test/grate
    alphaFunc GE128
    depthWrite
  }
  {
    map $lightmap
    blendFunc filter
    depthFunc equal
  }
}

textures/test/sky
{
  surfaceparm noimpact
  surfaceparm sky
  { map textures/test/clouds }
}

textures/common/caulk
{
  surfaceparm nodraw
}
`;

const find = (rel: string) => `/assets/${rel}.tga`;

describe('Quake 3 shader scripts', () => {
  it('reads a shader\'s base picture, how it blends, whether its lightmap lights it, and its glows', () => {
    const shaders = parseShaders(SHADER_TEXT);
    expect(shaderInfo('textures/test/panel', shaders, find)).toEqual({ base: '/assets/textures/test/panel_base.tga', mode: 'opaque', lit: true, glows: ['/assets/textures/test/panel_glow.tga'] });
    expect(shaderInfo('textures/test/grate', shaders, find)!.mode).toBe('clip');
    expect(shaderInfo('textures/test/sky', shaders, find)).toBeNull();
    expect(shaderInfo('textures/common/caulk', shaders, find)).toBeNull();
  });

  it('parses each shader\'s stages and flags, its name lower-cased and comments left out', () => {
    const shaders = parseShaders(`// textures/test/commented { } (and no block comment starts here: /*)\nTextures/Test/Mixed\n{\n  cull twosided\n  surfaceparm nodraw\n  {\n    animMap 4 textures/test/a1 textures/test/a2 // the first frame\n    blendFunc GL_ONE GL_ONE\n  }\n  { clampMap textures/test/b.tga\n    alphaFunc GT0\n    rgbGen Vertex }\n}\n/* textures/test/hidden\n{ { map textures/test/hidden } } */\n`);
    expect([...shaders.keys()]).toEqual(['textures/test/mixed']);
    expect(shaders.get('textures/test/mixed')).toEqual({
      stages: [
        { map: 'textures/test/a1', blend: 'gl_one gl_one', alpha: false, rgbGen: '' },
        { map: 'textures/test/b.tga', blend: '', alpha: true, rgbGen: 'vertex' },
      ],
      nodraw: true,
      sky: false,
      cull: false,
    });
  });

  it('makes an unlit additive picture add, and a blended one blend', () => {
    const shaders = parseShaders(`
      textures/test/beam { { map textures/test/beam  blendFunc GL_ONE GL_ONE } }
      textures/test/glass { { map textures/test/glass  blendFunc blend } { map $lightmap  blendFunc filter } }
      textures/test/smoke { { map textures/test/smoke  blendFunc GL_SRC_ALPHA GL_ONE_MINUS_SRC_ALPHA } }
      textures/test/litbeam { { map $lightmap } { map textures/test/beam  blendFunc add } }
    `);
    expect(shaderInfo('textures/test/beam', shaders, find)).toEqual({ base: '/assets/textures/test/beam.tga', mode: 'add', lit: false, glows: [] });
    expect(shaderInfo('textures/test/glass', shaders, find)).toMatchObject({ mode: 'blend', lit: true });
    expect(shaderInfo('textures/test/smoke', shaders, find)).toMatchObject({ mode: 'blend', lit: false });
    expect(shaderInfo('TEXTURES/TEST/LITBEAM', shaders, find)).toMatchObject({ mode: 'opaque', lit: true, glows: [] });
  });

  it('takes a name with no script for a plain texture, opaque and lit', () => {
    expect(shaderInfo('textures/test/brick', new Map(), find)).toEqual({ base: '/assets/textures/test/brick.tga', mode: 'opaque', lit: true, glows: [] });
    expect(shaderInfo('textures/test/brick', new Map(), () => null)).toBeNull();
  });

  it('leaves out a shader with nothing to draw, or whose base picture is missing; a missing glow is dropped', () => {
    const shaders = parseShaders(`
      textures/test/dark { { map $lightmap } }
      textures/test/hint { surfaceparm hint { map textures/test/hint } }
      textures/test/lost { { map textures/test/lost } { map textures/test/glow  blendFunc add } }
      textures/test/dim { { map textures/test/dim } { map textures/test/lost  blendFunc add } }
    `);
    const some = (rel: string) => (rel.endsWith('lost') ? null : find(rel));
    expect(shaderInfo('textures/test/dark', shaders, some)).toBeNull();
    expect(shaderInfo('textures/test/hint', shaders, some)).toBeNull();
    expect(shaderInfo('textures/test/lost', shaders, some)).toBeNull();
    const missing: string[] = [];
    expect(shaderInfo('textures/test/dim', shaders, some, missing)).toEqual({ base: '/assets/textures/test/dim.tga', mode: 'opaque', lit: false, glows: [] });
    expect(missing).toEqual(['textures/test/lost']); // so that the export can warn about the glow
  });

  it('keeps an additive picture coloured by its vertices add: only a lightmap stage makes it opaque', () => {
    const shaders = parseShaders(`
      textures/test/beam { { map textures/test/beam  blendFunc add  rgbGen vertex } }
      textures/test/decal { { map textures/test/decal  blendFunc GL_ONE GL_ONE } { map textures/test/spark  blendFunc add  rgbGen exactVertex } }
    `);
    expect(shaderInfo('textures/test/beam', shaders, find)).toEqual({ base: '/assets/textures/test/beam.tga', mode: 'add', lit: true, glows: [] });
    expect(shaderInfo('textures/test/decal', shaders, find)).toEqual({ base: '/assets/textures/test/decal.tga', mode: 'add', lit: true, glows: ['/assets/textures/test/spark.tga'] });
  });

  it('counts a shader lit by its vertex colours as lit, though its lightmap doesn\'t light it', () => {
    const shaders = parseShaders(`
      textures/test/soup { { map textures/test/soup  rgbGen vertex } }
      textures/test/exact { { map textures/test/exact  rgbGen exactVertex } }
      textures/test/diffuse { { map textures/test/diffuse  rgbGen lightingDiffuse } }
      textures/test/flat { { map textures/test/flat  rgbGen identity } }
      textures/test/panel { { map $lightmap } { map textures/test/panel  blendFunc filter } }
    `);
    for (const name of ['soup', 'exact', 'diffuse']) {
      expect(shaderInfo(`textures/test/${name}`, shaders, find)!.lit).toBe(true);
      expect(usesLightmap(`textures/test/${name}`, shaders)).toBe(false);
    }
    expect(shaderInfo('textures/test/flat', shaders, find)!.lit).toBe(false);
    expect(usesLightmap('textures/test/panel', shaders)).toBe(true);
    expect(usesLightmap('textures/test/brick', shaders)).toBe(true); // a plain texture, lit by the surface's lightmap
  });

  it('leaves out a sky given by skyparms, and a fog volume with no stages', () => {
    const shaders = parseShaders(`
      textures/test/space { skyparms env/space 512 -  { map textures/test/stars } }
      textures/test/mist { surfaceparm fog  surfaceparm trans  fogparms ( 0.5 0.5 0.5 ) 256 }
      textures/test/haze { surfaceparm fog  { map textures/test/haze  blendFunc add } }
    `);
    expect(shaders.get('textures/test/space')!.sky).toBe(true);
    expect(leftOut('textures/test/space', shaders)).toBe(true);
    expect(leftOut('textures/test/mist', shaders)).toBe(true);
    expect(leftOut('textures/test/haze', shaders)).toBe(false); // a fog drawn by a stage is drawn
  });

  it('knows which shaders are left out on purpose, so that only missing pictures are warned about', () => {
    const shaders = parseShaders(SHADER_TEXT);
    expect(leftOut('textures/common/clip', shaders)).toBe(true);
    expect(leftOut('textures/test/caulk_thin', shaders)).toBe(true);
    expect(leftOut('noshader', shaders)).toBe(true);
    expect(leftOut('textures/test/sky', shaders)).toBe(true);
    expect(leftOut('textures/test/panel', shaders)).toBe(false);
    expect(leftOut('textures/test/brick', shaders)).toBe(false);
  });
});
