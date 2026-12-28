// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { measureScrollbar } from './scrollbar';

afterEach(() => { vi.restoreAllMocks(); });

describe("a horizontal scrollbar's room", () => {
  it('is how much a scrolling box loses to its scrollbar, measured off the page and taken away again', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(85);
    const before = document.body.childElementCount;
    expect(measureScrollbar(document)).toBe(15);
    expect(document.body.childElementCount).toBe(before);
  });

  it('is nothing where scrollbars lie over the content', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    expect(measureScrollbar(document)).toBe(0);
  });
});
