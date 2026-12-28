// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `npm run rooms -- <command>`: room bundles, a background plate with its camera, depth, floor and doors.
 *
 *   render     render a .blend scene or a compiled .bsp map with Blender into a bundle:
 *              render <scene.blend | map.bsp> --camera <name> [--out <dir.room>] [--look plain|afu] [--size WxH]
 *                [--assets <dir>] [--unit <m>] [--floor-height <m>] [--door-steps <n>] [--far <m>]
 *              --camera         the camera object (.blend) or the targetname of the camera entity (.bsp); required
 *              --out            the bundle's folder; default <source>-<camera>.room beside the source
 *              --look           plain (default), or afu: half size in 192 colours with an ordered dither, then doubled
 *              --size           the plate's size; default 1280x960; at least 4:3, with an even width and height
 *              --assets         a map's textures and shader scripts; default the folder its maps/ folder is in (.bsp only)
 *              --unit           a map's metres a map unit; default 0.0254
 *              --floor-height   the floor's height (world z, metres); default the first floor below the camera
 *              --door-steps     frames each door takes to open; default 6
 *              --far            the depth's far distance, metres; default 80
 *   fixture    render the box room analytically (no Blender) and write it to tools/rooms/testdata/box.room, the
 *              committed fixture; no options
 */
import { pathToFileURL } from 'node:url';
import { buildBundle } from './build';
import { FIXTURE_DIR, writeBundle } from './bundleFs';
import { renderBox } from './fixture';
import { parseRenderArgs, renderRoom } from './render';

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'render': {
      // (paths are the caller's: `npm run` runs this from the repo root, and says where it was run from in INIT_CWD)
      const { out, warnings } = await renderRoom(parseRenderArgs(rest, process.env.INIT_CWD ?? process.cwd()), { log: line => console.log(line) });
      for (const w of warnings) console.log(`warning: ${w}`);
      console.log(out);
      return;
    }
    case 'fixture': {
      const { files, warnings } = buildBundle(renderBox(), 'plain');
      for (const w of warnings) console.log(`warning: ${w}`);
      writeBundle(FIXTURE_DIR, files);
      console.log(FIXTURE_DIR);
      return;
    }
    default:
      throw new Error('usage: npm run rooms -- render <scene.blend | map.bsp> --camera <name> [options] | fixture');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`rooms: ${(e as Error).message}`);
    process.exit(1);
  });
}
