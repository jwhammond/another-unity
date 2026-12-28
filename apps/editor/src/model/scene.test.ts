// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { Projection } from '@another-unity/engine';
import { buildRoom } from '@another-unity/greybox';
import { buildScene, entryPoints, onPolygon, readScene, SceneError, type SceneDraft } from './scene';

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

describe('onPolygon', () => {
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  it('is inside, or within half a pixel of an edge', () => {
    expect(onPolygon({ x: 5, y: 5 }, square)).toBe(true);
    expect(onPolygon({ x: 10.4, y: 5 }, square)).toBe(true);
    expect(onPolygon({ x: 10.6, y: 5 }, square)).toBe(false);
    expect(onPolygon({ x: 20, y: 20 }, square)).toBe(false);
  });
});
