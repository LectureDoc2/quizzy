/**
 * The component's stylesheet, applied to its shadow root.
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
 * The `css` tag below is an identity function; it exists so that editors
 * highlight and format the contents as CSS.
 */

/**
 * Identity template tag. Purely a marker for editor tooling -- it does not
 * escape, minify or otherwise transform anything.
 */
const css = (strings, ...values) => String.raw({ raw: strings }, ...values);

export const quizStyles = css`
:host {
    display: block;
    font-family:
        system-ui,
        -apple-system,
        sans-serif;

    --quiz-primary: #2563eb;
    --quiz-primary-dark: #1d4ed8;
    --quiz-primary-alpha-10: rgba(37, 99, 235, 0.1);
    --quiz-primary-alpha-5: rgba(37, 99, 235, 0.05);

    --quiz-success: #16a34a;
    --quiz-success-dark: #15803d;
    --quiz-success-alpha-10: rgba(22, 163, 74, 0.1);

    --quiz-danger: #dc2626;
    --quiz-danger-dark: #b91c1c;
    --quiz-danger-alpha-5: rgba(220, 38, 38, 0.05);
    --quiz-danger-alpha-20: rgba(220, 38, 38, 0.2);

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

    --quiz-shadow: 0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1);
    --quiz-focus-ring: 0 0 0 3px var(--quiz-primary-alpha-10);

    --quiz-space-xs: 0.5rem;
    --quiz-space-sm: 0.75rem;
    --quiz-space-md: 1rem;
    --quiz-space-lg: 1.5rem;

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
        background: var(--quiz-surface-alt);
        color: var(--quiz-text);
        border: 1px solid var(--quiz-border);

        &:hover {
            background: var(--quiz-border);
        }
    }

    &.quiz-btn-success {
        background: var(--quiz-success);
        color: var(--quiz-surface);
    }

    &.quiz-btn-danger {
        background: var(--quiz-danger);
        color: var(--quiz-surface);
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

.quiz-join-url {
    font-size: 0.875rem;
    color: var(--quiz-text-secondary);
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
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-weight: 600;
    letter-spacing: 0.05em;
    color: var(--quiz-text);
    background: var(--quiz-surface-alt);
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

.quiz-question {
    text-align: center;

    &.quiz-question-text {
        font-size: 1.125rem;
        font-weight: 500;
        margin: var(--quiz-space-md) 0;
        line-height: 1.5;
    }

    &.quiz-question-counter {
        font-size: 0.875rem;
        color: var(--quiz-text-secondary);
        margin-bottom: var(--quiz-space-xs);
    }
}

.quiz-options {
    display: flex;
    flex-direction: column;
    gap: var(--quiz-space-xs);
    margin-top: var(--quiz-space-md);
}

.quiz-option {
    padding: var(--quiz-space-md);
    border: 1px solid var(--quiz-border);
    border-radius: var(--quiz-radius);
    background: var(--quiz-surface-alt);
    cursor: pointer;
    text-align: left;
    transition: all 0.15s;
    user-select: none;

    &:hover {
        background: var(--quiz-border);
    }

    &.selected {
        background: var(--quiz-primary-alpha-10);
        border-color: var(--quiz-primary);
        font-weight: 500;
    }

    &.correct {
        background: var(--quiz-success-alpha-10);
        border-color: var(--quiz-success);
    }

    &.incorrect {
        opacity: 0.6;
    }
}

.quiz-timer {
    font-size: 1.5rem;
    font-weight: 600;
    color: var(--quiz-primary);
    margin: var(--quiz-space-xs) 0;

    &.urgent {
        color: var(--quiz-danger);
    }
}

.quiz-leaderboard {
    margin-top: var(--quiz-space-md);

    &.quiz-leaderboard-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: var(--quiz-space-sm) var(--quiz-space-md);
        border-bottom: 1px solid var(--quiz-border);

        &:first-child {
            background: var(--quiz-primary-alpha-5);
            font-weight: 600;
        }
    }

    &.quiz-leaderboard-rank {
        width: 2rem;
        text-align: center;
        font-weight: 600;
    }

    &.quiz-leaderboard-name {
        flex: 1;
        margin-left: var(--quiz-space-md);
    }

    &.quiz-leaderboard-score {
        font-weight: 600;
        color: var(--quiz-primary);
    }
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
    color: var(--quiz-text-secondary);
    font-size: 0.875rem;
    margin: var(--quiz-space-xs) 0;
}

.quiz-controls {
    display: flex;
    gap: var(--quiz-space-xs);
    justify-content: center;
    margin-top: var(--quiz-space-md);
    flex-wrap: wrap;
}

/* Quiz preview */
.quiz-preview {
    text-align: center;
}

.quiz-meta {
    color: var(--quiz-text-secondary);
    font-size: 0.875rem;
    margin: var(--quiz-space-xs) 0 var(--quiz-space-md) 0;
}

/* File upload */
.quiz-upload {
    text-align: center;
}

.quiz-file-label {
    display: inline-block;
    cursor: pointer;
    margin: var(--quiz-space-sm) 0;
}

.quiz-file-input {
    display: none;
}

.quiz-file-btn {
    display: inline-block;
    padding: var(--quiz-space-sm) var(--quiz-space-md);
    border: 1px solid var(--quiz-border);
    border-radius: var(--quiz-radius);
    background: var(--quiz-surface-alt);
    color: var(--quiz-text);
    font-size: 1rem;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s;

    &:hover {
        background: var(--quiz-border);
    }
}

.quiz-file-name {
    color: var(--quiz-text-secondary);
    font-size: 0.875rem;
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
`;

export default quizStyles;
