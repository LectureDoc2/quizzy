/**
 * The "Prepare source code" tool on the documentation page: what it writes
 * must be what the server's renderer reads, and reading must undo writing.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeCodeBlock, decodeCodeBlock, ALIASES, PLAIN_LANGUAGES } from '@quizzy/core/code-fence.js';
import { renderCode, LANGUAGES } from '../src/code-renderer.js';

const JAVA = 'int x = 7 / 2;\n\tSystem.out.println("x = " + x + "\\n");';

/** The encoded text, as the quiz file holds it after the question. */
const asQuizText = (encoded) => JSON.parse(`"What does this print?${encoded}"`);

test('encodes code as the content of a JSON string', () => {
  assert.strictEqual(
    encodeCodeBlock('int x = 7 / 2;\nSystem.out.println(x);', 'java'),
    '\\n```java\\nint x = 7 / 2;\\nSystem.out.println(x);\\n```',
  );
});

test('escapes quotes, backslashes and tabs, and normalises line endings', () => {
  const encoded = encodeCodeBlock(JAVA.replace(/\n/g, '\r\n'), 'java');
  assert.match(encoded, /\\t/);
  assert.match(encoded, /\\"x = \\"/);
  assert.match(encoded, /\\\\n/);
  assert.doesNotMatch(encoded, /\\r|[\r\n\t]/);
});

test('the server renders the encoded code as written, highlighted', () => {
  const { text, warnings } = renderCode(asQuizText(encodeCodeBlock(JAVA, 'java')));
  assert.deepStrictEqual(warnings, []);
  assert.match(text, /^What does this print\?\n<pre class="quiz-code"><code class="hljs language-java">/);
  const shown = text.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  assert.ok(shown.endsWith(JAVA), shown);
});

test('a longer fence carries code that contains a fence', () => {
  const markdown = 'Text\n```java\nint x;\n```\nMore text';
  const encoded = encodeCodeBlock(markdown, 'markdown');
  assert.match(encoded, /^\\n````markdown/);
  assert.strictEqual(decodeCodeBlock(encoded).code, markdown);
  const { text } = renderCode(asQuizText(encoded));
  assert.strictEqual((text.match(/<pre/g) || []).length, 1);
});

test('decoding undoes encoding, with or without quotes and question text', () => {
  const encoded = encodeCodeBlock(JAVA, 'java');
  for (const input of [encoded, `"${encoded}"`, `  "What does this print?${encoded}"  `]) {
    assert.deepStrictEqual(decodeCodeBlock(input), { code: JAVA, language: 'java', blocks: 1 });
  }
});

test('decodes the first of several blocks, and text without a block whole', () => {
  const two = `${encodeCodeBlock('ls -l', 'console')}\\nand${encodeCodeBlock('pwd', '')}`;
  assert.deepStrictEqual(decodeCodeBlock(two), { code: 'ls -l', language: 'console', blocks: 2 });
  assert.deepStrictEqual(decodeCodeBlock('Line 1\\nLine 2'), { code: 'Line 1\nLine 2', language: null, blocks: 0 });
});

test('decoding refuses text that is not the content of a JSON string', () => {
  for (const broken of ['say "hi"', 'C:\\xyz', 'a\nb']) {
    assert.throws(() => decodeCodeBlock(broken), SyntaxError, broken);
  }
});

test('the tool offers exactly the languages the server colours', () => {
  const page = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'src', 'documentation.html'),
    'utf8',
  );
  const select = /<select[^>]*id="code-language"[^>]*>([\s\S]*?)<\/select>/.exec(page)?.[1];
  assert.ok(select, 'documentation.html has no #code-language');
  const values = [...select.matchAll(/<option value="([^"]+)"/g)].map(([, value]) => value);

  const covered = new Set();
  for (const value of values) {
    if (PLAIN_LANGUAGES.has(value)) continue;
    const canonical = ALIASES.get(value) ?? value;
    assert.ok(Object.hasOwn(LANGUAGES, canonical), `option "${value}" is not a language the server colours`);
    covered.add(canonical);
    assert.deepStrictEqual(renderCode(`\`\`\`${value}\nx\n\`\`\``).warnings, [], value);
  }
  for (const language of Object.keys(LANGUAGES)) {
    assert.ok(covered.has(language), `the tool does not offer ${language}`);
  }
});
