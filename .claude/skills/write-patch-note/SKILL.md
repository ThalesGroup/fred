---
name: write-patch-note
description: Draft a bilingual, user-facing Fred patch note from merged changes since a version tag, ready for the patch-note announcement editor. Use for release announcements, not operator release notes.
---

# Write a patch note

Generate text to paste into patch-note announcements on Fred platforms. Each locale (`fr` and `en`) needs a separate plain-text title and Markdown body. Do not create, enable, or publish an announcement.

## Select the changes

- Accept an optional starting version such as `v3.3.0` or `code/v3.3.0`. If none is supplied, use the highest versioned `code/v*` tag reachable from the integration branch (`git tag --merged origin/swift --list 'code/v*' --sort=-version:refname`). You may offer a version choice, but an empty answer means this default. Never guess a version when no matching tag exists.
- Refresh `origin/swift` and tags when possible. Use `origin/swift` as the end point, or local `swift` if the remote cannot be reached; disclose a stale or local-only source. Check that the selected tag is an ancestor of the end point. If it is not, ask for a valid starting version.
- Read the canonical [`apps/frontend/public/release.md`](../../../apps/frontend/public/release.md) for a recap and its issue references. If it already has a draft entry for the release being announced, use that entry as a candidate inventory. An entry for the starting tag describes changes already released and must not be carried into the new note.
- Review first-parent changes in `<tag>..<end point>` so unmerged work and feature-branch intermediate commits stay out. Use commit and PR details, changed code, and user documentation where needed to establish actual shipped behavior. Commit prefixes and file names alone do not prove that a change belongs in the note.
- Group related commits into user-visible outcomes. Do not repeat one feature under multiple bullets or claim a feature is available when it is still gated or incomplete.

## Choose the content

- Write for regular users and lead with features they can use. Cover every distinct user-visible feature, improvement, and bug fix, including small changes. Check the draft against the reviewed release inventory in both languages.
- Exclude admin-only changes, operator instructions, migrations, security fixes, dependency updates, infrastructure, refactors, tests, and other internal maintenance. Never expose security details.
- Let the release scope determine the length. Use clear sections and readable bullets. Group related changes when their individual outcomes remain clear, and include enough detail for users to recognize a change or know how to use it.
- Explain the result in everyday language. Keep commit titles, issue numbers, implementation terms, and promises about a release date out of the announcement.
- Keep a natural editorial voice that makes the benefit clear and invites reading without hype. Vary sentence openings.
- In each section of both locales, put one relevant emoji immediately after the Markdown marker on each of the first three bullets, or on every bullet if there are fewer than three. Begin later bullets with text.
- Use the same verified claims in both languages and phrase them naturally in each language.

## Deliver the notes

Use the same plain-text title in both locales with the format `{{siteDisplayName}} vx.y.z`. Start each Markdown body with the level-one heading `# {{siteDisplayName}} release vx.y.z`. Substitute the site display name from the user's instructions or deployment context and use the release version supplied or confirmed for the announcement.

Return exactly two locale blocks, French then English. In each block, label the plain-text title and place the Markdown body in its own fenced block, so both fields can be copied directly. Titles are at most 200 characters and bodies at most 20,000 characters, as required by the [announcement contract](../../../docs/swift/design/CONTROL-PLANE-PRODUCT-CONTRACT.md). Use level-two headings for any sections and add bullets where they aid scanning. Do not add a preface, conclusion, source links, version-range report, or drafting commentary to the output.
