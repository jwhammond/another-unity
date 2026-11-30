// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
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
