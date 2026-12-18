# Quiz content findings

**Resolved.** Long answers now wrap. Wide drawings scroll within their question
or option. The phone audit checks the configured screen width because Chromium
expanded `innerWidth` to 1,170 pixels on the 852-pixel landscape phone. Keeping
the page at 852 pixels restored the final score tap in emulation.

## Original results

Two checks failed on Node 26.15.1 with Playwright phone emulation. Both
reproduced with a single question. The [browser tests](../browser/quiz-fuzz.test.js)
include these quizzes in routine runs. Application behavior is unchanged.

| Command | Result | Elapsed |
| --- | --- | --- |
| `pnpm test` | 1,248 passed, including 160 generated inputs across four properties. Line coverage was 100%. | 13.4 s |
| `pnpm test:browser` | 550 passed, 2 failed | 33.7 s |
| `pnpm test:fuzz` | 52 passed, 2 failed. All 4,000 Node inputs passed. | 43.0 s |

The intensive run used seed `404509024` for Node and `337252393` for browsers.
Generating the inputs twice produced identical samples for both seeds and
the routine seed. Browser coverage was a sample in two engines across six
phone sizes. These checks cannot establish behavior on every physical device.

## A long option extends past the screen in WebKit

Open a live multiple-choice quiz on a 360 × 800 phone. Give the first option
96 consecutive lowercase x characters and the second option the word Other.
The first option should wrap inside its answer box. The text extends beyond
the box and the page measures 825 CSS pixels wide. The original generated
case (seed `1093578575`) also overflowed in practice mode and on the other
five phone sizes. The reduced case removes the drawing from the question.

![WebKit answer extending beyond its box](long-answer.png)

## Chromium cannot tap the final score button in the landscape test

Open the one-question Wide drawing quiz in practice mode at 852 × 393.
Submit A and tap Show final score. The final score should appear. Playwright
times out after eight seconds and reports that other elements intercept
the tap. The button appears visible in the screenshot. The cause could be
browser emulation or coordinate handling. A physical phone has not been tested.

![Practice feedback with the visible final score button](wide-drawing.png)

## Original drawing behavior

The Wide drawing example uses a 960 px wide SVG. [Quizzy's authoring
guidance](../../../../README.md#quiz-json-format) explains that an SVG retains
its width. WebKit reported the expected horizontal overflow. The updated
test requires the drawing to scroll locally and the page to fit the phone.

## Replay

From the repository root, run the focused browser tests with the routine seed.

```bash
pnpm --filter ld-quiz-server exec node --test test/browser/quiz-fuzz.test.js
```

On failure the test prints the question number and saves each failing quiz and screenshot
under `packages/server/test-results/quiz-fuzz/`.
