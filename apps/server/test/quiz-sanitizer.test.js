import { describe, it } from 'node:test';
import assert from 'node:assert';
import { sanitizeHtml, sanitizeQuiz } from '../src/quiz-sanitizer.js';
import { renderQuiz } from '../src/math-renderer.js';

describe('sanitizeHtml', () => {
  it('preserves ordinary formatting markup', () => {
    const input = '<p>What is <strong>2 + 2</strong>?<br>Choose <em>one</em>.</p>';
    assert.strictEqual(sanitizeHtml(input).html, input);
  });

  it('preserves inline SVG, including attributes and self-closing tags', () => {
    const input = '<svg viewBox="0 0 10 10" width="10"><circle cx="5" cy="5" r="4" /><path d="M0 0 L10 10"/></svg>';
    const { html, warnings } = sanitizeHtml(input);
    assert.match(html, /<svg viewBox="0 0 10 10" width="10">/);
    assert.match(html, /<circle cx="5" cy="5" r="4" \/>/);
    assert.strictEqual(warnings.length, 0);
  });

  it('leaves plain text with comparison operators alone', () => {
    const input = 'Is a < b and b > c?';
    assert.strictEqual(sanitizeHtml(input).html, input);
  });

  it('removes script elements together with their content', () => {
    const { html, warnings } = sanitizeHtml('<p>Hi</p><script>steal()</script><p>Bye</p>');
    assert.strictEqual(html, '<p>Hi</p><p>Bye</p>');
    assert.ok(warnings.some(w => w.includes('script')));
  });

  it('removes style elements, which would otherwise leak into the page', () => {
    const { html } = sanitizeHtml('<style>body{display:none}</style><p>Hi</p>');
    assert.strictEqual(html, '<p>Hi</p>');
  });

  it('removes inline event handlers but keeps the element', () => {
    const { html, warnings } = sanitizeHtml('<img src="a.png" onerror="alert(1)" alt="x">');
    assert.strictEqual(html, '<img src="a.png" alt="x">');
    assert.ok(warnings.some(w => w.includes('onerror')));
  });

  it('removes event handlers regardless of case and quoting style', () => {
    assert.strictEqual(sanitizeHtml('<div OnClick=alert(1) class="a">x</div>').html, '<div class="a">x</div>');
    assert.strictEqual(sanitizeHtml("<div onmouseover='x()'>y</div>").html, '<div>y</div>');
  });

  it('removes event handlers inside SVG', () => {
    const { html } = sanitizeHtml('<svg><circle r="4" onload="alert(1)"/></svg>');
    assert.ok(!html.includes('onload'));
    assert.ok(html.includes('<circle r="4" />'));
  });

  it('removes unbalanced and self-closing forbidden tags on their own', () => {
    const { html, warnings } = sanitizeHtml('a<script src="x.js">b</iframe>c<embed/>d');
    assert.strictEqual(html, 'abcd');
    assert.deepStrictEqual(warnings, ['removed <script> element', 'removed <iframe> element', 'removed <embed> element']);
  });

  it('removes javascript: URLs, including obfuscated ones', () => {
    for (const url of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java&#115;cript:alert(1)'
    ]) {
      const { html } = sanitizeHtml(`<a href="${url}">click</a>`);
      assert.ok(!html.toLowerCase().includes('javascript'), `not removed: ${url}`);
    }
  });

  it('removes executable URLs whatever the quoting', () => {
    for (const tag of [
      '<a href=javascript:alert(1)>click</a>',
      "<a href='javascript:alert(1)'>click</a>"
    ]) {
      const { html, warnings } = sanitizeHtml(tag);
      assert.ok(!html.toLowerCase().includes('javascript'), `not removed: ${tag}`);
      assert.deepStrictEqual(warnings, ['removed href with an executable URL scheme from <a>'], tag);
    }
  });

  it('removes executable URLs hidden by entities, whitespace or other schemes', () => {
    for (const url of [
      '&#x6A;avascript:alert(1)',
      '&#106avascript:alert(1)',
      'javascript&colon;alert(1)',
      'java&Tab;script:alert(1)',
      'java&NewLine;script:alert(1)',
      'java\tscript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<b>x</b>'
    ]) {
      const { html, warnings } = sanitizeHtml(`<a href="${url}">click</a>`);
      assert.strictEqual(html, '<a>click</a>', `not removed: ${url}`);
      assert.strictEqual(warnings.length, 1, url);
    }
  });

  it('checks src and xlink:href as well as href', () => {
    const { html } = sanitizeHtml('<img src="javascript:x()"><svg><a xlink:href="javascript:x()">y</a></svg>');
    assert.strictEqual(html, '<img><svg><a>y</a></svg>');
  });

  it('keeps attributes without a value, URL attributes included', () => {
    assert.strictEqual(sanitizeHtml('<details open><summary>Hint</summary>x</details>').html, '<details open><summary>Hint</summary>x</details>');
    assert.strictEqual(sanitizeHtml('<a href>link</a>').html, '<a href>link</a>');
  });

  it('keeps benign URLs', () => {
    const input = '<a href="https://example.org/x?a=1&b=2">link</a>';
    assert.strictEqual(sanitizeHtml(input).html, input);
  });

  it('handles empty and non-string input', () => {
    assert.strictEqual(sanitizeHtml('').html, '');
    assert.strictEqual(sanitizeHtml(undefined).html, '');
  });
});

describe('sanitizeHtml: markup a browser reads differently', () => {
  // A browser parses what this module could not. Each case once let an event
  // handler through; test/browser/sanitizer-parse.test.js runs them in a browser.
  it('shows a tag with a quote that is never closed as text', () => {
    const { html, warnings } = sanitizeHtml('<img src=x" onerror=alert(1)>');
    assert.strictEqual(html, '&lt;img src=x" onerror=alert(1)>');
    assert.deepStrictEqual(warnings, [
      '"<img src=x" onerror=" is not a complete tag and is shown as text; write &lt; for a "<" that starts no tag'
    ]);
    assert.strictEqual(sanitizeHtml('<img src=x onerror=alert(1) title="a>').html, '&lt;img src=x onerror=alert(1) title="a>');
  });

  it('shows a "<" that starts no complete tag as text', () => {
    const { html, warnings } = sanitizeHtml('If a<b then\nc');
    assert.strictEqual(html, 'If a&lt;b then\nc');
    assert.deepStrictEqual(warnings, ['"<b then" is not a complete tag and is shown as text; write &lt; for a "<" that starts no tag']);
    assert.strictEqual(sanitizeHtml('a </ b').html, 'a &lt;/ b');
  });

  it('removes comments the way a browser ends them', () => {
    for (const [input, expected] of [
      ['<!--<img title="--><img src=x onerror=alert(1)>">', '<img src=x>">'],
      ['a<!-->b', 'ab'],
      ['a<!--->b', 'ab'],
      ['a<!-- x --!>b', 'ab'],
      ['a<!-- never closed <img src=x onerror=alert(1)>', 'a']
    ]) {
      assert.strictEqual(sanitizeHtml(input).html, expected, input);
    }
  });

  it('leaves comment-like text inside an attribute value alone', () => {
    // An attribute value to a browser, not the start of a comment.
    for (const input of [
      '<span title="<!--">Visible question</span>',
      "<span title='<!-- x'>Visible</span> after",
      '<b title="<![CDATA[x]]>">y</b>',
      '<b title="<!DOCTYPE x>">y</b>',
      '<b>x</b title="<!--">y'
    ]) {
      const { html, warnings } = sanitizeHtml(input);
      assert.strictEqual(html, input.replace('</b title="<!--">', '</b>'), input);
      assert.deepStrictEqual(warnings, [], input);
    }
    // After such a tag, a real comment is still removed.
    assert.strictEqual(sanitizeHtml('<b title="<!--">x</b><!-- note -->y').html, '<b title="<!--">x</b>y');
  });

  it('removes declarations', () => {
    assert.strictEqual(sanitizeHtml('<?xml version="1.0"?><!DOCTYPE svg><svg></svg>').html, '<svg></svg>');
    assert.strictEqual(sanitizeHtml('<<!-- -->!x>y').html, '&lt;!x>y');
  });

  it('keeps the text of a CDATA section, escaped', () => {
    // A label in a diagram: visible text, not a declaration.
    const label = sanitizeHtml('<svg><text x="0" y="15"><![CDATA[a < b && c > d]]></text></svg>');
    assert.strictEqual(label.html, '<svg><text x="0" y="15">a &lt; b &amp;&amp; c &gt; d</text></svg>');
    assert.deepStrictEqual(label.warnings, []);
    // The section ends at its first ]]>, here as in a browser; what follows is markup, and cleaned.
    assert.strictEqual(
      sanitizeHtml('<svg><![CDATA[<img title="]]><img src=x onerror=alert(1)>">]]></svg>').html,
      '<svg>&lt;img title="<img src=x>">]]></svg>'
    );
    // One that is never closed runs to the end, as in a browser.
    assert.strictEqual(sanitizeHtml('<svg><text><![CDATA[x <b>').html, '<svg><text>x &lt;b&gt;');
  });

  it('removes the attributes of an end tag', () => {
    assert.strictEqual(sanitizeHtml('<b>x</b title="<img src=x onerror=alert(1)>">').html, '<b>x</b>');
  });

  it('removes elements whose content a browser reads as plain text', () => {
    // Such an element ends at its first end tag, even one inside quotes,
    // here as in a browser; what follows is markup, and cleaned.
    for (const tag of ['noscript', 'noembed', 'noframes', 'xmp']) {
      const { html } = sanitizeHtml(`a<${tag}><img title="</${tag}><img src=x onerror=alert(1)>"></${tag}>b`);
      assert.strictEqual(html, 'a<img src=x>">b', tag);
    }
    assert.strictEqual(sanitizeHtml('a<plaintext><b>').html, 'a<b>');
  });
});

describe('sanitizeHtml for a practice quiz', () => {
  const practice = (html) => sanitizeHtml(html, true);
  const keeps = (html) => assert.deepStrictEqual(practice(html), { html, warnings: [] });

  it('never joins the text around a tag it drops into another tag', () => {
    for (const [input, expected] of [
      ['<<x>img src=https://example.org/a.png onerror=alert(1)>', '&lt;img src=https://example.org/a.png onerror=alert(1)>'],
      ['<<x>a href="https://example.org">go</a>', '&lt;a href="https://example.org">go</a>'],
      ['<</x>meta http-equiv="refresh" content="0;url=//example.org">', '&lt;meta http-equiv="refresh" content="0;url=//example.org">'],
      ['<<<x><y>b style="position:fixed">B</b>', '&lt;&lt;b style="position:fixed">B</b>'],
      // To a browser, too, `<scr<x>` is one tag, with an odd name.
      ['<scr<x>ipt>x</scr</x>ipt>', 'ipt>xipt>']
    ]) {
      const { html } = practice(input);
      assert.strictEqual(html, expected, input);
    }
  });

  it('shows a "<" that starts no tag, like a live quiz', () => {
    assert.deepStrictEqual(practice('Is a < b and $c < d$?'), { html: 'Is a &lt; b and $c &lt; d$?', warnings: [] });
  });

  it('keeps colours of text and drawings, however they are written', () => {
    for (const color of ['red', 'currentColor', '#c00', '#cc0000', '#cc000080', 'rgb(200, 0, 0)', 'rgba(200,0,0,.5)',
      'rgb(200 0 0 / 50%)', 'hsl(120deg 50% 40%)', 'oklch(60% 0.15 50)']) {
      keeps(`<span style="color: ${color}">x</span>`);
      keeps(`<b style='background:${color};color:${color};'>x</b>`);
      keeps(`<svg color='${color}'><rect fill="${color}" stroke='${color}'></rect><stop stop-color="${color}"></stop></svg>`);
      keeps(`<svg><rect style="fill:${color};stroke:${color};stroke-width:1.5px;fill-opacity:.5"></rect></svg>`);
    }
    keeps('<text font-style="italic" font-weight="bold" text-decoration="underline">x</text>');
  });

  it('keeps references within a drawing, as url(#id)', () => {
    keeps('<defs><marker id="a" markerUnits="strokeWidth" orient="auto"><path d="M0 0L4 2L0 4z"></path></marker></defs>' +
      '<path marker-start="url(#a)" marker-mid="none" marker-end="url(\'#a\')"></path>');
    keeps('<linearGradient id="g.1" gradientUnits="userSpaceOnUse"></linearGradient><rect fill="url(#g.1)" stroke="url( #g.1 )"></rect>');
    keeps('<clipPath id="c"></clipPath><mask id="m"></mask><pattern id="p"></pattern><rect clip-path="url(#c)" mask="url(#m)"></rect>');
    keeps('<rect style="fill:url(#p);marker-end:url(#a)"></rect>');
  });

  it('removes every other url(), whatever it is in', () => {
    for (const url of ['url(https://example.org/a.svg#b)', 'url(//example.org#b)', 'url(a.svg#b)', 'url(data:image/png,x)',
      'url(#a) url(//example.org)', 'image-set(url(#a))', 'u\\72l(//example.org)', 'url(&#35;a)']) {
      for (const name of ['fill', 'stroke', 'marker-end', 'clip-path', 'mask', 'color']) {
        assert.strictEqual(practice(`<path ${name}="${url}"></path>`).html, '<path></path>', `${name} ${url}`);
        assert.strictEqual(practice(`<path style="${name}:${url}"></path>`).html, '<path></path>', `style ${name} ${url}`);
      }
      assert.strictEqual(practice(`<b style="background:${url}">x</b>`).html, '<b>x</b>', url);
    }
    // As an attribute, unlike in a style, it is the address of a picture.
    assert.strictEqual(practice('<td background="red">x</td>').html, '<td>x</td>');
  });

  it('keeps the good part of a style, and says what is missing', () => {
    assert.deepStrictEqual(practice('<b style="position:fixed; color:red; inset : 0; text-align:center">x</b>'), {
      html: '<b style="color:red; text-align:center">x</b>',
      warnings: ['removed position, inset from the style of <b> in practice mode']
    });
    assert.strictEqual(practice(`<b style='width:9em;fill:url("#a")'>x</b>`).html, `<b style='fill:url("#a")'>x</b>`);
    assert.strictEqual(practice('<b style=color:red;top:0>x</b>').html, '<b style="color:red">x</b>');
    // Entities could hide a separator, and a comment or an escape a name.
    for (const style of ['color:red&#59;position:fixed', 'color:red/**/', 'c\\6flor:red', 'color', 'color:red!important']) {
      assert.strictEqual(practice(`<b style="${style}">x</b>`).html, '<b>x</b>', style);
    }
    assert.strictEqual(practice('<b style fill>x</b>').html, '<b style>x</b>');
  });
});

describe('sanitizeQuiz', () => {
  it('sanitizes question text and options, and labels the warnings', () => {
    const quiz = {
      title: 'T',
      questions: [
        { type: 'multiple-choice', text: '<p onclick="x()">Pick</p>', options: ['<b>A</b>', '<script>x()</script>B'] }
      ]
    };
    const { quiz: clean, warnings } = sanitizeQuiz(quiz);
    assert.strictEqual(clean.questions[0].text, '<p>Pick</p>');
    assert.deepStrictEqual(clean.questions[0].options, ['<b>A</b>', 'B']);
    assert.ok(warnings.some(w => w.startsWith('question 1:')));
    assert.ok(warnings.some(w => w.startsWith('question 1, option 2:')));
  });

  it('does not mutate the input quiz', () => {
    const quiz = { title: 'T', questions: [{ type: 'estimation', text: '<p onclick="x()">a</p>' }] };
    sanitizeQuiz(quiz);
    assert.strictEqual(quiz.questions[0].text, '<p onclick="x()">a</p>');
  });

  it('leaves other question fields (including correct answers) untouched', () => {
    const quiz = {
      title: 'T',
      questions: [{ type: 'estimation', text: 'a', correctAnswer: 42, timeLimit: 30 }]
    };
    const { quiz: clean } = sanitizeQuiz(quiz);
    assert.strictEqual(clean.questions[0].correctAnswer, 42);
    assert.strictEqual(clean.questions[0].timeLimit, 30);
  });

  it('reports no warnings for a clean quiz', () => {
    const quiz = { title: 'T', questions: [{ type: 'estimation', text: 'How many?', correctAnswer: 1 }] };
    assert.deepStrictEqual(sanitizeQuiz(quiz).warnings, []);
  });

  it('sanitizing before KaTeX leaves rendered math intact', () => {
    // The server sanitizes and then renders math, so KaTeX output is never
    // passed through the scrubber. This guards that ordering.
    const quiz = { title: 'T', questions: [{ type: 'estimation', text: 'Solve $x^2 + 1$<script>x()</script>' }] };
    const rendered = renderQuiz(sanitizeQuiz(quiz).quiz);
    assert.ok(rendered.questions[0].text.includes('katex'));
    assert.ok(!rendered.questions[0].text.includes('<script'));
  });

  it('keeps a "<" in a formula working', () => {
    const quiz = { title: 'T', questions: [{ type: 'estimation', text: 'Is $i<n$ or $i &lt; n$?' }] };
    const text = renderQuiz(sanitizeQuiz(quiz).quiz).questions[0].text;
    assert.ok(!text.includes('katex-error'), text);
    assert.deepStrictEqual(
      [...text.matchAll(/<annotation encoding="application\/x-tex">([^<]*)</g)].map(m => m[1]),
      ['i&lt;n', 'i &lt; n']
    );
  });
});
