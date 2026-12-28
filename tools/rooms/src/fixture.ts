// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The box room: a room made of a few boxes, rendered here in TypeScript, exactly, one ray per pixel centre, with a flat
 * colour per face. It stands in for Blender wherever Blender can't run, and makes the committed fixture bundle
 * (tools/rooms/testdata/box.room, `npm run rooms -- fixture`). The live render tests render the same room from a map
 * (boxBsp) and from a .blend (box_scene.py) and compare them with it. No Node imports.
 */
import { blank, type Rgba } from '@another-unity/characters/pack';
import { pixelRay, type BundleCamera, type Vec3 } from './bundle';
import type { RawRender } from './build';
import type { FloorGrid } from './floor';

type Span = readonly [number, number];
type Rgb = readonly [number, number, number];

/** The box room's numbers: metres, z up. */
export const BOX = {
  room: { x: [-3, 3], y: [0, 8], z: [0, 3] },
  /** At the room's front, 1.6 m up, looking along +y and pitched down. */
  camera: { name: 'view', position: [0, 0.4, 1.6] as Vec3, pitch: 20, yfov: 50, far: 80 },
  crate: { x: [0.8, 1.8], y: [3.5, 4.5], z: [0, 1] },
  /**
   * A door in the back wall that slides up into it. Its travel is a 2.1 m func_door's with a lip of 8 map units
   * (2.1 − 8 · 0.0254), so the box map opens it alike, leaving the lip in view.
   */
  hatch: { id: 'hatch', x: [-0.6, 0.6], z: [0, 2.1], travel: 1.8968 },
  /** Behind the hatch, as wide and high as its doorway. */
  corridor: { y: [8, 20] },
  colours: {
    floor: [96, 88, 72], ceiling: [56, 56, 64], left: [120, 112, 100], right: [104, 96, 88], back: [136, 128, 112], front: [80, 80, 80],
    crateTop: [168, 120, 64], crateFront: [140, 96, 48], crateSide: [120, 80, 40],
    hatch: [60, 120, 150],
    corridorFloor: [40, 40, 48], corridorWall: [28, 28, 36], corridorCeiling: [20, 20, 24], corridorEnd: [12, 12, 16],
  },
} as const satisfies {
  room: Record<'x' | 'y' | 'z', Span>;
  crate: Record<'x' | 'y' | 'z', Span>;
  hatch: { id: string; x: Span; z: Span; travel: number };
  corridor: { y: Span };
  colours: Record<string, Rgb>;
  camera: unknown;
};

/** An axis-aligned rectangle at `at` on `axis`, spanning `a` and `b` on the other two axes in order (x, y, z). */
interface Face {
  axis: 0 | 1 | 2;
  at: number;
  a: Span;
  b: Span;
  colour: Rgb;
  /** The room's floor, the one that is walkable. */
  floor?: boolean;
}

/** The box room rendered at `size`, its hatch's frames opening in doorSteps steps; the depth has the hatch fully open. */
export function renderBox(size: [number, number] = [160, 120], doorSteps = 3): RawRender {
  const camera = boxCamera(size);
  const [w, h] = size;
  const { far } = camera.depth;
  const shut = boxFaces(0);

  const plate = picture(camera, shut);
  const frames = Array.from({ length: doorSteps }, (_, k) => picture(camera, boxFaces((k + 1) / doorSteps)));

  // (with every door fully open, so a figure in the doorway stands in front of what is beyond it)
  const open = boxFaces(1);
  const depth = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const hit = nearest(camera.position, pixelRay(camera, x + 0.5, y + 0.5), open);
      depth[y * w + x] = hit ? Math.min(65535, Math.round((hit.t * 65535) / far)) : 65535;
    }
  }

  const step = h / 120;
  const columns = Math.ceil(w / step);
  const rows = Math.ceil(h / step);
  const under = new Uint8Array(columns * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      // floor where the cell's ray, with the hatch shut, first meets the room's floor: not through the doorway, not the
      // crate's footprint, and not the floor the crate hides from the camera
      const hit = nearest(camera.position, pixelRay(camera, (c + 0.5) * step, (r + 0.5) * step), shut);
      under[r * columns + c] = hit?.face.floor ? 1 : 0;
    }
  }
  const grid: FloorGrid = { step, columns, rows, under };

  return {
    source: 'blend',
    cameraName: BOX.camera.name,
    camera,
    plate,
    depth,
    floor: { height: BOX.room.z[0], grid },
    doors: [{ id: BOX.hatch.id, frames }],
  };
}

function boxCamera(size: [number, number]): BundleCamera {
  const { position, pitch, yfov, far } = BOX.camera;
  const p = (pitch * Math.PI) / 180;
  const [s, c] = [Math.sin(p), Math.cos(p)];
  return { position: [...position], right: [1, 0, 0], up: [0, s, c], back: [0, -c, s], yfov, size: [...size], depth: { far } };
}

/** The room's faces with the hatch open by `t` of its travel (0 shut, 1 fully open). */
function boxFaces(t: number): Face[] {
  const { room, crate, hatch, corridor, colours } = BOX;
  const [x0, x1] = room.x;
  const [y0, y1] = room.y;
  const [z0, z1] = room.z;
  const [hx0, hx1] = hatch.x;
  const [hz0, hz1] = hatch.z;
  const faces: Face[] = [
    { axis: 2, at: z0, a: room.x, b: room.y, colour: colours.floor, floor: true },
    { axis: 2, at: z1, a: room.x, b: room.y, colour: colours.ceiling },
    { axis: 0, at: x0, a: room.y, b: room.z, colour: colours.left },
    { axis: 0, at: x1, a: room.y, b: room.z, colour: colours.right },
    { axis: 1, at: y0, a: room.x, b: room.z, colour: colours.front },
    // the back wall round the doorway
    { axis: 1, at: y1, a: [x0, hx0], b: room.z, colour: colours.back },
    { axis: 1, at: y1, a: [hx1, x1], b: room.z, colour: colours.back },
    { axis: 1, at: y1, a: hatch.x, b: [hz1, z1], colour: colours.back },
    // the crate (it has no bottom)
    { axis: 2, at: crate.z[1], a: crate.x, b: crate.y, colour: colours.crateTop },
    { axis: 1, at: crate.y[0], a: crate.x, b: crate.z, colour: colours.crateFront },
    { axis: 1, at: crate.y[1], a: crate.x, b: crate.z, colour: colours.crateFront },
    { axis: 0, at: crate.x[0], a: crate.y, b: crate.z, colour: colours.crateSide },
    { axis: 0, at: crate.x[1], a: crate.y, b: crate.z, colour: colours.crateSide },
    // the corridor
    { axis: 2, at: hz0, a: hatch.x, b: corridor.y, colour: colours.corridorFloor },
    { axis: 2, at: hz1, a: hatch.x, b: corridor.y, colour: colours.corridorCeiling },
    { axis: 0, at: hx0, a: corridor.y, b: hatch.z, colour: colours.corridorWall },
    { axis: 0, at: hx1, a: corridor.y, b: hatch.z, colour: colours.corridorWall },
    { axis: 1, at: corridor.y[1], a: hatch.x, b: hatch.z, colour: colours.corridorEnd },
  ];
  // the hatch, slid up by t of its travel: what has gone up into the wall is hidden
  const bottom = hz0 + t * hatch.travel;
  if (bottom < hz1) faces.push({ axis: 1, at: y1, a: hatch.x, b: [bottom, hz1], colour: colours.hatch });
  return faces;
}

/** The scene's flat colours through each pixel centre. */
function picture(camera: BundleCamera, faces: Face[]): Rgba {
  const [w, h] = camera.size;
  const img = blank(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const hit = nearest(camera.position, pixelRay(camera, x + 0.5, y + 0.5), faces);
      img.data.set([...(hit?.face.colour ?? [0, 0, 0]), 255], (y * w + x) * 4);
    }
  }
  return img;
}

/**
 * The first face the ray from `from` along `ray` meets, and how far along: with pixelRay's scaling that is the camera
 * depth. On a tie (an edge two faces share) the earlier face in the list wins.
 */
function nearest(from: Vec3, ray: Vec3, faces: Face[]): { face: Face; t: number } | null {
  let best: { face: Face; t: number } | null = null;
  for (const face of faces) {
    const d = ray[face.axis];
    if (d === 0) continue;
    const t = (face.at - from[face.axis]) / d;
    if (t <= 0 || (best && t >= best.t)) continue;
    const [i, j] = ([0, 1, 2] as const).filter(k => k !== face.axis) as [0 | 1 | 2, 0 | 1 | 2];
    const u = from[i] + ray[i] * t;
    const v = from[j] + ray[j] * t;
    if (u >= face.a[0] && u <= face.a[1] && v >= face.b[0] && v <= face.b[1]) best = { face, t };
  }
  return best;
}
