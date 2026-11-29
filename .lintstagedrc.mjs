/**
 * Runs on staged files only, so it stays fast enough to sit on every commit.
 * Project-wide checks need the whole program, not the staged subset: `tsc` runs in
 * `.husky/pre-push`, and Vitest in CI (`.github/workflows/ci.yml`).
 *
 * `--no-error-on-unmatched-pattern` matters: lint-staged hands oxlint explicit
 * paths, and a commit whose staged files are all covered by `ignorePatterns`
 * (shadcn's `app/shared/ui/**`, the generated `database.types.ts`) would
 * otherwise fail with "No files found to lint".
 */
export default {
  "*.{ts,tsx,mjs}": [
    "oxlint --fix --deny-warnings --no-error-on-unmatched-pattern",
    "prettier --write",
  ],
  "*.{json,jsonc,md,css,html,webmanifest,yml,yaml}": "prettier --write",
};
