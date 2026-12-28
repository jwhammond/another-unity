// SPDX-License-Identifier: GPL-3.0-or-later
/** A scene's Check list: each problem with whose it is, a cutscene's opening it on the Timeline. */
import type { JSX } from 'preact';
import type { GameContent } from '@another-unity/engine';
import type { Problem } from '../model/checks';

export function ProblemItems({ c, problems, onCutscene }: {
  c: GameContent;
  problems: Problem[];
  /** Opens a cutscene on the Timeline. */
  onCutscene(id: string): void;
}): JSX.Element {
  return (
    <ul class="scene-problems">
      {problems.map(p => {
        const key = `${p.object ?? ''}|${p.cutscene ?? ''}|${p.message}`;
        const who = p.object ? `${c.objects[p.object]?.name ?? p.object}: ` : '';
        if (p.cutscene === undefined) return <li key={key} class={p.severity}>{who}{p.message}</li>;
        // (a cutscene's own checks start with its name, which becomes the link: 'cutscene intro is…', 'cutscene intro: …', not
        // 'cutscene intro_2 …'; the others get it in front)
        const named = `cutscene ${p.cutscene}`;
        const after = p.message.charAt(named.length);
        const rest = p.message.startsWith(named) && (after === '' || after === ' ' || after === ':') ? p.message.slice(named.length) : `: ${p.message}`;
        return (
          <li key={key} class={p.severity}>
            {who}
            <button type="button" class="item-link problem-link" title="Open it on the Timeline" onClick={() => onCutscene(p.cutscene!)}>{named}</button>
            {rest}
          </li>
        );
      })}
    </ul>
  );
}
