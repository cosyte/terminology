---
"@cosyte/terminology": patch
---

The source now writes every type-only import with an inline `type` specifier, and the eight exports that are not part of the public API carry `@internal`; the published JavaScript and type declarations are unchanged.
