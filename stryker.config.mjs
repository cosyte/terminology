import { DEFAULT_MUTATE, cosyteStryker } from "@cosyte/vitest-config/stryker";

// Mutation testing for @cosyte/terminology, on the shared StrykerJS config.
//
//   pnpm mutate full                         every file below; its score is the floor's
//   pnpm mutate changed --base origin/main   only the source files a change touched
//   pnpm quality:mutation [--base origin/main]
//
// The shared list mutates every source file but tests, declarations, fixtures, `generated/`
// folders and the barrels it finds by reading `src/`. That leaves out
// `src/generated/ucum-essence-data.ts`, which `pnpm generate:ucum` writes from the vendored UCUM
// essence. What holds it is `test/ucum/essence-data.generated.test.ts`, which compares it byte for
// byte with `vendor/ucum/ucum-essence.xml`.
export default cosyteStryker({
  mutate: DEFAULT_MUTATE,
  // The suite without the tests that read a clock, build the package or test the tooling (see
  // that file).
  vitestConfig: "vitest.mutation.config.ts",
});
