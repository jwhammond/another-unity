// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The scene's picture at a zoom that fits, with its geometry drawn over it (floor polygons, hotspot boxes, entries, the
 * scale figures and a character's route) in the scene's pixels (480 rows; 640 columns, or as many as a wide scene has), and
 * the tools' clicks and drags on it. A wide scene's picture is as tall as a 640 one's, and scrolls across. With a front
 * map, the card layers are cut where the picture is in front of them, as the engine draws them, and its rows can be shown over the picture.
 */
import type { JSX } from 'preact';
import { useMemo, useRef, useState } from 'preact/hooks';
import type { SceneFilter } from '@another-unity/engine/view/package';
import type { FrontMap } from '@another-unity/engine/view/frontRows';
import { HEIGHT, WIDTH } from '../map/mapEdits';
import type { Px, SceneDraft } from '../model/scene';
import { FIGURE, scaleAt, stickFigure } from './figure';
import { cardRow, frontHeat, frontMask, pictureUrl, sizeOf } from './frontView';
import { cornerRect } from './itemPlacement';
import { LookPreview, type PreviewTransition } from './LookPreview';
import { applyScene, type SceneAction, type Tool } from './sceneEdit';
import { viewLeft } from './sceneWidth';
import { scrollbarRoom } from './scrollbar';
import { KIND_COLOURS, MASK_COLOUR, ROUTE_COLOUR, type ToolOptions } from './Tools';

/** What is picked on the picture. */
export type Picked = { region: string } | { object: string } | { entry: string } | { mask: string };

/** A mask cut from the picture, as the canvas outlines it: its object, its name and its rect ([x, y, w, h]). */
export interface MaskOutline { object: string; name: string; rect: Rect }

/**
 * A picture drawn over the plate (a placed item's card layer): its object, its URL (none if it can't be loaded), its rect ([x, y, w, h])
 * and its depth row, which a front map tests it at.
 */
export interface CardPicture { object: string; url: string | undefined; rect: Rect; depth: number }

/** The scene's front map, and its fit's horizon (rows at or above it are not on the floor). */
export interface FrontView { map: FrontMap; horizonY: number }

type Rect = [number, number, number, number];

/** A character's route as the canvas draws it: its stops, whether it loops, the stop picked and where a preview has the character. */
export interface RouteOverlay { points: Px[]; loop: boolean; picked: number | null; preview: Px | null }

/** How the picture is seen (LookPreview): its filter, and an exit's transition while it is previewed. */
export interface CanvasLook { filter: SceneFilter; transition: PreviewTransition | null; onDone(): void }

type Drag =
  | { kind: 'box'; from: Px; to: Px }
  | { kind: 'hotspot'; object: string; rect: Rect; from: Px; to: Px }
  | { kind: 'corner'; object: string; rect: Rect; to: Px }
  | { kind: 'vertex'; region: string; index: number; to: Px }
  | { kind: 'entry'; name: string; to: Px }
  | { kind: 'walkTo'; object: string; to: Px }
  | { kind: 'figure'; which: 'near' | 'far'; to: Px }
  | { kind: 'routePoint'; index: number; from: Px; to: Px };

/** A route stop's radius, in pixels. */
const STOP = 7;
/** Where the near and far figures stand across the picture. */
const FIGURE_X = { near: 70, far: 130 };
/** A click this near the first point of a floor polygon being drawn closes it. */
const CLOSE = 8;
/** How wide a mask's outline is to a press, in pixels. */
const MASK_HIT = 8;
/** A drag shorter than this draws no box. */
const MIN_BOX = 4;
const FLOOR = '#77dd99';
const CLOSED = '#cc6666';
const SCALE = '#99ccff';

const same = (a: Picked | null, b: Picked) => JSON.stringify(a) === JSON.stringify(b);

export function SceneCanvas({ draft, plate, tool, options, picked, labels, entries, masks, cards = [], front = null, showFront = false, look, editable, cut, proposal, route, onAction, onPick, onCursor, onMaskClose, onItemAt, onRouteAt, onRoutePick, onRouteMove }: {
  draft: SceneDraft;
  /** The picture's URL, or undefined for a grey field. */
  plate: string | undefined;
  tool: Tool;
  options: ToolOptions;
  picked: Picked | null;
  /** Each hotspot's label (its object's name). */
  labels: Record<string, string>;
  /** The draft's entry points (not team slots or the markers objects stand at). */
  entries: string[];
  /** The masks already cut, from presentation.yaml. */
  masks: MaskOutline[];
  /** The pictures drawn over the plate; one whose object has a hotspot is drawn where its box is (so it moves with it). */
  cards?: CardPicture[];
  /** The scene's front map, if it has one it can use (a walkable scene with its scale set). */
  front?: FrontView | null;
  /** Shows the front map's rows over the picture. */
  showFront?: boolean;
  /** How the picture is seen, drawn over the plate under the geometry. */
  look?: CanvasLook;
  editable: boolean;
  /** A closed mask polygon waiting for its name, drawn until it is cut or dropped. */
  cut?: Px[];
  /** A floor an import proposes (a room bundle's), drawn dashed until it is taken or dismissed: it can't be picked. */
  proposal?: Px[][];
  /** Makes the change; returns the draft after it, or undefined if it was refused. */
  onAction(a: SceneAction): SceneDraft | undefined;
  onPick(p: Picked | null): void;
  onCursor(p: Px | null): void;
  /** Closes the mask polygon being drawn. */
  onMaskClose(): void;
  /** A click with the Item tool. */
  onItemAt?(p: Px): void;
  /** The route to draw: with the Route tool its stops can be picked and dragged; with Select it is only shown. */
  route?: RouteOverlay;
  /** A click on the picture with the Route tool. */
  onRouteAt?(p: Px): void;
  /** A press on a route's stop. */
  onRoutePick?(i: number): void;
  /** A route's stop dragged to a point. */
  onRouteMove?(i: number, to: Px): void;
}): JSX.Element {
  const picture = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<Px | null>(null);
  const walkable = draft.kind === 'walkable';
  /** The scene's width in its pixels. */
  const width = draft.width ?? WIDTH;
  /** How far the picture is scrolled, and how far it can be, in page pixels. */
  const [scrolled, setScrolled] = useState({ left: 0, max: 0 });
  /** The left edge of the game's 640 view at that scroll. */
  const viewX = viewLeft(scrolled.left, scrolled.max, width);
  const heat = useMemo(() => (front && showFront ? pictureUrl(frontHeat(front.map, front.horizonY, width), width, HEIGHT) : undefined), [front, showFront, width]);

  /** The pointer's whole pixel in the picture. */
  const at = (e: PointerEvent | MouseEvent): Px => {
    const box = picture.current!.getBoundingClientRect();
    const x = box.width > 0 ? ((e.clientX - box.left) / box.width) * width : 0;
    const y = box.height > 0 ? ((e.clientY - box.top) / box.height) * HEIGHT : 0;
    return { x: Math.max(0, Math.min(width, Math.round(x))), y: Math.max(0, Math.min(HEIGHT, Math.round(y))) };
  };

  /** The action a drag ends in, or undefined for one that changes nothing. */
  const actionOf = (d: Drag): SceneAction | undefined => {
    switch (d.kind) {
      case 'box': {
        if (Math.abs(d.to.x - d.from.x) < MIN_BOX || Math.abs(d.to.y - d.from.y) < MIN_BOX) return undefined;
        const kind = tool === 'exit' ? options.exit : options.hotspot;
        return { type: 'hotspot', rect: [d.from.x, d.from.y, d.to.x, d.to.y], kind };
      }
      case 'hotspot': {
        const dx = d.to.x - d.from.x;
        const dy = d.to.y - d.from.y;
        if (dx === 0 && dy === 0) return undefined;
        return { type: 'moveHotspot', object: d.object, rect: [d.rect[0] + dx, d.rect[1] + dy, d.rect[2] + dx, d.rect[3] + dy] };
      }
      case 'corner': {
        const rect = cornerRect(d.rect, d.to);
        return rect.every((v, i) => v === d.rect[i]) ? undefined : { type: 'moveHotspot', object: d.object, rect };
      }
      case 'vertex': return { type: 'moveVertex', region: d.region, index: d.index, to: d.to };
      case 'entry': return { type: 'moveEntry', name: d.name, to: d.to };
      case 'walkTo': return { type: 'walkTo', object: d.object, at: d.to };
      case 'figure': return { type: 'scale', which: d.which, y: d.to.y, scale: draft.scale![d.which].scale };
      // (a route is no part of the draft: onUp moves its stop)
      case 'routePoint': return undefined;
    }
  };

  // (while dragging, the draft as it would be, if the change is one it can take)
  let shown = draft;
  const pending = drag && drag.kind !== 'box' && drag.kind !== 'routePoint' ? actionOf(drag) : undefined;
  if (pending) {
    try {
      shown = applyScene(draft, pending);
    } catch {
      shown = draft;
    }
  }

  const start = (e: PointerEvent, d: Drag) => {
    e.stopPropagation();
    picture.current?.setPointerCapture?.(e.pointerId);
    setDrag(d);
  };

  /** A press on something drawn: picks it, and in the Select tool starts moving it. */
  const press = (e: PointerEvent, p: Picked, d?: Drag) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    if (!same(picked, p)) onPick(p);
    if (d && editable) start(e, d);
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const p = at(e);
    switch (tool) {
      case 'select':
        onPick(null);
        break;
      case 'floor':
      case 'mask':
        // (onCorner: a corner is a mousedown, whose detail counts clicks in every browser)
        break;
      case 'hotspot':
      case 'exit':
        start(e, { kind: 'box', from: p, to: p });
        break;
      case 'entry': {
        const after = onAction({ type: 'entry', name: options.entry.trim(), at: p });
        const added = after && Object.keys(after.entries).find(m => !(m in draft.entries) && !m.includes('.'));
        if (added) onPick({ entry: added });
        break;
      }
      case 'item':
        onItemAt?.(p);
        break;
      case 'route':
        onRouteAt?.(p);
        break;
      case 'scale': {
        if (!draft.scale) break;
        // (the nearer figure, by row)
        const which = Math.abs(p.y - draft.scale.near.y) <= Math.abs(p.y - draft.scale.far.y) ? 'near' : 'far';
        start(e, { kind: 'figure', which, to: p });
        break;
      }
    }
  };

  /** A mask is cut from the picture: there is none to draw on without one, nor while one waits for its name. */
  const masking = tool === 'mask' && plate !== undefined && !cut;
  /** Closes the polygon being drawn with the Floor or Mask tool. */
  const close = () => {
    if (tool === 'mask') onMaskClose();
    else onAction({ type: 'floorClose' });
  };

  /**
   * A Floor or Mask press: a corner, or closing the polygon on its first corner. A double-click's second press is left
   * to its dblclick, which closes the polygon (Chromium's pointerdown has no click count; its mousedown has).
   */
  const onCorner = (e: MouseEvent) => {
    if ((tool !== 'floor' && !masking) || e.button !== 0 || e.detail >= 2) return;
    const p = at(e);
    const first = draft.drawing?.[0];
    const last = draft.drawing?.at(-1);
    if (first && draft.drawing!.length >= 3 && Math.hypot(p.x - first.x, p.y - first.y) <= CLOSE) close();
    else if (!last || Math.hypot(p.x - last.x, p.y - last.y) > CLOSE) onAction({ type: tool === 'mask' ? 'maskPoint' : 'floorPoint', at: p });
  };

  const onMove = (e: PointerEvent) => {
    const p = at(e);
    setHover(p);
    onCursor(p);
    if (drag) setDrag({ ...drag, to: p });
  };

  const onUp = () => {
    if (!drag) return;
    setDrag(null);
    if (drag.kind === 'routePoint') {
      if (drag.to.x !== drag.from.x || drag.to.y !== drag.from.y) onRouteMove?.(drag.index, drag.to);
      return;
    }
    const a = actionOf(drag);
    if (!a) return;
    const after = onAction(a);
    if (after && a.type === 'hotspot') onPick({ object: after.hotspots.at(-1)!.object });
  };

  const label = (x: number, y: number, text: string, colour: string) => (
    <g class="scene-label" transform={`translate(${x} ${Math.max(0, y - 13)})`}>
      <rect width={text.length * 6.2 + 8} height={12} rx={2} fill={colour} />
      <text x={4} y={9.5}>{text}</text>
    </g>
  );

  const figure = (which: 'near' | 'far') => {
    const f = shown.scale![which];
    const h = (FIGURE * f.scale) / 256;
    const x = FIGURE_X[which];
    return (
      <g key={which} class="scene-figure" data-figure={which} onPointerDown={e => {
        if (tool !== 'scale' && tool !== 'select') return;
        if (editable) start(e, { kind: 'figure', which, to: { x, y: f.y } });
      }}>
        <rect x={x - h * 0.25} y={f.y - h} width={h * 0.5} height={h} fill="transparent" />
        {stickFigure(x, f.y, h)}
      </g>
    );
  };

  /** The route's stops, the one being dragged where it is dragged to. */
  const stops = route?.points.map((p, i) => (drag?.kind === 'routePoint' && drag.index === i ? drag.to : p)) ?? [];
  /** With the Route tool, the stops are picked and dragged; otherwise the route is only shown. */
  const handles = tool === 'route' && editable;

  const pickedRegion = picked && 'region' in picked ? picked.region : undefined;
  const drawing = shown.drawing ?? [];
  const drawn = tool === 'mask' ? MASK_COLOUR : FLOOR;
  const box = drag?.kind === 'box' ? drag : undefined;

  return (
    // (a wide picture leaves its scrollbar room below it, so the scrollbar stays inside the stage)
    <div class="scene-scroll" style={width > WIDTH ? { '--scroll-gutter': `${scrollbarRoom()}px` } : undefined}
      onScroll={e => {
        const box = e.currentTarget;
        setScrolled({ left: box.scrollLeft, max: box.scrollWidth - box.clientWidth });
      }}>
      <div
        ref={picture}
        class={`scene-picture${look?.transition ? ' previewing' : ''}`}
        style={{ aspectRatio: `${width} / ${HEIGHT}`, '--scene-width': String(width) }}
        data-tool={tool}
        onPointerDown={onDown}
        onMouseDown={onCorner}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={() => { setHover(null); onCursor(null); }}
        onDblClick={() => { if ((tool === 'floor' || masking) && drawing.length >= 3) close(); }}
      >
        {plate ? <img src={plate} alt="" draggable={false} /> : <div class="scene-blank">no picture</div>}
        {look && <LookPreview filter={look.filter} transition={look.transition} plate={plate} width={width} x={viewX} onDone={look.onDone} />}
        <svg class="scene-overlay" viewBox={`0 0 ${width} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label="The scene's geometry">
          {front && showFront && <image class="scene-front" href={heat} x={0} y={0} width={width} height={HEIGHT} preserveAspectRatio="none" pointer-events="none" />}

          {walkable && shown.floor.map(f => {
            const colour = f.open ? FLOOR : CLOSED;
            const on = pickedRegion === f.region;
            return (
              <g key={f.region} class="scene-region" data-region={f.region}>
                <polygon
                  points={f.points.map(p => `${p.x},${p.y}`).join(' ')}
                  fill={f.open ? 'rgba(119,221,153,0.12)' : 'rgba(204,102,102,0.12)'}
                  stroke={colour}
                  stroke-width={on ? 2.5 : 1.5}
                  stroke-dasharray={on ? undefined : '5 4'}
                  onPointerDown={e => press(e, { region: f.region })}
                />
                {on && f.points.map((p, index) => (
                  <rect
                    key={index}
                    class="scene-handle"
                    x={p.x - 4}
                    y={p.y - 4}
                    width={8}
                    height={8}
                    fill="#000"
                    stroke={colour}
                    onPointerDown={e => press(e, { region: f.region }, { kind: 'vertex', region: f.region, index, to: p })}
                  />
                ))}
              </g>
            );
          })}

          {walkable && proposal?.map((points, i) => (
            <polygon key={i} class="scene-proposal" points={points.map(p => `${p.x},${p.y}`).join(' ')} pointer-events="none" />
          ))}

          {masks.map(m => {
            const [x, y, w, h] = m.rect;
            const on = picked !== null && 'mask' in picked && picked.mask === m.object;
            return (
              <g key={m.object} class="scene-mask-outline" data-mask={m.object}>
                <rect x={x} y={y} width={w} height={h} fill="none" stroke={MASK_COLOUR} stroke-width={on ? 2.5 : 1.5} stroke-dasharray={on ? undefined : '2 3'} pointer-events="none" />
                {/* (picked by its outline alone: masks lie on the floor's edges, and its inside would hide the corners there) */}
                <rect class="scene-mask-hit" x={x} y={y} width={w} height={h} fill="none" stroke="transparent" stroke-width={MASK_HIT} pointer-events="stroke"
                  onPointerDown={e => press(e, { mask: m.object })} />
                {label(x, y, `${m.name} · mask`, MASK_COLOUR)}
              </g>
            );
          })}

          {drawing.length > 0 && (
            <g class="scene-drawing">
              <polyline points={[...drawing, ...(hover ? [hover] : [])].map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={drawn} stroke-width={1.5} />
              {drawing.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={i === 0 && drawing.length >= 3 ? CLOSE / 1.5 : 3} fill={i === 0 ? drawn : '#000'} stroke={drawn} />)}
            </g>
          )}

          {cut && <polygon class="scene-cut" points={cut.map(p => `${p.x},${p.y}`).join(' ')} fill="rgba(204,153,204,0.2)" stroke={MASK_COLOUR} stroke-width={1.5} stroke-dasharray="4 3" />}

          {cards.map(card => {
            const h = shown.hotspots.find(x => x.object === card.object);
            const rect: Rect = h ? [h.rect[0], h.rect[1], h.rect[2] - h.rect[0], h.rect[3] - h.rect[1]] : card.rect;
            return card.url ? <Card key={card.object} card={card} url={card.url} rect={rect} front={front} draft={draft} /> : null;
          })}

          {shown.hotspots.map(h => {
            const colour = KIND_COLOURS[h.kind];
            const [x0, y0, x1, y1] = h.rect;
            const on = picked !== null && 'object' in picked && picked.object === h.object;
            const name = labels[h.object] ?? h.object;
            return (
              <g key={h.object} class="scene-hotspot" data-object={h.object}>
                <rect
                  x={x0}
                  y={y0}
                  width={x1 - x0}
                  height={y1 - y0}
                  fill="transparent"
                  stroke={colour}
                  stroke-width={on ? 3 : 1.5}
                  rx={2}
                  onPointerDown={e => {
                    const p = at(e);
                    press(e, { object: h.object }, { kind: 'hotspot', object: h.object, rect: h.rect, from: p, to: p });
                  }}
                />
                {label(x0, y0, `${name} · ${h.kind}`, colour)}
                {/* (an item is sized by its top right corner, standing where it is) */}
                {on && h.kind === 'item' && tool === 'select' && editable && (
                  <rect
                    class="scene-handle scene-corner"
                    x={x1 - 4}
                    y={y0 - 4}
                    width={8}
                    height={8}
                    fill="#000"
                    stroke={colour}
                    onPointerDown={e => press(e, { object: h.object }, { kind: 'corner', object: h.object, rect: h.rect, to: { x: x1, y: y0 } })}
                  />
                )}
                {walkable && h.walkTo && (
                  <g class="scene-walkto">
                    <path d={`M ${(x0 + x1) / 2} ${y1} L ${h.walkTo.x} ${h.walkTo.y}`} stroke={colour} stroke-dasharray="2 3" />
                    <circle
                      cx={h.walkTo.x}
                      cy={h.walkTo.y}
                      r={on ? 5 : 3.5}
                      fill="#000"
                      stroke={colour}
                      stroke-width={1.5}
                      onPointerDown={e => press(e, { object: h.object }, { kind: 'walkTo', object: h.object, to: h.walkTo! })}
                    />
                  </g>
                )}
              </g>
            );
          })}

          {walkable && Object.entries(shown.entries).map(([name, p]) => {
            const entry = entries.includes(name);
            const on = picked !== null && 'entry' in picked && picked.entry === name;
            const r = entry ? (on ? 9 : 7) : 4;
            return (
              <g key={name} class={entry ? 'scene-entry' : 'scene-slot'} data-entry={name}>
                <path
                  d={`M ${p.x} ${p.y - r} L ${p.x + r} ${p.y} L ${p.x} ${p.y + r} L ${p.x - r} ${p.y} Z`}
                  fill={entry ? FLOOR : 'none'}
                  stroke={FLOOR}
                  stroke-width={on ? 2 : 1}
                  onPointerDown={entry ? e => press(e, { entry: name }, { kind: 'entry', name, to: p }) : undefined}
                />
                {entry && <text x={p.x} y={p.y + r + 11} text-anchor="middle" fill={FLOOR}>{name}</text>}
              </g>
            );
          })}

          {walkable && shown.scale && <g class="scene-figures" fill="none" stroke={SCALE} stroke-width={1.5}>{figure('near')}{figure('far')}</g>}

          {walkable && route && stops.length > 0 && (
            <g class="scene-route">
              {route.loop && stops.length > 2
                ? <polygon points={stops.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={ROUTE_COLOUR} stroke-width={1.5} stroke-dasharray="6 3" pointer-events="none" />
                : <polyline points={stops.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={ROUTE_COLOUR} stroke-width={1.5} stroke-dasharray="6 3" pointer-events="none" />}
              {stops.map((p, i) => {
                const on = handles && route.picked === i;
                return (
                  <g key={i} class={handles ? 'scene-route-point' : 'scene-route-stop'} data-stop={i} pointer-events={handles ? undefined : 'none'}>
                    {on && <circle cx={p.x} cy={p.y} r={STOP + 4} fill="none" stroke="#fff" stroke-width={1.5} />}
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={handles ? STOP : STOP - 2}
                      fill="#000"
                      stroke={ROUTE_COLOUR}
                      stroke-width={1.5}
                      onPointerDown={handles ? e => {
                        if (e.button !== 0) return;
                        onRoutePick?.(i);
                        start(e, { kind: 'routePoint', index: i, from: p, to: p });
                      } : undefined}
                    />
                    <text x={p.x} y={p.y + 3.5} text-anchor="middle" fill={ROUTE_COLOUR} pointer-events="none">{i + 1}</text>
                  </g>
                );
              })}
              {route.preview && (
                <g class="scene-route-walker" fill="none" stroke={ROUTE_COLOUR} stroke-width={2} pointer-events="none">
                  {stickFigure(route.preview.x, route.preview.y, (FIGURE * scaleAt(shown, route.preview.y)) / 256)}
                </g>
              )}
            </g>
          )}

          {box && (
            <rect
              class="scene-box"
              x={Math.min(box.from.x, box.to.x)}
              y={Math.min(box.from.y, box.to.y)}
              width={Math.abs(box.to.x - box.from.x)}
              height={Math.abs(box.to.y - box.from.y)}
              fill="none"
              stroke={KIND_COLOURS[tool === 'exit' ? options.exit : options.hotspot]}
              stroke-dasharray="4 3"
            />
          )}
        </svg>
      </div>
    </div>
  );
}

/**
 * A card layer's picture where it is drawn (`rect`), cut through an SVG mask where the front map hides it, at the row the engine
 * tests it at (cardRow: its layer's own rect and depth).
 */
function Card({ card, url, rect, front, draft }: { card: CardPicture; url: string; rect: Rect; front: FrontView | null; draft: SceneDraft }): JSX.Element {
  const width = draft.width ?? WIDTH;
  const row = front ? cardRow(front.map, card.rect, card.depth, draft, width) : 0;
  const [x, y, w, h] = rect;
  const mask = useMemo(() => (front ? pictureUrl(frontMask(front.map, rect, row, width), ...sizeOf(rect)) : undefined), [front, x, y, w, h, row, width]);
  const id = `scene-front-${card.object}`;
  return (
    <>
      {mask && (
        <mask id={id} maskUnits="userSpaceOnUse" x={x} y={y} width={w} height={h}>
          <image href={mask} x={x} y={y} width={w} height={h} preserveAspectRatio="none" />
        </mask>
      )}
      <image class="scene-card" data-object={card.object} href={url} x={x} y={y} width={w} height={h} preserveAspectRatio="none" pointer-events="none"
        mask={mask ? `url(#${id})` : undefined} />
    </>
  );
}
