// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The scene's picture and depth map (spec §6.2): importing each from a file made in ComfyUI (a depth map rendered, or estimated and
 * fitted on the floor, Plan 39), or the whole room from a bundle folder (Plan 42), the picture's size and what's off about it, the
 * scene's width (a wider one pans in the game), the depth map's fit, its front rows shown over the picture, and the floor a room
 * import proposes, to take or dismiss; and how the scene is drawn (Plan 45): the filter it is seen through, and the door panel its doors
 * transition closes.
 */
import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DepthNotes } from '@another-unity/lift/room';
import type { SceneFilter } from '@another-unity/engine/view/package';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import type { SceneDraft } from '../model/scene';
import { VIEW_ONLY } from '../store';
import { fitWarning } from './frontMap';
import { importDepth, type DepthImport, type DepthKind } from './importDepth';
import { checkPicture, importPicture, type ScenePictureImport } from './importPicture';
import { sceneWidthOf } from './sceneWidth';

type Kind = 'plate' | 'depth' | 'room' | 'doors';

/** What a room import did: what it left out or changed (each line named for its part), why it stopped, and the picture's size. */
export interface RoomReport {
  warnings: string[];
  problems: string[];
  /** The picture imported, once it is. */
  size?: { width: number; height: number };
}

const fileName = (path: string | undefined) => (path ? path.slice(path.lastIndexOf('/') + 1) : 'none');

const PICTURES = '.webp,.png,.jpg,.jpeg,image/webp,image/png,image/jpeg';
/** What the file picker takes for each import: a rendered depth map is its map and its .json, picked together. */
const PICKED: Record<'plate' | DepthKind, { accept: string; multiple: boolean }> = {
  plate: { accept: PICTURES, multiple: false },
  relative: { accept: PICTURES, multiple: false },
  metric: { accept: '.png,.u16,.json,image/png,application/json', multiple: true },
};

/** How each kind of depth map is named. */
const KIND_NAMES: Record<DepthKind, string> = { relative: 'Estimated', metric: 'Rendered' };

/** The filters, as the picker lists them: none (the default) first. */
const FILTERS: [SceneFilter, string][] = [['none', 'None'], ['film', 'Film'], ['crt', 'CRT']];

export function BackgroundPanel({ scene, draft, plate, depth, notes, url, canShowFront, showFront, proposal, filter, doorPanel, onImported, onDepthImported, onDoorPanelImported, onImportRoom, onUseProposal, onDismissProposal, onShowFront, onFilter }: {
  scene: string;
  /** The scene as it is: an estimated depth map is fitted on its floor. */
  draft: SceneDraft;
  /** The picture and depth map presentation.yaml names, under art/. */
  plate: string | undefined;
  depth: string | undefined;
  /** How the scene's front map was made from its depth map (the room's notes), if it has one. */
  notes: DepthNotes | undefined;
  /** Where the browser can load the picture, to measure it. */
  url: string | undefined;
  /** Whether there is a front map to show. */
  canShowFront: boolean;
  showFront: boolean;
  /** Whether a room import's floor is proposed, drawn over the picture. */
  proposal: boolean;
  /** The filter the scene is seen through, and the door panel presentation.yaml names, under art/. */
  filter: SceneFilter;
  doorPanel: string | undefined;
  /** Names the imported picture in presentation.yaml. */
  onImported(result: ScenePictureImport): void;
  /** Names the imported depth map and its front map in presentation.yaml, and keeps its notes in the room. */
  onDepthImported(result: DepthImport): void;
  /** Names the imported door panel in presentation.yaml (the scene's width stays as it is). */
  onDoorPanelImported(result: ScenePictureImport): void;
  /** Imports the room bundle in the chosen folder's files into the scene. */
  onImportRoom(files: File[]): Promise<RoomReport>;
  /** Takes the proposed floor as the scene's. */
  onUseProposal(): void;
  onDismissProposal(): void;
  onShowFront(on: boolean): void;
  /** Names the scene's filter in presentation.yaml. */
  onFilter(filter: SceneFilter): void;
}): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const roomInput = useRef<HTMLInputElement | null>(null);
  const kind = useRef<Kind>('plate');
  const [depthKind, setDepthKind] = useState<DepthKind>('relative');
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<{ kind: Kind; warnings: string[]; problems: string[] } | null>(null);
  // (an import ends after the render it began in: its result goes to the scene as it is by then)
  const latest = useRef({ scene, draft, onImported, onDepthImported, onDoorPanelImported, onImportRoom });
  latest.current = { scene, draft, onImported, onDepthImported, onDoorPanelImported, onImportRoom };

  useEffect(() => setReport(null), [scene]);
  // (the picture's own size, once the browser has it)
  useEffect(() => {
    if (!url) {
      setSize(null);
      return;
    }
    const img = new Image();
    img.onload = () => setSize({ width: img.naturalWidth, height: img.naturalHeight });
    img.src = url;
    return () => { img.onload = null; };
  }, [url]);

  const choose = (k: Kind) => {
    kind.current = k;
    const el = input.current;
    if (!el) return;
    const picked = PICKED[k === 'plate' || k === 'doors' ? 'plate' : depthKind];
    el.accept = picked.accept;
    el.multiple = picked.multiple;
    el.click();
  };
  const imported = async (files: File[]) => {
    if (files.length === 0) return;
    const k = kind.current;
    setBusy(true);
    try {
      if (k === 'plate') {
        const result = await importPicture(scene, 'plate', files[0]!);
        if (result.ok) {
          latest.current.onImported(result);
          setSize({ width: result.width, height: result.height });
        }
        setReport({ kind: k, warnings: result.warnings, problems: result.problems });
      } else if (k === 'doors') {
        // (its own: a door panel covers the 640 view, so it sets no width)
        const result = await importPicture(scene, 'doors', files[0]!);
        if (result.ok) latest.current.onDoorPanelImported(result);
        setReport({ kind: k, warnings: result.warnings, problems: result.problems });
      } else {
        const result = await importDepth(scene, latest.current.draft, depthKind, files);
        if (result.ok) latest.current.onDepthImported(result);
        // (the fit's warning is its row's)
        const fit = result.notes && fitWarning(result.notes);
        setReport({ kind: k, warnings: result.warnings.filter(w => w !== fit), problems: result.problems });
      }
    } catch (e) {
      setReport({ kind: k, warnings: [], problems: [(e as Error).message] });
    } finally {
      setBusy(false);
    }
  };

  const importRoom = async (files: File[]) => {
    if (files.length === 0) return;
    const target = scene;
    setBusy(true);
    // (an import that ends after the author has gone to another scene reports nothing there)
    const shown = () => latest.current.scene === target;
    try {
      const result = await latest.current.onImportRoom(files);
      if (!shown()) return;
      if (result.size) setSize(result.size);
      setReport({ kind: 'room', warnings: result.warnings, problems: result.problems });
    } catch (e) {
      if (shown()) setReport({ kind: 'room', warnings: [], problems: [(e as Error).message] });
    } finally {
      setBusy(false);
    }
  };

  // (the plate's size warnings stay while it is the plate; a depth map's are shown once, as it is imported)
  const width = draft.width ?? 640;
  const painted = size && sceneWidthOf(size);
  const warnings = [
    ...(size ? checkPicture(size.width, size.height).map(w => `Picture: ${w}`) : []),
    ...(painted && draft.kind === 'click' && painted > 640 ? ['Picture: a click scene stays 640 wide'] : []),
    ...(painted && draft.kind === 'walkable' && painted !== width ? [`Picture: paints a ${painted} scene; the scene is ${width} wide`] : []),
    ...(report?.kind === 'depth' ? report.warnings.map(w => `Depth map: ${w}`) : []),
    ...(report?.kind === 'doors' ? report.warnings.map(w => `Door panel: ${w}`) : []),
    // (a room import's are named for their part already)
    ...(report?.kind === 'room' ? report.warnings : []),
  ];
  const made = depth !== undefined && notes !== undefined;
  const fit = made && fitWarning(notes);
  return (
    <div class="scene-background">
      <Panel title="Background" colour="#ffbb99">
        <div class="background-panel">
          <dl class="rows">
            <div><dt>Picture</dt><dd>{fileName(plate)}{size ? ` · ${size.width}×${size.height}` : ''}</dd></div>
            <div><dt>Width</dt><dd>{width} px{width > 640 ? ' · pans' : ''}</dd></div>
            <div><dt>Depth map</dt><dd>{fileName(depth)}{made ? ` · ${KIND_NAMES[notes.kind]}` : ''}</dd></div>
            {made && <div><dt>Fit</dt><dd>within {notes.p90} rows</dd></div>}
            <div>
              <dt>Filter</dt>
              <dd>
                <select aria-label="Filter" value={filter} disabled={VIEW_ONLY} onChange={e => onFilter(e.currentTarget.value as SceneFilter)}>
                  {FILTERS.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
                </select>
              </dd>
            </div>
            <div><dt>Door panel</dt><dd>{fileName(doorPanel)}</dd></div>
          </dl>
          {fit && <p class="background-fit">{fit}</p>}
          {warnings.length > 0 && <ul class="scene-problems">{warnings.map(w => <li key={w}>{w}</li>)}</ul>}
          {report && report.problems.length > 0 && <p class="bad" role="alert">{report.problems.join('; ')}</p>}
          {proposal && (
            <EditOnly>
              <div class="background-proposal">
                <p class="scene-note">The room's floor is drawn dashed over the picture: the scene's own stays until it is taken.</p>
                <div class="background-buttons">
                  <button type="button" class="background-button" style={{ '--colour': '#ffcc66' }} disabled={busy} onClick={onUseProposal}>Use the proposed floor</button>
                  <button type="button" class="background-button" style={{ '--colour': '#cc6666' }} disabled={busy} onClick={onDismissProposal}>Dismiss</button>
                </div>
              </div>
            </EditOnly>
          )}
          <label class="scene-option background-front">
            <input type="checkbox" aria-label="Show front rows" checked={showFront && canShowFront} disabled={!canShowFront}
              onChange={e => onShowFront(e.currentTarget.checked)} />
            Show front rows
          </label>
          <EditOnly>
            <div class="background-buttons">
              <button type="button" class="background-button" style={{ '--colour': '#c6c8ff' }} disabled={busy} onClick={() => choose('plate')}>Import picture</button>
              <label class="scene-option">
                Depth kind
                <select aria-label="Depth kind" value={depthKind} disabled={busy} onChange={e => setDepthKind(e.currentTarget.value as DepthKind)}>
                  <option value="relative">Estimated (relative)</option>
                  <option value="metric">Rendered (metric)</option>
                </select>
              </label>
              <button type="button" class="background-button" style={{ '--colour': '#99ccff' }} disabled={busy} onClick={() => choose('depth')}>Import depth map</button>
              <button type="button" class="background-button" style={{ '--colour': '#cc99cc' }} disabled={busy} onClick={() => choose('doors')}>Import door panel</button>
              <input ref={input} type="file" hidden accept={PICTURES}
                onChange={e => { const f = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; void imported(f); }} />
              <button type="button" class="background-button" style={{ '--colour': '#ffaa66' }} disabled={busy} onClick={() => roomInput.current?.click()}>Import room</button>
              {/* (a bundle is a folder: `rooms render`'s <name>.room) */}
              <input ref={el => { roomInput.current = el; if (el) el.webkitdirectory = true; }} type="file" hidden aria-label="Room folder"
                onChange={e => { const f = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; void importRoom(f); }} />
            </div>
          </EditOnly>
        </div>
      </Panel>
    </div>
  );
}
