// SPDX-License-Identifier: GPL-3.0-or-later
/** What a screen transition is called in the editor's pickers: an exit's (HotspotPanel) and a screen change cue's (CuePanel). */
import type { TransitionKind } from '@another-unity/engine';

export const TRANSITION_NAMES: Readonly<Record<TransitionKind, string>> = { cut: 'Cut', fade: 'Fade', dissolve: 'Dissolve', doors: 'Doors' };
