/**
 * The "Prepare formulas" tool on the documentation page: what it writes must
 * pass the validator's backslash check and render, and what it reads must be
 * what the author meant, even when backslashes are missing.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { encodeText, decodeText, adviseOnText } from '@quizzy/core/formula-escape.js';
import { renderMath } from '../src/math-renderer.js';
import { checkAuthoring } from '@quizzy/core/quiz-authoring-advice.js';

const LATEX = String.raw`What is $\frac{1}{2} + \sqrt{x} \neq \theta \cdot \beta$? Say "it".`;

/** The encoded text as the only question's text, parsed as the server would. */
const quizWith = (encoded) => {
  const json = `{"questions": [{"type": "short-answer", "text": "${encoded}", "acceptedAnswers": ["1"]}]}`;
  return { quiz: JSON.parse(json), json };
};

test('doubles backslashes and escapes quotes and line breaks', () => {
  assert.strictEqual(
    encodeText('$\\frac{a}{b}$ "x"\r\nnext'),
    String.raw`$\\frac{a}{b}$ \"x\"\nnext`,
  );
});

test('the encoded text passes the backslash check and renders', () => {
  const { quiz, json } = quizWith(encodeText(LATEX));
  assert.strictEqual(quiz.questions[0].text, LATEX);
  assert.deepStrictEqual(checkAuthoring(quiz, json).filter((w) => /backslash/.test(w)), []);
  const html = renderMath(quiz.questions[0].text);
  assert.match(html, /class="katex"/);
  assert.doesNotMatch(html, /katex-error/);
});

test('decoding undoes encoding, with or without quotes', () => {
  const encoded = encodeText(LATEX);
  for (const input of [encoded, `"${encoded}"`, `  "${encoded}"\n`]) {
    assert.deepStrictEqual(decodeText(input), { text: LATEX, lost: [] });
  }
});

test('reads single backslashes as LaTeX and names the commands', () => {
  const single = LATEX.replace(/"/g, '\\"');
  assert.deepStrictEqual(decodeText(single), {
    text: LATEX,
    lost: ['\\frac', '\\sqrt', '\\neq', '\\theta', '\\cdot', '\\beta'],
  });
  assert.deepStrictEqual(decodeText(String.raw`$\\frac{1}{2}$ and $\sqrt 2$`).lost, ['\\sqrt']);
});

test('keeps line breaks and tabs outside formulas, and line breaks before non-letters', () => {
  assert.deepStrictEqual(decodeText(String.raw`Line 1\nLine 2\tend $a\n2$`), {
    text: 'Line 1\nLine 2\tend $a\n2$',
    lost: [],
  });
  assert.deepStrictEqual(decodeText(String.raw`\u00e9 $\underline{x}$`), { text: 'é $\\underline{x}$', lost: ['\\underline'] });
});

test('knows \\( \\) and \\[ \\] as delimiters, with one backslash or two', () => {
  assert.deepStrictEqual(decodeText(String.raw`\\(\theta\\) and \[\tau\]`), {
    text: String.raw`\(\theta\) and \[\tau\]`,
    lost: ['\\theta', '\\[', '\\tau', '\\]'],
  });
});

test('code samples are not formulas', () => {
  const bash = String.raw`Output?\n` + '```bash\\necho \\"$HOME\\ttab$\\"\\n```';
  assert.deepStrictEqual(decodeText(bash).lost, []);
});

test('refuses what is not a JSON string even when read leniently', () => {
  for (const broken of ['say "hi"', 'a\nb']) {
    assert.throws(() => decodeText(broken), SyntaxError, broken);
  }
});

test('advises on unclosed formulas and doubled backslashes', () => {
  assert.deepStrictEqual(adviseOnText(LATEX), { unclosed: false, doubled: null });
  assert.deepStrictEqual(adviseOnText('$x^2 is'), { unclosed: true, doubled: null });
  assert.deepStrictEqual(adviseOnText('$$x$$ and $y$'), { unclosed: false, doubled: null });
  assert.deepStrictEqual(adviseOnText(String.raw`$\\frac{1}{2}$`), { unclosed: false, doubled: '\\\\frac' });
  // `\\` is a LaTeX line break, as in a matrix.
  assert.strictEqual(adviseOnText(String.raw`$\begin{matrix} a \\ b \end{matrix}$`).doubled, null);
});
