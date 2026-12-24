/**
 * The sanitizer reads markup with regular expressions; a browser reads it with
 * the HTML parser. Wherever the two disagree about where a tag begins or ends,
 * an attribute the sanitizer never saw reaches the page. Each input below was
 * once such a disagreement, or is a well-known way to cause one. This test
 * sanitizes it, hands the result to a real parser in Chromium and WebKit, and
 * checks that nothing executable comes out.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { sanitizeHtml } from '@quizzy/server/quiz-sanitizer.js';
import { launchBrowser } from './harness.js';

const HANDLER = 'window.hit=(window.hit||0)+1';

const INPUTS = [
  // A quote that is never closed hid the whole tag from the sanitizer.
  `<img src=x" onerror="${HANDLER}">`,
  `<img src=x onerror="${HANDLER}" title="a>`,
  `<a href="javascript:${HANDLER}//>x</a> "y">z</a>`,
  // A comment, bogus comment or CDATA section ends earlier in a browser.
  `<!--<img title="--><img src=x onerror="${HANDLER}">">`,
  `<!-- x --!><img src=x onerror="${HANDLER}">`,
  `</ <img title="><img src=x onerror='${HANDLER}'>">`,
  `<? <img title="><img src=x onerror='${HANDLER}'>">`,
  `<svg><![CDATA[<img title="]]><img src=x onerror='${HANDLER}'>">]]></svg>`,
  // What looks like a comment inside an attribute value is not one.
  `<b title="<!--"><img src=x onerror='${HANDLER}'>-->`,
  `<b title='<!--'>x</b><img src=x onerror="${HANDLER}"><!-- -->`,
  // Elements whose content a browser reads as text, up to their end tag.
  `<noscript><img title="</noscript><img src=x onerror='${HANDLER}'>"></noscript>`,
  `<xmp><img title="</xmp><img src=x onerror='${HANDLER}'>"></xmp>`,
  `<noembed><img title="</noembed><img src=x onerror='${HANDLER}'>"></noembed>`,
  // The attributes of an end tag.
  `<b>x</b title="<img src=x onerror='${HANDLER}'>">`,
  // Odd spellings of attributes and tag names.
  `<img/src=x/onerror="${HANDLER}">`,
  `<img src=x onerror\n=\n"${HANDLER}">`,
  `<IMG SRC=x ONERROR="${HANDLER}">`,
  `<svg><a xlink:href="javascript:${HANDLER}"><text>x</text></a></svg>`,
  `<a href="&#x6A;avascript:${HANDLER}">x</a>`,
  `<a href=" java\tscript:${HANDLER}">x</a>`,
  `<svg><animate onbegin="${HANDLER}" attributeName="x" dur="1s"/></svg>`,
  `<details open ontoggle="${HANDLER}">x</details>`,
  // A tag that practice quizzes drop, with the parts of another around it.
  `<<x>img src=x onerror="${HANDLER}">`,
  `<<x>a href="https://example.org">x</a>`,
  `<</x>b style="position:fixed">x</b>`,
  `<ifr<x>ame src="https://example.org"></iframe>`,
  // A style and a paint that would fetch something.
  `<b style="color:red;background:url(https://example.org/x.png)">x</b>`,
  `<svg><rect fill="url(https://example.org/x.svg#a)" width="9" height="9"/></svg>`
];

for (const engine of ['chromium', 'webkit']) {
  describe(`sanitized markup in ${engine}`, () => {
    let browser;
    let page;

    before(async () => {
      browser = await launchBrowser(engine);
      page = await browser.newPage();
      // No CSP: the sanitizer, not the page, has to stop the handlers here.
      await page.setContent('<!DOCTYPE html><html><body><div id="out"></div></body></html>');
    });

    after(async () => {
      await browser?.close();
    });

    for (const input of INPUTS) {
      it(`neutralizes ${JSON.stringify(input)}`, async () => {
        const { html } = sanitizeHtml(input);
        const found = await page.evaluate(async markup => {
          const out = document.getElementById('out');
          out.innerHTML = markup;
          // Give onerror, onbegin and ontoggle time to fire.
          await new Promise(resolve => setTimeout(resolve, 150));
          const problems = [];
          for (const element of out.querySelectorAll('*')) {
            if (['SCRIPT', 'STYLE', 'IFRAME'].includes(element.tagName.toUpperCase())) {
              problems.push(`<${element.localName}> element`);
            }
            for (const attribute of element.attributes) {
              const name = attribute.name.toLowerCase();
              const url = attribute.value.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
              if (name.startsWith('on')) problems.push(`${name} on <${element.localName}>`);
              if (/href$|^src$/.test(name) && url.startsWith('javascript:')) {
                problems.push(`${name}=javascript: on <${element.localName}>`);
              }
            }
          }
          for (const link of out.querySelectorAll('a')) {
            link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          }
          await new Promise(resolve => setTimeout(resolve, 50));
          if (window.hit) problems.push(`a handler ran ${window.hit} time(s)`);
          out.innerHTML = '';
          window.hit = 0;
          return problems;
        }, html);
        assert.deepStrictEqual(found, [], `sanitized to ${JSON.stringify(html)}`);
      });
    }

    for (const input of INPUTS) {
      it(`leaves nothing in a practice quiz that leads elsewhere: ${JSON.stringify(input)}`, async () => {
        const { html } = sanitizeHtml(input, true);
        const found = await page.evaluate(markup => {
          const { body } = new DOMParser().parseFromString(markup, 'text/html');
          return [...body.querySelectorAll('*')].flatMap(element => [
            ...(/^(?:a|b|span|svg|text|rect|path)$/.test(element.localName) ? [] : [`<${element.localName}>`]),
            ...[...element.attributes].filter(({ name, value }) =>
              /^on|href$|^src$/i.test(name) || /url\((?!#)|position/i.test(value)).map(({ name }) => name)
          ]);
        }, html);
        assert.deepStrictEqual(found, [], `sanitized to ${JSON.stringify(html)}`);
      });
    }

    it('shows the text of a CDATA section in an SVG label', async () => {
      const { html } = sanitizeHtml('<svg><text x="0" y="15"><![CDATA[a < b && c > d]]></text></svg>');
      const label = await page.evaluate(markup => {
        const out = document.getElementById('out');
        out.innerHTML = markup;
        const text = out.querySelector('svg text')?.textContent;
        out.innerHTML = '';
        return text;
      }, html);
      assert.strictEqual(label, 'a < b && c > d');
    });
  });
}
