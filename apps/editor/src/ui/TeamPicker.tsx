// SPDX-License-Identifier: GPL-3.0-or-later
/** The away team the Play buttons start the game with: a box for each of the crew, the start team to begin with, one at least. */
import type { JSX } from 'preact';
import type { GameContent } from '@another-unity/engine';
import { crewOrder } from '../map/mapEdits';
import { useEditor } from '../store';

export function TeamPicker({ c }: { c: GameContent }): JSX.Element | null {
  const { state, select } = useEditor();
  const crew = crewOrder(c);
  if (crew.length === 0) return null;
  const picked = crew.filter(id => (state.selection.team ?? c.start.awayTeam).includes(id));
  const toggle = (id: string, on: boolean) => {
    const team = on ? crew.filter(x => x === id || picked.includes(x)) : picked.filter(x => x !== id);
    if (team.length > 0) select({ team });
  };
  return (
    <div class="team-picker" role="group" aria-label="Away team">
      <span>Team</span>
      {crew.map(id => (
        <label key={id}>
          {/* (someone has to go: the last one picked stays) */}
          <input type="checkbox" data-crew={id} checked={picked.includes(id)} disabled={picked.length === 1 && picked[0] === id}
            onChange={e => toggle(id, e.currentTarget.checked)} />
          {c.objects[id]?.name ?? id}
        </label>
      ))}
    </div>
  );
}
