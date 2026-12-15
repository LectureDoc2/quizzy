import { test } from 'node:test';
import assert from 'node:assert';
import { validateName, isBlacklisted, NAME_PATTERN, NAME_MIN_LENGTH, NAME_MAX_LENGTH } from '../src/name-validator.js';

test('validateName accepts valid names', () => {
    const validNames = [
        'John',
        'Mary Smith',
        'Jean-Pierre',
        'O\'Connor',
        'María',
        'François',
        'Hans-Peter',
        'Anna Maria',
        'Jo', // minimum length
        'ab' // minimum length
    ];

    for (const name of validNames) {
        const result = validateName(name);
        assert.strictEqual(result.valid, true, `Expected "${name}" to be valid`);
        assert.strictEqual(result.name, name.trim());
    }
});

test('validateName rejects empty or null names', () => {
    const invalidNames = ['', null, undefined, '   '];

    for (const name of invalidNames) {
        const result = validateName(name);
        assert.strictEqual(result.valid, false);
        assert.ok(result.error);
    }
});

test('validateName rejects names that are too short', () => {
    const result = validateName('a');
    assert.strictEqual(result.valid, false);
    assert.ok(result.error.includes('at least'));
});

test('validateName rejects names that are too long', () => {
    const longName = 'a'.repeat(NAME_MAX_LENGTH + 1);
    const result = validateName(longName);
    assert.strictEqual(result.valid, false);
    assert.ok(result.error.includes('at most'));
});

test('validateName rejects names with invalid characters', () => {
    const invalidNames = [
        'John123',
        'Mary@Smith',
        'John!',
        'Test#Name',
        'Name$',
        'Name%',
        'Name^',
        'Name&',
        'Name*',
        'Name(',
        'Name)',
        'Name=',
        'Name+',
        'Name[',
        'Name]',
        'Name{',
        'Name}',
        'Name|',
        'Name\\',
        'Name/',
        'Name<',
        'Name>',
        'Name,',
        'Name.',
        'Name;',
        'Name:',
        'Name?',
        'Name~',
        'Name`',
    ];

    for (const name of invalidNames) {
        const result = validateName(name);
        assert.strictEqual(result.valid, false, `Expected "${name}" to be invalid`);
        assert.ok(result.error.includes('only letters') || result.error.includes('at least') || result.error.includes('at most'));
    }
});

test('validateName trims leading/trailing spaces', () => {
    const validNames = [
        ' John',
        'John ',
        '  John  ',
    ];

    for (const name of validNames) {
        const result = validateName(name);
        assert.strictEqual(result.valid, true, `Expected "${name}" to be valid after trimming`);
        assert.strictEqual(result.name, 'John');
    }
});

test('validateName rejects names starting or ending with hyphens/apostrophes', () => {
    const invalidNames = [
        '-John',
        'John-',
        "'John",
        "John'",
        '-John-',
        "'John'",
    ];

    for (const name of invalidNames) {
        const result = validateName(name);
        assert.strictEqual(result.valid, false, `Expected "${name}" to be invalid`);
    }
});

test('validateName rejects blacklisted names', () => {
    const blacklistedNames = [
        'adolf hitler',
        'Adolf Hitler',
        'ADOLF HITLER',
        'Adolf  Hitler',
        'Heinrich Himmler',
        'Joseph Goebbels',
        'Hermann Goering',
        'Benito Mussolini',
    ];

    for (const name of blacklistedNames) {
        const result = validateName(name);
        assert.strictEqual(result.valid, false, `Expected "${name}" to be rejected as blacklisted`);
        assert.ok(result.error.includes('not allowed') || result.error.includes('not allowed'), `Error for "${name}" should mention not allowed: ${result.error}`);
    }
});

test('isBlacklisted detects blacklisted names', () => {
    assert.strictEqual(isBlacklisted('adolf hitler'), true);
    assert.strictEqual(isBlacklisted('Adolf Hitler'), true);
    assert.strictEqual(isBlacklisted('ADOLF HITLER'), true);
    assert.strictEqual(isBlacklisted('John Smith'), false);
    assert.strictEqual(isBlacklisted(''), false);
    assert.strictEqual(isBlacklisted(null), false);
});

test('validateName trims whitespace', () => {
    const result = validateName('  John Doe  ');
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.name, 'John Doe');
});

test('NAME_PATTERN allows Unicode letters', () => {
    const unicodeNames = [
        'José',
        'François',
        'Björn',
        'Müller',
        'Ñoño',
        'Роман',
        '日本',
        '中村',
    ];

    for (const name of unicodeNames) {
        assert.ok(NAME_PATTERN.test(name), `Expected "${name}" to match pattern`);
    }
});

test('NAME_PATTERN rejects names with letters and numbers', () => {
    assert.ok(!NAME_PATTERN.test('John123'));
    assert.ok(!NAME_PATTERN.test('John2'));
});

test('NAME_PATTERN accepts names which are matriculation numbers', () => {
  assert.ok(NAME_PATTERN.test('126534'));
  assert.ok(NAME_PATTERN.test('12653419'));
  assert.ok(NAME_PATTERN.test('12653419474'));
  assert.ok(NAME_PATTERN.test('12653419'));
});

test('NAME_MIN_LENGTH is 2', () => {
    assert.strictEqual(NAME_MIN_LENGTH, 2);
});

test('NAME_MAX_LENGTH is 50', () => {
    assert.strictEqual(NAME_MAX_LENGTH, 50);
});

test('validateName gives each refusal a code, and the length limits as parameters', () => {
    assert.deepStrictEqual(
        [validateName(''), validateName('A'), validateName('A'.repeat(51)), validateName('R2D2')]
            .map(({ code, params }) => ({ code, params })),
        [
            { code: 'name_required', params: undefined },
            { code: 'name_too_short', params: { min: NAME_MIN_LENGTH } },
            { code: 'name_too_long', params: { max: NAME_MAX_LENGTH } },
            { code: 'name_invalid_characters', params: undefined }
        ]
    );
});

/* ------------------------------------------------- combining marks */

test('validateName accepts a name typed as letters and separate combining marks, as one name', () => {
    const composed = validateName('Jos\u00E9 Mu\u00F1oz');
    const decomposed = validateName('Jose\u0301 Mun\u0303oz');
    assert.strictEqual(decomposed.valid, true);
    assert.strictEqual(decomposed.name, composed.name, 'returned in NFC, like the composed form');
});

test('validateName accepts names in scripts that need combining marks', () => {
    for (const name of [
        '\u092A\u094D\u0930\u093F\u092F\u093E', // Devanagari: Priya
        '\u0915\u094D\u0937\u0924\u094D\u0930\u093F\u092F', // Devanagari, with a conjunct
        '\u0E13\u0E31\u0E10\u0E1E\u0E25', // Thai: Natthaphon
        'Nguy\u1EC5n V\u0103n An', // Vietnamese, precomposed
        'Nguye\u0302\u0303n', // Vietnamese, two marks on one letter
        '\u0645\u064F\u062D\u064E\u0645\u0651\u064E\u062F', // Arabic with vowel marks
        '\u05E9\u05B8\u05C1\u05DC\u05D5\u05B9\u05DD' // Hebrew with points
    ]) {
        const result = validateName(name);
        assert.strictEqual(result.valid, true, `Expected ${JSON.stringify(name)} to be valid`);
        assert.strictEqual(result.name, name.normalize('NFC'));
    }
});

test('validateName refuses a mark that stands first, on its own, after a space, or piles up', () => {
    for (const name of [
        '\u0301Jose', // first
        '\u0301\u0301', // nothing but marks
        'Ana \u0301Lopez', // after a space
        "O'\u0301Connor", // after an apostrophe
        'Z\u0351\u0352\u0353\u0354\u0355alg', // five marks on one letter
        'Jose' + '\u0301'.repeat(6) // at the end: NFC folds one into the e, five remain
    ]) {
        assert.strictEqual(validateName(name).code, 'name_invalid_characters', `Expected ${JSON.stringify(name)} to be refused`);
    }
    assert.strictEqual(validateName('Z\u0351\u0352\u0353\u0354alg').valid, true, 'four marks on one letter are allowed');
});

test('validateName measures the length after composing', () => {
    // 50 letters, each followed by a combining accent: 100 code units typed,
    // 50 once composed.
    assert.strictEqual(validateName('e\u0301'.repeat(50)).valid, true);
    assert.strictEqual(validateName('e\u0301'.repeat(51)).code, 'name_too_long');
});
