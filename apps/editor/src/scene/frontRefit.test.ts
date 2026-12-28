// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { parseGame, type GameContent } from '@another-unity/engine';
import { greyFromFront } from '@another-unity/engine/view/frontRows';
import { decodeGrey16, encodeGrey16, type Grey16 } from '@another-unity/engine/view/grey16';
import type { DepthNotes, RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { NEW_FLOOR } from '../map/mapEdits';
import { buildScene, type SceneDraft } from '../model/scene';
import { depthProjection, floorReport, frontBasis, metricFront, metricGrid, NO_DEPTH_SCENE, relativeFront, relativeGrid } from './frontMap';
import { editorState, textOf, write } from '../store';
import { refitFront, refitSaveStep, refitStaleFronts, staleFronts, type RefitDeps } from './frontRefit';
import { draftOf, withChanges } from './sceneEdit';

const DEPTH = 'art/rooms/away/landing/depth.png';
const FRONT = 'art/rooms/away/landing/front.png';
const ROOM = 'rooms/away/landing.json';
const FAR = 80;

const LANDING: SceneDraft = { id: 'away.landing', world: 'away', kind: 'walkable', ...NEW_FLOOR, entries: { arrival: { x: 320, y: 400 } }, hotspots: [] };
const BRIDGE: SceneDraft = { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: { arrival: { x: 320, y: 240 } }, hotspots: [] };

/** A width×height grey picture whose value at each pixel is `at(row, column)`. */
function greyOf(width: number, height: number, at: (row: number, x: number) => number): Grey16 {
  const data = new Uint16Array(width * height);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) data[j * width + i] = at(j, i);
  return { width, height, data };
}

/** An estimate of the landing: larger nearer, a pillar at columns 300-340 down to row 400. */
const estimate = greyOf(640, 480, (row, x) => 100 * Math.max(0, (x >= 300 && x <= 340 && row <= 400 ? 400 : row) - 100));

/** The notes an import of the estimate into the scene as drawn leaves. */
function relativeNotes(d: SceneDraft): DepthNotes {
  const { p90, samples } = relativeFront(relativeGrid(estimate), d);
  return { kind: 'relative', size: [640, 480], p90, samples, basis: frontBasis(d) };
}

/** The game's files: the landing (with depth notes, and its depth and front named) and the bridge, a click scene, each as drawn. */
function gameFiles(...scenes: SceneDraft[]): Map<string, GameFile> {
  return gameFilesNaming({ depth: DEPTH, front: FRONT }, ...scenes);
}

/** gameFiles with the landing's art.rooms entry as given. */
function gameFilesNaming(art: Record<string, string>, ...scenes: SceneDraft[]): Map<string, GameFile> {
  const files: Record<string, string> = {
    'game.yaml': stringify({ id: 'mine', start: { screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain'], leader: 'captain' } }),
    'objects/crew/captain.yaml': stringify({ id: 'captain', name: 'Captain', screen: null, crew: true }),
    'presentation.yaml': stringify({ art: { rooms: { 'away.landing': art } } }),
  };
  for (const d of scenes) {
    const { screen, room } = buildScene(d);
    const path = d.id.replace('.', '/');
    files[`screens/${path}.yaml`] = stringify(screen);
    files[`rooms/${path}.json`] = `${JSON.stringify(room, null, 2)}\n`;
  }
  return new Map(Object.entries(files).map(([path, text]) => [path, { path, text, hash: `h-${path}` }]));
}

const contentOf = (files: Map<string, GameFile>): GameContent =>
  parseGame([...files.values()].filter(f => f.path.endsWith('.yaml')).map(({ path, text }) => ({ path, text })));

/** The landing with its floor's near right corner moved, its notes still those of the floor as it was. */
function moved(notes: DepthNotes): SceneDraft {
  const floor = NEW_FLOOR.floor.map(f => ({ ...f, points: f.points.map(p => (p.x === 600 && p.y === 470 ? { x: 560, y: 476 } : p)) }));
  return { ...LANDING, floor, depth: notes };
}

/** Deps over the files, whose media are the given files' bytes; keeps what is sent. */
function depsOf(files: Map<string, GameFile>, media: Record<string, Uint8Array>) {
  const sent = new Map<string, Blob>();
  const deps = {
    files,
    c: contentOf(files),
    load: vi.fn(async (path: string) => {
      const bytes = media[path];
      if (!bytes) throw new Error(`404 ${path}`);
      return bytes;
    }),
    pixels: vi.fn(async (): Promise<Grey16> => { throw new Error('not a picture the browser can read'); }),
    send: vi.fn(async (path: string, f: Blob) => {
      sent.set(path, f);
      return { ok: true, problems: [] as string[] };
    }),
  } satisfies RefitDeps;
  return { deps, sent };
}

const roomOf = (text: string | null | undefined) => JSON.parse(text!) as RoomFile;

describe('staleFronts', () => {
  it('lists a scene whose floor has moved since its front map was made, and no scene as it was drawn', () => {
    const notes = relativeNotes(LANDING);
    const current = gameFiles({ ...LANDING, depth: notes }, BRIDGE);
    // (the notes the import keeps, from the draft the scene screen reads, are those the checks read)
    expect(frontBasis(draftOf(current, 'away.landing'))).toBe(notes.basis);
    expect(staleFronts(current, contentOf(current))).toEqual([]);

    const files = gameFiles(moved(notes), BRIDGE);
    expect(staleFronts(files, contentOf(files))).toEqual(['away.landing']);
  });

  it('leaves out click scenes and scenes without per-pixel depth, which have no front map to make', () => {
    const notes = relativeNotes(LANDING);
    const files = gameFiles({ ...moved(notes), scale: null }, { ...BRIDGE, depth: notes });
    expect(staleFronts(files, contentOf(files))).toEqual([]);
  });
});

describe('refitFront', () => {
  it('makes an estimated front map again from its original, sends it, and returns the room with its new notes', async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { deps, sent } = depsOf(files, { [DEPTH]: await encodeGrey16(estimate) });
    const r = await refitFront('away.landing', deps);
    expect(r.problems).toEqual([]);
    expect([...sent.keys()]).toEqual([FRONT]);

    const now = draftOf(files, 'away.landing');
    const fitted = relativeFront(relativeGrid(estimate), now);
    expect((await decodeGrey16(new Uint8Array(await sent.get(FRONT)!.arrayBuffer()))).data).toEqual(greyFromFront(fitted.map).data);
    expect(r.changes.map(c => c.path)).toEqual([ROOM]);
    const room = roomOf(r.changes[0]!.text);
    expect(room.editor?.depth).toEqual({ kind: 'relative', size: [640, 480], p90: fitted.p90, samples: fitted.samples, basis: frontBasis(now) });
    // (the rest of the room as it was)
    const was = roomOf(files.get(ROOM)!.text);
    expect({ ...room, editor: { ...room.editor!, depth: was.editor!.depth } }).toEqual(was);

    const after = withChanges(files, r.changes);
    expect(staleFronts(after, contentOf(after))).toEqual([]);
  });

  it('makes a rendered front map again through the scene as it is now, at its far distance', async () => {
    const p = (depthProjection(LANDING) as Extract<ReturnType<typeof depthProjection>, { projection: unknown }>).projection;
    const raw = greyOf(640, 480, row => {
      const y = row + 0.5;
      return y <= p.params.horizonY + 1 ? 65535 : Math.min(65535, Math.round((p.groundDistance(y) / FAR) * 65535));
    });
    const notes: DepthNotes = { kind: 'metric', size: [640, 480], far: FAR, p90: 0, samples: 1, basis: frontBasis(LANDING) };
    const files = gameFiles(moved(notes), BRIDGE);
    const { deps, sent } = depsOf(files, { [DEPTH]: await encodeGrey16(raw) });
    const r = await refitFront('away.landing', deps);
    expect(r.problems).toEqual([]);

    const now = draftOf(files, 'away.landing');
    const front = metricFront(metricGrid(raw.data, 640, 480, FAR), FAR, (depthProjection(now) as { projection: typeof p }).projection);
    expect((await decodeGrey16(new Uint8Array(await sent.get(FRONT)!.arrayBuffer()))).data).toEqual(greyFromFront(front).data);
    expect(roomOf(r.changes[0]!.text).editor?.depth).toEqual({ ...notes, ...floorReport(front, now), basis: frontBasis(now) });
  });

  it("leaves the scene stale and says so when its original isn't there", async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { deps } = depsOf(files, {});
    const r = await refitFront('away.landing', deps);
    expect(r).toEqual({ changes: [], problems: [`can't refit the front map of away.landing: ${DEPTH} is not there`] });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('refuses, never throwing, a scene that has no per-pixel depth', async () => {
    const files = gameFiles({ ...moved(relativeNotes(LANDING)), scale: null }, BRIDGE);
    const { deps } = depsOf(files, { [DEPTH]: await encodeGrey16(estimate) });
    expect(await refitFront('away.landing', deps)).toEqual({ changes: [], problems: [NO_DEPTH_SCENE] });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('refuses a scene whose front map presentation.yaml does not name, sending nothing', async () => {
    const files = gameFilesNaming({ depth: DEPTH }, moved(relativeNotes(LANDING)), BRIDGE);
    const { deps } = depsOf(files, { [DEPTH]: await encodeGrey16(estimate) });
    expect(await refitFront('away.landing', deps)).toEqual({ changes: [], problems: ["can't refit the front map of away.landing: presentation.yaml names no front map"] });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("skips a scene widened over a depth map made for its old width, saying so, rather than stretch it", async () => {
    // (the 640 estimate's notes; the scene since made 1024 wide, which changes its basis)
    const wide: SceneDraft = { ...LANDING, width: 1024, depth: relativeNotes(LANDING) };
    const files = gameFiles(wide, BRIDGE);
    expect(staleFronts(files, contentOf(files))).toEqual(['away.landing']);
    const { deps } = depsOf(files, { [DEPTH]: await encodeGrey16(estimate) });
    const skipped = "can't refit the front map of away.landing: the depth map is 640×480: a depth map has the scene's shape, at least 1024×480";
    expect(await refitFront('away.landing', deps)).toEqual({ changes: [], problems: [skipped] });
    expect(deps.send).not.toHaveBeenCalled();
    expect(await refitStaleFronts(deps)).toEqual({ changes: [], problems: [skipped] });
  });

  it('skips a rendered depth map made for a 640 scene the same way', async () => {
    const notes: DepthNotes = { kind: 'metric', size: [640, 480], far: FAR, p90: 0, samples: 1, basis: frontBasis(LANDING) };
    const files = gameFiles({ ...LANDING, width: 1024, depth: notes }, BRIDGE);
    const { deps } = depsOf(files, { [DEPTH]: await encodeGrey16(greyOf(640, 480, () => 65535)) });
    expect(await refitFront('away.landing', deps)).toEqual({
      changes: [],
      problems: ["can't refit the front map of away.landing: the depth map is 640×480: a depth map has the scene's shape, at least 1024×480"],
    });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("passes on the server's refusal of the front map", async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { deps } = depsOf(files, { [DEPTH]: await encodeGrey16(estimate) });
    deps.send.mockResolvedValueOnce({ ok: false, problems: ['no room'] });
    expect(await refitFront('away.landing', deps)).toEqual({ changes: [], problems: ["can't refit the front map of away.landing: no room"] });
  });
});

describe('refitStaleFronts', () => {
  it('refits each stale scene, gathering their changes and problems', async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { deps } = depsOf(files, { [DEPTH]: await encodeGrey16(estimate) });
    const r = await refitStaleFronts(deps);
    expect(r.problems).toEqual([]);
    expect(r.changes.map(c => c.path)).toEqual([ROOM]);

    const missing = await refitStaleFronts(depsOf(files, {}).deps);
    expect(missing).toEqual({ changes: [], problems: [`can't refit the front map of away.landing: ${DEPTH} is not there`] });
  });
});

describe('refitSaveStep', () => {
  /** The store with the files as unsaved changes, and the step over media of the given bytes. */
  function stepOver(files: Map<string, GameFile>, media: Record<string, Uint8Array>) {
    for (const f of files.values()) write(f.path, f.text);
    const { deps, sent } = depsOf(files, media);
    return { step: refitSaveStep({ load: deps.load, pixels: deps.pixels, send: deps.send }), deps, sent };
  }

  it("keeps an edit made to the room while the refit ran, with the refit's notes put into it", async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { step, deps } = stepOver(files, {});
    expect(editorState().problems).toEqual([]);
    let loaded!: (bytes: Uint8Array) => void;
    deps.load.mockReturnValueOnce(new Promise(r => { loaded = r; }));
    const running = step();
    expect(deps.load).toHaveBeenCalledWith(DEPTH);

    // (a change to the room while the original loads)
    const edited = roomOf(files.get(ROOM)!.text);
    edited.editor!.beams = ['away.landing.pad'];
    write(ROOM, `${JSON.stringify(edited, null, 2)}\n`);
    loaded(await encodeGrey16(estimate));
    expect(await running).toEqual([]);

    const room = roomOf(textOf(ROOM));
    expect(room.editor?.beams).toEqual(['away.landing.pad']);
    expect(room.editor?.depth?.basis).toBe(frontBasis(draftOf(files, 'away.landing')));
    expect({ ...room, editor: { ...room.editor!, depth: edited.editor!.depth } }).toEqual(edited);
  });

  it("keeps the notes of a depth map imported again while the refit ran, with their basis blanked so the next save refits", async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { step, deps } = stepOver(files, {});
    let loaded!: (bytes: Uint8Array) => void;
    deps.load.mockReturnValueOnce(new Promise(r => { loaded = r; }));
    const running = step();

    // (a rendered map imported over the estimate while the original loads)
    const imported = roomOf(files.get(ROOM)!.text);
    const notes: DepthNotes = { kind: 'metric', far: FAR, size: [640, 480], p90: 0.5, samples: 99, basis: frontBasis(draftOf(files, 'away.landing')) };
    imported.editor!.depth = notes;
    write(ROOM, `${JSON.stringify(imported, null, 2)}\n`);
    loaded(await encodeGrey16(estimate));
    expect(await running).toEqual([]);

    const room = roomOf(textOf(ROOM));
    expect(room.editor?.depth).toEqual({ ...notes, basis: '' });
    expect({ ...room, editor: { ...room.editor!, depth: notes } }).toEqual(imported);
    const now = new Map([...files.values()].map(f => [f.path, { ...f, text: textOf(f.path)! }]));
    expect(staleFronts(now, editorState().content!)).toEqual(['away.landing']);
  });

  it('writes the refitted room as it is when nothing changed meanwhile', async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { step } = stepOver(files, { [DEPTH]: await encodeGrey16(estimate) });
    expect(await step()).toEqual([]);
    expect(roomOf(textOf(ROOM)).editor?.depth?.basis).toBe(frontBasis(draftOf(files, 'away.landing')));
    expect(staleFronts(new Map([...files.values()].map(f => [f.path, { ...f, text: textOf(f.path)! }])), editorState().content!)).toEqual([]);
  });

  it("refits nothing while the files don't parse: the content is from before they broke", async () => {
    const files = gameFiles(moved(relativeNotes(LANDING)), BRIDGE);
    const { step, deps } = stepOver(files, { [DEPTH]: await encodeGrey16(estimate) });
    write('game.yaml', 'id: mine\n');
    expect(editorState().problems).not.toEqual([]);
    expect(await step()).toEqual([]);
    expect(deps.load).not.toHaveBeenCalled();
    expect(textOf(ROOM)).toBe(files.get(ROOM)!.text);
  });
});
