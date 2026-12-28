// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { Projection } from '@another-unity/engine';
import { buildRoom } from '@another-unity/greybox';
import { buildScene, entryPoints, figureScaleAt, onPolygon, readScene, scaleLine, SceneError, type SceneDraft } from './scene';

const walkable = (): SceneDraft => ({
  id: 'kessa.ruins',
  world: 'kessa',
  kind: 'walkable',
  scale: { near: { y: 440, scale: 256 }, far: { y: 300, scale: 140 } },
  floor: [
    { region: 'courtyard', points: [{ x: 100, y: 420 }, { x: 540, y: 420 }, { x: 460, y: 310 }, { x: 180, y: 310 }], open: true },
    { region: 'rubble', points: [{ x: 300, y: 350 }, { x: 360, y: 350 }, { x: 330, y: 380 }], open: false },
  ],
  entries: { arrival: { x: 320, y: 400 }, from_gate: { x: 150.5, y: 405.25 } },
  hotspots: [
    { object: 'kessa.ruins.statue', kind: 'look', rect: [280, 250, 340, 330], walkTo: { x: 310, y: 345 } },
    { object: 'kessa.ruins.to_gate', kind: 'exit', rect: [500, 300, 560, 400] },
    { object: 'kessa.ruins.beam_up', kind: 'beam', rect: [20, 380, 80, 440] },
    { object: 'kessa.ruins.guard', kind: 'character', rect: [400, 280, 440, 380], walkTo: { x: 380, y: 390.5 } },
  ],
});

const click = (): SceneDraft => ({
  id: 'ship.bridge',
  world: 'ship',
  kind: 'click',
  scale: null,
  floor: [],
  entries: { arrival: { x: 320, y: 399 } },
  hotspots: [{ object: 'ship.bridge.console', kind: 'look', rect: [200, 200, 300, 260] }],
});

/** Equal, with numbers within 0.01. */
function expectClose(actual: unknown, expected: unknown, path = '$'): void {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    expect(Math.abs((actual as number) - expected), `${path}: ${actual} vs ${expected}`).toBeLessThanOrEqual(0.01);
  } else if (expected !== null && typeof expected === 'object') {
    expect(actual !== null && typeof actual === 'object', path).toBe(true);
    expect(Object.keys(actual as object).sort(), path).toEqual(Object.keys(expected).sort());
    for (const [k, v] of Object.entries(expected)) expectClose((actual as Record<string, unknown>)[k], v, `${path}.${k}`);
  } else {
    expect(actual, path).toEqual(expected);
  }
}

describe('scene geometry', () => {
  it('round-trips a walkable draft', () => {
    const d = walkable();
    const { screen, room } = buildScene(d);
    expectClose(readScene(screen, room), d);
  });

  it("keeps the depth map's notes in the room's editor notes, and reads them back", () => {
    const depth = { kind: 'metric' as const, size: [640, 480] as [number, number], far: 80, p90: 1.5, basis: '{"scale":[440]}' };
    const { screen, room } = buildScene({ ...walkable(), depth });
    expect(room.editor!.depth).toEqual(depth);
    expect(readScene(screen, room).depth).toEqual(depth);
    const without = buildScene(walkable());
    expect(without.room.editor).not.toHaveProperty('depth');
    expect(readScene(without.screen, without.room)).not.toHaveProperty('depth');
  });

  it('writes the camera into the pixel metric, places markers with it, and reads it back', () => {
    const draft = walkable();
    const camera = { focalPx: 514.7, pitch: 14 };
    const { screen, room } = buildScene({ ...draft, camera });
    expect(screen.pixelMetric!.camera).toEqual(camera);
    expect(screen.markers.arrival).toEqual(new Projection(screen.pixelMetric!).toWorld(draft.entries.arrival!.x, draft.entries.arrival!.y));
    expect(screen.markers.arrival!.z).not.toBe(buildScene(draft).screen.markers.arrival!.z);
    expect(room.camera.yfov).toBeCloseTo(2 * Math.atan(240 / (514.7 / Math.cos((14 * Math.PI) / 180))), 4);
    expect(readScene(screen, room).camera).toEqual(camera);
    expect(buildScene(draft).screen.pixelMetric).not.toHaveProperty('camera');
    expect(buildScene({ ...click(), camera }).screen.pixelMetric).not.toHaveProperty('camera');
  });

  it('reads an item hotspot back as kind item', () => {
    const d = walkable();
    d.hotspots.push({ object: 'rod', kind: 'item', rect: [200, 380, 216, 400], walkTo: { x: 208, y: 412 } });
    const { screen, room } = buildScene(d);
    expect(room.editor?.items).toEqual(['rod']);
    expect(room.hotspots.find(h => h.object === 'rod')?.kind).toBe('object');
    expect(Object.keys(screen.markers)).toContain('rod');
    expectClose(readScene(screen, room), d);
    // (a room without items writes no list, so rooms saved before items read as they were)
    expect(buildScene(walkable()).room.editor).not.toHaveProperty('items');
  });

  it('fits the projection from the two scale figures', () => {
    const { screen, room } = buildScene(walkable());
    expect(screen.pixelMetric?.kind).toBe('perspective');
    expect(screen.pixelMetric?.slope).toBeCloseTo(0.8286, 3);
    expect(Math.abs(screen.pixelMetric!.horizonY - 131.0)).toBeLessThanOrEqual(0.1);
    expect(room.projection.slope).toBe(screen.pixelMetric?.slope);
    expect(room.camera.kind).toBe('perspective');
    // each corner carries the line's scale, whole, as the screen schema wants
    const courtyard = screen.pixelMetric!.floor[0];
    expect(courtyard.region).toBe('courtyard');
    expect(courtyard.points.map(p => p.scale)).toEqual([239, 239, 148, 148]);
  });

  it('writes corner scales above full size, up to 512', () => {
    const d: SceneDraft = {
      ...walkable(),
      scale: { near: { y: 460, scale: 480 }, far: { y: 300, scale: 160 } },
      floor: [{ region: 'courtyard', open: true, points: [{ x: 100, y: 520 }, { x: 540, y: 470 }, { x: 460, y: 310 }, { x: 180, y: 310 }] }],
    };
    expect(buildScene(d).screen.pixelMetric!.floor[0].points.map(p => p.scale)).toEqual([512, 500, 180, 180]);
  });

  it('gives the scale figures\' line at a row, unclamped', () => {
    const d: SceneDraft = { ...walkable(), scale: { near: { y: 460, scale: 480 }, far: { y: 300, scale: 160 } } };
    expect(figureScaleAt(d, 520)).toBe(600);
    expect(figureScaleAt(d, 300)).toBe(160);
    expect(figureScaleAt({ ...d, scale: null }, 400)).toBeNull();
    expect(figureScaleAt(click(), 400)).toBeNull();
    expect(figureScaleAt({ ...d, scale: { near: { y: 300, scale: 480 }, far: { y: 300, scale: 160 } } }, 400)).toBeNull();
  });

  it('writes the floor as regions in metres, and the hotspots and entries on it', () => {
    const { screen, room } = buildScene(walkable());
    const projection = new Projection(screen.pixelMetric!);
    expect(screen.regions).toEqual({ courtyard: true, rubble: false });
    expect(room).toMatchObject({ generated: 'apps/editor', screen: 'kessa.ruins', world: 'kessa', background: null });
    expect(screen.world).toBe('kessa');
    expect(room.regions[0]).toMatchObject({ name: 'courtyard', walkable: true, type: 1 });
    expect(room.regions[1]).toMatchObject({ name: 'rubble', walkable: false, type: 0 });
    expect(room.regions[0].points[0]).toEqual(projection.toWorld(100, 420));
    expect(room.regions[0].triangles).toHaveLength(2);
    expect(screen.markers.arrival).toEqual(projection.toWorld(320, 400));
    expect(screen.markers['kessa.ruins.statue']).toEqual(projection.toWorld(310, 345));
    expect(room.markers).toEqual(screen.markers);
    expect(room.hotspots.map(h => h.kind)).toEqual(['object', 'transition', 'transition', 'walker']);
    const statue = room.hotspots[0];
    // standing on its rectangle's bottom middle, sized by the floor's scale there
    expect(statue).toMatchObject({ object: 'kessa.ruins.statue', rect: [280, 250, 340, 330], order: 330, pickable: true, depth: 0.05 });
    expect(statue.at).toEqual(projection.toWorld(310, 330));
    expect(statue.width).toBeCloseTo(60 * projection.unitsPerPixel(330), 3);
    expect(statue.height).toBeCloseTo(80 * projection.unitsPerPixel(330), 3);
    // a character is drawn at the floor's scale, so its pixels are full-scale metres
    expect(room.hotspots[3].height).toBeCloseTo(100 * 0.0125, 3);
  });

  it('reads a room without the editor\'s notes from its metres', () => {
    const { screen, room } = buildScene(walkable());
    const d = readScene(screen, { ...room, editor: undefined });
    // (toWorld keeps a millimetre: a few hundredths of a pixel)
    expect(d.entries.arrival.x).toBeCloseTo(320, 0);
    expect(d.entries.arrival.y).toBeCloseTo(400, 0);
    expect(d.hotspots.map(h => h.kind)).toEqual(['look', 'exit', 'exit', 'character']);
    expect(d.scale).toEqual({ near: { y: 420, scale: 239 }, far: { y: 310, scale: 148 } });
  });

  it('builds a room greybox accepts', () => {
    const { room } = buildScene(walkable());
    const names = buildRoom(room).getRoot().listNodes().map(n => n.getName());
    expect(names).toEqual(expect.arrayContaining(['region:courtyard', 'marker:arrival', 'hotspot:kessa.ruins.statue', 'camera:main']));
  });

  it('a click scene is flat, floorless and a closeup', () => {
    const d = click();
    const { screen, room } = buildScene(d);
    expect(screen.pixelMetric).toMatchObject({ kind: 'flat', floor: [] });
    expect(screen.startup).toEqual({ closeup: true });
    expect(screen.regions).toBeUndefined();
    expect(room.regions).toEqual([]);
    expect(room.camera.kind).toBe('flat');
    expectClose(readScene(screen, room), d);
  });

  it('refuses a floor polygon that crosses itself', () => {
    const d = walkable();
    d.floor = [{ region: 'bowtie', points: [{ x: 100, y: 320 }, { x: 300, y: 420 }, { x: 300, y: 320 }, { x: 100, y: 420 }], open: true }];
    expect(() => buildScene(d)).toThrow(SceneError);
    expect(() => buildScene(d)).toThrow(/bowtie/);
  });

  it('refuses a floor polygon with fewer than three points', () => {
    const d = walkable();
    d.floor = [{ region: 'sliver', points: [{ x: 100, y: 320 }, { x: 300, y: 420 }], open: true }];
    expect(() => buildScene(d)).toThrow(SceneError);
    expect(() => buildScene(d)).toThrow(/sliver/);
  });

  /** walkable() 1024 wide, its courtyard reaching x 1020. */
  const wide = (): SceneDraft => ({
    ...walkable(),
    width: 1024,
    floor: [
      { region: 'courtyard', points: [{ x: 100, y: 420 }, { x: 1020, y: 420 }, { x: 940, y: 310 }, { x: 180, y: 310 }], open: true },
      { region: 'rubble', points: [{ x: 300, y: 350 }, { x: 360, y: 350 }, { x: 330, y: 380 }], open: false },
    ],
  });

  it('writes and reads a wide scene, centred on its middle column', () => {
    const { screen } = buildScene(wide());
    expect(screen.width).toBe(1024);
    expect(screen.pixelMetric!.centerX).toBe(512);
    expect(readScene(screen, buildScene(wide()).room).width).toBe(1024);
    expect(buildScene(walkable()).screen.width).toBeUndefined();
    expect(buildScene(walkable()).screen.pixelMetric!.centerX).toBeUndefined();
  });

  it("places a wide scene's markers about its middle column, and reads its draft back", () => {
    const d = wide();
    d.entries.middle = { x: 512, y: 400 };
    d.entries.east = { x: 1000, y: 415 };
    const { screen, room } = buildScene(d);
    expect(screen.markers.middle.x).toBe(0);
    expect(room.projection.centerX).toBe(512);
    expect(new Projection(screen.pixelMetric!).toPixel(screen.markers.east).x).toBeCloseTo(1000, 1);
    expectClose(readScene(screen, room), d);
    // (read from the metres alone, without the editor's notes)
    const { editor: _, ...bare } = room;
    expect(readScene(screen, bare).entries.east.x).toBeCloseTo(1000, 1);
  });

  it('builds a scene 640 wide exactly as one without a width', () => {
    expect(buildScene({ ...walkable(), width: 640 })).toEqual(buildScene(walkable()));
    expect(buildScene({ ...click(), width: 640 })).toEqual(buildScene(click()));
  });

  it('refuses a width the engine cannot take', () => {
    expect(() => buildScene({ ...click(), width: 1024 })).toThrow(new SceneError('a click scene is 640 wide'));
    for (const width of [639, 2049, 700.5]) {
      expect(() => buildScene({ ...wide(), width })).toThrow(`a scene's width is a whole number of pixels from 640 to 2048: not ${width}`);
    }
  });

  it('an entry point off every floor polygon is still written', () => {
    const d = walkable();
    d.entries.lost = { x: 10, y: 470 };
    const { screen, room } = buildScene(d);
    expect(screen.markers.lost).toBeDefined();
    expect(room.markers.lost).toEqual(screen.markers.lost);
    expectClose(readScene(screen, room).entries.lost, { x: 10, y: 470 });
  });
});

describe('entryPoints', () => {
  it("leaves out the markers objects stand at and entries' team slots", () => {
    const screen = { id: 'kessa.ruins', markers: Object.fromEntries(['arrival', 'arrival.1', 'arrival.2', 'door_front', 'from_gate', 'kessa.ruins.statue', 'gate.1'].map(m => [m, { x: 0, z: 0 }])) };
    const objects = {
      door: { id: 'kessa.ruins.door', name: 'Door', screen: 'kessa.ruins', at: 'door_front' },
      statue: { id: 'kessa.ruins.statue', name: 'Statue', screen: 'kessa.ruins', at: 'kessa.ruins.statue' },
      // (on another screen: its marker name means nothing here)
      elsewhere: { id: 'kessa.gate.lamp', name: 'Lamp', screen: 'kessa.gate', at: 'from_gate' },
    };
    // ('gate.1' is a slot of no entry: an entry of its own)
    expect(entryPoints(screen, objects)).toEqual(['arrival', 'from_gate', 'gate.1']);
  });
});

describe('scaleLine', () => {
  it('is the line through the two figures (the Route preview sizes its figure by it), full scale without them', () => {
    const line = scaleLine({ near: { y: 440, scale: 256 }, far: { y: 300, scale: 140 } });
    expect(line(440)).toBe(256);
    expect(line(300)).toBe(140);
    expect(line(370)).toBe(198);
    expect(scaleLine(null)(123)).toBe(256);
    expect(() => scaleLine({ near: { y: 300, scale: 256 }, far: { y: 300, scale: 140 } })).toThrow(SceneError);
  });
});

describe('onPolygon', () => {
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  it('is inside, or within half a pixel of an edge', () => {
    expect(onPolygon({ x: 5, y: 5 }, square)).toBe(true);
    expect(onPolygon({ x: 10.4, y: 5 }, square)).toBe(true);
    expect(onPolygon({ x: 10.6, y: 5 }, square)).toBe(false);
    expect(onPolygon({ x: 20, y: 20 }, square)).toBe(false);
  });
});
