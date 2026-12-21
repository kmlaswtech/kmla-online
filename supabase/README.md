# Database workflow

`schemas/` is the source of truth for diff-supported DDL. `migrations/` is the deployment history and remains authoritative for the operations listed below that diff cannot represent reliably. Start schema changes in the matching declarative file.

## Schema layout

| Files            | Domain                                                                 |
| ---------------- | ---------------------------------------------------------------------- |
| `01-*`           | Shared schemas, extensions, and helpers                                |
| `11-*` to `13-*` | Identity, authorization, and app administration                        |
| `21-*`           | Groups and membership                                                  |
| `31-*` to `36-*` | Posts, comments, reactions, cross-content APIs, moderation, and scraps |
| `41-*`           | Integrated feed                                                        |
| `42-*`           | Stories                                                                |
| `51-*` to `52-*` | Reservations and timetables                                            |
| `54-*`           | Donation rounds, items, and application history                        |
| `53-*`           | Directory search                                                       |
| `61-*`           | Notifications, delivery preferences, and outbox                        |
| `71-*`           | Messaging: conversations, membership periods, and messages             |
| `81-*`           | Policies on Supabase-managed Storage objects                           |
| `82-*`           | Storage cleanup queue, worker APIs, and observability                  |
| `83-*`           | Record retention and cleanup                                           |
| `91-*`           | Scheduled `pg_cron` jobs                                               |

Files run in lexicographic order. Add new files with a number that follows their dependencies. Keep one final definition for each object; declarative files must not reproduce the sequence of historical `alter` and `drop` statements.

## DDL changes

1. Edit `supabase/schemas/*.sql` to describe the final state.
2. Generate a migration draft with `pnpm run db:diff <descriptive-name>`. It runs `supabase db schema declarative sync --no-apply`, which builds the migrations and the schema files in shadow databases and writes their difference without touching the local database. `supabase db diff` no longer reads `schemas/` since CLI 2.117; it compares migrations with a live database.
3. Read the entire generated migration and correct it using the checklist below.
4. Only after that review, apply it with `pnpm exec supabase migration up`.
5. Run `pnpm run db:reset`, `pnpm run test:db`, `pnpm run db:lint`, and `pnpm run db:advisors`.
6. Regenerate types with `pnpm run db:types` and inspect the type diff.
7. Run `pnpm run db:drift`. It fails and prints the difference when the schema files and migrations disagree, and deletes the draft it generated. A clean result does not replace migration review.

Never edit a deployed migration.

## Terms agreement accounts

`seed.sql` adds two alumni accounts without a terms agreement, to reproduce members who joined before the terms took effect (spec §4.7): `legacy@kmla.hs.kr` (accepted, sees the dialog in the app shell) and `legacy-pending@kmla.hs.kr` (pending, sees it on `/pending`), both with password `password123`. Every other seed profile is marked as agreed so E2E is not blocked by the dialog. Agreeing records the agreement; `pnpm run db:reset` clears it again.

## Bulk fake data

`pnpm run db:fake` loads `dev/fake-data.sql` into the local database only, for checking loading states, pagination, and long lists. It adds 60 people, 12 groups, about 500 posts, a post with 190 comments and 60 reactions, 220 notifications, and 33 conversations (one 1:1 with 400 messages for older-page loading, a 61-member group, a muted group, with unread messages, replies, reactions and pins), all addressed to the seed account `student@kmla.hs.kr` / `password123`. Rerunning it adds nothing new. `pnpm run db:reset` removes it. It is kept out of `seed.sql` because pgTAP asserts exact row sets from the seed: run `pnpm run db:reset` before `pnpm run test:db`.

## Remote projects

`trftjcieogrewqptgidd` (dev, Vercel Preview) and `nvgtzkylunpefdvonioo` (prod, Production). Dev first, prod after it is checked in the deployed app.

Dev holds exactly what is merged into `dev`. Every `dev` push runs `.github/workflows/deploy-dev.yml`: CI, then `db push`, all Edge Functions, and the `dev` Vercel Preview, in that order, so the Preview never runs ahead of its schema. Never push a branch that is not merged into `dev` to the dev project: an unmerged version in the remote history makes every later push fail, and a closed PR's DDL stays behind. PRs that change what deploys to Supabase get no Preview and are reviewed locally ([PR local review](../docs/DOCKER.md#10-pr-로컬-리뷰)).

A PR may only append migrations newer than its base branch's latest, and may not edit, rename, or remove one the base branch has; the `migrations` CI job runs `scripts/check-migration-order.mjs`. When it fails, rebase and regenerate the migration with `pnpm run db:diff`. The check sees the base branch as of the PR's last push, so a PR merged in between can still make the dev `db push` fail; fix it with a PR that renames the not-yet-deployed migration to a newer version.

`db push` takes a bare `--remote`, so the link is the target. `db:diff:dev` and `db:push:dev` re-link to dev first; run them, and `fn:deploy:dev`, only from the `dev` head, for drift checks and recovery. Production is deployed by the `Production release` job in `.github/workflows/release.yml`, which links to the production project explicitly before it performs a dry run and push.

Before approving the first production release, back up the database and compare both the remote migration history and the actual schema with this repository. If existing production objects match repository migrations but their history is missing, review and baseline each matching version as a separate manual operation. Do not blindly mark every migration as applied. If the schema differs, reconcile the declarative schema and migration history before enabling automated releases.

Production releases apply database migrations, deploy all repository Edge Functions, and then deploy the same commit to Vercel. They do not synchronize Edge Function secrets, change Vault values, repair migration history, prune remote functions, or roll back an applied migration automatically. After correcting a failure, rerun the failed job only while that SHA is still `main`; otherwise release the corrected latest `main`. Already-applied migrations are skipped. Only one `Production release` job runs at a time; a newer `main` push waits for the running one, and a release that is no longer the head of `main` refuses itself as stale.

Never `--include-seed` a remote push (`seed.sql` inserts into `auth.users`), and never `supabase config push` (`config.toml` holds the local `site_url`).

## Remote project secrets

Migrations do not carry these. Set them per project before scheduled work functions.

**Vault.** `seed.sql` covers the local stack only. Elsewhere the cron helpers read `vault.decrypted_secrets`; missing-secret behavior differs by helper as described below.

| Name                                               | Read by                                                                     |
| -------------------------------------------------- | --------------------------------------------------------------------------- |
| `project_url`                                      | both helpers, as the `net.http_post` base                                   |
| `notification_dispatch_secret`                     | `private.invoke_notification_dispatcher`                                    |
| `storage_cleanup_secret`                           | `private.invoke_storage_cleanup`                                            |
| `school_notice_sync_secret`                        | `private.invoke_school_notice_sync`                                         |
| `school_notice_login_id`, `school_notice_password` | `public.school_notice_credentials`; written only by `/admin/school-notices` |
| `message_key_v<N>`                                 | `private.message_keys`                                                      |

```sql
select vault.create_secret('https://<ref>.supabase.co', 'project_url', '');
```

Message keys encrypt message bodies (`docs/MESSAGING_TECHNICAL_DESIGN.md` §4). Create `message_key_v1` once per project with a random value and never change it in place. Every message RPC raises until it exists:

```sql
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'base64'), 'message_key_v1', '');
```

To rotate, add `message_key_v2`. New messages use the highest version; keep older versions until no row uses them.

Any bulk write to `private.messages`, `private.message_reactions`, or `private.message_pins` (re-encryption after rotation, backfills) must run `set local messaging.suppress_signals = 'on';` in the same transaction. Otherwise every row sends one Realtime signal per current member and moves the row's `changed_at`, which makes every open client catch up.

Rotate with `vault.update_secret` — `create_secret` fails on an existing name. There is no dual-secret window, so dispatch 401s until both sides match; cron retries.

`invoke_storage_cleanup` raises when either name is missing rather than returning `null`, so a misconfigured project shows up as a failed `cron.job_run_details` row and as a warning on `/admin/storage-cleanup`. The notification dispatcher still returns `null` on a missing secret.

**Edge Function.** Copy `.env.example` to `.env.<environment>.local`; `pnpm run fn:secrets:dev`, or `pnpm exec supabase secrets set --remote=<ref> --env-file …` for prod. Values are per project.

Each Vault name pairs with the function variable of the same meaning — `notification_dispatch_secret` with `NOTIFICATION_DISPATCH_SECRET`, `storage_cleanup_secret` with `STORAGE_CLEANUP_SECRET`, `school_notice_sync_secret` with `SCHOOL_NOTICE_SYNC_SECRET`. The handler compares with `!==`, so a mismatch 401s every cron call; `/admin/storage-cleanup` surfaces that as a failed last run.

The school account names are not set by hand: an app admin enters them on `/admin/school-notices`, which never reads the password back. `invoke_school_notice_sync` raises on a missing sync secret like the storage helper, and `/admin/school-notices` warns when Vault is unconfigured or a requested sync never reports back.

**Auth URL configuration.** Dashboard, per project.

**OAuth server and access token hook.** Dashboard, per project (accounts §4.8–§4.9). Turn on the OAuth 2.1 server with the authorization path `/oauth/consent`, and enable the Custom Access Token Hook as the Postgres function `public.oauth_access_token_hook`. Enable the hook only after the migration that creates it is deployed to that project: Auth runs it on every token, so a missing function fails every sign-in. Register 연계 서비스 clients (confidential, `client_secret_basic`) in the same place; their secrets stay with the service.

## Observed declarative-schema gotchas

### Cross-file dependencies

Schema files run in lexicographic order. `SET check_function_bodies = false` postpones most function-body resolution, but it does not make every forward reference valid.

- A function signature that returns a table's composite type requires that table to exist first. For example, a function returning `public.group_categories` must run after `public.group_categories` is created.
- A trigger requires its trigger function to exist. Put a cross-domain trigger no earlier than the file that defines its function, even when the trigger's table belongs to an earlier domain.

After changing file boundaries or numbering, run `pnpm run db:drift`; the shadow build tests dependency order.

### Default privileges and missing revokes

Supabase's seeded default privileges can grant `MAINTAIN`, `REFERENCES`, `TRIGGER`, and `TRUNCATE` on new public tables to `anon` and `authenticated`. `pg_dump` may omit the revokes because it renders ACLs relative to default privileges.

Every new `public` table must therefore declare this explicitly before adding its intended grants:

```sql
revoke maintain, references, trigger, truncate
on table public.example
from anon, authenticated;
```

Do not copy dumped `ALTER DEFAULT PRIVILEGES` statements into declarative files; they create broad grants in the shadow database.

### Equivalent check constraints

Dump output canonicalizes expressions such as `between` into `>=` and `<=`. pg-delta produced drop-and-recreate migrations for several semantically identical check constraints when that canonical output was used verbatim.

If a diff replaces a check constraint with an equivalent expression, restore the expression form used by the migration that established it and rerun the diff.

### Storage policies and extensions

The `public,private` dump omits policies on `storage.objects`, while a full `storage` dump includes managed internals. Keep only project-owned `storage.objects` policies in `81-storage.sql`.

Schema dumps can also omit extension declarations. Keep project-required extensions explicitly in `01-foundation.sql`.

### Cluster roles

pg-delta does not manage cluster-global roles and refuses `CREATE ROLE` or role membership grants in `schemas/`. `supabase/roles.sql` creates them idempotently for the local and shadow databases before migrations run; the migration that first needs a role creates it the same way for remote projects. Object grants to the role stay in `schemas/`.

### Windows CLI execution

Run Supabase CLI commands sequentially on Windows. Concurrent commands can race on `~/.supabase/telemetry.json` and fail with `EPERM`. Prefer package scripts or `pnpm exec supabase` to use the repository CLI version.

## Mandatory migration review

- Confirm every `drop table`, `drop column`, `drop type`, destructive cast, and new `not null` constraint is intentional and has the required data migration.
- If the change breaks a client already in use (a dropped or renamed column a released build selects, a changed RPC signature or return shape), raise `public.get_min_client_version()` in `supabase/schemas/01-foundation.sql` and `CLIENT_COMPAT_VERSION` in `app/shared/lib/client-compat.ts` to the same new value in the same PR. Released builds then show the required-update dialog (spec §3.7) instead of failing. Ship the required-update mechanism to users before the first release that depends on it.
- Check enum replacement and value removal manually. Preserve dependent functions, transform existing values, and restore privileges explicitly.
- Check every `drop function` and replacement signature, including parameter types, parameter names, defaults, overloads, and `returns table` column names, types, and order.
- When a function is recreated, restore its intended `security invoker` or `security definer`, volatility, `parallel` setting, `search_path`, `revoke`, and `grant execute` statements.
- Verify that no function is accidentally executable by `PUBLIC`, `anon`, or `authenticated`.
- Verify RLS enablement and each policy's `to`, `using`, and `with check` expressions. An update path also needs an applicable select policy.
- Compare all table, sequence, and function grants with the declarative state.
- Manually restore column-level grants such as `grant insert (a, b)` and `grant update (c)`; diff may replace or omit them.
- Verify trigger timing, events, update column lists, target functions, partial-index predicates, expression indexes, and operator classes.
- Check statement ordering around backfills, constraints, indexes, policies, and triggers.
- Check locks and runtime cost for changes to populated tables.

## Changes not represented reliably by diff

Keep these operations in versioned migrations and review them separately:

- All DML, including seed rows, backfills, and cleanup statements
- Rows in `storage.buckets` and other configuration tables
- Column-level grants
- View ownership and grants, security-invoker views, and materialized views
- Schema privileges, comments, partitions, domains, and publication membership
- Some policy alterations and grants derived from default privileges
- Supabase Auth, Storage, and Realtime service configuration

Function bodies may contain DML; those bodies remain part of the declarative function definition. The rule above applies to DML executed by the migration itself.

Keep local service settings in the versioned `supabase/config.toml`, not in database migrations.

For a DML-only change, create a migration with `supabase migration new <name>`.

Cron jobs are the exception to this list: pg-delta compares them as schema objects. Declare every job in `schemas/91-cron.sql` and generate the migration as for DDL. A job missing from that file shows up in a generated draft as `cron.unschedule`.
