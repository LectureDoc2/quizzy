import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { NAME_PATTERN, NAME_MIN_LENGTH, NAME_MAX_LENGTH, checkName, nameLength } from '@quizzy/core/name-rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let blacklist = null;

function loadBlacklist() {
    if (blacklist !== null) return blacklist;

    try {
        const blacklistPath = path.join(__dirname, 'name-blacklist.json');
        const data = JSON.parse(fs.readFileSync(blacklistPath, 'utf8'));
        blacklist = new Set(data.blacklist.map(name => name.toLowerCase()));
    // coverage: name-blacklist.json ships next to this file; only a broken installation lacks it
    /* node:coverage ignore next 4 */
    } catch (err) {
        console.error('Failed to load name blacklist:', err.message);
        blacklist = new Set();
    }
    return blacklist;
}

export { NAME_PATTERN, NAME_MIN_LENGTH, NAME_MAX_LENGTH, nameLength };

/** The English text of each refusal; the page translates the code instead. */
const ERRORS = {
    name_required: 'Name is required',
    name_too_short: `Name must be at least ${NAME_MIN_LENGTH} characters`,
    name_too_long: `Name must be at most ${NAME_MAX_LENGTH} characters`,
    name_invalid_characters: 'Name must contain only letters, spaces, hyphens, and apostrophes'
};

/**
 * Check a participant's name: the rules the join page applies as well (see
 * name-rules.js), and then the blacklist.
 *
 * A refusal carries `code` and `params` next to the English `error`, so that
 * the join page can say it in the participant's language (see
 * web/locales/*.json, keys `error.<code>`).
 *
 * @returns {{valid: true, name: string}
 *   | {valid: false, error: string, code: string, params?: object}}
 */
export function validateName(name) {
    const checked = checkName(name);
    if (!checked.valid) return { ...checked, error: ERRORS[checked.code] };
    const trimmed = checked.name;

    const blacklistSet = loadBlacklist();
    const normalized = trimmed.toLowerCase().replace(/\s+/g, ' ').trim();

    if (blacklistSet.has(normalized)) {
        return { valid: false, code: 'name_not_allowed', error: 'This name is not allowed' };
    }

    return { valid: true, name: trimmed };
}

export function isBlacklisted(name) {
    if (!name || typeof name !== 'string') return false;

    const blacklistSet = loadBlacklist();
    const normalized = name.toLowerCase().trim().replace(/\s+/g, ' ');
    return blacklistSet.has(normalized);
}
