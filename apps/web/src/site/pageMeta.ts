// SPDX-License-Identifier: GPL-3.0-or-later
// What each page says about itself to search engines and link previews: its title, a description, its address on the site's domain and a
// picture. metaPlugin.ts writes these into each page's <head> at build time (a preview reads the HTML, not what the page draws), and
// writes robots.txt and sitemap.xml from the same list.
import { GAME_PAGE, SITE_PAGES } from '../swRules';

/** The site's own address: the canonical address of every page, and the one link previews and the sitemap name. */
export const SITE_URL = 'https://another-unity.dev';
export const SITE_NAME = 'Another Unity';
/** The picture a shared link shows: the remake's bridge, which the site-media build writes (site-media.ts, `ship.bridge`). */
export const SHARE_IMAGE = '/site-media/ship-bridge.webp';
export const SHARE_IMAGE_ALT = 'The bridge of the Enterprise-D, repainted for Another Unity';

/**
 * The page's icons, on every page, in this order (public/; the installed app's is icon.svg, from manifest.webmanifest): the SVG, and
 * pictures of it (tools/icons/make-favicons.ts) for search results and browsers that take no SVG, and for an iOS home screen.
 */
const ICONS: Record<string, string>[] = [
  { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
  { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
  { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
];

/** The site's name, told to search engines on the home page (JSON-LD: data the browser doesn't run, so the CSP's script-src leaves it be). */
const WEBSITE_JSON_LD = JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, url: `${SITE_URL}/` });

export interface PageMeta {
  /** The page's own name; the home page's is the site's. */
  title: string;
  description: string;
}

const MISSIONS: Record<string, string> = { horst3: 'Horst III', mertens: 'Mertens Station', allanor: 'Allanor', zoo: 'The zoo', frigis: 'Frigis', unity: 'Unity' };

/** Every page's title and description, by its path. A page missing here fails the test and the build. */
export const PAGE_META: Record<string, PageMeta> = {
  '/': {
    title: SITE_NAME,
    description: 'Star Trek: The Next Generation – A Final Unity (1995), back in your browser with every puzzle and line of dialogue intact. Bring your own copy of the game.',
  },
  '/engineering/engine/': {
    title: 'The engine',
    description: 'How the Another Unity engine works: a browser engine that runs a classic adventure game from its own data, checked against ScummVM. Open source under the GPL.',
  },
  '/engineering/afu/': {
    title: 'A Final Unity',
    description: 'The remake of Star Trek: The Next Generation – A Final Unity: what was kept, what was repainted, and how it plays in a browser from your own copy of the game.',
  },
  '/engineering/afu/characters/': {
    title: 'Characters',
    description: 'The away team and the people they meet in A Final Unity: the original portraits and sprites beside the remake\'s.',
  },
  '/engineering/afu/enterprise/': {
    title: 'The Enterprise',
    description: 'The Enterprise-D in the remake: the bridge, engineering, the holodeck, astrogation, the computer and the transporter.',
  },
  '/engineering/afu/tactical/': {
    title: 'Tactical',
    description: 'Space combat in the remake of A Final Unity: the original\'s battles kept as they were, with an easier level, pause, fast-forward and auto-resolve.',
  },
  '/engineering/afu/missions/': {
    title: 'Away missions',
    description: 'The six away missions of A Final Unity, room by room: each original background beside the remake\'s repainted one.',
  },
  ...Object.fromEntries(Object.entries(MISSIONS).map(([world, name]) => [`/engineering/afu/missions/${world}/`, {
    title: name,
    description: `The ${name === 'The zoo' ? 'zoo' : name} away mission in the remake of A Final Unity: its rooms, original and repainted, and the people and things in them.`,
  }])),
  '/privacy/': {
    title: 'Privacy',
    description: 'What Another Unity keeps, where, and what a feedback report sends.',
  },
  [GAME_PAGE]: {
    title: 'Play A Final Unity',
    description: 'Play Star Trek: The Next Generation – A Final Unity in your browser, from your own copy of the game.',
  },
};

/** The pages a search engine is told about: the site's pages (the game's own page is where they lead, not a page to land on). */
export const SITEMAP_PAGES = SITE_PAGES;

/** A path as the meta table keys it: an HTML file's path to its folder (`/a/index.html` -> `/a/`). */
export function pagePath(htmlPath: string): string {
  const p = htmlPath.split('?')[0]!.replace(/index\.html$/, '');
  return p.endsWith('/') ? p : `${p}/`;
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The full title a page's tab and a link preview show. */
export function fullTitle(m: PageMeta): string {
  return m.title === SITE_NAME ? SITE_NAME : `${m.title} | ${SITE_NAME}`;
}

/** The tags for a page's <head>, after its <title>: the icons, the description, the canonical address, Open Graph, the large-picture card and, on the home page, the site's name. */
export function headTags(path: string): string {
  const m = PAGE_META[path];
  if (!m) throw new Error(`pageMeta: no title and description for ${path}`);
  const url = `${SITE_URL}${path}`;
  const tags: [string, Record<string, string>][] = [
    ['meta', { name: 'description', content: m.description }],
    ['link', { rel: 'canonical', href: url }],
    ...ICONS.map((attrs): [string, Record<string, string>] => ['link', attrs]),
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: SITE_NAME }],
    ['meta', { property: 'og:title', content: m.title }],
    ['meta', { property: 'og:description', content: m.description }],
    ['meta', { property: 'og:url', content: url }],
    ['meta', { property: 'og:image', content: `${SITE_URL}${SHARE_IMAGE}` }],
    ['meta', { property: 'og:image:alt', content: SHARE_IMAGE_ALT }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ];
  const lines = tags.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${escape(v)}"`).join(' ')} />`);
  if (path === '/') lines.push(`<script type="application/ld+json">${WEBSITE_JSON_LD}</script>`);
  return lines.join('\n    ');
}

/** `html` with its page's title and head tags (the shell's own <title> is replaced). */
export function withPageMeta(html: string, path: string): string {
  const m = PAGE_META[path];
  if (!m) throw new Error(`pageMeta: no title and description for ${path}`);
  return html.replace(/<title>[^<]*<\/title>/, `<title>${escape(fullTitle(m))}</title>\n    ${headTags(path)}`);
}

export function robotsTxt(): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
}

export function sitemapXml(): string {
  const urls = SITEMAP_PAGES.map(p => `  <url><loc>${SITE_URL}${p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
