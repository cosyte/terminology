---
"@cosyte/terminology": patch
---

`reduce` and a write to a loaded model now throw `TerminologyError` with a fatal code, where they threw a plain `Error` or a `TypeError` with no code.

Four fatal codes are added to `TERMINOLOGY_FATAL_CODES`. `TERM_MODEL_IMMUTABLE` is thrown by `set`, `delete` or `clear` on a loaded model's lookup map: a `CodeSystem`'s `concepts`, a GEM or complex map's `entries`, an RxNorm graph's `concepts`, `edges` or `ndcs`, and the UCUM table's `atomByCode` and `prefixByCode`. `reduce` throws `TERM_UCUM_DEFINITION_CYCLIC`, `TERM_UCUM_NO_LINEAR_DEFINITION` or `TERM_UCUM_DEFINITION_UNPARSEABLE` for an atom in a unit node you assembled yourself; no expression `parseUcum` accepts reaches any of them. The messages are unchanged. A write to a loaded model's frozen objects and arrays is still refused by the runtime, as before.

What a caller must change: code that caught a `TypeError` from `set`, `delete` or `clear` on one of those maps catches `TerminologyError` and checks `err.code === "TERM_MODEL_IMMUTABLE"` instead.
