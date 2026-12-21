/**
 * The vendored stylesheets must belong to the installed packages.
 *
 * KaTeX's stylesheet and fonts and highlight.js's theme are copied into vendor/
 * (SECURITY_ARCHITECTURE.md §10), so a dependency update does not change them.
 * KaTeX renames its CSS classes between releases: markup rendered by one
 * version, styled by another's stylesheet, lays out wrong. These tests fail
 * until the copies are refreshed together with the package.
 *
 * The packages are the server's: its render worker produces the markup these
 * stylesheets style, so an update of the server's KaTeX has to fail here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.resolve('@quizzy/server/package.json'));
const VENDOR = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor');

const packageDirectory = (name) => dirname(require.resolve(`${name}/package.json`));
const packageVersion = (name) => JSON.parse(readFileSync(join(packageDirectory(name), 'package.json'), 'utf8')).version;

describe('Vendored assets', () => {
  it('vendor/katex/katex.min.css is the installed KaTeX stylesheet', () => {
    const installed = readFileSync(join(packageDirectory('katex'), 'dist', 'katex.min.css'), 'utf8');
    const vendored = readFileSync(join(VENDOR, 'katex', 'katex.min.css'), 'utf8');
    const version = (css) => /katex-version:after\{content:"([^"]+)"/.exec(css)?.[1];
    assert.strictEqual(version(vendored), packageVersion('katex'),
      'refresh it: cp node_modules/katex/dist/katex.min.css apps/web/vendor/katex/');
    assert.ok(vendored === installed, 'vendor/katex/katex.min.css differs from the installed package\'s copy');
  });

  it('vendor/katex/fonts/ holds exactly the installed KaTeX fonts', () => {
    const installedDirectory = join(packageDirectory('katex'), 'dist', 'fonts');
    const vendoredDirectory = join(VENDOR, 'katex', 'fonts');
    const installed = readdirSync(installedDirectory).sort();
    assert.deepStrictEqual(readdirSync(vendoredDirectory).sort(), installed);
    for (const name of installed) {
      assert.ok(readFileSync(join(vendoredDirectory, name)).equals(readFileSync(join(installedDirectory, name))),
        `vendor/katex/fonts/${name} differs from the installed package's copy`);
    }
  });

  it('vendor/highlight/highlight.min.css is the installed highlight.js theme', () => {
    const vendored = readFileSync(join(VENDOR, 'highlight', 'highlight.min.css'), 'utf8');
    const header = /^\/\*! highlight\.js (\S+) -- theme "[^"]+" \((styles\/[^)]+)\)[\s\S]*?\*\/\n/.exec(vendored);
    assert.ok(header, 'the header naming the version and the theme file is missing');
    const [whole, version, themeFile] = header;
    assert.strictEqual(version, packageVersion('highlight.js'), 'the theme was copied from another highlight.js release');
    const installed = readFileSync(join(packageDirectory('highlight.js'), themeFile), 'utf8');
    assert.strictEqual(vendored.slice(whole.length).trim(), installed.trim(),
      `vendor/highlight/highlight.min.css differs from highlight.js's ${themeFile}`);
  });
});
