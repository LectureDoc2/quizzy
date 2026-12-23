# @lecturedoc2/quizzy

Embed a live quiz in an HTML page. You need a running
[Quizzy server](https://github.com/LectureDoc2/quizzy).

## Install

```bash
pnpm add @lecturedoc2/quizzy     # or npm / yarn
```

```js
import "@lecturedoc2/quizzy"; // registers <ld-quiz>
```

```html
<ld-quiz quiz='{"title":"Demo","questions":[
  {"type":"multiple-choice","text":"Which number is even?",
   "options":["2","3"],"correctIndices":[0]}
]}'
         server-url="https://quiz.example.com"></ld-quiz>
```

Importing the package registers `<ld-quiz>`. If another implementation owns
that name, the component logs an error and leaves it in place. In that case
you can register this copy under a free name with `defineLdQuiz("my-quiz")`.
A constructor already registered as `ld-quiz` cannot be registered twice.

### Without a bundler

The npm package ships ES modules with bare imports. If your page has neither
a bundler nor an import map, replace the import with the server's bundle.

```html
<script type="module"
        src="https://quiz.example.com/component/1.0.1/ld-quiz.js"></script>
```

Check `/component/version.json` for the deployed version. Browsers can cache
the versioned URL for a year. Use `/component/ld-quiz.js` to follow deployments.

## Attributes

| Attribute | Meaning |
|---|---|
| `quiz` | the quiz itself: JSON, or the encrypted payload when `encrypted` is present. Omit it to get a file picker instead |
| `encrypted` | present ⇒ `quiz` is an AES-GCM/PBKDF2 payload; the presenter is prompted for the password. Requires `quiz` |
| `server-url` | origin of the quiz server; defaults to the embedding page's origin, so it is needed whenever the deck is served from elsewhere |
| `presenter-name` | prefills the presenter name; see below |

For an encrypted quiz, paste the encrypted text into `quiz` and add `encrypted`.

```html
<ld-quiz encrypted quiz="..." presenter-name="Michael Eichberg"
         server-url="https://quiz.example.com"></ld-quiz>
```

See [Quiz JSON](https://github.com/LectureDoc2/quizzy#quiz-json-format)
and [encryption](https://github.com/LectureDoc2/quizzy#3-validate-and-encrypt-the-quiz).

### `presenter-name`

Choose a name of at least four characters. Starting the same quiz with the
same name reconnects to an unfinished session. Case and extra whitespace
don't matter. Use different names to run separate sessions.

The attribute overrides the name saved in `localStorage`. You can edit it
before starting. The results CSV includes the session name.

## Styling

Set `--quiz-*` CSS properties on the deck or a surrounding element to style
all quizzes within it. A value set directly on `ld-quiz` wins over inherited
values. Unset properties use the built-in defaults. Older releases masked
ancestor values, so check existing deck styles when upgrading.

```css
.slides {
  --quiz-font: Arial, sans-serif;
  --quiz-primary: #35444c;
  --quiz-primary-dark: #202b31;
  --quiz-secondary-bg: #35444c;
  --quiz-secondary-text: white;
  --quiz-secondary-hover: #202b31;
}
ld-quiz::part(file-button) { font-weight: bold; }
```

The three secondary properties control the background, label and hover
background of secondary controls. See `quizTokens` below for the shared
colors, spacing, radii, shadow and focus ring.

Use `::part(container)` for the outer box, `::part(upload)` and
`::part(upload-title)` for the upload view and its heading, and
`::part(file-label)` and `::part(file-button)` for the file label and its
visible button. The file input is keyboard focusable. Keep the label's
focus outline visible.

## Exports

| Specifier | Contents |
|---|---|
| `@lecturedoc2/quizzy` | `defineLdQuiz`, `QuizHost`, `PROTOCOL_VERSION`; registers `<ld-quiz>` on import |
| `@lecturedoc2/quizzy/protocol` | the wire contract — `PROTOCOL_VERSION`, `PROTOCOL_MISMATCH`, `isCompatibleProtocol`, `protocolMismatchMessage` |
| `@lecturedoc2/quizzy/styles` | `quizStyles` (component stylesheet), `quizTokens` (custom property declarations) and `quizTokensStylesheet` (those declarations wrapped in `:root { … }`) |

`PROTOCOL_VERSION` describes the wire format, not this package's version; see
[Protocol versioning](https://github.com/LectureDoc2/quizzy#protocol-versioning)
for what a server does with it.

## What the component asks of the host page

| Requirement | Why |
|---|---|
| a secure context (`https`, or `localhost`) | Web Crypto is used for hashing and decryption |
| `script-src` allowing the script origin | needed when loading the hosted bundle |
| `connect-src` allowing the Quizzy HTTPS and WSS origins | the component fetches `/api/config` before connecting to the WebSocket |
| `style-src` allowing the stylesheet origin | the component links the KaTeX and highlighting stylesheets |
| `font-src` allowing the KaTeX font origin | formulas use web fonts |

Use a browser with constructed stylesheets (`adoptedStyleSheets`). The
component draws the QR code directly on a canvas.

## Moodle

A filter or editor plugin can insert the element and hosted script above.
Download results as CSV. Quizzy has no LTI integration or grade passback.

## Third-party code

The QR code is generated by [`qrcode-generator`](https://github.com/kazuhikoarase/qrcode-generator),
the QR Code Generator for JavaScript by Kazuhiko Arase
(<http://www.d-project.com/>), used under the MIT license. "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

The `@license` block in [qr-canvas.js](src/qr-canvas.js) preserves the MIT
notice when esbuild strips the dependency's line comments.

## License

BSD-3-Clause. See [LICENSE](./LICENSE).
