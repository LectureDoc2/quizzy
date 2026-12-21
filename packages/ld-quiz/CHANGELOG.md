# Changelog

`@lecturedoc2/quizzy` — the `<ld-quiz>` web component.

Versions here describe **the component's public surface**: the element, its
attributes, and the package's exports. They are deliberately not tied to the
quiz server's version, nor to `PROTOCOL_VERSION` in `src/protocol.js`; see
[PUBLISH.md](../../docs/development/PUBLISH.md) for why the three numbers move independently.

## Unreleased

The element name and attributes are unchanged. `create_room` gains an optional
field; `PROTOCOL_VERSION` is unchanged, as servers ignore fields they do not know.

### Changed

- **Styling and keyboard access.** The component now inherits `--quiz-*`
  properties from the surrounding page. Decks that already define these
  properties on an ancestor may look different after upgrading. Secondary
  controls accept `--quiz-secondary-bg`, `--quiz-secondary-text` and
  `--quiz-secondary-hover`. The new CSS parts are `container`, `upload`,
  `upload-title`, `file-label` and `file-button`. The file chooser now
  participates in keyboard navigation and shows focus on its label.

- **`@lecturedoc2/quizzy/styles` also exports the design tokens**, as
  `quizTokens` (the `--quiz-*` declarations) and `quizTokensStylesheet`. They
  are the one definition the component and the Quizzy server's pages share.
  The component now uses the shared button styles for Choose File and the
  same lighter shadow as the pages. Unused question, option, timer,
  leaderboard and button styles have been removed.
- **The login of an encrypted quiz uses the same name field as the preview.**
  The hint about reattaching sits under the name field rather than below the
  form, and a name that is too short gets the component's own message instead
  of the browser's.
- **The lobby's join URL is a link, and the room code copies on click.** The
  address under the QR code opens the join page in a new tab, so the
  presenter's page (and its room) stays where it is. Clicking the room code,
  or pressing Enter on it, copies it to the clipboard and says "Copied". Where
  the browser refuses the write -- a deck in a cross-origin iframe without
  `allow="clipboard-write"` -- the code is selected instead, with a hint to
  copy it by hand.
- **`create_room` carries the presenter name as `presenterName`.** The server
  keeps it with the room and puts it at the top of the results CSV, next to
  the date and time the quiz was played, so a lecturer who starts each
  session under the course's name can tell the exports apart. The name keeps its case
  with extra whitespace removed; the presenter token is still derived from the
  normalized form.
- **Opening the control window no longer logs its URL to the console.** The
  URL carries the presenter token.
- **The console message for a quiz's warnings no longer says "removed markup".**
  The message reads "Quizzy has N warning(s) about this quiz".
  Missing estimation bands in a quiz that records all answers now fail
  validation.

### Fixed

- **The lobby shows the quiz title as text.** It inserted the title as markup,
  while the preview and the upload escaped it, so a title such as
  `Lists <ul> and <ol>` lost its tags and could change the lobby's layout.

## 1.0.1 — 2026-08-23

No change to the element, its attributes, or the wire protocol. A deck pinned to
1.0.0 keeps working against a current server, and `PROTOCOL_VERSION` is still 1.

### Fixed

- **The published README pointed at a URL the server no longer serves.** It
  described the pre-bundled script as `/client/<version>/ld-quiz.js`; the quiz
  server publishes it at `/component/<version>/ld-quiz.js`, and has no `/client/`
  route at all. Anyone following the instructions on npmjs.com got a 404. This is
  the reason this release exists — a README fix only reaches the registry through
  a publish.

### Changed

- **The QR code generator is a dependency instead of a vendored file.**
  `src/qrcode.js` (a copy of Kazuhiko Arase's QR Code Generator for JavaScript)
  is gone; the package now depends on
  [`qrcode-generator`](https://www.npmjs.com/package/qrcode-generator) and draws
  the symbol in a new module, `src/qr-canvas.js`. The rendered QR code is
  unchanged. This is a maintenance change, not a size one: the bundled component
  grows from roughly 63 kB to 76 kB (36 kB to 42 kB minified), because the
  published package ships renderers the trimmed local copy did not.

  Consumers gain one transitive dependency. Anyone who imported
  `@lecturedoc2/quizzy/src/qrcode.js` directly — which was never an exported
  path — has to stop.

- The MIT notice for that code is restated as a `/*! @license */` block at the
  top of `src/qr-canvas.js`. `qrcode-generator`'s own header is an ordinary
  line-comment block, which esbuild discards, so without a first-party copy the
  attribution would be missing from every bundle built from this package.

- A tag-name collision in `defineLdQuiz()` is now reported with `console.error`
  rather than `console.warn`. The condition means one of the two copies of the
  component silently will not run, which is an error rather than a caution.

### Removed

- A long-commented-out popup-blocker fallback in `openControlWindow()`. The
  control window has had an explicit button for some time.

## 1.0.0 — 2026-08-22

First release. The `<ld-quiz>` element, published from GitHub Actions with a
provenance attestation.
