// Only HTML and theme assets vary between deployments. Bundles, quiz content, policies
// and page sources are shared. No configuration is loaded by a browser.
import { readFileSync, lstatSync } from 'node:fs';
import installed from './installed.json' with { type: 'json' };

export const themes = ['default', ...installed];
if (new Set(themes).size !== themes.length ||
    !themes.every(id => typeof id === 'string' && /^[a-z][a-z0-9-]*$/.test(id))) {
  throw new Error('Expected unique theme names in installed.json');
}
export const assets = ['theme.css', 'logo.svg', 'hero.svg'];

export function loadTheme(name) {
  if (!themes.includes(name)) throw new Error('Unknown Quizzy theme');
  if (name === 'default') return null;
  const dir = new URL(`./${name}/`, import.meta.url);
  // A trailing slash makes lstat follow a symlink to a directory.
  const stat = url => lstatSync(url, { throwIfNoEntry: false });
  if (!stat(new URL(`./${name}`, import.meta.url))?.isDirectory() ||
      ![...assets, 'theme.json'].every(file => stat(new URL(file, dir))?.isFile())) {
    throw new Error(`Missing or invalid theme directory or files for ${name}. Symlinks are not allowed.`);
  }
  const config = JSON.parse(readFileSync(new URL('theme.json', dir), 'utf8'));
  if (!config || Object.keys(config).length !== 2 ||
      ![config.organization, config.contact].every(v => typeof v === 'string' && v.trim())) {
    throw new Error('Expected organization and contact strings in theme.json');
  }
  return { dir, ...config };
}

function escape(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function renderPage(html, file, theme) {
  if (!theme) return html;
  const brand = `<a class="brand" href="/"><img src="/theme/logo.svg" alt="${escape(theme.organization)}"><strong>Quizzy</strong></a>`;
  const translate = file === 'practice.html';
  const links = [['practice', 'Practice'], ['demo', 'Demos'], ['documentation', 'Documentation']]
    .map(([id, label]) => {
      const current = file === id + '.html' ? ' aria-current="page"' : '';
      const key = translate ? ` data-i18n="nav.${id}"` : '';
      return `<a href="/${id}.html"${current}${key}>${label}</a>`;
    }).join('');
  const header = `<header class="masthead">${brand}
    <nav aria-label="Quizzy"><div>${links}</div>
      <details><summary aria-label="Menu">☰</summary><div>${links}</div></details>
    </nav></header>`;
  return html
    .replace('</head>', '<link rel="stylesheet" href="/theme/theme.css">\n</head>')
    .replace('<!-- site-header -->', () => header)
    .replace('<!-- quiz-brand -->', () => brand)
    .replace(/<footer class="footer">[\s\S]*?<\/footer>/,
      () => `<footer class="footer">${escape(theme.contact)}</footer>`);
}
