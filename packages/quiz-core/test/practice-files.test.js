import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  selectPracticeFiles, MAX_PRACTICE_FILES, MAX_PRACTICE_FILE_BYTES, MAX_PRACTICE_TOTAL_BYTES
} from '../src/practice-files.js';

const file = (path, overrides = {}) => ({ path, mode: '100644', size: 10, ...overrides });
const select = (...entries) => {
  const { files, problems } = selectPracticeFiles(entries);
  return { paths: files.map(({ path }) => path), problems };
};

describe('The files of a practice repository', () => {
  it('uses the JSON files and passes over everything else without a word', () => {
    assert.deepStrictEqual(select(
      file('practice.json'), file('it_security/tor-quiz.en.json'), file('a/b/C.JSON'),
      file('LICENSE'), file('README.md', { size: 10 ** 9 }), file('link', { mode: '120000' }),
      file('.github/settings.json'), file('a/.hidden.json', { mode: '120000' })
    ), { paths: ['practice.json', 'it_security/tor-quiz.en.json', 'a/b/C.JSON'], problems: [] });
  });

  it('refuses links, submodules, executables and anything else that is no ordinary file', () => {
    const { paths, problems } = select(
      file('l.json', { mode: '120000' }), file('s.json', { mode: '160000' }),
      file('x.json', { mode: '100755' }), file('o.json', { mode: 'other' })
    );
    assert.deepStrictEqual(paths, []);
    assert.match(problems[0], /^"l\.json": is a symbolic link/);
    assert.match(problems[1], /^"s\.json": is a git submodule/);
    assert.match(problems[2], /^"x\.json": is marked as executable/);
    assert.match(problems[3], /^"o\.json": is not an ordinary file/);
  });

  it('refuses paths that leave the repository', () => {
    for (const path of ['../a.json', 'a/../../b.json', '/etc/a.json', './a.json', 'a//b.json']) {
      const { paths, problems } = select(file(path));
      assert.deepStrictEqual(paths, [], path);
      assert.match(problems[0], /not a path inside the repository/, path);
    }
  });

  it('refuses names that need quoting somewhere, and overlong ones', () => {
    for (const path of ['Übung 1.json', 'a b/c.json', 'a\nb.json', '-/$(x).json', `${'x'.repeat(200)}.json`]) {
      const { paths, problems } = select(file(path));
      assert.deepStrictEqual(paths, [], path);
      assert.match(problems[0], /rename it/, path);
      assert.ok(!problems[0].includes('\n'));
    }
  });

  it('limits the size of a file, whether it is known or only known to be too large', () => {
    const { paths, problems } = select(
      file('ok.json', { size: MAX_PRACTICE_FILE_BYTES }),
      file('big.json', { size: MAX_PRACTICE_FILE_BYTES + 1 }), file('left-out.json', { size: null })
    );
    assert.deepStrictEqual(paths, ['ok.json']);
    assert.deepStrictEqual(problems, ['"big.json": larger than 1 MB.', '"left-out.json": larger than 1 MB.']);
  });

  it('limits their number and their size together', () => {
    const many = Array.from({ length: MAX_PRACTICE_FILES + 1 }, (_, i) => file(`q${i}.json`));
    assert.deepStrictEqual(select(...many).problems, ['1001 JSON files; at most 1000 are allowed.']);
    const large = Array.from({ length: MAX_PRACTICE_TOTAL_BYTES / MAX_PRACTICE_FILE_BYTES + 1 },
      (_, i) => file(`q${i}.json`, { size: MAX_PRACTICE_FILE_BYTES }));
    assert.deepStrictEqual(select(...large).problems, ['the JSON files are larger than 32 MB together.']);
  });
});
