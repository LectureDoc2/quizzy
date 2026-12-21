// Run after pnpm build. Compare the deployed files with the sources served
// by the browser harness, including the complete list of public assets.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { themes, assets, loadTheme, renderPage } from './build.js';

const app = new URL('../dist/app/', import.meta.url);
const pages = readdirSync(app).filter(file => file.endsWith('.html'));

for (const name of themes) {
  it(`built pages and public files for ${name}`, () => {
    const theme = loadTheme(name);
    const root = theme ? new URL(`../themes/${name}/`, app) : app;
    assert.ok(pages.includes('index.html'));
    for (const file of pages) {
      const source = readFileSync(new URL('../../packages/server/web/' + file, app), 'utf8');
      assert.equal(readFileSync(new URL(file, root), 'utf8'), renderPage(source, file, theme), file);
    }
    if (theme) {
      assert.deepEqual(readdirSync(root).sort(), [...pages, 'theme'].sort());
      const publicDir = new URL('theme/', root);
      assert.deepEqual(readdirSync(publicDir).sort(), [...assets].sort());
      for (const file of assets) {
        assert.deepEqual(readFileSync(new URL(file, publicDir)), readFileSync(new URL(file, theme.dir)));
      }
    }
  });
}
