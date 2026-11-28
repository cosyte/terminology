---
"@cosyte/terminology": patch
---

The npm package now carries `TRADEMARKS.md`, the statement of which organizations' names the package uses and why; it was tracked in the repository but not listed in `files`, so it never reached an install.

`vendor/ucum/NOTICE.md` now names the generated module that embeds the UCUM unit table at its new path, `src/generated/ucum-essence-data.ts`. The table itself is unchanged and still embedded byte for byte.
