// SPDX-License-Identifier: GPL-3.0-or-later
/** The story-flags table: each flag, what sets it and what tests it, with the ones missing either picked out. */
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { Panel } from '../frame/Panel';
import type { flagsIndex, FlagRef } from '../model/flagsIndex';
import { VIEW_ONLY } from '../store';

const refs = (list: FlagRef[]) => list.map(r => r.label).join(', ');

/** `onAdd`: the Add flag action (edit mode only). */
export function FlagsTable({ flags, onAdd }: { flags: ReturnType<typeof flagsIndex>; onAdd?: () => void }): JSX.Element {
  const [loose, setLoose] = useState(false);
  const rows = Object.values(flags).filter(f => !loose || f.setBy.length === 0 || f.usedBy.length === 0);
  return (
    <Panel
      title="Story flags"
      colour="#ffbb99"
      actions={[
        { label: 'All', onClick: () => setLoose(false) },
        { label: 'Unused', onClick: () => setLoose(true) },
        ...(VIEW_ONLY || !onAdd ? [] : [{ label: 'Add flag', onClick: onAdd }]),
      ]}
    >
      <div class="flags-table" role="table" aria-label="Story flags">
        <div class="flags-row head" role="row">
          <span role="columnheader">Flag</span>
          <span role="columnheader">Set by</span>
          <span role="columnheader">Used by</span>
        </div>
        {rows.map(({ def, setBy, usedBy }) => (
          <div key={def.id} class="flags-row" role="row">
            <span role="cell" class="flag">{def.id}</span>
            {/* (used but never set, or set and never used: the check's warnings and errors) */}
            <span role="cell" class={setBy.length === 0 && usedBy.length > 0 ? 'bad' : undefined}>
              {setBy.length > 0 ? refs(setBy) : def.start ? 'starts set' : 'nothing yet'}
            </span>
            <span role="cell" class={usedBy.length === 0 && setBy.length > 0 ? 'bad' : undefined}>
              {usedBy.length > 0 ? refs(usedBy) : 'never used'}
            </span>
          </div>
        ))}
        {rows.length === 0 && <p class="empty">{loose ? 'Every flag is both set and used.' : VIEW_ONLY ? 'No story flags yet.' : 'No story flags yet: Add flag declares one.'}</p>}
      </div>
    </Panel>
  );
}
