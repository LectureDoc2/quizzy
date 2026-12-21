# Publishing `@lecturedoc2/quizzy`

For a routine release, [prepare and tag the component](#3-cutting-a-release),
then [verify and deploy it](#4-after-the-publish).

## 1. One-time setup

[release.yml](../../.github/workflows/release.yml) runs [CI](../../.github/workflows/ci.yml)
on the release commit. Its publish job uses the GitHub environment
`npm-publish`. Configure required reviewers there if releases need approval.

## 2. Check trusted publishing

The workflow requests a short-lived identity token (`id-token: write`) and
runs `npm publish --provenance`. It has no step that reads an `NPM_TOKEN`
secret. If publishing fails, compare the package’s trusted publisher
settings on npm with the workflow.

| Setting | Value |
|---|---|
| Repository | `LectureDoc2/quizzy` |
| Workflow filename | `release.yml` |
| Environment | `npm-publish` |
| Permission | Publish |

Check the configured publisher with `npm trust list @lecturedoc2/quizzy`
or on the package settings page. The provenance statement identifies the
build that produced a release. It does not confirm the current configuration.

## 3. Cutting a release

Choose a semantic version for the element, attributes and package exports.
[Protocol compatibility](../../README.md#protocol-versioning) is versioned separately.

In one commit, describe the changes for consumers in the
[changelog](../../packages/ld-quiz/CHANGELOG.md), bump `version` in the
[package manifest](../../packages/ld-quiz/package.json) and update the example
script URL in the [embedding guide](../../packages/ld-quiz/README.md).
Push the commit before rehearsing.

**Rehearse.** Run *Actions → Release → Run workflow* with **dry-run** left on.
This runs CI and previews the package. Turning off **dry-run** publishes
directly from the selected ref. Only tag pushes run the tag/version check.

**Tag and push.** The tag drives everything:

```bash
git tag v1.2.3 && git push origin v1.2.3
```

Replace `1.2.3` with the exact package version. Approve the run if prompted.

## 4. After the publish

Check that the npm provenance panel names the expected commit and workflow.

[Update the Quizzy server](../operations/UPDATE.md#1-updating-the-application) before
pinning the new script URL. A full build clears `dist/`, so the previous
versioned directory disappears. Check decks that still reference it.
For npm consumers, update the dependency and lockfile, then rebuild the deck.

## 5. When something fails

| Symptom | Cause |
|---|---|
| Authentication failed | Check the [trusted publisher](#2-check-trusted-publishing) and the publish job’s `id-token: write` permission. |
| `tag … does not match package version` | the guard did its job — fix the manifest or the tag, do not bypass it |
| Provenance panel missing, publish otherwise fine | the job lost `id-token: write`, or `--provenance` was dropped from the publish command |
| `You cannot publish over the previously published versions` | that version is already on the registry; npm versions are immutable, so bump and re-tag |
| Workflow never starts on a tag push | the tag does not match `v*`, or the tag was pushed without `git push origin <tag>` |

Before retrying, check whether npm already lists the version. If it is
missing, fix the failure and rerun the failed jobs.
