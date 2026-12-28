// SPDX-License-Identifier: GPL-3.0-or-later
/** The scene screen's tool row: the tools, the chosen tool's options and where the cursor is on the picture. */
import type { JSX } from 'preact';
import type { DraftHotspot, Px } from '../model/scene';
import { VIEW_ONLY } from '../store';
import type { Tool } from './sceneEdit';

/** What the Mask tool and the polygon it draws are drawn in. */
export const MASK_COLOUR = '#cc99cc';
/** What the Item tool and items' hotspots are drawn in. */
export const ITEM_COLOUR = '#ffcc66';
/** What the Route tool and the routes it draws are drawn in. */
export const ROUTE_COLOUR = '#99ddff';

const TOOLS: { tool: Tool; label: string; colour: string; walkable?: boolean; edits?: boolean }[] = [
  { tool: 'select', label: 'Select', colour: '#9999ff' },
  { tool: 'floor', label: 'Floor', colour: '#77dd99', walkable: true, edits: true },
  { tool: 'hotspot', label: 'Hotspot', colour: '#ffaa33', edits: true },
  { tool: 'exit', label: 'Exit', colour: '#ffbb99', edits: true },
  { tool: 'entry', label: 'Entry', colour: '#77dd99', walkable: true, edits: true },
  { tool: 'scale', label: 'Scale', colour: '#99ccff', walkable: true, edits: true },
  { tool: 'mask', label: 'Mask', colour: MASK_COLOUR, edits: true },
  { tool: 'item', label: 'Item', colour: ITEM_COLOUR, edits: true },
  { tool: 'route', label: 'Route', colour: ROUTE_COLOUR, walkable: true, edits: true },
];

/** The tools a scene has: a click scene has no floor, entries, scale or routes; view mode only looks. */
export function toolsFor(kind: 'walkable' | 'click'): Tool[] {
  return TOOLS.filter(t => (kind === 'walkable' || !t.walkable) && (!VIEW_ONLY || !t.edits)).map(t => t.tool);
}

export interface ToolOptions {
  /** What the Hotspot tool draws. */
  hotspot: 'look' | 'character';
  /** What the Exit tool draws. */
  exit: 'exit' | 'beam';
  /** The name the Entry tool gives a new entry (made unique). */
  entry: string;
}

export function Tools({ kind, width = 640, tool, options, cursor, onTool, onOptions }: {
  kind: 'walkable' | 'click';
  /** The scene's width in its pixels. */
  width?: number;
  tool: Tool;
  options: ToolOptions;
  cursor: Px | null;
  onTool(t: Tool): void;
  onOptions(o: ToolOptions): void;
}): JSX.Element {
  const shown = toolsFor(kind);
  const kindOf = (value: string, set: (v: string) => void, choices: [string, string][], label: string) => (
    <label class="scene-option">
      {label}
      <select value={value} onChange={e => set(e.currentTarget.value)}>
        {choices.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
  return (
    <div class="scene-tools" role="toolbar" aria-label="Tools">
      {TOOLS.filter(t => shown.includes(t.tool)).map(t => (
        <button
          key={t.tool}
          type="button"
          class="scene-tool"
          style={{ '--colour': t.colour }}
          aria-pressed={tool === t.tool}
          onClick={() => onTool(t.tool)}
        >
          {t.label}
        </button>
      ))}
      {tool === 'hotspot' && kindOf(options.hotspot, v => onOptions({ ...options, hotspot: v as ToolOptions['hotspot'] }), [['look', 'Look at'], ['character', 'Character']], 'Kind')}
      {tool === 'exit' && kindOf(options.exit, v => onOptions({ ...options, exit: v as ToolOptions['exit'] }), [['exit', 'Exit'], ['beam', 'Beam']], 'Kind')}
      {tool === 'entry' && (
        <label class="scene-option">
          Name
          <input value={options.entry} size={10} onInput={e => onOptions({ ...options, entry: e.currentTarget.value })} />
        </label>
      )}
      <span class="scene-cursor">{cursor ? `cursor ${cursor.x}, ${cursor.y}` : 'cursor –'} · {width}×480</span>
    </div>
  );
}

/** What each hotspot kind is drawn in. */
export const KIND_COLOURS: Record<DraftHotspot['kind'], string> = { look: '#99ccff', exit: '#ffaa33', beam: '#c6c8ff', character: '#cc99cc', item: ITEM_COLOUR };
