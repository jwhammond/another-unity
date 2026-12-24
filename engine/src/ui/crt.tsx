// SPDX-License-Identifier: GPL-3.0-or-later
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

/** The CRT filter's scanline rows for a frame this many device pixels high: the original's 480 where each keeps at least 3 device pixels, else 240. */
export function crtRows(frameDevicePx: number): 240 | 480 {
  return frameDevicePx >= 1440 ? 480 : 240;
}

/**
 * The CRT filter: scanlines, an aperture mask and a vignette laid over the frame it is in (base.css .au-crt). It takes no input, so
 * clicks still reach the room beneath. The rows and the mask's period are set from the frame's size in device pixels.
 */
export function CrtOverlay({ on }: { on: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ rows: 240 | 480; dpr: number }>({ rows: 240, dpr: 1 });
  useLayoutEffect(() => {
    const frame = ref.current?.parentElement;
    if (!frame) return;
    const measure = () => {
      const dpr = globalThis.devicePixelRatio || 1;
      setSize({ rows: crtRows(frame.clientHeight * dpr), dpr });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(frame);
    return () => watch.disconnect();
  }, [on]);
  if (!on) return null;
  return <div class="au-crt" ref={ref} aria-hidden="true" style={{ '--au-crt-rows': String(size.rows), '--au-dpr': String(size.dpr) }} />;
}
