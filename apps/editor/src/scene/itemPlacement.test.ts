// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { parseGame, type GameContent, type ObjectDef, type RuleGroup } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { buildScene, pixelsPerMetreAt, type SceneDraft } from '../model/scene';
import { cornerRect, itemHeightPx, itemRect, pickupLineEdits, placedItemFiles, placing, resizedItemFiles, unplacedItemFiles } from './itemPlacement';
import { masksOf } from './mask';
import { applyScene, draftOf, sceneFiles } from './sceneEdit';
import { editYaml } from '../model/yamlEdit';

const RUINS: SceneDraft = {
  id: 'kessa.ruins',
  world: 'kessa',
  kind: 'walkable',
  scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [],
};
const BRIDGE: SceneDraft = { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: { arrival: { x: 320, y: 240 } }, hotspots: [] };
const ICON = 'art/items/rod/icon.png';

function gameFiles(rod: Partial<ObjectDef> | string = {}): Map<string, GameFile> {
  const files: Record<string, string> = {
    'game.yaml': stringify({ id: 'mine', start: { screen: 'kessa.ruins', entrance: 'arrival', awayTeam: ['captain'], leader: 'captain' } }),
    'objects/crew/captain.yaml': stringify({ id: 'captain', name: 'Captain', screen: null, crew: true }),
    'objects/items/rod.yaml': typeof rod === 'string' ? rod : stringify({ id: 'rod', name: 'Rod', screen: null, ...rod }),
    'objects/items/tricorder.yaml': stringify({ id: 'tricorder', name: 'Tricorder', screen: null, inventory: true }),
    'presentation.yaml': stringify({ art: { icons: { rod: ICON } } }),
  };
  for (const d of [RUINS, BRIDGE]) {
    const { screen, room } = buildScene(d);
    const path = d.id.replace('.', '/');
    files[`screens/${path}.yaml`] = stringify(screen);
    files[`rooms/${path}.json`] = `${JSON.stringify(room, null, 2)}\n`;
  }
  return new Map(Object.entries(files).map(([path, text]) => [path, { path, text, hash: `h-${path}` }]));
}

/** The game as the engine reads it: throws for anything it wouldn't run. */
const contentOf = (files: Map<string, GameFile>): GameContent =>
  parseGame([...files.values()].filter(f => f.path.endsWith('.yaml')).map(({ path, text }) => ({ path, text })));

function apply(files: Map<string, GameFile>, changes: { path: string; text: string | null }[]): Map<string, GameFile> {
  const out = new Map(files);
  for (const { path, text } of changes) {
    if (text === null) out.delete(path);
    else out.set(path, { path, text, hash: 'new' });
  }
  return out;
}

const text = (out: { path: string; text: string | null }[], path: string): string => {
  const found = out.filter(f => f.path === path);
  expect(found, path).toHaveLength(1);
  return found[0].text!;
};

/** Places the item in the scene as the Item tool does, and returns the game's files after it. */
function place(files: Map<string, GameFile>, scene: string, item: string, rect: [number, number, number, number]): Map<string, GameFile> {
  const { changes } = placing(draftOf(files, scene), contentOf(files), files, item, rect, ICON);
  return apply(files, changes);
}

const rodOf = (files: Map<string, GameFile>) => parse(files.get('objects/items/rod.yaml')!.text) as ObjectDef & { on: { get: RuleGroup[]; use: RuleGroup[] } };
const roomOf = (files: Map<string, GameFile>, path: string) => JSON.parse(files.get(path)!.text) as RoomFile;

describe('placing items', () => {
  it('places an item: its file in the scene, the pick-up rules, a card layer', () => {
    const files = gameFiles({ inventory: false });
    const c = contentOf(files);
    const out = placedItemFiles(c, files, 'kessa.ruins', 'rod', [300, 400, 320, 430], 'art/items/rod/icon.png', true);
    const item = parse(text(out, 'objects/items/rod.yaml'));
    expect(item).toMatchObject({ screen: 'kessa.ruins', at: 'rod' });
    expect(item.inventory).toBeUndefined();
    expect(item.on.get[0].when.near).toEqual({ dist: 0.6, at: 'rod' });
    expect(item.on.use[0].when).toEqual({ other: '$none', near: { dist: 0.6, at: 'rod' } });
    expect(masksOf(parse(text(out, 'presentation.yaml')), 'kessa.ruins')).toContainEqual({ object: 'rod', image: 'art/items/rod/icon.png', rect: [300, 400, 20, 30], depth: 430, card: true });
  });

  it('places an item on a click scene with no walk, and the game reads what the Item tool writes', () => {
    let files = place(gameFiles(), 'ship.bridge', 'rod', [100, 100, 130, 140]);
    const c = contentOf(files);
    expect(c.objects.rod).toMatchObject({ screen: 'ship.bridge' });
    expect(c.objects.rod.at).toBeUndefined();
    expect(c.objects.rod.on?.get).toEqual([{ do: [{ alter: { object: 'rod', get: true }, stop: true }] }]);
    expect(roomOf(files, 'rooms/ship/bridge.json').hotspots.map(h => [h.object, h.kind])).toEqual([['rod', 'object']]);
    expect(draftOf(files, 'ship.bridge').hotspots).toEqual([{ object: 'rod', kind: 'item', rect: [100, 100, 130, 140] }]);

    files = place(gameFiles(), 'kessa.ruins', 'rod', [300, 400, 320, 430]);
    const walked = contentOf(files);
    // (the walk-to point is below its bottom middle, on the floor)
    expect(draftOf(files, 'kessa.ruins').hotspots).toEqual([{ object: 'rod', kind: 'item', rect: [300, 400, 320, 430], walkTo: { x: 310, y: 442 } }]);
    expect(walked.screens['kessa.ruins'].markers.rod).toBeDefined();
    expect(walked.objects.rod).toMatchObject({ screen: 'kessa.ruins', at: 'rod' });
  });

  it("keeps an item's hand-written use rules, the pick-up first", () => {
    const rod = [
      'id: rod',
      'name: Rod',
      'screen: null',
      'on:',
      '  use:',
      '    # the author\'s own rule',
      '    - when: { other: tricorder }',
      '      do: [{ say: { who: captain, text: It hums. } }]',
      '',
    ].join('\n');
    let files = place(gameFiles(rod), 'kessa.ruins', 'rod', [300, 400, 320, 430]);
    const own = { when: { other: 'tricorder' }, do: [{ say: { who: 'captain', text: 'It hums.' } }] };
    expect(rodOf(files).on.use).toHaveLength(2);
    expect(rodOf(files).on.use[0].when).toEqual({ other: '$none', near: { dist: 0.6, at: 'rod' } });
    expect(rodOf(files).on.use[1]).toEqual(own);
    // (still over the author's rule, not the pick-up put ahead of it)
    expect(files.get('objects/items/rod.yaml')!.text).toMatch(/# the author's own rule\n\s+- when: \{ other: tricorder \}/);

    // (a line said as it is picked up, set on the hotspot panel, stays through a move)
    const c = contentOf(files);
    const said = { speaker: 'captain', line: { text: 'Got it.' } };
    files = apply(files, [{ path: 'objects/items/rod.yaml', text: editYaml(files.get('objects/items/rod.yaml')!.text, pickupLineEdits(c.objects.rod, said)!) }]);
    const moved = applyScene(draftOf(files, 'kessa.ruins'), { type: 'moveHotspot', object: 'rod', rect: [400, 380, 420, 410] });
    files = apply(files, sceneFiles(moved, contentOf(files), files));
    files = place(files, 'kessa.ruins', 'rod', [200, 350, 220, 380]);
    const use = rodOf(files).on.use;
    expect(use).toHaveLength(2);
    expect(use[0].do).toEqual([{ say: { who: 'captain', text: 'Got it.' } }, { alter: { object: 'rod', get: true }, stop: true }]);
    expect(use[1]).toEqual(own);
    expect(rodOf(files).on.get[0].do[0]).toEqual({ say: { who: 'captain', text: 'Got it.' } });
    expect(files.get('objects/items/rod.yaml')!.text).toMatch(/# the author's own rule\n\s+- when: \{ other: tricorder \}/);
    expect(() => contentOf(files)).not.toThrow();
  });

  it('leaves a hand-written pick-up alone', () => {
    // (no stop: not as the editor writes it)
    const get: RuleGroup[] = [{ do: [{ say: { who: 'captain', text: 'Careful.' } }, { alter: { object: 'rod', get: true } }] }];
    const files = place(gameFiles({ on: { get } }), 'ship.bridge', 'rod', [100, 100, 130, 140]);
    expect(rodOf(files).on).toEqual({ get });
    expect(rodOf(files).screen).toBe('ship.bridge');
  });

  it('moves an item placed elsewhere', () => {
    let files = place(gameFiles(), 'ship.bridge', 'rod', [100, 100, 130, 140]);
    expect(masksOf(parse(files.get('presentation.yaml')!.text), 'ship.bridge').map(m => m.object)).toEqual(['rod']);
    files = place(files, 'kessa.ruins', 'rod', [300, 400, 320, 430]);
    const presentation = parse(files.get('presentation.yaml')!.text);
    expect(masksOf(presentation, 'ship.bridge')).toEqual([]);
    expect(masksOf(presentation, 'kessa.ruins').map(m => m.object)).toEqual(['rod']);
    expect(roomOf(files, 'rooms/ship/bridge.json').hotspots).toEqual([]);
    expect(roomOf(files, 'rooms/kessa/ruins.json').hotspots.map(h => h.object)).toEqual(['rod']);
    const c = contentOf(files);
    expect(c.objects.rod).toMatchObject({ screen: 'kessa.ruins', at: 'rod' });
    expect(c.objects.rod.on?.get?.[0].when?.near).toEqual({ dist: 0.6, at: 'rod' });
  });

  it('takes an item out of a scene without deleting its file', () => {
    let files = place(gameFiles(), 'kessa.ruins', 'rod', [300, 400, 320, 430]);
    const d = applyScene(draftOf(files, 'kessa.ruins'), { type: 'delete', target: { object: 'rod' } });
    const changes = sceneFiles(d, contentOf(files), files);
    expect(changes.filter(f => f.text === null)).toEqual([]);
    files = apply(files, changes);
    const c = contentOf(files);
    expect(c.objects.rod.screen).toBeNull();
    expect(c.objects.rod.at).toBeUndefined();
    expect(c.objects.rod.inventory).toBeUndefined();
    expect(masksOf(parse(files.get('presentation.yaml')!.text), 'kessa.ruins')).toEqual([]);
    expect(c.screens['kessa.ruins'].markers.rod).toBeUndefined();
    // (and on its own)
    const placed = place(gameFiles(), 'ship.bridge', 'rod', [100, 100, 130, 140]);
    const out = unplacedItemFiles(contentOf(placed), placed, 'ship.bridge', 'rod');
    expect(parse(text(out, 'objects/items/rod.yaml'))).toMatchObject({ id: 'rod', screen: null });
  });

  it('moving an item moves its layer with it', () => {
    let files = place(gameFiles(), 'kessa.ruins', 'rod', [300, 400, 320, 430]);
    const moved = applyScene(draftOf(files, 'kessa.ruins'), { type: 'moveHotspot', object: 'rod', rect: [400, 400, 420, 430] });
    files = apply(files, sceneFiles(moved, contentOf(files), files));
    expect(masksOf(parse(files.get('presentation.yaml')!.text), 'kessa.ruins'))
      .toEqual([{ object: 'rod', image: ICON, rect: [400, 400, 20, 30], depth: 430, card: true }]);
  });

  it('an item moved to another row of a walkable scene is sized for it, standing where it was dropped', () => {
    let files = place(gameFiles(), 'kessa.ruins', 'rod', [300, 400, 320, 430]);
    const d = draftOf(files, 'kessa.ruins');
    // (dragged up the picture by 100 rows, its box as it was)
    const moved = applyScene(d, { type: 'moveHotspot', object: 'rod', rect: [400, 300, 420, 330] });
    const ratio = pixelsPerMetreAt(d, 330)! / pixelsPerMetreAt(d, 430)!;
    expect(ratio).toBeLessThan(1);
    const rect = itemRect({ x: 410, y: 330 }, 30 * ratio, 20 / 30);
    expect(moved.hotspots.find(h => h.object === 'rod')?.rect).toEqual(rect);
    expect(rect[3] - rect[1]).toBeLessThan(30);
    files = apply(files, sceneFiles(moved, contentOf(files), files));
    expect(masksOf(parse(files.get('presentation.yaml')!.text), 'kessa.ruins'))
      .toEqual([{ object: 'rod', image: ICON, rect: [rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1]], depth: 330, card: true }]);
    // (on a click scene, and for any other hotspot, a move keeps the box's size)
    const bridge = draftOf(place(gameFiles(), 'ship.bridge', 'rod', [100, 100, 130, 140]), 'ship.bridge');
    expect(applyScene(bridge, { type: 'moveHotspot', object: 'rod', rect: [200, 300, 230, 340] }).hotspots[0].rect).toEqual([200, 300, 230, 340]);
  });

  it("an item's corner sizes it, the same shape, standing where it was", () => {
    // (the top right corner of a 32×48 box standing on (100, 140), dragged to twice as far from there)
    expect(cornerRect([84, 92, 116, 140], { x: 132, y: 44 })).toEqual([68, 44, 132, 140]);
    // (half as far, or anywhere along that line's direction)
    expect(cornerRect([84, 92, 116, 140], { x: 108, y: 116 })).toEqual([92, 116, 108, 140]);
    // (never less than 4 pixels tall)
    expect(cornerRect([84, 92, 116, 140], { x: 100, y: 200 })).toEqual([99, 136, 102, 140]);
    // (through moveHotspot, on either kind of scene: the layer goes with it)
    for (const scene of ['ship.bridge', 'kessa.ruins']) {
      let files = place(gameFiles(), scene, 'rod', [84, 92, 116, 140]);
      const before = draftOf(files, scene).hotspots[0].rect;
      const rect = cornerRect(before, { x: before[2] + 16, y: before[1] - 48 });
      const sized = applyScene(draftOf(files, scene), { type: 'moveHotspot', object: 'rod', rect });
      expect(sized.hotspots[0].rect, scene).toEqual(rect);
      files = apply(files, sceneFiles(sized, contentOf(files), files));
      expect(masksOf(parse(files.get('presentation.yaml')!.text), scene)[0].rect, scene).toEqual([rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1]]);
    }
  });

  it("a new height redraws an item where it lies on a walkable scene, and not on a click scene", () => {
    let files = place(gameFiles(), 'kessa.ruins', 'rod', [300, 400, 320, 430]);
    const d = draftOf(files, 'kessa.ruins');
    files = apply(files, resizedItemFiles(contentOf(files), files, 'rod', 0.4));
    const rect = itemRect({ x: 310, y: 430 }, itemHeightPx(d, 430, 0.4), 20 / 30);
    expect(draftOf(files, 'kessa.ruins').hotspots.find(h => h.object === 'rod')?.rect).toEqual(rect);
    expect(masksOf(parse(files.get('presentation.yaml')!.text), 'kessa.ruins'))
      .toEqual([{ object: 'rod', image: ICON, rect: [rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1]], depth: 430, card: true }]);
    // (the same height again changes nothing)
    expect(resizedItemFiles(contentOf(files), files, 'rod', 0.4)).toEqual([]);

    const bridge = place(gameFiles(), 'ship.bridge', 'rod', [100, 100, 130, 140]);
    expect(resizedItemFiles(contentOf(bridge), bridge, 'rod', 0.4)).toEqual([]);
    // (lying nowhere)
    expect(resizedItemFiles(contentOf(gameFiles()), gameFiles(), 'rod', 0.4)).toEqual([]);
  });

  it("sizes an item by the scene's scale, or 48 px without one", () => {
    // (full scale, 256, is 80 pixels to the metre: 0.0125 m a pixel)
    expect(pixelsPerMetreAt(RUINS, 460)).toBeCloseTo(80, 1);
    expect(itemHeightPx(RUINS, 460, 0.15)).toBeCloseTo(12, 1);
    // (at the far figure's row, 160 of 256)
    expect(itemHeightPx(RUINS, 300, 0.4)).toBeCloseTo(20, 1);
    expect(pixelsPerMetreAt(BRIDGE, 300)).toBeNull();
    expect(itemHeightPx(BRIDGE, 300, 0.15)).toBe(48);
    expect(itemHeightPx({ ...RUINS, scale: null }, 460, 0.15)).toBe(48);
    // (the picture's aspect gives the width; its bottom middle is where it was put)
    expect(itemRect({ x: 310, y: 430 }, 30, 2 / 3)).toEqual([300, 400, 320, 430]);
    expect(itemRect({ x: 100, y: 200 }, 48, 1.5)).toEqual([64, 152, 136, 200]);
  });
});
