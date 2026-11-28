# AGENTS.md

`@cosyte/terminology` is our terminology engine for US healthcare code systems, published to npm
under MIT from this repository with zero runtime dependencies. It answers the FHIR terminology
operations (`$translate`, `$lookup`, `$validate-code`, `$expand`) plus UCUM, CMS GEM, and RxNorm
queries over code systems, maps, and value sets the caller supplies, and ships no code-system release.

## Build and test

Use the pnpm that `packageManager` in `package.json` pins, with Node.js 22.22.2 or later: the
floor of the tools `@cosyte/process` runs (the published package itself runs on Node.js 22).

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

## The gate

Run these from the repo root, after `git add` (the dash and internal-reference gates read tracked
files only). They are CI's checks in CI's order: the `verify` job first, then the jobs beside it in
`.github/workflows/ci.yml`, then the two gate workflows. CI runs `verify` on Node.js 22, 24, and 26
on each system that `ci.yml` lists, and the suite again under Bun and Deno.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm format:check
pnpm phi-scan
pnpm test
pnpm test:coverage
pnpm build
pnpm attw
actionlint
pnpm quality:check --base origin/main
pnpm mutate changed --base origin/main && pnpm quality:mutation --base origin/main
pnpm test:perf
pnpm examples
pnpm phi-scan examples/README.md examples/*.ts
pnpm check:readme
pnpm check:claude-card
pnpm check:catalog
pnpm check:process
pnpm check:docs-content
pnpm check:docs-reference
pnpm check:no-emdash
pnpm check:no-internal-refs
```

- After `pnpm attw`, CI's `verify` loads `dist/index.mjs` and `dist/index.cjs` (the dual ESM and
  CJS smoke), and its `prepublish` job packs the package and installs the tarball into a clean
  directory. Both run in CI only.
- `actionlint` is not installed by `pnpm install`; CI installs a pinned release of it.
- `pnpm quality:check` holds the coverage `pnpm test:coverage` just measured to
  `quality-floor.json`, and with `--base` requires every changed line to have run. The mutation
  line mutates the source files the change touched and requires every mutant in the changed lines
  killed. The full run, `pnpm mutate:full`, runs weekly in CI.
- `pnpm test:perf` holds the scaling gates. CI reads it on a hosted runner; on a developer machine
  its reading is context, not a verdict.
- `pnpm examples` needs `pnpm build` first: the examples import the package through its `exports`.
- `check:docs-reference` fails when `docs-content/api/` differs from what the TSDoc in `src/`
  generates: run `pnpm exec cosyte-docs-reference` and commit the pages it writes.
- Then pipe the pull request title, its body, and each commit message through
  `pnpm check:no-emdash --stdin <label>`: CI checks those too.

## Rules

- Synthetic data only. Real patient data never enters this repository: not in a fixture, a test,
  an example, an issue, a log, or a commit. `pnpm phi-scan` runs on every commit.
- A change to anything in the npm tarball carries a changeset (`pnpm changeset`);
  `.changeset/README.md` says when and how.
- No em or en dashes anywhere, commit messages included.
- Explanation of how something works (the engine's invariants, the testing techniques, the
  benchmarks, the scaling gates) belongs in `docs-content/`, mainly `testing-and-quality.md` and
  `performance.md`, not here.

## Contributing

`CLAUDE.md` holds the rules that bind changes here and the failure behind each. Contributions follow
the organization's [contributing guide](https://github.com/cosyte/.github/blob/main/CONTRIBUTING.md).
