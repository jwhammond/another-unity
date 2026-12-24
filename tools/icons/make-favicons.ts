// SPDX-License-Identifier: GPL-3.0-or-later
// The icons for those who don't take an SVG (search results, older browsers, iOS home screens), drawn from apps/web/public/favicon.svg:
// favicon.ico (16, 32 and 48 px) and apple-touch-icon.png (180 px). Run after changing the SVG, and commit what it writes:
//   npx tsx tools/icons/make-favicons.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const PUBLIC = new URL('../../apps/web/public/', import.meta.url);
const ICO_SIZES = [16, 32, 48];
const TOUCH_SIZE = 180;

const svg = `data:image/svg+xml;base64,${readFileSync(new URL('favicon.svg', PUBLIC)).toString('base64')}`;

/** An ICO holding PNGs: a 6-byte header, a 16-byte directory entry for each picture, then the PNGs as they are. */
function ico(pictures: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * pictures.length);
  header.writeUInt16LE(1, 2); // (type 1: icon)
  header.writeUInt16LE(pictures.length, 4);
  let offset = header.length;
  pictures.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size, at); // (width and height; no size here is 256, which would be written 0)
    header.writeUInt8(size, at + 1);
    header.writeUInt16LE(1, at + 4); // (planes)
    header.writeUInt16LE(32, at + 6); // (bits a pixel)
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pictures.map(p => p.png)]);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  /** The SVG drawn `size` pixels square; around its rounded corners, `backdrop` (none: transparent). */
  const draw = async (size: number, backdrop?: string): Promise<Buffer> => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<body style="margin:0;background:${backdrop ?? 'transparent'}"><img src="${svg}" width="${size}" height="${size}" style="display:block">`);
    await page.locator('img').evaluate((img: HTMLImageElement) => img.decode());
    return page.screenshot({ omitBackground: !backdrop });
  };
  const pictures: { size: number; png: Buffer }[] = [];
  for (const size of ICO_SIZES) pictures.push({ size, png: await draw(size) });
  writeFileSync(new URL('favicon.ico', PUBLIC), ico(pictures));
  // (iOS rounds the corners itself and shows no transparency: the icon's own black goes to the edges)
  writeFileSync(new URL('apple-touch-icon.png', PUBLIC), await draw(TOUCH_SIZE, '#000'));
} finally {
  await browser.close();
}
