// SPDX-License-Identifier: GPL-3.0-or-later
import type { Plugin } from 'vite';
import { pagePath, robotsTxt, sitemapXml, withPageMeta } from './src/site/pageMeta';

/**
 * Each page's title, description, icons, canonical address and link-preview tags, written into its HTML (src/site/pageMeta.ts), and the site's
 * robots.txt and sitemap.xml beside them. In the dev server too, so a page looks the same there.
 */
export function pageMeta(): Plugin {
  return {
    name: 'au-page-meta',
    transformIndexHtml: { order: 'pre', handler: (html, ctx) => withPageMeta(html, pagePath(ctx.path)) },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt() });
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml() });
    },
  };
}
