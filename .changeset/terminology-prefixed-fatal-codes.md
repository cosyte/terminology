---
"@cosyte/terminology": minor
---

What a caller must change: the fatal-code registry `FATAL_CODES` is now `TERMINOLOGY_FATAL_CODES`, and its type `FatalCode` is now `TerminologyFatalCode`, so the names no longer collide with the same names exported by the other `@cosyte` libraries; the old names stay as deprecated aliases until the next minor release.

| Before        | After                     | How to find it in your code                                        |
| ------------- | ------------------------- | ------------------------------------------------------------------ |
| `FATAL_CODES` | `TERMINOLOGY_FATAL_CODES` | `grep -rnw FATAL_CODES` in files that import `@cosyte/terminology` |
| `FatalCode`   | `TerminologyFatalCode`    | `grep -rnw FatalCode` in files that import `@cosyte/terminology`   |

Both old names still work in this release. `FATAL_CODES` is the same object as `TERMINOLOGY_FATAL_CODES` and `FatalCode` is the same type as `TerminologyFatalCode`, each marked `@deprecated`, so an editor strikes them through. They are removed in the next minor release. The code strings themselves (`TERM_CONCEPTMAP_MALFORMED` and the rest) do not change, so a comparison against a string literal or a log query keeps working. `TerminologyError.code` is now typed `TerminologyFatalCode`.
