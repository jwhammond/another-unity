// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { game, screen } from '../model/testGame';
import { ProblemItems } from './ProblemItems';

describe('a scene\'s Check list', () => {
  it('links a cutscene\'s problem, its name the link only where the message starts with exactly it', async () => {
    const root = document.createElement('div');
    const onCutscene = vi.fn();
    const c = game({ screens: [screen('away.landing')] });
    await act(() => {
      render(<ProblemItems c={c} onCutscene={onCutscene} problems={[
        { severity: 'warning', cutscene: 'intro', message: 'cutscene intro is never played' },
        { severity: 'warning', cutscene: 'intro', message: 'cutscene intro: the walk at 1 s ends off the floor' },
        { severity: 'warning', cutscene: 'intro', message: 'cutscene intro_2 is never played' },
        { severity: 'error', cutscene: 'intro', message: 'unknown object "rock"' },
      ]} />, root);
    });
    const items = [...root.querySelectorAll('li')];
    expect(items.map(li => [li.querySelector('button')?.textContent, li.textContent])).toEqual([
      ['cutscene intro', 'cutscene intro is never played'],
      ['cutscene intro', 'cutscene intro: the walk at 1 s ends off the floor'],
      ['cutscene intro', 'cutscene intro: cutscene intro_2 is never played'],
      ['cutscene intro', 'cutscene intro: unknown object "rock"'],
    ]);
    await act(() => { items[3].querySelector('button')!.click(); });
    expect(onCutscene).toHaveBeenCalledWith('intro');
    render(null, root);
  });
});
