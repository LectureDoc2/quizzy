import { readFileSync, realpathSync, statSync } from 'fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path';
import { fileURLToPath } from 'url';
import { createRenderSandbox } from './render-sandbox.js';
import { questionExcerpt } from './practice-stats.js';
import { parseJson, formatJsonError, JsonSyntaxError } from '@quizzy/core/json-location.js';
import { locateQuizMessages } from '@quizzy/core/quiz-validator.js';
import { MAX_PRACTICE_FILE_BYTES, MAX_PRACTICE_TOTAL_BYTES } from '@quizzy/core/practice-files.js';

/**
 * The quizzes a student may play on their own, without a presenter.
 *
 * The catalog is a JSON file the operator keeps on the Quizzy server:
 *
 *   {
 *     "resultsSeconds": 120,
 *     "quizzes": [
 *       { "id": "analysis", "category": "Mathematics",
 *         "file": "mathematics/analysis-quiz.de.json",
 *         "description": "Funktionen, Differential- und Integralrechnung." }
 *     ]
 *   }
 *
 * It may also name further catalog files, one per directory, so that several
 * people can each keep their own (`"include": ["mathematics/catalog.json"]`).
 * An entry's metadata -- lecturer, lecture, unit, keywords, language -- is what
 * students find a quiz by; see METADATA.
 *
 * Every quiz goes through the same pipeline as an uploaded one, in the same
 * render sandbox (see render-sandbox.js), once, when the catalog is loaded --
 * not once per game. The
 * result is frozen and shared by every practice room playing it, which is what
 * keeps a game cheap enough that a lecture hall can practise at once.
 *
 * A broken entry is skipped and reported, never fatal: the catalog is loaded
 * by the same process that holds every running lecture, and a typo in one
 * practice quiz must not be what stops the server from starting.
 */

/** Optional local catalog location. The checkout has no catalog by default. */
const DEFAULT_PRACTICE_CATALOG_PATH = fileURLToPath(
  new URL('../../../quizzes/practice.json', import.meta.url)
);

/** How long a practice results screen stays up before the game moves on. */
const DEFAULT_RESULTS_SECONDS = 120;
const MAX_RESULTS_SECONDS = 600;

/** Ids end up in URLs (`join.html?practice=<id>`), so they are kept plain. */
const ID_PATTERN = /^[a-z0-9-]{1,64}$/;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_ENTRIES = 500;
const MAX_INCLUDES = 100;

/**
 * Written next to the catalog by whatever copied it there from a git
 * repository: the commit it is from, so that `/api/practice` can say so.
 */
const COMMIT_FILE = '.commit';

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value, maxLength) =>
  typeof value === 'string' && value.trim() !== '' && value.length <= maxLength;
/** Values are compared to filter by them, so a stray space must not count. */
const tidy = (text) => text.trim().replace(/\s+/g, ' ');

/** Reads one text. Throws what is wrong with any other value. */
const oneText = (maxLength) => (value) => {
  if (!isText(value, maxLength)) throw new Error(`must be a non-empty string of at most ${maxLength} characters`);
  return tidy(value);
};

/** Reads one text or a list of them, always as a list and without repetitions. */
const textList = (maxLength, maxItems) => (value) => {
  const items = Array.isArray(value) ? value : [value];
  if (items.length > maxItems || !items.every((item) => isText(item, maxLength))) {
    throw new Error(`must be a non-empty string of at most ${maxLength} characters, ` +
      `or a list of at most ${maxItems} of them`);
  }
  return [...new Set(items.map(tidy))];
};

/**
 * What an entry may say about its quiz, all of it optional: how each value is
 * read, and what the entry has without it.
 */
const METADATA = {
  category: { read: oneText(100), none: null },
  lecturer: { read: textList(100, 10), none: [] },
  lecture: { read: textList(150, 10), none: [] },
  unit: { read: oneText(150), none: null },
  keywords: { read: textList(50, 20), none: [] },
  language: {
    read: (value) => {
      if (typeof value !== 'string' || !/^[a-z]{2}$/.test(value)) {
        throw new Error('must be a two-letter language code such as "en" or "de"');
      }
      return value;
    },
    none: null
  }
};

/** What a catalog's `defaults` may set: the metadata its quizzes tend to share. */
const DEFAULTABLE = ['category', 'lecturer', 'lecture', 'language'];

const ENTRY_PROPERTIES = ['id', 'file', 'description', ...Object.keys(METADATA)];
const CATALOG_PROPERTIES = ['quizzes', 'defaults', 'include', 'resultsSeconds'];

/** Names people try for a property, with the one they mean. */
const MEANT = {
  lecturers: 'lecturer', author: 'lecturer', lectures: 'lecture', course: 'lecture', courses: 'lecture',
  units: 'unit', keyword: 'keywords', tags: 'keywords', lang: 'language', languages: 'language'
};

/** One warning per property that does nothing. `$schema` and `//` notes are fine. */
function unknownProperties(value, known) {
  return Object.keys(value)
    .filter((name) => !known.includes(name) && !/^[$/]/.test(name))
    .map((name) => {
      const meant = known.includes(MEANT[name]) ? `; did you mean "${MEANT[name]}"?` : '.';
      return `unknown property ${JSON.stringify(name)}${meant}`;
    });
}

/**
 * Students filter by these, so two spellings of one name are two choices, each
 * with half of the quizzes. Finds a value that differs from an earlier one only
 * in case, accents, spaces or punctuation -- or, for a person, in the titles.
 */
function createSpellingCheck() {
  const seen = new Map();
  const reported = new Set();
  const keyOf = (field, value) => {
    const words = value.split(' ');
    const name = words.filter((word) => !word.endsWith('.'));
    const compared = field === 'lecturer' && name.length >= 2 ? name.join(' ') : value;
    return `${field} ${compared.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')}`;
  };
  return (field, value) => {
    const key = keyOf(field, value);
    const first = seen.get(key) ?? value;
    seen.set(key, first);
    if (first === value || reported.has(`${field} ${value}`)) return null;
    reported.add(`${field} ${value}`);
    return `${field} ${JSON.stringify(value)} is also written ${JSON.stringify(first)}; ` +
      'students would see two different choices.';
  };
}

/** Shared by every room playing the quiz, so nothing may write to it. */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

class PracticeCatalog {
  /**
   * @param {object} options
   * @param {number} options.resultsMs
   * @param {Map<string, object>} options.entries id -> entry, in file order.
   * @param {string|null} options.version The commit the catalog is from, if known.
   */
  constructor({ resultsMs = DEFAULT_RESULTS_SECONDS * 1000, entries = new Map(), version = null } = {}) {
    this.resultsMs = resultsMs;
    this.entries = entries;
    this.version = version;
  }

  get size() {
    return this.entries.size;
  }

  /** The entry for `id`, or undefined. `id` comes off the wire, so it may be anything. */
  get(id) {
    return typeof id === 'string' ? this.entries.get(id) : undefined;
  }

  /**
   * What the practice page lists, in file order. Grouping by category is the
   * page's job; the order here is what lets the operator control it.
   */
  publicList() {
    return Array.from(this.entries.values(), ({
      id, category, title, description, lecturer, lecture, unit, keywords, language, questionCount
    }) => ({
      id, category, title, description, lecturer, lecture, unit, keywords, language, questionCount
    }));
  }
}

function emptyPracticeCatalog() {
  return new PracticeCatalog();
}

/**
 * Build a catalog from its parsed definition.
 *
 * @param {unknown} definition The parsed catalog file.
 * @param {(file: string) => unknown} loadQuiz Returns the parsed quiz named by
 *   an entry's `file`; throws if it cannot.
 * @param {object} [options]
 * @param {(quiz: unknown) => Promise<object>|object} [options.prepareQuiz]
 *   Defaults to a render sandbox of its own; the server passes the shared one.
 * @param {(file: string) => string|undefined} [options.sourceOf] The text of
 *   an entry's file as loaded, so that the reasons a quiz is invalid can name
 *   the lines they are about.
 * @param {(file: string) => {definition: unknown, loadQuiz: Function, sourceOf: Function}} [options.loadInclude]
 *   Returns a catalog named in `include`, parsed, with what loads *its* quizzes;
 *   throws if it cannot.
 * @param {string|null} [options.version] See PracticeCatalog.
 * @returns {Promise<{catalog: PracticeCatalog, errors: string[], warnings: string[], ignored: string[],
 *   temporary: boolean, stoppedEarly: boolean}>} `ignored`: those of the warnings that are about properties
 *   without effect. `temporary`: there are errors, and every one of them may be gone
 *   at the next try, without any change to the catalog. One that only a change
 *   can mend makes further tries pointless. `stoppedEarly`: a limit was reached
 *   before the last entry, so nothing is known about the rest.
 */
async function buildPracticeCatalog(definition, loadQuiz, {
  prepareQuiz = createRenderSandbox().prepareQuiz,
  sourceOf = () => undefined,
  loadInclude = () => { throw new Error('this catalog cannot include others'); },
  version = null,
  maxRenderedBytes = 64 * 1024 * 1024,
  maxLoadMs = 120_000
} = {}) {
  const deadline = performance.now() + maxLoadMs;
  let remaining = maxRenderedBytes;
  const errors = [];
  const warnings = [];
  const ignored = [];
  // How many of the errors may be gone at the next try.
  let temporaryErrors = 0;
  const reportIgnored = (messages) => {
    warnings.push(...messages);
    ignored.push(...messages);
  };

  const isList = (value) => value === undefined || Array.isArray(value);
  if (!isPlainObject(definition) || !isList(definition.quizzes) || !isList(definition.include) ||
      (definition.quizzes ?? definition.include) === undefined) {
    return {
      catalog: emptyPracticeCatalog(),
      errors: ['the catalog must be a JSON object with a "quizzes" array, an "include" array, or both.'],
      warnings,
      ignored,
      temporary: false,
      stoppedEarly: false
    };
  }

  let resultsSeconds = DEFAULT_RESULTS_SECONDS;
  if (definition.resultsSeconds !== undefined) {
    const value = definition.resultsSeconds;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_RESULTS_SECONDS) {
      resultsSeconds = value;
    } else {
      errors.push(
        `resultsSeconds must be a number of seconds between 0 and ${MAX_RESULTS_SECONDS}; ` +
        `using ${DEFAULT_RESULTS_SECONDS}.`
      );
    }
  }

  /* The catalog's own quizzes first, then each included catalog's, in the
     order of `include`. */
  // Collect one extra entry to detect overflow without expanding whole catalogs.
  const listed = entriesOf(definition, { from: '', loadQuiz, sourceOf }, errors, reportIgnored, MAX_ENTRIES + 1);
  readIncludes(definition.include ?? [], loadInclude, errors, reportIgnored, listed);

  let stoppedEarly = listed.length > MAX_ENTRIES;
  if (stoppedEarly) {
    errors.push(`only the first ${MAX_ENTRIES} of at least ${listed.length} quizzes are loaded.`);
  }

  const entries = new Map();
  const checkSpelling = createSpellingCheck();
  /* One entry after the other, in file order: whether an id is a duplicate
     depends on whether the entry before it made it in. A quiz renders in a
     tenth of a second, so this costs a catalog of ordinary size about a second
     at startup -- spent before the server listens, or, on reload, while the
     old catalog is still in service. */
  for (const { entry, index, from, defaults, loadQuiz, sourceOf } of listed.slice(0, MAX_ENTRIES)) {
    const at = isPlainObject(entry) && typeof entry.id === 'string'
      ? `${from}entry ${index + 1} ("${entry.id}")`
      : `${from}entry ${index + 1}`;
    /* A JSON syntax error carries its excerpt on further lines; the verdict
       belongs on the first one, not after the caret. */
    const skip = (message) => {
      const [first, ...rest] = message.split('\n');
      errors.push([`${at}: ${first} -- skipped.`, ...rest].join('\n'));
    };

    if (!isPlainObject(entry)) { skip('must be a JSON object'); continue; }
    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
      skip('id must be 1-64 lowercase letters, digits or hyphens');
      continue;
    }
    if (entries.has(entry.id)) { skip('id is already used by an earlier entry'); continue; }
    if (typeof entry.file !== 'string' || entry.file === '') { skip('file must be a path'); continue; }

    const metadata = {};
    let refused = null;
    for (const [name, { read, none }] of Object.entries(METADATA)) {
      // An explicit null is a way to say "not the default".
      const value = entry[name] === undefined ? defaults[name] : entry[name];
      try {
        metadata[name] = value === undefined || value === null ? none : read(value);
      } catch (err) {
        refused ??= `${name} ${err.message}`;
      }
    }
    if (refused) { skip(refused); continue; }

    let description = null;
    if (entry.description !== undefined && entry.description !== null) {
      if (typeof entry.description !== 'string' || entry.description.length > MAX_DESCRIPTION_LENGTH) {
        skip(`description must be a string of at most ${MAX_DESCRIPTION_LENGTH} characters`);
        continue;
      }
      description = entry.description;
    }

    let quiz;
    try {
      quiz = loadQuiz(entry.file);
    } catch (err) {
      skip(cannotRead(entry.file, err));
      continue;
    }

    // Its answers may be those of an exam somebody is about to write.
    if (isPlainObject(quiz) && quiz.mode === 'exam') {
      skip('the quiz is an exam ("mode": "exam"); only live quizzes can be practised');
      continue;
    }

    const prepared = await prepareQuiz(quiz, { practice: true });
    const late = performance.now() > deadline;
    // Before the time limit: what is wrong with this quiz is known, and may be
    // something that no further try mends.
    if (!prepared.valid) {
      if (prepared.temporary) temporaryErrors++;
      const source = sourceOf(entry.file);
      skip(source === undefined
        ? `the quiz is invalid: ${prepared.errors.join('; ')}`
        : `the quiz is invalid\n${locateQuizMessages(source, prepared.errors).join('\n').replace(/^/gm, '    ')}`);
    }
    if (late) {
      errors.push('The practice catalog took too long to prepare.');
      temporaryErrors++;
      stoppedEarly = true;
      break;
    }
    if (!prepared.valid) continue;
    remaining -= Buffer.byteLength(JSON.stringify(prepared.quiz));
    if (remaining < 0) {
      errors.push('The rendered practice quizzes exceed the catalog size limit.');
      stoppedEarly = true;
      break;
    }
    const misspelt = ['category', 'lecturer', 'lecture'].flatMap((field) =>
      [metadata[field] ?? []].flat().map((value) => checkSpelling(field, value)).filter(Boolean));
    reportIgnored(unknownProperties(entry, ENTRY_PROPERTIES).map((w) => `${at}: ${w}`));
    warnings.push(...[...misspelt, ...prepared.warnings].map((w) => `${at}: ${w}`));

    // The presenter-token secret is of no use to a game nobody presents, so
    // it is not kept in memory at all.
    const { secret: _secret, ...playable } = prepared.quiz;
    entries.set(entry.id, {
      id: entry.id,
      ...metadata,
      title: typeof playable.title === 'string' && playable.title !== '' ? playable.title : entry.id,
      description,
      questionCount: playable.questions.length,
      // For the usage statistics (practice-stats.js), taken from the quiz as
      // authored: the rendered text would be KaTeX markup. Never listed.
      questionLabels: quiz.questions.map((q) => questionExcerpt(q.text)),
      quiz: deepFreeze(playable)
    });
  }

  return {
    catalog: new PracticeCatalog({ resultsMs: resultsSeconds * 1000, entries, version }),
    errors,
    warnings,
    ignored,
    temporary: errors.length > 0 && temporaryErrors === errors.length,
    stoppedEarly
  };
}

/**
 * The entries of one catalog, each with what is needed to load it: `source`,
 * and the catalog's `defaults`. A default that makes no sense is reported once
 * and left out, rather than taking every quiz of the catalog with it.
 */
function entriesOf(definition, source, errors, reportIgnored, limit) {
  const { from } = source;
  const prefix = from === '' ? '' : `${from.slice(0, -2)}: `;
  reportIgnored(unknownProperties(definition, CATALOG_PROPERTIES).map((w) => `${prefix}${w}`));

  const defaults = {};
  if (definition.defaults !== undefined && !isPlainObject(definition.defaults)) {
    errors.push(`${prefix}defaults must be a JSON object; ignored.`);
  } else if (definition.defaults) {
    reportIgnored(unknownProperties(definition.defaults, DEFAULTABLE).map((w) => `${prefix}defaults: ${w}`));
    for (const name of DEFAULTABLE) {
      if (definition.defaults[name] === undefined) continue;
      try {
        defaults[name] = METADATA[name].read(definition.defaults[name]);
      } catch (err) {
        errors.push(`${prefix}defaults: ${name} ${err.message}; ignored.`);
      }
    }
  }
  return (definition.quizzes ?? []).slice(0, limit).map((entry, index) => ({ entry, index, defaults, ...source }));
}

/**
 * The entries of every catalog named in `include`, each with where it is from.
 * A catalog that cannot be used costs its own quizzes only: it is typically
 * one author's, and the others' must not depend on it.
 */
function readIncludes(include, loadInclude, errors, reportIgnored, listed) {
  if (include.length > MAX_INCLUDES) {
    errors.push(`only the first ${MAX_INCLUDES} of ${include.length} included catalogs are loaded.`);
  }
  for (const [position, file] of include.slice(0, MAX_INCLUDES).entries()) {
    if (listed.length > MAX_ENTRIES) break;
    if (typeof file !== 'string' || file === '') {
      errors.push(`include ${position + 1}: must be a path -- skipped.`);
      continue;
    }
    let included;
    try {
      included = loadInclude(file);
    } catch (err) {
      errors.push(cannotRead(file, err));
      continue;
    }
    const { definition, loadQuiz, sourceOf } = included;
    if (!isPlainObject(definition) || !Array.isArray(definition.quizzes)) {
      errors.push(`${file}: must be a JSON object with a "quizzes" array -- skipped.`);
      continue;
    }
    for (const property of ['include', 'resultsSeconds']) {
      if (definition[property] !== undefined) {
        errors.push(`${file}: "${property}" only works in the main catalog; ignored here.`);
      }
    }
    listed.push(...entriesOf(definition, { from: `${file}, `, loadQuiz, sourceOf }, errors, reportIgnored, MAX_ENTRIES + 1 - listed.length));
  }
}

/**
 * `cannot read <what>: <why>` -- or, for a JSON syntax error, the name on the
 * first line and the position, reason and offending line indented below it,
 * so that the line a server log prints is the one to fix.
 */
function cannotRead(what, err) {
  if (err instanceof JsonSyntaxError) {
    return `cannot read ${what}\n${formatJsonError(err).replace(/^/gm, '    ')}`;
  }
  return `cannot read ${what}: ${err.message}`;
}

/** Whether `target` is `directory` or below it. Both absolute. */
function isInside(directory, target) {
  const path = relative(directory, target);
  return !path.startsWith('..') && !isAbsolute(path);
}

/**
 * The text of an ordinary file of at most MAX_PRACTICE_FILE_BYTES. Asking first
 * matters: reading a pipe would block the process that holds every lecture.
 */
function readPracticeFile(path, charge = () => {}) {
  const stats = statSync(path);
  if (!stats.isFile()) throw new Error('not an ordinary file');
  if (stats.size > MAX_PRACTICE_FILE_BYTES) {
    throw new Error(`larger than ${MAX_PRACTICE_FILE_BYTES / 1024 / 1024} MB`);
  }
  charge(stats.size);
  return readFileSync(path, 'utf8');
}

/**
 * Reads the JSON files a catalog in `directory` names, and refuses any outside
 * of it -- by the path as written and, since that says nothing about symbolic
 * links, by the real path as well.
 *
 * @param {string} directory A real path.
 * @param {(path: string) => void} onRead Told the path of every file asked for.
 */
function createReader(directory, onRead, charge) {
  const sources = new Map();
  return {
    read(file) {
      const target = resolve(directory, file);
      if (isInside(directory, target)) onRead(target);
      if (!isInside(directory, target) || !isInside(directory, realpathSync(target))) {
        throw new Error('the file must be inside the catalog\'s directory');
      }
      const text = readPracticeFile(target, charge);
      const value = parseJson(text);
      sources.clear(); // Only the most recent quiz can still need error locations.
      sources.set(file, text);
      return value;
    },
    sourceOf: (file) => sources.get(file)
  };
}

/** The commit noted in COMMIT_FILE, or null if there is none, or something else. */
function readVersion(directory) {
  try {
    return /^[0-9a-f]{7,64}(?=\n?$)/.exec(readPracticeFile(join(directory, COMMIT_FILE)))?.[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Load the catalog file at `path`. Quiz files are resolved relative to the
 * catalog that lists them and must stay inside its directory.
 *
 * A missing catalog is not an error: it is how a deployment says it offers no
 * practice quizzes.
 *
 * The directory's real path is looked up once, at the start. Where it is a
 * symbolic link that something else points to a new version now and then, one
 * load therefore never mixes two versions.
 *
 * @param {string} [path]
 * @param {object} [options] Passed on to buildPracticeCatalog().
 * @returns {Promise<{catalog: PracticeCatalog, errors: string[], warnings: string[],
 *   ignored: string[], temporary: boolean, stoppedEarly: boolean, missing: boolean, unreadable: boolean,
 *   files: string[]}>}
 *   `files`: every file the catalog names, itself included, relative to its
 *   directory; if `stoppedEarly`, only those it got to. `unreadable`: there is a
 *   catalog, but not one that can be used at all. `temporary`, `stoppedEarly`: see
 *   buildPracticeCatalog().
 */
async function loadPracticeCatalog(path = DEFAULT_PRACTICE_CATALOG_PATH, options = {}) {
  const nothing = { catalog: emptyPracticeCatalog(), errors: [], warnings: [], ignored: [], temporary: false, stoppedEarly: false, missing: false, unreadable: false, files: [] };
  // Count every read, including repeated references to the same file.
  let budget = options.maxSourceBytes ?? MAX_PRACTICE_TOTAL_BYTES;
  function charge(bytes) {
    budget -= bytes;
    if (budget < 0) throw new Error('practice catalog source size limit exceeded');
  }
  let directory;
  let definition;
  try {
    directory = realpathSync(dirname(resolve(path)));
    const text = readPracticeFile(join(directory, basename(path)), charge);
    definition = parseJson(text);
  } catch (err) {
    if (err.code === 'ENOENT') return { ...nothing, missing: true };
    return { ...nothing, errors: [cannotRead('the catalog', err)], unreadable: true };
  }

  const files = new Set([basename(path)]);
  const readerFor = (within) => createReader(within, (target) => files.add(relative(directory, target)), charge);
  const main = readerFor(directory);
  const loadInclude = (file) => {
    const included = main.read(file);
    // Its quizzes are confined to *its* directory: one author's catalog has no
    // business in another's.
    const { read, sourceOf } = readerFor(realpathSync(dirname(resolve(directory, file))));
    return { definition: included, loadQuiz: read, sourceOf };
  };

  const built = await buildPracticeCatalog(definition, main.read, {
    sourceOf: main.sourceOf, loadInclude, version: readVersion(directory), ...options
  });
  return { ...nothing, ...built, files: [...files] };
}

/**
 * What tells one state of the catalog at `path` from another without reading
 * it: which file it really is, when it was written, and its size. Null if there
 * is none. Changes when a symbolic link on the way there is pointed elsewhere.
 */
function practiceCatalogFingerprint(path) {
  try {
    const real = realpathSync(path);
    const { mtimeMs, size } = statSync(real);
    return `${real} ${mtimeMs} ${size}`;
  } catch {
    return null;
  }
}

export {
  PracticeCatalog,
  buildPracticeCatalog,
  loadPracticeCatalog,
  emptyPracticeCatalog,
  practiceCatalogFingerprint,
  DEFAULT_PRACTICE_CATALOG_PATH,
  DEFAULT_RESULTS_SECONDS
};
