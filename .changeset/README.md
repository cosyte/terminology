# Changesets

This folder is managed by [Changesets](https://github.com/changesets/changesets). Changesets drives
the **version bump**, the **changelog** and the **publish** for `@cosyte/terminology`. `config.json`
names a `changelog` generator, so the release writes its own version heading into `CHANGELOG.md` and
**your changeset summary is the entry a reader sees there**. Write it for a consumer, and do not
hand-edit `CHANGELOG.md`: everything above its `Released before this file was generated` heading is
generated output.

Two shapes to avoid in a summary, both measured on real releases:

- **No heading at the start of a line**: neither `##` (with up to three leading spaces, which
  CommonMark still reads as a heading) nor a setext underline (`===` or `---` under a line of text).
  Continuation lines are indented by exactly two spaces, which is the content column of the entry's
  own bullet, so such a line becomes a real heading nested inside the release section, permanently,
  once published. Use an inline code span instead.
- **Keep the opening sentence under the release-notes cap**, because it becomes the release bullet
  and the notes gate refuses rather than trims.

A change to anything in the npm tarball gets a changeset: `src/`, `README.md`, or a `package.json`
field npm shows. Create it with:

```bash
pnpm changeset
```

A change to `docs-content/`, tests, CI, or `scripts/` gets none, and an empty changeset
(`changeset add --empty`) is never written: a release it starts publishes nothing.

The package is on the 0.1 line. Below 1.0, every release is a **patch**, and a breaking or
narrowing change is no exception: it ships as a patch whose changeset states the change and what a
caller must do. Never pick minor or major.
