# The LectureDoc2 build step

Historical record of the 2026-08-22 migration to npm dependencies.
Versions and paths below describe that checkout. For the current setup, see
the [embedding guide](../../packages/ld-quiz/README.md), [changelog](../../packages/ld-quiz/CHANGELOG.md)
and [release instructions](../development/PUBLISH.md).

---

## 1. What changed

### `Quizzy26`

| File | Change |
|---|---|
| `packages/ld-quiz/README.md` | usage, attributes, exports, CSP requirements, third-party notice |
| `packages/ld-quiz/LICENSE` | copy of the repository's BSD-3 licence |
| `packages/ld-quiz/package.json` | `repository`+`directory`, `homepage`, `bugs`, `keywords`, `engines`, `publishConfig.access: public`, `LICENSE` in `files` |
| `packages/ld-quiz/src/qrcode.js` | renamed from `qrcode.min.js` (it was never minified); its MIT header turned into a `/*! @license */` block — see below |
| `packages/ld-quiz/package.json` | package renamed to **`@lecturedoc2/quizzy`**; `repository`/`homepage`/`bugs` now point at the **LectureDoc2** org |
| `.github/workflows/{ci,release}.yml` | tests on every push, provenance-signed publish on a `v*` tag (see §5) |
| root `package.json` | `packageManager: pnpm@11.22.0`, so CI does not guess the pnpm version |
| `DEPLOY.md`, `packages/ld-quiz/README.md` | repository moved from `Delors/quizzy` to `LectureDoc2/quizzy` (DEPLOY.md still said `Delors/quiz.git`, an older name still) |

`npm pack` → 7 files, 24 kB. Installed into a throwaway project, all four export
paths bundle cleanly.

### `LectureDoc2`

| File | Change |
|---|---|
| `build.js` | new — esbuild bundle of the seven deck-loadable entry points |
| `package.json` | `files: ["dist"]`; `build` / `build:dev` / `watch` / `prepare` scripts; `esbuild` devDep; `@lecturedoc2/quizzy` + `@lecturedoc2/libcrypto` deps |
| `.gitignore` | `dist/` |
| `src/ld.js` | `ldCrypto()` now does `import("@lecturedoc2/libcrypto")` |
| `src/js/ld-crypto.js` | **removed** (moved to `_to_delete/`) |
| `components/ld-quizzy.js` | rewritten — see §4 |
| `.publish` | **retired** (moved to `_to_delete/publish-list-obsolete`) — see §3 |

### `Lectures-Myst`

| File | Change |
|---|---|
| `myst.yml` | `ld.path` → `LectureDoc2/dist/src`; every `ld.modules` url → `dist/`; new `ld-quiz` module; the five icon substitutions → `/LectureDoc2/dist/ext/…` |
| `ld.config.json` | new `assets` rule publishing the `lecturedoc2` package |

### The QR library's MIT notice was being stripped from every bundle

The vendored `src/qrcode.js` carried Kazuhiko Arase's copyright and MIT notice
as an ordinary `//---` comment block. esbuild keeps only *legal* comments — ones
marked `//!`, `/*!`, `@license` or `@preserve` — and discards the rest, so the
attribution was absent from `dist/component/ld-quiz.js`, from anything a consumer
bundled, and from LectureDoc2's `dist` as well. MIT requires the notice in all
copies.

Fixed first by marking that header `/*! @license */`. Since **v1.0.1** the
vendored file is gone entirely: the component depends on the published
[`qrcode-generator`](https://www.npmjs.com/package/qrcode-generator) package and
draws the symbol in `src/qr-canvas.js`. That changes nothing about the hazard —
`qrcode-generator`'s own header is an ordinary line-comment block too — so the
notice is restated as a `/*! @license */` block at the top of `qr-canvas.js`,
in first-party source where the build cannot lose it. Verified: it survives both
a plain and a `--minify` bundle.

The general rule stands for any future dependency whose licence lives in a
comment esbuild does not recognise: restate it in first-party source.

The [1.0.1 changelog](../../packages/ld-quiz/CHANGELOG.md#101--2026-08-23)
explains how the replacement QR dependency preserves this notice.

---

## 2. Three things that would have broken silently

Each of these was found by checking the output, not by reading the source.

### `import.meta.resolve` and the chunk directory

`ld.js` locates the toolbar icons and the help fragment with

```js
const base = import.meta.resolve("./css/ui/icons/2025/");
const helpFrag = import.meta.resolve("./js/ld-help.frag.html");
```

which resolves against the URL of whichever file the code ends up in. With
esbuild's default chunk placement that file is `dist/chunk-*.js`, so every
toolbar icon and the help dialog 404 — and a missing `<img>` is not an error
anyone notices before standing in front of a lecture hall.

`chunkNames: "src/[name]-[hash]"` puts the chunks beside `dist/src/ld.js`, where
those relative URLs point back into the copied `src/css` and `src/js` trees.
Verified by resolving each URL against the built tree:

```
OK   ./css/ui/icons/2025/
OK   ./js/ld-help.frag.html
```

### `splitting` is a correctness requirement

Every component does `import { ldEvents } from "../src/ld.js"`, and today they
share one instance only because a browser fetches a given URL once. Bundle each
entry point independently and each gets a *private* copy of `ld.js`: the event
bus fragments, `customElements.define` runs several times, and nothing announces
the problem. Verified that all six entry points import the same chunk.

### `timeline.js` resolves its own stylesheet

`components/timeline/timeline.js:196` does
`import.meta.resolve("./timeline.css")`. Bundling inlines it into
`components/ld-timeline.js`, one directory up, so the URL becomes
`components/timeline.css`. The build publishes the stylesheet under both names —
the bundle finds the first, an unbundled checkout still finds the second.

---

## 3. What the build produces

```
dist/
├── src/ld.js, src/chunk-*.js        runtime + 12 lazily loaded chunks
├── src/libcrypto.min-*.js           crypto, fetched only by a deck that decrypts
├── src/ld.css, src/css/             stylesheets, minified in place
├── src/js/ld-help.frag.html
├── components/*.js                  the modules a deck can pull in
├── components/timeline.css
└── ext/, favicon/
```

`tryLoadModule`'s `import(\`./js/${name}.js\`)` is resolved by esbuild as a glob
into twelve separate lazy chunks, so on-demand loading is unchanged. No bare
specifiers survive anywhere in the output. `window.lectureDoc2` and
`prepareForPrinting` land in the shared chunk, so `LectureDoc2Author`'s PDF
renderer is unaffected. LectureDoc2Author's 129 tests still pass.

### CSS is minified, not bundled

`npm run build` minifies each stylesheet in place and leaves the `@import` graph
alone (840 kB → 512 kB). Flattening it would be wrong twice over: `ld.css` is a
chain of `@import`s carrying `layer()` annotations and a deck selects its theme
by importing one more of them into `layer(theme)`, so inlining hands an ordering
the themes depend on to the bundler; and bundled CSS brings asset hashing with
it, which is incompatible with the runtime resolving `./css/ui/icons/2025/`
against its own module URL. Per-file minification buys the size with neither
risk — `esbuild.transform` rewrites no `@import` and no `url()`.

If the ~30 requests per deck ever matter, the fix is HTTP/2 push or a
hand-maintained concatenation order, not the bundler.

### `.publish` is gone

`LectureDoc2/.publish` listed ~151 files by hand. Now that `dist/` is a build
product with a proper `files` field, `ld.config.json` publishes the package
directly — which is exactly what `assets.js` was written for, and its own
docstring warns the two may not both claim the `LectureDoc2` folder:

```json
"assets": [{ "package": "lecturedoc2", "to": "LectureDoc2" }]
```

Verified: the rule resolves to 193 files, all under `dist/`, including
`dist/src/ld.js`, `dist/components/ld-quizzy.js`, `dist/components/timeline.css`
and `dist/src/css/ui/icons/2025/view.svg`.

This also settles the dev-versus-publish asymmetry from the earlier draft. An
npm package installed under `node_modules/` would have had one path locally and
another on the site; `dist/` sits inside the submodule, so the source path and
the site path are the same string, exactly as `src/` used to be.

Deck head verified for a deck one level below the root:

```html
<script src="../LectureDoc2/dist/src/ld.js" type="module"></script>
<link rel="stylesheet" href="../LectureDoc2/dist/src/ld.css" />
<style>@import url("../LectureDoc2/dist/src/css/themes/dhbw.css") layer(theme);</style>
<script src="../LectureDoc2/dist/components/ld-quizzy.js" type="module"></script>
```

All four resolve on disk.

---

## 4. The bridge, and the one open question

`components/ld-quizzy.js` now follows the `ld-timeline` house style: `ldEvents`
imported rather than sniffed off the global object, the component imported for
its side effect, no `typeof` fallback.

The old bridge read `moduleElement.dataset.ldQuizServer`, and **that could never
have worked**: the `{module}` directive
(`LectureDoc2Author/src/directives/layout.js:261`) accepts only `class` and
`scope`, and `handlers.js` emits `<ld-module class name scope>`. There is no
`data-*` passthrough.

So the rewrite takes a JSON envelope in the directive body, exactly as
`{module} timeline` already does:

````
```{module} ld-quiz
{
    "server-url": "https://quiz.example.com",
    "presenter-name": "Michael Eichberg",
    "encrypted": true,
    "quiz": "NjAwMDAw:9Xk2...:pQ7f...:Lm4z..."
}
```
````

Every key other than `quiz` is one of the component's own attributes, spelled
the same way and meaning the same thing, so the envelope describes the
`<ld-quiz>` element it produces rather than introducing a second vocabulary.

| key | attribute | meaning |
|---|---|---|
| `quiz` | `quiz` | the payload: an encrypted string, or the quiz object itself |
| `encrypted` | `encrypted` | `true` ⇒ `quiz` must be decrypted first |
| `server-url` | `server-url` | quiz server; defaults to the origin the deck came from |
| `presenter-name` | `presenter-name` | prefills the presenter name, beating `localStorage` |

`encrypted` mirrors the attribute, so omitting it means a plaintext quiz — which
is what a simple one wants. An earlier draft inverted this into a `plaintext`
key defaulting to encrypted, on the grounds that it was the safer mistake. It is
not: the flag says how to *read* the payload, and a quiz is encrypted by
`tools/encrypt-quiz.js` long before it reaches a deck. Getting it wrong fails
loudly at the first slide — a JSON parse error, or a password prompt nothing
satisfies — and leaks nothing either way.

A plaintext quiz may be written as a nested JSON object rather than a string,
which spares the author escaping a whole quiz into a string inside the envelope.
Setting `encrypted` on a nested object is refused rather than guessed at.

Verified against the built bundle with a stubbed DOM — four accepted shapes and
three rejected ones, each with its own message:

```
encrypted quiz          -> {"quiz":"NjAw:aa:bb:cc","encrypted":"","server-url":"https://q.example.com"}
plaintext string        -> {"quiz":"{\"title\":\"T\",\"questions\":[]}"}
plaintext nested obj    -> {"quiz":"{\"title\":\"T\",\"questions\":[]}","presenter-name":"Michael"}
all four keys           -> {"quiz":"a:b:c:d","encrypted":"","server-url":"https://q","presenter-name":"M"}
ERR encrypted+object    -> "encrypted" is set, but "quiz" is not an encrypted string
ERR missing quiz        -> the "quiz" key is missing or empty
ERR not json            -> SyntaxError: ... is not valid JSON
```

Should the envelope ever grate, the alternative is teaching the `{module}`
directive a generic option passthrough onto `<ld-module>` as `data-*` — "a
module needs configuration" is a general need, not a quiz-specific one — at the
cost of a LectureDoc2Author change.

---

## 5. Releasing Quizzy

The [first release](../../packages/ld-quiz/CHANGELOG.md#100--2026-08-22) predates the
current trusted publishing setup. The current
[release workflow](../../.github/workflows/release.yml) runs CI on the tagged
commit and publishes with provenance. See [PUBLISH.md](../development/PUBLISH.md) for
setup and release steps.

## 6. Checking the integration

Build a real deck with `./ld2 build` and inspect the toolbar icons and help
dialog. Missing assets can be the only sign of a broken chunk path (§2).
The original review could not run `ld2 build` or `ld2 status` because the
configured target was outside the shared directories.

## 7. Optional, later

- `LectureDoc2Author/src/crypto.js` reimplements libcrypto's wire format for the
  Node side and says so in its header. libcrypto runs in Node too, so it could
  collapse onto the package the way `ld-crypto.js` just did.
- The `{module}` directive could learn a generic option passthrough onto
  `<ld-module>` as `data-*`, which would let a deck write `:server-url:` instead
  of wrapping the quiz in a JSON envelope. See §4.
- LectureDoc2 itself now has a `files`-based `dist/`, so the same release
  workflow would work there once it is ready to go to npm.
