/**
 * The practice page: every quiz the Quizzy server offers for practice, grouped
 * by category, each a link that starts a game on the join page. A search field
 * and up to three drop-downs narrow it down; the whole list is here anyway, so
 * the server is not asked again.
 *
 * Every piece of catalog text goes in through textContent. Titles and
 * descriptions are written by the operator and the lecturer, and none of them
 * pass through the quiz sanitizer on their way here.
 */
import { createI18n, detectLocale, translatePage } from './i18n.js';
import { $, el } from './dom.js';

/** This page's language: ?lang= if given, else the browser's; see i18n.js. */
const i18n = createI18n(detectLocale(window.location.search, navigator.languages));
const { t } = i18n;

/**
 * The group for quizzes without a category; shown last. Also the key under
 * which they are grouped, so an operator's explicit "Other" category takes
 * them in -- only the label shown is translated.
 */
const UNCATEGORISED = 'Other';

/** Where a quiz card leads. */
const PLAY_URL = 'join.html';

/**
 * Group quizzes by category: categories in the order of their first quiz,
 * quizzes in catalog order within each, and uncategorised quizzes last under
 * UNCATEGORISED (merged into an explicit category of that name, if there is
 * one). The catalog's order is the operator's way of laying out this page.
 *
 * @param {{category: string|null}[]} quizzes
 * @returns {{category: string, quizzes: object[]}[]}
 */
function groupByCategory(quizzes) {
  const groups = new Map();
  const uncategorised = [];
  for (const quiz of quizzes) {
    if (typeof quiz.category !== 'string' || quiz.category === '') {
      uncategorised.push(quiz);
      continue;
    }
    if (!groups.has(quiz.category)) groups.set(quiz.category, []);
    groups.get(quiz.category).push(quiz);
  }
  if (uncategorised.length > 0) {
    if (!groups.has(UNCATEGORISED)) groups.set(UNCATEGORISED, []);
    groups.get(UNCATEGORISED).push(...uncategorised);
  }
  return Array.from(groups, ([category, list]) => ({ category, quizzes: list }));
}

/* ---------------------------------------------------------------- filters */

const languageNames = new Intl.DisplayNames(i18n.locale, { type: 'language' });
const languageName = (code) => languageNames.of(code);
const surname = (name) => name.split(' ').at(-1);
const compare = new Intl.Collator(i18n.locale, { numeric: true }).compare;

/**
 * The drop-downs: which values a quiz has for each, how a value is shown, and
 * the order of the choices. The names double as address parameters
 * (`practice.html?lecture=Programming+1`), so that a lecturer can link to the
 * quizzes of a lecture; changing one breaks such links.
 */
const FILTERS = {
  lecture: { valuesOf: (quiz) => quiz.lecture ?? [], label: String, compare },
  lecturer: {
    valuesOf: (quiz) => quiz.lecturer ?? [],
    label: String,
    compare: (a, b) => compare(surname(a), surname(b)) || compare(a, b)
  },
  language: {
    valuesOf: (quiz) => (quiz.language ? [quiz.language] : []),
    label: languageName,
    compare: (a, b) => compare(languageName(a), languageName(b))
  }
};

/** Text as it is compared: without case and accents, so "ubung" finds "Übung". */
const fold = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss');

/** Everything about a quiz a student might search for. */
const searchText = (quiz) => fold([
  quiz.title, quiz.description, quiz.category, quiz.unit,
  ...(quiz.lecture ?? []), ...(quiz.lecturer ?? []), ...(quiz.keywords ?? []),
  quiz.language && languageName(quiz.language)
].filter(Boolean).join('\n'));

const selectOf = (name) => $(`filter-${name}`);

/**
 * Fill the drop-downs and take their first choice from the address. One with
 * nothing to choose between stays hidden. A link may name a lecture this server
 * does not have; it then shows every quiz.
 */
function setUpFilters(quizzes) {
  const asked = new URLSearchParams(window.location.search);
  for (const [name, { valuesOf, label, compare: order }] of Object.entries(FILTERS)) {
    const values = [...new Set(quizzes.flatMap(valuesOf))].sort(order);
    // A single named lecturer is still a choice if some quizzes have none.
    if (!values.length || (values.length === 1 && quizzes.every(q => valuesOf(q).length))) continue;
    const select = selectOf(name);
    select.setAttribute('aria-label', t(`practiceList.${name}`));
    select.replaceChildren(new Option(t(`practiceList.${name}.all`), ''),
      ...values.map((value) => new Option(label(value), value)));
    const wanted = fold(asked.get(name) ?? '');
    select.value = values.find((value) => fold(value) === wanted) ?? '';
    select.hidden = false;
  }
  $('practice-search').setAttribute('aria-label', t('practiceList.search'));
  $('practice-search').placeholder = t('practiceList.searchHint');
  $('practice-filter').hidden = quizzes.length < 2;
}

/** The choices made, by filter; only those made. */
const chosenFilters = () => Object.fromEntries(Object.keys(FILTERS)
  .map((name) => [name, selectOf(name).value])
  .filter(([, value]) => value !== ''));

/**
 * Keep the drop-downs in the address, for a link to this very list and for the
 * way back from a game. Not the search text: that is nobody's business but the
 * student's, and an address ends up in histories and server logs.
 */
function rememberFilters(chosen) {
  const params = new URLSearchParams(window.location.search);
  for (const name of Object.keys(FILTERS)) {
    if (chosen[name] === undefined) params.delete(name);
    else params.set(name, chosen[name]);
  }
  const query = params.toString();
  window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
}

/* ------------------------------------------------------------------- list */

function renderCard(quiz) {
  const card = el('a', 'practice-card');
  card.href = i18n.pageUrl(PLAY_URL, { practice: quiz.id });
  // For a screen reader: the quiz's own words, not the page's.
  if (quiz.language) card.lang = quiz.language;
  card.append(el('div', 'practice-card__title', quiz.title));
  if (quiz.description) {
    card.append(el('div', 'practice-card__description', quiz.description));
  }
  const course = [quiz.lecture?.join(', '), quiz.unit].filter(Boolean).join(' · ');
  if (course) card.append(el('div', 'practice-card__course', course));
  if (quiz.lecturer?.length > 0) {
    card.append(el('div', 'practice-card__lecturer', quiz.lecturer.join(', ')));
  }
  if (quiz.keywords?.length > 0) {
    const keywords = el('div', 'practice-card__keywords');
    // The spaces keep the words apart where the boxes around them are not seen.
    keywords.append(...quiz.keywords.flatMap((keyword) => [el('span', '', keyword), ' ']));
    card.append(keywords);
  }
  const count = Number(quiz.questionCount) || 0;
  const meta = el('div', 'practice-card__meta', [
    t('practiceList.questionCount', { count }), quiz.language && languageName(quiz.language)
  ].filter(Boolean).join(' · '));
  meta.lang = i18n.locale;
  card.append(meta);
  const item = el('li');
  item.append(card);
  return item;
}

/**
 * One category as a <details>: collapsed, so the page opens as an overview of
 * what there is, unless it is the only category -- then there is nothing to
 * get an overview of -- or the list is filtered, and what is left is the point.
 */
function renderGroup({ category, quizzes }, open) {
  const details = el('details', 'practice-category');
  details.open = open;
  const summary = el('summary', 'practice-category__summary');
  summary.append(
    el('span', 'practice-category__name',
      category === UNCATEGORISED ? t('practiceList.uncategorised') : category),
    el('span', 'practice-category__count', t('practiceList.quizCount', { count: quizzes.length }))
  );
  const list = el('ul', 'practice-category__list');
  list.append(...quizzes.map(renderCard));
  details.append(summary, list);
  return details;
}

async function loadPracticeList() {
  const container = $('practice-list');
  let quizzes;
  try {
    const response = await fetch('/api/practice', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    ({ quizzes } = await response.json());
  } catch {
    container.replaceChildren(el('div', 'error', t('practiceList.loadFailed')));
    return;
  }

  if (!Array.isArray(quizzes) || quizzes.length === 0) {
    container.replaceChildren(el('p', 'practice-empty', t('practiceList.empty')));
    return;
  }

  setUpFilters(quizzes);
  const searchTexts = new Map(quizzes.map((quiz) => [quiz, searchText(quiz)]));

  const render = () => {
    const words = fold($('practice-search').value).split(/\s+/).filter(Boolean);
    const chosen = chosenFilters();
    const filtered = words.length > 0 || Object.keys(chosen).length > 0;
    const matches = quizzes.filter((quiz) =>
      Object.entries(chosen).every(([name, value]) => FILTERS[name].valuesOf(quiz).includes(value)) &&
      words.every((word) => searchTexts.get(quiz).includes(word)));

    $('practice-reset').hidden = !filtered;
    $('practice-matches').textContent =
      filtered ? t('practiceList.matches', { count: matches.length, total: quizzes.length }) : '';
    const groups = groupByCategory(matches);
    container.replaceChildren(...(groups.length > 0
      ? groups.map((group) => renderGroup(group, filtered || groups.length === 1))
      : [el('p', 'practice-empty', t('practiceList.noMatch'))]));
  };

  $('practice-search').addEventListener('input', render);
  $('practice-filter').addEventListener('change', (event) => {
    if (event.target.matches('select')) {
      rememberFilters(chosenFilters());
      render();
    }
  });
  $('practice-reset').addEventListener('click', () => {
    $('practice-search').value = '';
    for (const name of Object.keys(FILTERS)) selectOf(name).value = '';
    rememberFilters({});
    render();
    // The button is gone now, and the keyboard's focus with it. Not to the
    // search field: on a phone that would cover the list with a keyboard.
    container.querySelector('summary').focus({ preventScroll: true });
  });
  render();
}

translatePage(i18n);
loadPracticeList();
