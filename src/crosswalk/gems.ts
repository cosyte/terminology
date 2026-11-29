/**
 * The CMS **ICD-9 ↔ ICD-10 GEMs** (General Equivalence Mappings) loader + applier.
 *
 * The GEMs are **CMS/NCHS public-domain** (US-government work) reference mappings between the ICD-9-CM
 * and ICD-10-CM diagnosis classifications. CMS is emphatic about what they are: *"GEMs are not
 * crosswalks. They are reference mappings… the raw material from which providers… derive specific
 * applied mappings"*, so this resolver treats a GEM hit as a **candidate**, never an equivalence:
 *
 * - **Approximate by default.** Position-1 flag: most entries are approximate (source and target are
 *   not identical in meaning). The flag rides through; the engine asserts nothing beyond it.
 * - **No-Map is first-class.** A source with no valid target carries the `NoDx` sentinel (and the
 *   position-2 flag); {@link applyGem} returns a typed {@link CrosswalkNoMap}, never a guessed code.
 * - **1:many, never collapsed.** A source with several targets returns the **whole** candidate set.
 * - **Combination clusters.** A combination source (position-3 flag) maps to a *combination* of
 *   targets grouped by scenario (position 4) and choice list (position 5); the result surfaces that
 *   structure so a caller can build valid clusters, never a single fabricated target.
 * - **Directional, never inverted.** The forward (9→10) and backward (10→9) files are **separate,
 *   non-inverse** artifacts; {@link invertGem} refuses to synthesize one from the other.
 *
 * The engine ships **no GEM content**: the caller supplies the public-domain GEM file (BYO).
 *
 * @packageDocumentation
 */

import { TerminologyError, TERMINOLOGY_FATAL_CODES } from "../common/diagnostics.js";
import { frozenMap } from "../common/frozen-map.js";
import { ownString } from "../common/own-string.js";
import { type Writable } from "../common/writable.js";
import {
  type CrosswalkNoMap,
  type CrosswalkUnmapped,
  type GemApplyResult,
  type GemChoiceList,
  type GemDirection,
  type GemEntry,
  type GemFlags,
  type GemLoadWarning,
  type GemMap,
  type GemMatched,
  type GemScenario,
} from "./types.js";

/** The diagnosis GEM No-Map target sentinel: the source has no valid ICD equivalent. */
const NO_DX = "NoDx";
/** The procedure GEM No-Map target sentinel (accepted so the reader also serves the PCS GEMs). */
const NO_PCS = "NoPCS";

/** Is a target field the CMS No-Map sentinel (`NoDx` / `NoPCS`)? */
function isNoMapSentinel(target: string): boolean {
  return target === NO_DX || target === NO_PCS;
}

/**
 * A raw GEM source file, plus the direction it maps and its release version. BYO: the caller
 * supplies the public-domain CMS GEM file content.
 */
export interface GemSource {
  /** The raw GEM file content (whitespace-delimited: `source target flags`, one entry per line). */
  readonly content: string;
  /** Which direction this file maps (`"9-to-10"` for `…_I9gem.txt`, `"10-to-9"` for `…_I10gem.txt`). */
  readonly direction: GemDirection;
  /** The GEM release/version (e.g. `"2018"`), when known: mappings are release-scoped. */
  readonly version?: string;
}

/**
 * Decode a GEM 5-position flag field into typed {@link GemFlags}. The layout (CMS Dx GEM User's
 * Guide) is `approximate | no-map | combination | scenario | choice-list`, one digit each. `raw` is
 * five ASCII digits: {@link sharedFlags} checks that first.
 */
function decodeFlags(raw: string): GemFlags {
  return Object.freeze({
    approximate: raw.charCodeAt(0) === DIGIT_ONE,
    noMap: raw.charCodeAt(1) === DIGIT_ONE,
    combination: raw.charCodeAt(2) === DIGIT_ONE,
    scenario: raw.charCodeAt(3) - DIGIT_ZERO,
    choiceList: raw.charCodeAt(4) - DIGIT_ZERO,
    raw,
  });
}

const DIGIT_ZERO = 0x30;
const DIGIT_ONE = 0x31;
const DIGIT_NINE = 0x39;
const SPACE = 0x20;

/** Matches one character `\s` matches: the regex is asked only of a character outside ASCII. */
const NON_ASCII_SPACE = /^\s$/;

/**
 * Whether the UTF-16 unit `c` is whitespace as `String.prototype.trim` and the regex `\s` read it
 * (the two read the same set: the white space and line terminator characters). ASCII is decided by
 * code; anything else is asked of the regex, so the set is the engine's own, exactly as before.
 */
function isSpace(c: number): boolean {
  if (c < 0x80) return c === SPACE || (c >= 0x09 && c <= 0x0d);
  return NON_ASCII_SPACE.test(String.fromCharCode(c));
}

/**
 * Load a CMS GEM file into an immutable {@link GemMap}, keyed by source code.
 *
 * Liberal on load: a structurally unusable *line* (not three whitespace-delimited fields, or a
 * malformed 5-digit flag) is **skipped and surfaced** as a {@link GemLoadWarning}, never a
 * partially-parsed entry. An unusable *source* is not possible here (an all-malformed file loads to an
 * empty map with warnings): there is no fatal for GEM load. Ships **no** GEM content: the entries are
 * the caller's public-domain file.
 *
 * @param source - The {@link GemSource} (raw content + direction + version).
 * @returns The immutable {@link GemMap}.
 * @example
 * ```ts
 * import { loadGems, applyGem } from "@cosyte/terminology";
 *
 * // Synthetic rows in the CMS GEM format (source target flags): an exact map and a No-Map.
 * const gems = loadGems({
 *   direction: "9-to-10",
 *   version: "2018",
 *   content: "0010 A000 00000\nV290 NoDx 11000\n",
 * });
 * applyGem(gems, "0010").mapped; // => true
 * ```
 */
export function loadGems(source: GemSource): GemMap {
  const entries = new Map<string, GemEntry[]>();
  const warnings: GemLoadWarning[] = [];
  let count = 0;

  const sink: GemLineSink = {
    flags: new Map(),
    malformed: (lineNo, fieldCount) => {
      warnings.push(
        Object.freeze({
          code: "TERM_GEM_MALFORMED_ROW",
          line: lineNo,
          detail: `expected 3 whitespace-delimited fields, found ${String(fieldCount)}`,
        }),
      );
    },
    line: (lineNo, src, tgt, flags) => {
      if (flags === undefined) {
        warnings.push(
          Object.freeze({
            code: "TERM_GEM_MALFORMED_ROW",
            line: lineNo,
            detail: "flag field is not a 5-digit code",
          }),
        );
        return;
      }
      // A No-Map row carries the sentinel target and no real code: never surface it as a target.
      // Built whole, in the key order a caller has always read: source, flags, then target.
      const frozen: GemEntry = Object.freeze(
        isNoMapSentinel(tgt) ? { source: src, flags } : { source: src, flags, target: tgt },
      );
      const list = entries.get(src);
      if (list) list.push(frozen);
      else entries.set(src, [frozen]);
      count++;
    },
  };

  const content = source.content;
  if (typeof content === "string") readLinesInPlace(content, sink);
  else readLinesBySplit(content, sink);

  // Freeze each source's candidate list, then hand out the index as a read-only view rather than the
  // map itself. `Object.freeze` below reaches neither: a `Map`'s entries live in an internal slot,
  // and the lists were only `readonly` to TypeScript. Without both, a holder could delete an
  // ICD-9 → ICD-10 mapping, or push a target the steward's file never authored into one, and
  // {@link applyGem} would answer from it.
  for (const list of entries.values()) Object.freeze(list);
  return Object.freeze({
    direction: source.direction,
    ...(source.version !== undefined ? { version: source.version } : {}),
    count,
    entries: frozenMap(entries, "a loaded GEM map's entries"),
    warnings: Object.freeze(warnings),
  });
}

/**
 * Where a reader hands each line that is not blank, in file order (see `loadGems`), and the decoded
 * flags of this load, one frozen object for each distinct five digits, keyed by their value.
 */
interface GemLineSink {
  readonly flags: Map<number, GemFlags>;
  /** A line whose field count is not three. */
  malformed(lineNo: number, fieldCount: number): void;
  /** A line of three fields; `flags` is `undefined` when the third is not five ASCII digits. */
  line(lineNo: number, src: string, tgt: string, flags: GemFlags | undefined): void;
}

/**
 * The decoded flags of a five-digit flag field, shared by every line of the load that carries the
 * same five digits: a GEM file has a handful of distinct flag fields over tens of thousands of lines.
 * Each field of a shared object is what a fresh one would hold, and it is frozen; only the object is
 * the same one, so two entries' `flags` compared with `===` are equal where they carry the same
 * digits. `undefined` when the field, `text` from `from` to `to`, is not exactly five ASCII digits
 * (`/^[0-9]{5}$/`). The field is cut out of `text` only the first time its digits are seen.
 */
function sharedFlags(
  sink: GemLineSink,
  text: string,
  from: number,
  to: number,
): GemFlags | undefined {
  const key = fiveDigitsAt(text, from, to);
  if (key === -1) return undefined;
  let flags = sink.flags.get(key);
  if (flags === undefined) {
    flags = decodeFlags(text.slice(from, to));
    sink.flags.set(key, flags);
  }
  return flags;
}

/** The value of five ASCII digits at `from` in `content`, or -1 when they are not five digits. */
function fiveDigitsAt(content: string, from: number, to: number): number {
  if (to - from !== 5) return -1;
  let value = 0;
  for (let i = from; i < to; i++) {
    const c = content.charCodeAt(i);
    if (c < DIGIT_ZERO || c > DIGIT_NINE) return -1;
    value = value * 10 + (c - DIGIT_ZERO);
  }
  return value;
}

/**
 * Read GEM text in place: each line's fields are found by character code and only a well-formed
 * line's three are cut out, rather than splitting the file into lines and each line into an array of
 * fields. A line ends at a line feed; a carriage return before it, like any other whitespace, only
 * separates fields. The fields are what trimming the line and splitting it on `\s+` gave (see
 * {@link readLinesBySplit}), and lines are numbered from 1, counting line feeds. A flag field already
 * seen in this load is read by its value, without cutting it out again.
 */
function readLinesInPlace(content: string, sink: GemLineSink): void {
  const n = content.length;
  let lineNo = 0;
  for (let start = 0; start <= n;) {
    let end = content.indexOf("\n", start);
    if (end === -1) end = n;
    lineNo++;
    let fieldCount = 0;
    let srcStart = 0;
    let srcEnd = 0;
    let tgtStart = 0;
    let tgtEnd = 0;
    let flagStart = 0;
    let flagEnd = 0;
    for (let i = start; i < end;) {
      if (isSpace(content.charCodeAt(i))) {
        i++;
        continue;
      }
      const from = i;
      while (i < end && !isSpace(content.charCodeAt(i))) i++;
      fieldCount++;
      if (fieldCount === 1) {
        srcStart = from;
        srcEnd = i;
      } else if (fieldCount === 2) {
        tgtStart = from;
        tgtEnd = i;
      } else if (fieldCount === 3) {
        flagStart = from;
        flagEnd = i;
      }
    }
    start = end + 1;
    if (fieldCount === 0) continue;
    if (fieldCount !== 3) {
      sink.malformed(lineNo, fieldCount);
      continue;
    }
    const flags = sharedFlags(sink, content, flagStart, flagEnd);
    // Copied out of the file's text, so the loaded map does not keep the file alive (`ownString`).
    sink.line(
      lineNo,
      ownString(content.slice(srcStart, srcEnd)),
      ownString(content.slice(tgtStart, tgtEnd)),
      flags,
    );
  }
}

/**
 * Read GEM content that is not a primitive string (a `String` object a caller built, whose `split`
 * may answer anything) the way the loader always has: split into lines on `\r?\n`, each line trimmed
 * and split on `\s+`, a hole in the line list skipped. A primitive string never comes here.
 */
function readLinesBySplit(content: string, sink: GemLineSink): void {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const fields = trimmed.split(/\s+/);
    if (fields.length !== 3) {
      sink.malformed(i + 1, fields.length);
      continue;
    }
    const [src, tgt, flagStr] = fields as [string, string, string];
    sink.line(i + 1, src, tgt, sharedFlags(sink, flagStr, 0, flagStr.length));
  }
}

/** Build the scenario→choice-list combination structure from a source's combination entries. */
function buildCombinations(entries: readonly GemEntry[]): readonly GemScenario[] | undefined {
  const combo = entries.filter((e) => e.flags.combination && e.target !== undefined);
  if (combo.length === 0) return undefined;
  // Group by scenario, then by choice list, preserving file order within each choice list.
  const scenarioNums: number[] = [];
  const byScenario = new Map<number, Map<number, string[]>>();
  for (const e of combo) {
    const s = e.flags.scenario;
    let lists = byScenario.get(s);
    if (!lists) {
      lists = new Map<number, string[]>();
      byScenario.set(s, lists);
      scenarioNums.push(s);
    }
    const cl = e.flags.choiceList;
    const targets = lists.get(cl);
    if (targets) targets.push(e.target as string);
    else lists.set(cl, [e.target as string]);
  }
  const scenarios: GemScenario[] = [];
  for (const s of scenarioNums.sort((a, b) => a - b)) {
    const lists = byScenario.get(s) as Map<number, string[]>;
    const choiceLists: GemChoiceList[] = [];
    for (const cl of [...lists.keys()].sort((a, b) => a - b)) {
      choiceLists.push(
        Object.freeze({ choiceList: cl, targets: Object.freeze(lists.get(cl) as string[]) }),
      );
    }
    scenarios.push(Object.freeze({ scenario: s, choiceLists: Object.freeze(choiceLists) }));
  }
  return Object.freeze(scenarios);
}

/**
 * Apply a loaded GEM map to a source code, in the map's authored direction only.
 *
 * Returns the **full** candidate set (never collapsed to one), with each entry's steward flags; a
 * combination source additionally surfaces its scenario/choice-list structure. A source the steward
 * marked No-Map (`NoDx` sentinel) is a typed {@link CrosswalkNoMap}; a source **absent** from the map
 * is a typed {@link CrosswalkUnmapped}: the two are distinct, and neither is ever a fabricated code.
 *
 * @param map - A {@link GemMap} from {@link loadGems}.
 * @param source - The source code (in the map's source classification).
 * @returns A {@link GemApplyResult}.
 * @example
 * ```ts
 * import { loadGems, applyGem } from "@cosyte/terminology";
 *
 * const gems = loadGems({ direction: "9-to-10", content: "V290 NoDx 11000\n" });
 * const r = applyGem(gems, "V290");
 * r.mapped; // => false
 * ```
 */
export function applyGem(map: GemMap, source: string): GemApplyResult {
  const all = map.entries.get(source);
  if (all === undefined || all.length === 0) {
    const unmapped: CrosswalkUnmapped = Object.freeze({
      mapped: false,
      noMap: false,
      code: "TERM_CROSSWALK_UNMAPPED",
      source,
    });
    return unmapped;
  }

  // Target presence (the `NoDx`/`NoPCS` sentinel is dropped at load) is authoritative for No-Map:
  // the ground truth for "is there a code to return", decoupled from the flag digit (which is
  // carried on `flags.noMap` for fidelity but, in real CMS data, always agrees with the sentinel).
  const realTargets = all.filter((e) => e.target !== undefined);
  if (realTargets.length === 0) {
    // Every entry for this source is a No-Map: the steward says it cannot be classified.
    const noMap: CrosswalkNoMap = Object.freeze({
      mapped: false,
      noMap: true,
      code: "TERM_CROSSWALK_NO_MAP",
      source,
      entries: Object.freeze([...all]),
    });
    return noMap;
  }

  const combinations = buildCombinations(realTargets);
  const matched: Writable<GemMatched> = {
    mapped: true,
    source,
    direction: map.direction,
    entries: Object.freeze([...realTargets]),
  };
  if (combinations !== undefined) matched.combinations = combinations;
  return Object.freeze(matched);
}

/**
 * The frozen fatal message per authored direction, and the fallback for anything else. A **closed-set
 * lookup, not an interpolation**: `GemSource.direction` is typed `GemDirection`, but a JavaScript
 * caller can put any string there, and interpolating it would put an unbounded caller-supplied value
 * into `TerminologyError.message` and `err.stack`. Naming the direction is worth keeping because it
 * tells the caller which file to load instead, so it is kept, from a table the engine owns.
 */
const NOT_INVERTIBLE_MESSAGE: ReadonlyMap<string, string> = new Map([
  ["9-to-10", "GEM map (direction 9-to-10) cannot be inverted: load the 10-to-9 GEM file instead"],
  ["10-to-9", "GEM map (direction 10-to-9) cannot be inverted: load the 9-to-10 GEM file instead"],
]);

/** The message for a map whose `direction` is not one of the two authored GEM directions. */
const NOT_INVERTIBLE_UNKNOWN_DIRECTION =
  "GEM map cannot be inverted: load the reverse GEM file instead";

/**
 * Refuse to invert a directional GEM map. **Always throws**
 * {@link TERMINOLOGY_FATAL_CODES.TERM_MAP_NOT_INVERTIBLE}.
 *
 * The never-invert invariant made explicit and discoverable: a forward GEM (9→10) is **not** the
 * inverse of the backward GEM (10→9): CMS ships them as separate artifacts and *"forward and
 * backward mappings are not simply the reverse"*. To resolve the other direction, load
 * the other file with {@link loadGems}; the engine never synthesizes an inverse.
 *
 * @param map - The map an inversion was (incorrectly) requested for.
 * @returns Never: always throws.
 * @throws {TerminologyError} `TERM_MAP_NOT_INVERTIBLE`, always.
 * @example
 * ```ts runnable throws
 * import { loadGems, invertGem } from "@cosyte/terminology";
 *
 * const gems = loadGems({ direction: "9-to-10", content: "0010 A000 00000\n" });
 * invertGem(gems); // throws TERM_MAP_NOT_INVERTIBLE
 * ```
 */
export function invertGem(map: GemMap): never {
  throw new TerminologyError(
    TERMINOLOGY_FATAL_CODES.TERM_MAP_NOT_INVERTIBLE,
    NOT_INVERTIBLE_MESSAGE.get(map.direction) ?? NOT_INVERTIBLE_UNKNOWN_DIRECTION,
  );
}
