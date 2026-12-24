// SPDX-License-Identifier: GPL-3.0-or-later
/** The scene's picture and depth map (spec §6.2): importing each from a file made in ComfyUI, the picture's size and what's off about it. */
import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { EditOnly } from '../frame/EditOnly';
import { Panel } from '../frame/Panel';
import { checkPicture, importPicture, type PictureImport } from './importPicture';

type Kind = 'plate' | 'depth';

const fileName = (path: string | undefined) => (path ? path.slice(path.lastIndexOf('/') + 1) : 'none');

export function BackgroundPanel({ scene, plate, depth, url, onImported }: {
  scene: string;
  /** The picture and depth map presentation.yaml names, under art/. */
  plate: string | undefined;
  depth: string | undefined;
  /** Where the browser can load the picture, to measure it. */
  url: string | undefined;
  /** Names the imported file in presentation.yaml. */
  onImported(kind: Kind, result: PictureImport): void;
}): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const kind = useRef<Kind>('plate');
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<{ kind: Kind; warnings: string[]; problems: string[] } | null>(null);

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
    input.current?.click();
  };
  const imported = async (file: File | undefined) => {
    if (!file) return;
    const k = kind.current;
    setBusy(true);
    try {
      const result = await importPicture(scene, k, file);
      if (result.ok) {
        onImported(k, result);
        if (k === 'plate') setSize({ width: result.width, height: result.height });
      }
      setReport({ kind: k, warnings: result.warnings, problems: result.problems });
    } catch (e) {
      setReport({ kind: k, warnings: [], problems: [(e as Error).message] });
    } finally {
      setBusy(false);
    }
  };

  // (the plate's size warnings stay while it is the plate; a depth map's are shown once, as it is imported)
  const warnings = [
    ...(size ? checkPicture(size.width, size.height).map(w => `Picture: ${w}`) : []),
    ...(report?.kind === 'depth' ? report.warnings.map(w => `Depth map: ${w}`) : []),
  ];
  return (
    <div class="scene-background">
      <Panel title="Background" colour="#ffbb99">
        <div class="background-panel">
          <dl class="rows">
            <div><dt>Picture</dt><dd>{fileName(plate)}{size ? ` · ${size.width}×${size.height}` : ''}</dd></div>
            <div><dt>Depth map</dt><dd>{fileName(depth)}</dd></div>
          </dl>
          {warnings.length > 0 && <ul class="scene-problems">{warnings.map(w => <li key={w}>{w}</li>)}</ul>}
          {report && report.problems.length > 0 && <p class="bad" role="alert">{report.problems.join('; ')}</p>}
          <EditOnly>
            <div class="background-buttons">
              <button type="button" class="background-button" style={{ '--colour': '#c6c8ff' }} disabled={busy} onClick={() => choose('plate')}>Import picture</button>
              <button type="button" class="background-button" style={{ '--colour': '#99ccff' }} disabled={busy} onClick={() => choose('depth')}>Import depth map</button>
              <input ref={input} type="file" hidden accept=".webp,.png,.jpg,.jpeg,image/webp,image/png,image/jpeg"
                onChange={e => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; void imported(f); }} />
            </div>
          </EditOnly>
        </div>
      </Panel>
    </div>
  );
}
