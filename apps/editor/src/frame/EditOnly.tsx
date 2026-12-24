// SPDX-License-Identifier: GPL-3.0-or-later
import type { ComponentChildren, JSX } from 'preact';
import { VIEW_ONLY } from '../store';

/** Controls that change the game: not there in view mode. */
export function EditOnly({ children }: { children: ComponentChildren }): JSX.Element | null {
  return VIEW_ONLY ? null : <>{children}</>;
}
