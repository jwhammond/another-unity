// SPDX-License-Identifier: GPL-3.0-or-later
/** Where the dev server serves the game's pictures (the view build has its own: viewSource.ts stands in for this file there). */

/** Vite's /@fs/ path to games/<id>/ (vite.config.ts); unset outside the dev server. */
const MEDIA: string | undefined = import.meta.env.VITE_EDITOR_MEDIA;

/** The URL of a file of the game's (a path in it, such as art/rooms/ship/bridge/plate.png), or undefined if there is nowhere to load it from. */
export function mediaUrl(path: string): string | undefined {
  return MEDIA ? `${MEDIA}${path}` : undefined;
}
