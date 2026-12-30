# Leak Rehearsal: test Supabase RLS by attacking a local copy

Can a stranger read your Supabase app's data? Can one customer read another's? Row level security (RLS) can be switched on and still let them.

Leak Rehearsal finds out by trying. It rebuilds your database in memory from your migration files, fills it with made-up users, then attacks it as a visitor who is not logged in and as a second ordinary customer. Every attack is rolled back, and your live project is never contacted.

```
$ node src/cli.mjs demo/broken report.md
critical read:anon:invoices
critical write:anon:invoices
critical read:anon:order_summary
critical promote:profiles.role
critical promote:profiles.credits
critical secret:src/supabaseClient.ts:5
high     forge:anon:invoices
high     forge:user:notes
high     read:user:profiles
high     rpc:export_customers
high     bucket:passports
review   edge:send-receipt
```

The report shows what was run, what came back and the SQL to fix it. [See the full sample report](docs/sample-report.md).

## Try it

Needs Node 22 or newer. No Docker, no Postgres install.

```sh
git clone https://github.com/leak-rehearsal/leak-rehearsal
cd leak-rehearsal
npm install
node src/cli.mjs demo/broken report.md   # 11 proven problems, 1 to review
node src/cli.mjs demo/fixed report.md    # none
```

Not ready to install anything? [Test your RLS policies by hand in the SQL editor](https://leak-rehearsal.github.io/leak-rehearsal/test-supabase-rls.html).

## Run it on your own app

Your project needs a `supabase/migrations` folder. Add two files next to it.

`audit/seed.sql` creates two users and at least one row for each of them in every table. Tables without rows are listed as untested. Use made-up data only. [Example](demo/broken/audit/seed.sql).

`audit/audit.json` says who they are and what is meant to be open:

```json
{
  "userA": "aaaaaaaa-0000-4000-8000-000000000001",
  "userB": "bbbbbbbb-0000-4000-8000-000000000002",
  "publicTables": ["plans"],
  "sharedTables": ["channels"],
  "publicInserts": ["contact_requests"],
  "publicBuckets": ["avatars"],
  "owners": { "order_summary": "user_id" }
}
```

| Setting | Meaning |
|---|---|
| `publicTables` | anyone may read |
| `sharedTables` | any logged-in user may read |
| `publicInserts` | visitors may add rows |
| `owners` | owner column, for views and tables where it can't be found from a foreign key |
| `legacyGrants` | set to `false` if your project relies only on explicit grants (Supabase's 2026 default) |

Then run `node src/cli.mjs path/to/project report.md`.

Exit codes: `0` nothing proven, `1` problems found, `3` incomplete. **Treat `3` as a failure:** something could not be rebuilt, so it was not tested.

## What it tries

- reading, changing and deleting other people's rows, including blind writes to rows it can't see
- creating rows in someone else's name
- changing your own `role`, `plan`, `credits` and similar columns
- views and `SECURITY DEFINER` functions that skip row level security
- policies that trust user-editable metadata
- public storage buckets and other people's files
- `service_role` and other secret keys written in the code

## What it can't tell you

- It uses a local Postgres with stand-ins for Supabase login and storage, not a copy of your hosted project.
- Changes made in the dashboard are invisible unless they are in your migration files.
- It only tests the `public` schema and `storage`.
- It does not cover business logic, payments, hosting or third-party services. A clean result is not a guarantee.

## How it compares

| | What it does | Difference |
|---|---|---|
| Supabase Security Advisor | finds missing or risky settings | doesn't know which rows you meant to share; run it as well |
| [Supabase RLS Tester](https://supabase.com/changelog/45233-feature-preview-rls-tester) (feature preview) | runs a query as any user and shows which policies applied | only `select` at launch, one query at a time |
| [pgTAP tests](https://supabase.com/docs/guides/database/postgres/testing-row-level-security) | keeps rules correct as the app changes | you write each expectation |
| Leak Rehearsal | tries reads and writes on every table with test rows | sees only what is in your migrations |

## Want someone to do it for you?

A reviewed and explained report is $99, or $249 with the fixes written and re-tested. [Details](https://leak-rehearsal.github.io/leak-rehearsal/) · [Ask for a review](https://github.com/leak-rehearsal/leak-rehearsal/issues/new?template=review.yml)

Only run this on projects you own or have permission to test. Built with help from AI tools. MIT licence.
