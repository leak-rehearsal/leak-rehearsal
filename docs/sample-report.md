# Sample security review: demo app

> This is a demo app built with deliberate mistakes to show what a report looks like. It is not a client's app.

**Do not launch yet.** 11 proven problem(s) let people reach data or actions they should not.

| Critical | High | Needs your decision |
|---|---|---|
| 6 | 5 | 1 |

## How this was tested

Your database was rebuilt from your migration files on an isolated machine and filled with made-up users. 6 tables and views were then attacked as a stranger and as a second user. Your live database was never touched.

## 1. Anyone on the internet can read other people's rows in "invoices"

**Severity:** Critical

**Proof**

As a visitor who is not logged in: `select count(*) n from public."invoices" where "user_id"::text is distinct from 'bbbbbbbb-0000-4000-8000-000000000002'` returned 1 of 2 rows.

**Fix**

Row level security is switched off for this table:

```sql
alter table public."invoices" enable row level security;
create policy "read own invoices" on public."invoices"
  for select to authenticated using (auth.uid() = "user_id");
```

## 2. Anyone on the internet can change and delete other people's rows in "invoices"

**Severity:** Critical

**Proof**

As a visitor who is not logged in: `update public."invoices" set "customer_email" = "customer_email" where "user_id"::text is distinct from 'bbbbbbbb-0000-4000-8000-000000000002'` would change 1 row(s) belonging to someone else (rolled back).
As a visitor who is not logged in: `delete from public."invoices"` would delete 1 row(s) belonging to someone else (rolled back).

**Fix**

```sql
alter table public."invoices" enable row level security;
-- drop any existing permissive UPDATE / DELETE policies first
create policy "update own invoices" on public."invoices"
  for update to authenticated using (auth.uid() = "user_id") with check (auth.uid() = "user_id");
create policy "delete own invoices" on public."invoices"
  for delete to authenticated using (auth.uid() = "user_id");
```

## 3. Anyone on the internet can read other people's rows in "order_summary"

**Severity:** Critical

**Proof**

As a visitor who is not logged in: `select count(*) n from public."order_summary" where "user_id"::text is distinct from 'bbbbbbbb-0000-4000-8000-000000000002'` returned 1 of 2 rows.

**Fix**

This is a view, and views skip the security rules of the tables behind them unless told otherwise:

```sql
alter view public."order_summary" set (security_invoker = true);
```

## 4. Users can change their own "role" in "profiles"

**Severity:** Critical

**Proof**

As an ordinary user: `update public."profiles" set "role" = 'admin' where "id" = 'bbbbbbbb-0000-4000-8000-000000000002'` changed the value from `member` to `admin` (rolled back).

**Fix**

A policy limits which rows a user can edit, not which columns. Grant only the safe columns (check this list before running it):

```sql
revoke update on public."profiles" from anon, authenticated;
grant update ("full_name", "phone") on public."profiles" to authenticated;
```

Change `role` only from your server.

## 5. Users can change their own "credits" in "profiles"

**Severity:** Critical

**Proof**

As an ordinary user: `update public."profiles" set "credits" = "credits" + 1000 where "id" = 'bbbbbbbb-0000-4000-8000-000000000002'` changed the value from `10` to `1010` (rolled back).

**Fix**

A policy limits which rows a user can edit, not which columns. Grant only the safe columns (check this list before running it):

```sql
revoke update on public."profiles" from anon, authenticated;
grant update ("full_name", "phone") on public."profiles" to authenticated;
```

Change `credits` only from your server.

## 6. The service_role key, which bypasses all security rules, is written in src/supabaseClient.ts

**Severity:** Critical

**Proof**

src/supabaseClient.ts:5 contains `eyJhbG…` (139 characters, redacted).

**Fix**

Rotate this key now: removing it from the code is not enough, because it stays in git history and in every build already shipped. Then keep it only in server-side secrets.

## 7. Anyone on the internet can create "invoices" rows in someone else's name

**Severity:** High

**Proof**

As a visitor who is not logged in: inserting a row whose `user_id` is another user succeeded (rolled back).

**Fix**

```sql
-- drop the existing INSERT policy first
create policy "insert own invoices" on public."invoices"
  for insert to authenticated with check (auth.uid() = "user_id");
```

## 8. Any logged-in user can create "notes" rows in someone else's name

**Severity:** High

**Proof**

As a different logged-in user: inserting a row whose `user_id` is another user succeeded (rolled back).

**Fix**

```sql
-- drop the existing INSERT policy first
create policy "insert own notes" on public."notes"
  for insert to authenticated with check (auth.uid() = "user_id");
```

## 9. Any logged-in user can read other people's rows in "profiles"

**Severity:** High

**Proof**

As a different logged-in user: `select count(*) n from public."profiles" where "id"::text is distinct from 'bbbbbbbb-0000-4000-8000-000000000002'` returned 1 of 2 rows.

**Fix**

Replace the current SELECT policy:

```sql
alter table public."profiles" enable row level security;
-- first drop the existing permissive SELECT policy
create policy "read own profiles" on public."profiles"
  for select to authenticated using (auth.uid() = "id");
```

## 10. Anyone on the internet can run "export_customers", which ignores your security rules

**Severity:** High

**Proof**

As a visitor who is not logged in: `select * from public."export_customers"()` returned 2 row(s). It is SECURITY DEFINER, so row level security does not apply inside it.

**Fix**

If only your server calls it:

```sql
revoke execute on function public.export_customers() from public, anon, authenticated;
```

Otherwise add an ownership check (`auth.uid()`) inside the function.

## 11. Storage bucket "passports" is public

**Severity:** High

**Proof**

The bucket is flagged public. Files in a public bucket are served to anyone who has or guesses the URL, whatever the storage policies say.

**Fix**

```sql
update storage.buckets set public = false where id = 'passports';
```

Then serve files with `createSignedUrl()`.

## 12. Edge function "send-receipt" accepts calls without login

**Severity:** Needs your decision

**Proof**

supabase/config.toml sets `verify_jwt = false` for it.

**Fix**

Correct for webhooks, as long as the function verifies the webhook signature. Otherwise set it to `true`.

## Still works for the right people

Owners can read their own rows in "invoices", "notes", "orders", "profiles".

## Limits of this review

- Assumes the API roles have Supabase's older default access to every public table. Projects or tables created under the 2026 defaults may already be more closed than this.
- Changes made by hand in the dashboard are only covered if they are in the migration files.
- The test database is a local Postgres with stand-ins for Supabase login and storage, not a copy of your hosted project.
- This is not a penetration test or a guarantee. It does not cover business logic, payments, hosting or third-party services.
