/**
 * The component's stylesheet, applied to its shadow root, and the design tokens
 * that it shares with the Quizzy server's own pages.
 *
 * ## Why the CSS lives in a JavaScript module
 *
 * It has to be available as a *string*, because the component adopts it as a
 * constructed stylesheet rather than pointing a <link> at it. That buys two
 * things: the styles travel with the code that depends on them, so a bundled
 * copy of the component can never be painted with another release's CSS; and a
 * constructed stylesheet is a JavaScript object rather than markup, so it falls
 * outside the CSP `style-src` directive and needs no 'unsafe-inline' concession
 * from the embedding page.
 *
 * Getting a string out of a `.css` file instead would mean asking every consumer
 * to configure a bundler loader (esbuild's `text`, or the Vite/webpack/Rollup
 * equivalent), and the failure mode when they forget is a silent `undefined`.
 * For a package whose entire purpose is being easy to embed, that is the wrong
 * trade -- so this module is the single source, authored directly.
 *
 * ## The tokens
 *
 * `quizTokens` -- colours, fonts, radii, spacing -- is the only definition of
 * the `--quiz-*` custom properties. The component uses them as fallbacks. For the
 * server's pages, build.js writes them as /styles/quiz-tokens.css, which
 * quiz-ui.css imports (the browser tests serve the same file). So the pages
 * and the component cannot drift apart.
 *
 * The `css` tag below is an identity function; it exists so that editors
 * highlight and format the contents as CSS.
 */

/**
 * Identity template tag. Purely a marker for editor tooling -- it does not
 * escape, minify or otherwise transform anything.
 */
const css = (strings, ...values) => String.raw({ raw: strings }, ...values);

/** The `--quiz-*` custom properties, as declarations. */
export const quizTokens = css`
    --quiz-font: system-ui, -apple-system, sans-serif;
    --quiz-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

    --quiz-primary: #2563eb;
    --quiz-primary-dark: #1d4ed8;
    --quiz-primary-alpha-10: rgba(37, 99, 235, 0.1);
    --quiz-primary-alpha-5: rgba(37, 99, 235, 0.05);

    --quiz-success: #16a34a;
    --quiz-success-dark: #15803d;
    --quiz-success-alpha-10: rgba(22, 163, 74, 0.1);
    /* A correct option or answer group, on the presenter's screen. */
    --quiz-success-tint: color-mix(in srgb, var(--quiz-success) 12%, transparent);

    --quiz-danger: #dc2626;
    --quiz-danger-dark: #b91c1c;
    --quiz-danger-alpha-5: rgba(220, 38, 38, 0.05);
    --quiz-danger-alpha-20: rgba(220, 38, 38, 0.2);

    /* Resubmit, a changed answer that does not count yet. Orange with
       dark text, so that it cannot be taken for the red, white-lettered
       "time is almost up" (danger); text contrast 5.2:1 (hover 6.5:1). */
    --quiz-resubmit: #f97316;
    --quiz-resubmit-hover: #fb923c;
    --quiz-resubmit-text: #1e293b;
    --quiz-resubmit-tint: #fff7ed;

    --quiz-warning: #ca8a04;

    --quiz-bg: #f8fafc;
    --quiz-surface: #ffffff;
    --quiz-surface-alt: #f8fafc;

    --quiz-text: #1e293b;
    --quiz-text-secondary: #64748b;

    --quiz-border: #e2e8f0;
    --quiz-border-strong: #cbd5e1;

    --quiz-radius: 0.5rem;
    --quiz-radius-sm: 0.25rem;

    --quiz-shadow: 0 1px 3px 0 rgb(0 0 0 / 0.1);
    --quiz-focus-ring: 0 0 0 3px var(--quiz-primary-alpha-10);

    --quiz-space-xs: 0.5rem;
    --quiz-space-sm: 0.75rem;
    --quiz-space-md: 1rem;
    --quiz-space-lg: 1.5rem;
`;

/**
 * The tokens as the pages' stylesheet, /styles/quiz-tokens.css. quiz-ui.css
 * imports it into its `theme` layer.
 */
export const quizTokensStylesheet = `:root {${quizTokens}}\n`;

// Resolve inherited properties first, including those from an external deck.
// Keep defaults private so a :host declaration never masks an ancestor.
const withFallbacks = styles => styles.replace(
    /var\(--quiz-([\w-]+)\)/g, 'var(--quiz-$1, var(--_quiz-$1))'
);
const defaults = quizTokens.replace(/--quiz-([\w-]+):/g, '--_quiz-$1:');

export const quizStyles = withFallbacks(css`
:host {
    display: block;
    ${defaults}
    font-family: var(--quiz-font);
    color: var(--quiz-text);
}

.quiz-container {
    background: var(--quiz-surface);
    border: 1px solid var(--quiz-border);
    border-radius: var(--quiz-radius);
    padding: var(--quiz-space-lg);
    box-shadow: var(--quiz-shadow);
    max-width: 100%;
    box-sizing: border-box;
}

.quiz-title {
    font-size: 1.25rem;
    font-weight: 600;
    margin: 0 0 var(--quiz-space-md) 0;
    color: var(--quiz-text);
}

.quiz-form {
    display: flex;
    flex-direction: column;
    gap: var(--quiz-space-sm);
}

.quiz-input {
    padding: var(--quiz-space-sm) var(--quiz-space-md);
    border: 1px solid var(--quiz-border);
    border-radius: var(--quiz-radius);
    font-size: 1rem;
    background: var(--quiz-surface-alt);
    color: var(--quiz-text);
    width: 100%;
    box-sizing: border-box;

    &:focus {
        outline: none;
        border-color: var(--quiz-primary);
        box-shadow: var(--quiz-focus-ring);
    }
}

.quiz-btn {
    padding: var(--quiz-space-sm) var(--quiz-space-md);
    border: none;
    border-radius: var(--quiz-radius);
    font-size: 1rem;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--quiz-space-xs);

    &.quiz-btn-primary {
        background: var(--quiz-primary);
        color: var(--quiz-surface);

        &:hover {
            background: var(--quiz-primary-dark);
        }
    }

    &.quiz-btn-secondary {
        background: var(--quiz-secondary-bg, var(--quiz-surface-alt));
        color: var(--quiz-secondary-text, var(--quiz-text));
        border: 1px solid var(--quiz-border);

        &:hover {
            background: var(--quiz-secondary-hover, var(--quiz-border));
        }
    }
}

.quiz-lobby {
    text-align: center;
}

.quiz-qr-container {
    margin: var(--quiz-space-md) auto;
    display: inline-block;
    background: var(--quiz-surface);
    padding: var(--quiz-space-xs);
    border-radius: var(--quiz-radius);
    border: 1px solid var(--quiz-border);

    canvas {
        display: block;
        max-width: 100%;
        height: auto;
        image-rendering: pixelated;
    }
}

/* Secondary text: the join link, notes under a form, the file chosen. */
.quiz-join-url,
.quiz-info,
.quiz-meta,
.quiz-file-name {
    font-size: 0.875rem;
    color: var(--quiz-text-secondary);
}

.quiz-join-url {
    margin-top: var(--quiz-space-xs);
    word-break: break-all;

    a {
        color: var(--quiz-primary);
        text-underline-offset: 0.15em;

        &:hover {
            color: var(--quiz-primary-dark);
        }
    }
}

.quiz-room-code {
    font: inherit;
    font-family: var(--quiz-font-mono);
    font-weight: 600;
    letter-spacing: 0.05em;
    color: var(--quiz-secondary-text, var(--quiz-text));
    background: var(--quiz-secondary-bg, var(--quiz-surface-alt));
    border: 1px dashed var(--quiz-border-strong);
    border-radius: var(--quiz-radius-sm);
    padding: 0.1em 0.4em;
    cursor: copy;
    /* A button's text is not selectable by default; the fallback in
       copyRoomCode() selects it for a manual copy. */
    user-select: text;
    -webkit-user-select: text;

    &:hover {
        border-color: var(--quiz-primary);
    }

    &:focus-visible {
        outline: none;
        border-color: var(--quiz-primary);
        box-shadow: var(--quiz-focus-ring);
    }
}

.quiz-copy-status {
    color: var(--quiz-success);
    margin-left: var(--quiz-space-xs);

    &.quiz-copy-failed {
        color: var(--quiz-text-secondary);
    }

    &:empty {
        display: none;
    }
}

.quiz-participant-count {
    font-size: 1rem;
    color: var(--quiz-text-secondary);
    margin: var(--quiz-space-md) 0;
}

.quiz-error {
    color: var(--quiz-danger);
    background: var(--quiz-danger-alpha-5);
    padding: var(--quiz-space-sm) var(--quiz-space-md);
    border-radius: var(--quiz-radius);
    border: 1px solid var(--quiz-danger-alpha-20);
    margin: var(--quiz-space-xs) 0;
}

.quiz-info {
    margin: var(--quiz-space-xs) 0;
}

.quiz-controls {
    display: flex;
    gap: var(--quiz-space-xs);
    justify-content: center;
    margin-top: var(--quiz-space-md);
    flex-wrap: wrap;
}

.quiz-preview,
.quiz-upload {
    text-align: center;
}

.quiz-meta {
    margin: var(--quiz-space-xs) 0 var(--quiz-space-md) 0;
}

.quiz-file-label {
    display: inline-block;
    cursor: pointer;
    margin: var(--quiz-space-sm) 0;
}

.quiz-file-input {
    position: absolute;
    width: 1px;
    height: 1px;
    clip-path: inset(50%);
}

.quiz-file-label:focus-within {
    outline: 2px solid var(--quiz-primary);
    outline-offset: 3px;
}

.quiz-file-name {
    margin-bottom: var(--quiz-space-sm);
    word-break: break-all;
}

.quiz-preview-container {
    margin-top: var(--quiz-space-md);
    padding-top: var(--quiz-space-md);
    border-top: 1px solid var(--quiz-border);
}

@media (max-width: 480px) {
    .quiz-container {
        padding: var(--quiz-space-md);
    }
}
`);

export default quizStyles;
