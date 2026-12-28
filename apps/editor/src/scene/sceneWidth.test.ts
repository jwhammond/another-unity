// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { sceneWidthOf, shapeWidth, viewLeft } from './sceneWidth';

describe('a scene width from a picture', () => {
  it("takes a scene's width from its picture's shape", () => {
    expect([sceneWidthOf({ width: 2048, height: 960 }), sceneWidthOf({ width: 1280, height: 960 }), sceneWidthOf({ width: 900, height: 960 }), sceneWidthOf({ width: 5000, height: 960 })]).toEqual([1024, 640, 640, 2048]);
    // (rounded to a whole pixel: 480 · 2000 / 900 is 1066.7)
    expect(sceneWidthOf({ width: 2000, height: 900 })).toBe(1067);
  });

  it("maps the canvas's scroll onto the left edge of the game's 640 view: the furthest scroll shows the last 640 columns", () => {
    expect([viewLeft(0, 768, 1024), viewLeft(384, 768, 1024), viewLeft(768, 768, 1024)]).toEqual([0, 192, 384]);
    // (past either end it stops there; with nothing to scroll, or a scene no wider than the view, it is the left edge)
    expect([viewLeft(900, 768, 1024), viewLeft(-5, 768, 1024), viewLeft(0, 0, 1024), viewLeft(10, 100, 640)]).toEqual([384, 0, 0, 0]);
  });

  it('measures the shape unclamped', () => {
    expect([shapeWidth({ width: 900, height: 960 }), shapeWidth({ width: 5000, height: 960 })]).toEqual([450, 2500]);
  });

  it("is read by the front map without the import module, which reaches the editor's server", () => {
    const graph = localImports(fileURLToPath(new URL('./frontMap.ts', import.meta.url)));
    const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
    expect(graph).toContain(here('./sceneWidth.ts'));
    expect(graph).not.toContain(here('./importPicture.ts'));
    expect(graph).not.toContain(fileURLToPath(new URL('../api.ts', import.meta.url)));
  });
});

/** Every source file `file` reaches through its relative imports (types included), as TypeScript reads them. */
function localImports(file: string, seen = new Set<string>()): Set<string> {
  for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8')).importedFiles) {
    if (!fileName.startsWith('.')) continue;
    const base = resolve(dirname(file), fileName);
    const found = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find(f => existsSync(f) && f.match(/\.tsx?$/));
    if (!found || seen.has(found)) continue;
    seen.add(found);
    localImports(found, seen);
  }
  return seen;
}
