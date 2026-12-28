// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The room a horizontal scrollbar takes from a scrolling box on this page: a wide scene's picture (Plan 43) leaves it below itself,
 * so the scrollbar stays inside the scene's stage. Nothing where scrollbars lie over the content (macOS's, by default).
 */

/** Measures it with a scrolling box off the page, taken away again. */
export function measureScrollbar(doc: Document): number {
  const probe = doc.createElement('div');
  probe.style.cssText = 'position: absolute; top: -1000px; left: 0; width: 100px; height: 100px; overflow-x: scroll; visibility: hidden';
  doc.body.append(probe);
  const room = probe.offsetHeight - probe.clientHeight;
  probe.remove();
  return room;
}

let measured: number | undefined;

/** measureScrollbar of the page, measured once (the scene canvas draws at every pointer move). */
export function scrollbarRoom(): number {
  measured ??= measureScrollbar(document);
  return measured;
}
