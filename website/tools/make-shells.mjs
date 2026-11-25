// Writes the small HTML files each URL serves (/, /en/, /privacy/, …). They
// hold only what must be in the HTML before any script runs: the language and
// direction, the title, description, social preview and alternate-language
// links. Everything else comes from js/story.js and js/legal.js.
// Re-run after changing a title or description:  node website/tools/make-shells.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SITE, CHAPTERS, UI, APP_STORE_URL, PLAY_STORE_URL } from '../js/story.js';
import { CONTACT, PAGES, UPDATED } from '../js/legal.js';
import { FOLD } from '../js/foldable-copy.js';

// Pages with their own words: the legal pages and the iPhone Duo page.
const META = { ...PAGES, 'iphone-duo': FOLD };

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const hero = CHAPTERS[0];
const plain = (s) => s.replace(/\[\[|\]\]/g, '');
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
const path = (lang, slug) => (lang === 'ar' ? '/' : '/en/') + (slug ? `${slug}/` : '');
const LEGAL = ['privacy', 'terms', 'support'];

// With scripts off, the legal pages still show their whole text, written here as
// plain HTML (pre-launch audit PDF-12: the privacy address is the one the app
// stores were given). The same blocks js/legal-page.js draws with scripts on.
function fill(text, lang) {
  const values = {
    entity: esc(CONTACT.entity[lang]),
    email: `<a href="mailto:${esc(CONTACT.email)}">${esc(CONTACT.email)}</a>`,
    phone: `<a href="tel:${esc(CONTACT.phone)}" dir="ltr">${esc(CONTACT.phone)}</a>`,
  };
  return esc(text[lang]).replace(/\{\{(entity|email|phone)\}\}/g, (_, k) => values[k]);
}
function legalHtml(lang, slug) {
  const page = PAGES[slug];
  let html = `<main id="main" class="legal"><h1>${esc(page.title[lang])}</h1><p class="updated">${esc(UPDATED[lang])}</p>`;
  for (const block of page.blocks) {
    if (block.h) html += `<h2>${fill(block.h, lang)}</h2>`;
    if (block.h3) html += `<h3>${fill(block.h3, lang)}</h3>`;
    if (block.p) html += `<p>${fill(block.p, lang)}</p>`;
    if (block.list) html += `<ul>${block.list.map((li) => `<li>${fill(li, lang)}</li>`).join('')}</ul>`;
  }
  return `${html}</main>`;
}
// Elsewhere: one sentence, and the way to the pages that work without scripts.
function noscript(lang, slug) {
  if (LEGAL.includes(slug)) return legalHtml(lang, slug);
  const links = LEGAL.map((one) => `<a href="${path(lang, one)}">${esc(PAGES[one].title[lang])}</a>`).join(' · ');
  return `<p style="padding:96px 16px 0;max-width:760px;margin:auto">${esc(UI.noscript[lang])}<br>${links}</p>`;
}

function shell(lang, slug) {
  const name = SITE.name[lang];
  const title = slug
    ? `${META[slug].title[lang]} · ${name}`
    : `${name}: ${plain(hero.title[lang])}`;
  const description = slug ? META[slug].description[lang] : hero.lead[lang];
  const url = SITE.url + path(lang, slug);
  return `<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}" data-page="${slug || 'story'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="same-origin">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ar" href="${SITE.url + path('ar', slug)}">
<link rel="alternate" hreflang="en" href="${SITE.url + path('en', slug)}">
<link rel="alternate" hreflang="x-default" href="${SITE.url + path('ar', slug)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(name)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:locale" content="${lang === 'ar' ? 'ar_SA' : 'en_US'}">
<meta property="og:image" content="${SITE.url}/assets/og/og-${lang}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f5f1ed" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#041e42" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">
<link rel="preload" href="https://hub.zoodrealty.com/assets/fonts/huwiya-400.woff2?for=pdf" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/site.css">${slug && slug !== 'iphone-duo' ? '' : '\n<link rel="stylesheet" href="/css/foldable.css">'}
<script src="/js/boot.js"></script>
<script type="module" src="/js/main.js" blocking="render"></script>
</head>
<body>
<noscript>${noscript(lang, slug)}</noscript>
</body>
</html>
`;
}

// The store links are written in three places; stop if they disagree (pre-launch audit PDF-18).
for (const file of ['js/phone-app.js', 'app/index.html']) {
  const text = readFileSync(ROOT + file, 'utf8');
  for (const link of [APP_STORE_URL, PLAY_STORE_URL]) {
    if (!text.includes(link)) throw new Error(`${file} does not carry ${link} (js/story.js): make them the same`);
  }
}

for (const lang of ['ar', 'en']) {
  for (const slug of ['', 'iphone-duo', ...LEGAL]) {
    const dir = ROOT + path(lang, slug).slice(1);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}index.html`, shell(lang, slug));
  }
}
console.log('shells written');
