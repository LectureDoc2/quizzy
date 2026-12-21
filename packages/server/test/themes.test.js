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

it('rejects missing assets and symlinks, including a linked theme directory', async t => {
  const { mkdtempSync, copyFileSync, mkdirSync, symlinkSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'quizzy-themes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(new URL('../../../themes/build.js', import.meta.url), join(dir, 'build.mjs'));
  writeFileSync(join(dir, 'installed.json'), '["campus","linked"]');
  const fixture = await import(pathToFileURL(join(dir, 'build.mjs')));
  const campus = join(dir, 'campus');
  mkdirSync(campus);
  writeFileSync(join(campus, 'theme.json'), '{"organization":"Campus","contact":"Test"}');
  for (const file of ['hero.svg', 'theme.css']) writeFileSync(join(campus, file), '');
  const logo = join(campus, 'logo.svg');
  assert.throws(() => fixture.loadTheme('campus'), /Missing or invalid/);
  symlinkSync(join(campus, 'hero.svg'), logo);
  assert.throws(() => fixture.loadTheme('campus'), /Symlinks/);
  rmSync(logo);
  writeFileSync(logo, '');
  assert.equal(fixture.loadTheme('campus').contact, 'Test');
  symlinkSync(campus, join(dir, 'linked'), 'dir');
  assert.throws(() => fixture.loadTheme('linked'), /Symlinks/);
});
