import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadTheme, themes, renderPage } from '../../../themes/build.js';

const page = file => readFileSync(new URL('../web/' + file, import.meta.url), 'utf8');

it('only installs registered themes and keeps the original pages by default', () => {
  for (const id of ['../dhbw', '/tmp', 'unknown', 'dhbw/..']) assert.throws(() => loadTheme(id));
  assert.equal(renderPage(page('index.html'), 'index.html', loadTheme('default')), page('index.html'));
});

it('escapes both configuration fields and treats replacement patterns literally', () => {
  const html = renderPage(page('index.html'), 'index.html', {
    organization: '" onerror="alert(1)', contact: '$& <script>alert(1)</script>'
  });
  assert.ok(html.includes('alt="&quot; onerror=&quot;alert(1)"'));
  assert.ok(html.includes('$&amp; &lt;script&gt;alert(1)&lt;/script&gt;'));
});

for (const name of themes) {
  it(`${name} preserves scripts, policy and privacy notices`, () => {
    const theme = loadTheme(name);
    for (const file of ['index.html', 'join.html', 'practice.html', 'control.html', 'demo.html', 'documentation.html']) {
      const source = page(file);
      const html = renderPage(source, file, theme);
      const protectedTags = /<script\b[^>]*>[\s\S]*?<\/script>|<meta\b[^>]*>|<[^>]*data-i18n="privacy\.[^>]*>/g;
      assert.deepEqual(html.match(protectedTags), source.match(protectedTags), file);
      assert.doesNotMatch(html, /<style\b|\sstyle="/i);
      assert.equal(html.includes('/theme/theme.css'), Boolean(theme));
    }
    if (theme) {
      const css = readFileSync(new URL('theme.css', theme.dir), 'utf8');
      assert.doesNotMatch(css, /@import/i);
      for (const [, url] of css.matchAll(/url\(([^)]*)\)/gi)) {
        assert.match(url, /^['"]?(hero|logo)\.svg['"]?$/);
      }
      for (const file of ['hero.svg', 'logo.svg']) {
        assert.doesNotMatch(readFileSync(new URL(file, theme.dir), 'utf8'),
          /<script|<foreignObject|\shref=|\son\w+=|url\((?!#)/i);
      }
    }
  });
}
