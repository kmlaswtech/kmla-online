/**
 * Runs on staged files only, so it stays fast enough to sit on every commit.
 * Project-wide checks need the whole program, not the staged subset: `tsc` runs in
 * `.husky/pre-push`, and Vitest in CI (`.github/workflows/ci.yml`).
 *
 * `--no-error-on-unmatched-pattern` matters: lint-staged hands oxlint explicit
 * paths, and a commit whose staged files are all covered by `ignorePatterns`
 * (shadcn's `app/shared/ui/**`, the generated `database.types.ts`) would
 * otherwise fail with "No files found to lint".
 *
 * The tools run through `node` and their own entry files, not the `oxlint` and
 * `prettier` names. On Windows lint-staged quotes the command name, and the
 * `.cmd` shims pnpm writes into `node_modules/.bin` then resolve `%~dp0` to the
 * working directory, so every commit fails with "Cannot find module".
 */
const oxlint = "node node_modules/oxlint/bin/oxlint";
const prettier = "node node_modules/prettier/bin/prettier.cjs";

export default {
  "*.{ts,tsx,mjs}": [
    `${oxlint} --fix --deny-warnings --no-error-on-unmatched-pattern`,
    `${prettier} --write`,
  ],
  "*.{json,jsonc,md,css,html,webmanifest,yml,yaml}": `${prettier} --write`,
};
