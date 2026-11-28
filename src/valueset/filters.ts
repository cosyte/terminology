/**
 * Subsumption + `compose.include.filter` evaluation: the shared machinery {@link ./expand.expand}
 * and {@link ./validate.validateCodeInValueSet} both draw on.
 *
 * **Subsumption** is read from the loaded {@link CodeSystem}'s **`parent`** concept-properties
 * (`http://hl7.org/fhir/concept-properties#parent`), which the FHIR loader synthesizes from a nested
 * `concept` hierarchy and carries verbatim from an explicit `parent` property. This is deliberately
 * the release's **own** hierarchy: subsumption across two separate releases is not computed, and a
 * code system that encodes no parent edges has no descendants beyond identity, which is treated as
 * complete: not guessed deeper.
 *
 * **Filter support is explicit.** `is-a` / `descendent-of` / `is-not-a` / `=` / `in` / `not-in` /
 * `exists` are implemented; `regex` / `generalizes` / anything unrecognized report `supported: false`
 * so the caller surfaces a typed {@link DIAGNOSTIC_CODES.TERM_VALUESET_CANNOT_EXPAND} rather than
 * silently mis-including or dropping codes.
 *
 * @packageDocumentation
 */

import { isLoadedConcepts } from "../codesystem/load.js";
import { type CodeSystem, type Concept } from "../codesystem/types.js";
import { type ConceptSetFilter, type FilterOperator } from "./types.js";

/** The `filter` operators the engine implements; anything else surfaces as cannot-expand. */
const SUPPORTED_OPS: ReadonlySet<FilterOperator> = new Set<FilterOperator>([
  "=",
  "is-a",
  "descendent-of",
  "is-not-a",
  "in",
  "not-in",
  "exists",
]);

/**
 * The filters whose operator the engine does **not** implement (`regex` / `generalizes` / unknown):
 * a non-empty result means the caller must surface a typed cannot-expand, never mis-expand.
 *
 * @param filters - The component's filters.
 * @returns The subset with an unimplemented operator (empty when all are supported).
 * @example
 * ```ts
 * import { unsupportedOps } from "@cosyte/terminology";
 *
 * unsupportedOps([{ property: "concept", op: "is-a", value: "x" }]).length; // => 0
 * ```
 */
export function unsupportedOps(filters: readonly ConceptSetFilter[]): readonly ConceptSetFilter[] {
  return filters.filter((f) => !SUPPORTED_OPS.has(f.op));
}

/** An immutable ancestor index over a {@link CodeSystem}'s `parent` edges. */
export interface Subsumption {
  /** All (transitive) ancestor codes of `code`, cycle-safe. Excludes `code` itself. */
  ancestorsOf(code: string): ReadonlySet<string>;
}

/** Read the direct `parent` codes a concept declares (synthesized-from-nesting or verbatim). */
function directParents(concept: Concept): string[] {
  const parents: string[] = [];
  for (const p of concept.properties) {
    if (p.code === "parent" && typeof p.value === "string") parents.push(p.value);
  }
  return parents;
}

/**
 * Build a cycle-safe ancestor index from a loaded {@link CodeSystem}'s `parent` concept-properties.
 *
 * @param cs - The loaded code system.
 * @returns A {@link Subsumption} answering transitive-ancestor queries.
 * @example
 * ```ts
 * import { loadCodeSystem, buildSubsumption } from "@cosyte/terminology";
 *
 * const cs = loadCodeSystem({
 *   format: "fhir",
 *   resource: { resourceType: "CodeSystem", concept: [{ code: "p", concept: [{ code: "c" }] }] },
 * });
 * buildSubsumption(cs).ancestorsOf("c").has("p"); // => true
 * ```
 */
export function buildSubsumption(cs: CodeSystem): Subsumption {
  return subsumptionOver(cs.concepts);
}

/** The ancestor index over one concepts map: {@link buildSubsumption}'s work. */
function subsumptionOver(concepts: ReadonlyMap<string, Concept>): Subsumption {
  const parentsOf = new Map<string, readonly string[]>();
  for (const concept of concepts.values()) {
    const parents = directParents(concept);
    if (parents.length > 0) parentsOf.set(concept.code, parents);
  }
  const cache = new Map<string, ReadonlySet<string>>();
  const ancestorsOf = (code: string): ReadonlySet<string> => {
    const cached = cache.get(code);
    if (cached !== undefined) return cached;
    const acc = new Set<string>();
    const stack = [...(parentsOf.get(code) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined || acc.has(next) || next === code) continue;
      acc.add(next);
      for (const p of parentsOf.get(next) ?? []) stack.push(p);
    }
    cache.set(code, acc);
    return acc;
  };
  return { ancestorsOf };
}

/**
 * The ancestor index of each loaded release, built on the first membership question asked of it and
 * kept for as long as the release lives. Keyed on the concepts view, which {@link loadCodeSystem}
 * made and nothing can change, so the index can never describe a release other than the one it was
 * built from; held weakly, so it goes when the release does.
 */
const loadedSubsumption = new WeakMap<object, Subsumption>();

/**
 * The ancestor index of `cs`, as {@link buildSubsumption} gives it, built once per loaded release.
 *
 * Before this, `validateCodeInValueSet` built the index for every code it was asked about, so one
 * membership question over a filter cost a walk of the whole release (about 45 ms at 100,000
 * concepts). A release {@link loadCodeSystem} returned cannot change, so its index is built on the
 * first question and reused. A code system whose `concepts` a caller assembled by hand can change
 * between two calls, so it is indexed afresh each time, exactly as before. Reads `cs.concepts` once,
 * as {@link buildSubsumption} does. Internal to the value set engine.
 *
 * @param cs - The code system a filter is evaluated over.
 * @returns Its {@link Subsumption}.
 * @example
 * ```ts
 * import { loadCodeSystem } from "../codesystem/load.js";
 * import { subsumptionOf } from "./filters.js";
 *
 * const cs = loadCodeSystem({
 *   format: "fhir",
 *   resource: { resourceType: "CodeSystem", concept: [{ code: "p", concept: [{ code: "c" }] }] },
 * });
 * subsumptionOf(cs) === subsumptionOf(cs); // => true
 * subsumptionOf(cs).ancestorsOf("c").has("p"); // => true
 * ```
 * @internal
 */
export function subsumptionOf(cs: CodeSystem): Subsumption {
  const concepts = cs.concepts;
  if (!isLoadedConcepts(concepts)) return subsumptionOver(concepts);
  let sub = loadedSubsumption.get(concepts);
  if (sub === undefined) {
    sub = subsumptionOver(concepts);
    loadedSubsumption.set(concepts, sub);
  }
  return sub;
}

/**
 * True when `code` is-a `anchor`: the same code, or a (transitive) descendant of it.
 *
 * @param sub - The subsumption index (from {@link buildSubsumption}).
 * @param code - The candidate code.
 * @param anchor - The ancestor code to test against.
 * @returns Whether `code` is `anchor` or a descendant of it.
 * @example
 * ```ts
 * import { loadCodeSystem, buildSubsumption, isA } from "@cosyte/terminology";
 *
 * const cs = loadCodeSystem({
 *   format: "fhir",
 *   resource: { resourceType: "CodeSystem", concept: [{ code: "p", concept: [{ code: "c" }] }] },
 * });
 * isA(buildSubsumption(cs), "c", "p"); // => true
 * ```
 */
export function isA(sub: Subsumption, code: string, anchor: string): boolean {
  return code === anchor || sub.ancestorsOf(code).has(anchor);
}

/** Split a `,`-separated filter value (`in`/`not-in`) into a trimmed, non-empty token set. */
function valueSet(value: string): ReadonlySet<string> {
  return new Set(
    value
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v.length > 0),
  );
}

/**
 * Read **every** value a concept carries for `property`, as strings, in load order.
 *
 * `CodeSystem.concept.property` is `0..*` and a repeating property is ordinary in real releases, so
 * reading only the first value silently under-selects: a concept carrying `dup = alpha` and
 * `dup = beta` would not be selected by `dup = beta`, and the caller would see a `complete: true`
 * expansion that had quietly dropped a member. Non-string values are stringified exactly as they
 * were when only one was read.
 */
function propertyValues(concept: Concept, property: string): string[] {
  const values: string[] = [];
  for (const p of concept.properties) {
    if (p.code === property) values.push(typeof p.value === "string" ? p.value : String(p.value));
  }
  return values;
}

/** The outcome of evaluating a single filter against a single concept. */
export interface FilterMatch {
  /** Whether the concept satisfies the filter (meaningful only when {@link supported}). */
  readonly matched: boolean;
  /** Whether the engine implements this filter operator; `false` ⇒ the caller must surface it. */
  readonly supported: boolean;
}

const UNSUPPORTED: FilterMatch = Object.freeze({ matched: false, supported: false });

/**
 * Evaluate one {@link ConceptSetFilter} against one {@link Concept}, using the release's hierarchy.
 *
 * The `concept` filter property (and the hierarchy operators regardless of property) reads the code
 * itself / its subsumption; other properties read the concept's `property` values. `CodeSystem
 * .concept.property` is `0..*`, so **every** value the concept carries for the property is read:
 * `=` and `in` match on ANY of them, `not-in` matches only where NONE of them is in the filter's
 * set, and `exists` follows whether the concept carries any at all. An unimplemented operator
 * returns `{ supported: false }`: never a coerced `matched`.
 *
 * @param concept - The concept under test.
 * @param filter - The filter predicate.
 * @param sub - The subsumption index for the concept's code system.
 * @returns A {@link FilterMatch}.
 * @example
 * ```ts
 * import { loadCodeSystem, buildSubsumption, matchesFilter } from "@cosyte/terminology";
 *
 * const cs = loadCodeSystem({
 *   format: "fhir",
 *   resource: { resourceType: "CodeSystem", concept: [{ code: "p", concept: [{ code: "c" }] }] },
 * });
 * const dog = cs.concepts.get("c");
 * dog && matchesFilter(dog, { property: "concept", op: "is-a", value: "p" }, buildSubsumption(cs)).matched; // => true
 * ```
 */
export function matchesFilter(
  concept: Concept,
  filter: ConceptSetFilter,
  sub: Subsumption,
): FilterMatch {
  const onCode = filter.property === "concept";
  switch (filter.op) {
    case "is-a":
      return { matched: isA(sub, concept.code, filter.value), supported: true };
    case "descendent-of":
      // Strict: descendants only, excluding the anchor itself.
      return {
        matched: concept.code !== filter.value && sub.ancestorsOf(concept.code).has(filter.value),
        supported: true,
      };
    case "is-not-a":
      return { matched: !isA(sub, concept.code, filter.value), supported: true };
    case "=": {
      // ANY of the concept's values for the property, not its first one alone: a repeating property
      // selects on every value it carries. A concept carrying none for it matches nothing.
      if (onCode) return { matched: concept.code === filter.value, supported: true };
      return {
        matched: propertyValues(concept, filter.property).includes(filter.value),
        supported: true,
      };
    }
    case "in": {
      const set = valueSet(filter.value);
      if (onCode) return { matched: set.has(concept.code), supported: true };
      return {
        matched: propertyValues(concept, filter.property).some((v) => set.has(v)),
        supported: true,
      };
    }
    case "not-in": {
      const set = valueSet(filter.value);
      if (onCode) return { matched: !set.has(concept.code), supported: true };
      // The complement of `in` over the SAME value set: true only when NO value the concept carries
      // is in the set. A concept the property is absent on carries none, so "not-in" is true.
      return {
        matched: propertyValues(concept, filter.property).every((v) => !set.has(v)),
        supported: true,
      };
    }
    case "exists": {
      const present = onCode ? true : propertyValues(concept, filter.property).length > 0;
      const wantPresent = filter.value.trim().toLowerCase() === "true";
      return { matched: present === wantPresent, supported: true };
    }
    case "regex":
    case "generalizes":
    default:
      // Not implemented (or an unrecognized runtime operator): surfaced, never mis-expanded.
      return UNSUPPORTED;
  }
}

/**
 * Evaluate every filter in a component against one concept: does it satisfy **all** of them, and were
 * they **all** supported? An unsupported operator short-circuits `supported: false`.
 *
 * Internal to the value set engine (`expand` and `validateCodeInValueSet` call it): the package does
 * not export it, so the example imports it from this module. A caller evaluates a filter with the
 * exported {@link matchesFilter}, once per filter.
 *
 * @param concept - The concept under test.
 * @param filters - The component's filters (ANDed).
 * @param sub - The subsumption index.
 * @returns A {@link FilterMatch} over the conjunction.
 * @example
 * ```ts
 * import { loadCodeSystem } from "../codesystem/load.js";
 * import { buildSubsumption, matchesAllFilters } from "./filters.js";
 *
 * const cs = loadCodeSystem({
 *   format: "fhir",
 *   resource: { resourceType: "CodeSystem", concept: [{ code: "c" }] },
 * });
 * const c = cs.concepts.get("c");
 * c && matchesAllFilters(c, [{ property: "concept", op: "=", value: "c" }], buildSubsumption(cs)).matched; // => true
 * ```
 * @internal
 */
export function matchesAllFilters(
  concept: Concept,
  filters: readonly ConceptSetFilter[],
  sub: Subsumption,
): FilterMatch {
  let matched = true;
  for (const f of filters) {
    const r = matchesFilter(concept, f, sub);
    if (!r.supported) return UNSUPPORTED;
    if (!r.matched) matched = false;
  }
  return { matched, supported: true };
}
