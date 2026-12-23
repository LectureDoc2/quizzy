# Changing the Quizzy design

## Select a theme

Build once with `pnpm build`. The current Quizzy design is the default.
DHBW is the example design. To try it locally, run the backend as described
in [DEVELOPMENT.md](../development/DEVELOPMENT.md), then start Caddy from the repository root.

```sh
QUIZZY_THEME=dhbw CADDY_HOST=http://localhost:8080 HTTP_PORT=8080 caddy run --config deploy/caddy/Caddyfile
```

Open [the home page](http://localhost:8080). To switch back, restart Caddy
with `QUIZZY_THEME=default` or leave the variable unset. Reload the page.
On a production host set the variable in **Caddy's environment** and restart
Caddy. Follow [UPDATE.md](UPDATE.md) to install the new Caddyfile on an
existing server. Plan for active connections to reconnect on restart.

Caddy selects prebuilt HTML and assets. The Node service needs no theme
setting. A missing or invalid theme has no pages and will give a 404.
A server hosting only `dist/app` serves the default.

## Make another design

1. Copy `apps/web/themes/dhbw` to a new directory such as `apps/web/themes/campus`.
   Use a lowercase letter followed by lowercase letters, digits or hyphens.
2. Add `"campus"` to the array in [apps/web/themes/installed.json](../../apps/web/themes/installed.json).
   Leave the built-in name `default` out of this list.
3. Set both plain text fields in `theme.json`. The logo's alternative text
   comes from `organization`. The footer contains only `contact`. These values
   are public. Keep credentials and personal information intended for private
   use out of the directory.
4. Replace `logo.svg` and `hero.svg` with local, self-contained artwork you
   are allowed to publish. The logo links home and the banner is decorative.
   The example logo is [DHBW](https://www.dhbw.de/)'s mark. The repository's
   code licence grants no rights to use the DHBW mark. Use your own
   organization's mark for your deployment.
5. Edit `theme.css`, rebuild, and start Caddy with `QUIZZY_THEME=campus`.
   Rebuild after editing static files, including in watch mode.

The only published theme files are those two images, the stylesheet and
the generated HTML in `dist/themes/<name>`. Pages, navigation, scripts and
quiz behavior come from shared sources. The build inserts the masthead,
escaped branding text and stylesheet links. No theme-specific script or
HTML template is needed. The guide and configuration stay outside the web roots.

## Style the shared interface

Start with the properties at the top of [theme.css](../../apps/web/themes/dhbw/theme.css).
The [shared defaults](../../packages/ld-quiz/src/quiz-styles.js) cover the component
and the application. Omit an override to keep its default.

| Properties | Purpose |
| --- | --- |
| `--quiz-font`, `--quiz-font-mono` | Text and code |
| `--quiz-primary`, `--quiz-primary-dark`, `--quiz-primary-alpha-5`, `--quiz-primary-alpha-10` | Main action, hover and light backgrounds |
| `--quiz-secondary-bg`, `--quiz-secondary-text`, `--quiz-secondary-hover` | Secondary controls inside the component |
| `--quiz-bg`, `--quiz-surface`, `--quiz-surface-alt` | Page, cards and alternate surfaces |
| `--quiz-text`, `--quiz-text-secondary`, `--quiz-border`, `--quiz-border-strong` | Text and edges |
| `--quiz-radius`, `--quiz-radius-sm`, `--quiz-shadow`, `--quiz-focus-ring` | Shape, shadow and keyboard focus |
| `--quiz-space-xs` through `--quiz-space-lg` | Spacing |

DHBW uses its own `--quiz-brand` for accents. In the last five seconds, the
enabled Submit button turns red inside a grey frame. A green border confirms
submission. Once sent, the button keeps Submit's full width. A red border and a stop symbol mark actions that end a question
or game. Preserve visible focus, clear
selection, success and error messages and the distinction between a submitted
and a changed answer. Guard hover effects with `@media (hover: hover)`.
Keep question rendering independent of the theme. Reuse shared controls and
properties when adding a question type.

An external slide deck can set properties on an ancestor or on `ld-quiz`
in its own stylesheet. A value on the component wins over inherited values.
Standalone embeds keep their built-in defaults. No site theme is fetched.
The homepage also uses the component's CSS parts `container`, `upload`,
`upload-title`, `file-label` and `file-button`.

## Review and test

Treat CSS and SVG as trusted deployment code. Review every change. Keep all
assets local, with no scripts, external references, trackers, imported fonts,
inline page styles or changes to security policies. Do not hide privacy notices
or consent controls. No theme should send data, add storage or change quiz JSON.

After `pnpm build`, run `pnpm --filter @quizzy/web check-build` to verify the
published files for every installed theme. Run `pnpm test`, `pnpm test:browser` and `QUIZZY_THEME=dhbw pnpm test:browser`.
Run the browser suite again with your own theme name. Check the phone galleries
in `apps/web/test-results/`, the upload preview, demo and authoring
pages, presenter controls and an external deck. Verify Caddy serves the expected
design at `/`, that its security headers are unchanged and that private files
such as `/THEMING.md` and `/theme/theme.json` return 404.
