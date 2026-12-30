# Leak Rehearsal

Can a stranger read your Supabase app's data? Can one customer read another's?

Leak Rehearsal answers that by trying. It rebuilds your database in memory from your migration files, fills it with made-up users, then attacks it as a visitor who is not logged in and as a second ordinary customer. Every attack is rolled back, and your live project is never contacted.

[See a sample report](docs/sample-report.md) from a demo app with deliberate mistakes.

## Try it

Needs Node 22 or newer. No Docker, no Postgres install.

```sh
git clone https://github.com/leak-rehearsal/leak-rehearsal
cd leak-rehearsal
npm install
node src/cli.mjs demo/broken report.md   # finds 12 problems
node src/cli.mjs demo/fixed report.md    # finds none
```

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

Run Supabase's free Security Advisor too. It finds missing settings, while this checks what those settings actually let people do.

## Want someone to do it for you?

A reviewed and explained report is $99, or $249 with the fixes written and re-tested. [Details](https://leak-rehearsal.github.io/leak-rehearsal/) · [Ask for a review](https://github.com/leak-rehearsal/leak-rehearsal/issues/new?template=review.yml)

Only run this on projects you own or have permission to test. Built with help from AI tools. MIT licence.
