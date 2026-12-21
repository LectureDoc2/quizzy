import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { build } from 'esbuild';
import { createQuizServer } from '../../src/server.js';
import { loopbackHost } from '../loopback.js';
import { startStaticServer, launchBrowser, openPage, DEMO_QUIZZES_ROOT, LD_QUIZ_ROOT, WEB_ROOT } from './harness.js';

const branded = Boolean(process.env.QUIZZY_THEME && process.env.QUIZZY_THEME !== 'default');
const demo = join(DEMO_QUIZZES_ROOT, 'solar-system-quiz.en.json');

describe('Site design', () => {
  let server, site, component, tools;
  before(async () => {
    server = createQuizServer();
    site = await startStaticServer(await server.listen(0, loopbackHost()));
    tools = (await build({
      entryPoints: [join(WEB_ROOT, 'js/quiz-tools.js')], bundle: true, format: 'esm', write: false
    })).outputFiles[0].text;
    component = (await build({
      entryPoints: [join(LD_QUIZ_ROOT, 'ld-quiz.js')], bundle: true, format: 'esm', write: false
    })).outputFiles[0].text;
  });
  after(async () => {
    await site?.close();
    await server?.close();
  });

  for (const engine of ['chromium', 'webkit']) {
    it(`${engine}: homepage, file preview and documentation fit desktop and phones`, async t => {
      const browser = await launchBrowser(engine);
      t.after(() => browser.close());
      const page = await openPage(browser);
      const problems = [];
      page.on('pageerror', e => problems.push(e.message));
      page.on('request', r => {
        if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== site.origin) problems.push(r.url());
      });
      await page.route('**/component/ld-quiz.js', route =>
        route.fulfill({ contentType: 'text/javascript', body: component }));
      await page.route('**/js/quiz-tools.js', route => route.fulfill({ contentType: 'text/javascript', body: tools }));
      const fits = async () => {
        for (const width of [320, 360, 768, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, page.url());
        }
      };
      await page.goto(site.origin + '/index.html');
      await page.locator('.quiz-file-label').waitFor();
      await fits();
      assert.equal(await page.locator('.masthead').isVisible(), branded);
      if (process.env.QUIZZY_THEME === 'dhbw') {
        assert.equal(await page.locator('.footer').innerText(), 'Contact: Prof. Dr. Michael Eichberg - DHBW Mannheim');
        assert.equal(await page.locator('.quiz-btn').evaluate(b => getComputedStyle(b).backgroundColor), 'rgb(53, 68, 76)');
      }
      await page.locator('#quiz-file').setInputFiles(demo);
      await page.locator('#presenter-name').waitFor();
      await fits();
      // A deck may supply just one property, and a single quiz can override it.
      const colors = await page.locator('ld-quiz').evaluate(quiz => {
        const button = quiz.shadowRoot.querySelector('#btn-start');
        button.style.transition = 'none';
        const color = () => getComputedStyle(button).backgroundColor;
        document.body.style.setProperty('--quiz-primary', 'rgb(10, 20, 30)');
        const inherited = color();
        quiz.style.setProperty('--quiz-primary', 'rgb(1, 2, 3)');
        return [inherited, color()];
      });
      assert.deepEqual(colors, ['rgb(10, 20, 30)', 'rgb(1, 2, 3)']);
      await page.setViewportSize({ width: 360, height: 800 });
      if (branded) {
        await page.click('.masthead summary');
        await page.click('details a[href="/documentation.html"]');
      } else {
        await page.click('a:visible[href="/documentation.html"]');
      }
      await page.waitForURL('**/documentation.html');
      await fits();
      assert.deepEqual(problems, []);
    });
  }

  it('encrypts a file locally with no network requests from the authoring tools', async t => {
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await openPage(browser);
    await page.route('**/js/quiz-tools.js', route => route.fulfill({ contentType: 'text/javascript', body: tools }));
    await page.goto(site.origin + '/documentation.html');
    const requests = [];
    page.on('request', r => { if (!r.url().startsWith('blob:')) requests.push(r.url()); });
    await page.setInputFiles('#encrypt-file', demo);
    await page.fill('#encrypt-password', 'test123');
    await page.fill('#encrypt-password-repeat', 'test123');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#encrypt-run')]);
    assert.equal(download.suggestedFilename(), 'solar-system-quiz.en.encrypted.txt');
    assert.deepEqual(requests, []);
  });
});
