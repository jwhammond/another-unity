// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GAME_PAGE, SITE_PAGES } from '../swRules';
import { headTags, PAGE_META, pagePath, robotsTxt, SITE_URL, sitemapXml, withPageMeta } from './pageMeta';

describe('page meta', () => {
  it('has a title and a description for every page the site has, and for the game', () => {
    for (const p of [...SITE_PAGES, GAME_PAGE]) {
      expect(PAGE_META[p], p).toBeDefined();
      expect(PAGE_META[p]!.description.length, p).toBeGreaterThan(40);
      // (search results cut descriptions at about 160 characters)
      expect(PAGE_META[p]!.description.length, p).toBeLessThanOrEqual(240);
    }
    expect(Object.keys(PAGE_META).sort()).toEqual([...SITE_PAGES, GAME_PAGE].sort());
  });

  it("turns an HTML file's path into its page's", () => {
    expect(pagePath('/index.html')).toBe('/');
    expect(pagePath('/engineering/afu/index.html')).toBe('/engineering/afu/');
    expect(pagePath('/privacy/')).toBe('/privacy/');
  });

  it("writes the page's title, description, canonical address and link preview into a shell, on another-unity.dev", () => {
    const shell = readFileSync(new URL('../../engineering/afu/tactical/index.html', import.meta.url), 'utf8');
    const html = withPageMeta(shell, '/engineering/afu/tactical/');
    expect(html).toContain('<title>Tactical | Another Unity</title>');
    expect(html).toContain('<link rel="canonical" href="https://another-unity.dev/engineering/afu/tactical/" />');
    expect(html).toContain('<meta property="og:image" content="https://another-unity.dev/site-media/ship-bridge.webp" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(withPageMeta(readFileSync(new URL('../../index.html', import.meta.url), 'utf8'), '/')).toContain('<title>Another Unity</title>');
  });

  it('gives every page the three icons, in order, and no other', () => {
    const app = new URL('../../', import.meta.url);
    const links = [
      '<link rel="icon" href="/favicon.ico" sizes="48x48" />',
      '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
    ];
    const icons = (html: string) => html.match(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g);
    const shells = readdirSync(app, { recursive: true, encoding: 'utf8' })
      .filter(f => /(^|\/)index\.html$/.test(f) && !/(^|\/)(node_modules|dist|dist-deploy|test-results|public)\//.test(f));
    expect(shells).toHaveLength(SITE_PAGES.length + 1);
    for (const f of shells) expect(icons(withPageMeta(readFileSync(new URL(f, app), 'utf8'), pagePath(`/${f}`))), f).toEqual(links);
    // (the 404 page is copied into the deploy as it is, not built)
    expect(icons(readFileSync(new URL('deploy/404.html', app), 'utf8'))).toEqual(links);
    expect(existsSync(new URL('public/favicon.svg', app))).toBe(true);
  });

  it('has the icon files the links name, at their sizes', () => {
    const file = (name: string) => readFileSync(new URL(`../../public/${name}`, import.meta.url));
    // (a PNG's signature, then its IHDR: width and height at bytes 16 and 20)
    const pngSize = (png: Buffer) => {
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      return [png.readUInt32BE(16), png.readUInt32BE(20)];
    };
    expect(pngSize(file('apple-touch-icon.png'))).toEqual([180, 180]);
    // (an ICO: reserved 0, type 1, the count; then 16 bytes a picture: width, height, ..., its length at 8 and its offset at 12)
    const ico = file('favicon.ico');
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 3]);
    let next = 6 + 3 * 16;
    [16, 32, 48].forEach((size, i) => {
      const at = 6 + i * 16;
      const length = ico.readUInt32LE(at + 8);
      const offset = ico.readUInt32LE(at + 12);
      expect([ico[at], ico[at + 1]]).toEqual([size, size]);
      expect(offset).toBe(next);
      expect(pngSize(ico.subarray(offset, offset + length))).toEqual([size, size]);
      next = offset + length;
    });
    expect(next).toBe(ico.length);
  });

  it('names the site to search engines, on the home page only', () => {
    const block = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Another Unity","url":"https://another-unity.dev/"}</script>';
    expect(headTags('/').split(block)).toHaveLength(2);
    const data = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(headTags('/'))![1]!);
    expect(data).toEqual({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Another Unity', url: 'https://another-unity.dev/' });
    for (const p of Object.keys(PAGE_META).filter(p => p !== '/')) expect(headTags(p), p).not.toContain('ld+json');
  });

  it("describes the home page, and opens it, in the site's words", () => {
    expect(PAGE_META['/']!.description).toBe('Star Trek: The Next Generation – A Final Unity (1995), back in your browser with every puzzle and line of dialogue intact. Bring your own copy of the game.');
    const intro = readFileSync(new URL('content/home-intro.md', import.meta.url), 'utf8');
    expect(intro.split('\n\n')[0]).toBe('Another Unity brings Star Trek: The Next Generation – A Final Unity (1995) back in your browser, scene by scene: every puzzle, script and line of dialogue as it was, with the art repainted for today\'s screens or, if you prefer, the original pixels. Underneath is a brand-new adventure game engine, built so new adventures can be made the same way.');
  });

  it('escapes quotes and angle brackets in what it writes', () => {
    expect(headTags('/engineering/afu/characters/')).toContain("people they meet in A Final Unity: the original portraits and sprites beside the remake's.");
    expect(headTags('/')).not.toMatch(/content="[^"]*<[^"]*"/);
  });

  it('refuses a page it has nothing for', () => {
    expect(() => withPageMeta('<title>x</title>', '/nowhere/')).toThrow('/nowhere/');
  });

  it('lets everything be crawled and points at a sitemap of the site pages, without the game page', () => {
    expect(robotsTxt()).toBe(`User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
    const xml = sitemapXml();
    expect(xml.match(/<loc>/g)).toHaveLength(SITE_PAGES.length);
    expect(xml).toContain('<loc>https://another-unity.dev/privacy/</loc>');
    expect(xml).not.toContain(GAME_PAGE);
  });
});
