import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { audit } from '../src/audit.mjs';
import { toMarkdown } from '../src/report.mjs';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const own = 'user_id uuid not null references auth.users(id)';
const crud = (t) => `alter table ${t} enable row level security; create policy p on ${t} for all using (auth.uid() = user_id) with check (auth.uid() = user_id);`;

async function run(sql, seed, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rls-'));
  fs.mkdirSync(path.join(dir, 'supabase/migrations'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'audit'));
  fs.writeFileSync(path.join(dir, 'supabase/migrations/1.sql'), sql);
  fs.writeFileSync(path.join(dir, 'audit/seed.sql'), `insert into auth.users (id, email) values ('${A}','a@example.com'),('${B}','b@example.com'); ${seed}`);
  fs.writeFileSync(path.join(dir, 'audit/audit.json'), JSON.stringify({ userA: A, userB: B, ...config }));
  try {
    const r = await audit(dir);
    return { ...r, ids: r.findings.map((f) => f.id).sort() };
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}
const both = (t, cols = '', vals = '') => `insert into ${t} (user_id${cols}) values ('${A}'${vals}),('${B}'${vals});`;

test('correct owner policies produce no findings', async () => {
  const r = await run(`create table t (id uuid primary key default gen_random_uuid(), ${own}, body text); ${crud('t')}`, both('t'));
  assert.deepEqual(r.ids, []);
  assert.deepEqual(r.works, [{ table: 't', ok: true }]);
});

test('RLS on with no policies is closed, and reported as unreadable by owners', async () => {
  const r = await run(`create table t (id serial primary key, ${own}); alter table t enable row level security;`, both('t'));
  assert.deepEqual(r.ids, []);
  assert.equal(r.works[0].ok, false);
});

test('rows that cannot be read but can be deleted or changed blind are caught', async () => {
  const r = await run(`create table t (id serial primary key, ${own}, body text); alter table t enable row level security;
    create policy d on t for delete using (true); create policy u on t for update using (true);`, both('t'));
  assert.ok(r.ids.includes('write:anon:t'), r.ids.join());
  assert.ok(!r.ids.some((i) => i.startsWith('read:')));
});

test('a trigger that protects the role column prevents a false alarm', async () => {
  const table = `create table t (id serial primary key, ${own}, role text default 'member'); ${crud('t')}`;
  const guard = `create function g() returns trigger language plpgsql as $$ begin new.role := old.role; return new; end $$; create trigger g before update on t for each row execute function g();`;
  assert.deepEqual((await run(table, both('t'))).ids, ['promote:t.role']);
  assert.deepEqual((await run(table + guard, both('t'))).ids, []);
});

test('enum and boolean privilege columns are caught', async () => {
  const r = await run(`create type app_role as enum ('user','admin'); create table t (id serial primary key, ${own}, role app_role default 'user', is_admin boolean default false); ${crud('t')}`, both('t'));
  assert.deepEqual(r.ids, ['promote:t.is_admin', 'promote:t.role']);
});

test('security definer helper used inside policies does not hide or invent a leak', async () => {
  const r = await run(`create table members (${own}, team int); create table docs (id serial primary key, ${own}, team int);
    create function in_team(t int) returns boolean language sql stable security definer as $$ select exists (select 1 from members where team = t and user_id = auth.uid()) $$;
    alter table members enable row level security; create policy m on members for select using (user_id = auth.uid());
    alter table docs enable row level security; create policy d on docs for select using (in_team(team));`,
  `insert into members values ('${A}',1),('${B}',2); insert into docs (user_id, team) values ('${A}',1),('${B}',2);`);
  assert.deepEqual(r.ids, ['rpc:in_team']);
  assert.equal(r.findings[0].severity, 'review');
});

test('policy that trusts user metadata is flagged', async () => {
  const r = await run(`create table t (id serial primary key, ${own}); alter table t enable row level security;
    create policy adm on t for select using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin' or auth.uid() = user_id);`, both('t'));
  assert.deepEqual(r.ids, ['metadata:t:adm']);
});

test('without legacy grants an ungranted table is closed even with RLS off', async () => {
  const sql = `create table t (id serial primary key, ${own});`;
  assert.deepEqual((await run(sql, both('t'), { legacyGrants: false })).ids, []);
  assert.ok((await run(sql, both('t'))).ids.includes('read:anon:t'));
});

test('ownership through a profile table is recognised', async () => {
  const r = await run(`create table profiles (id uuid primary key references auth.users(id)); alter table profiles enable row level security; create policy p on profiles for select using (id = auth.uid());
    create table posts (id serial primary key, author uuid not null references profiles(id), body text);`,
  `insert into profiles values ('${A}'),('${B}'); insert into posts (author) values ('${A}'),('${B}');`);
  assert.ok(r.ids.includes('read:anon:posts') && r.ids.includes('forge:anon:posts'), r.ids.join());
});

test('tables outside public are named as untested', async () => {
  const r = await run('create schema private; create table private.x (id int);', '');
  assert.ok(r.gaps.some((g) => g.includes('"private"')));
});

test('tables shared between logged-in users are not reported, but strangers still are', async () => {
  const table = (check) => `create table t (id serial primary key, ${own}); alter table t enable row level security; create policy p on t for select using (${check});`;
  const config = { sharedTables: ['t'] };
  assert.deepEqual((await run(table(`auth.role() = 'authenticated'`), both('t'), config)).ids, []);
  assert.deepEqual((await run(table('true'), both('t'), config)).ids, ['read:anon:t']);
});

test('what could not be tested is stated, not skipped silently', async () => {
  const r = await run(`create extension if not exists pg_net; create table empty (id serial primary key, ${own});`, '');
  assert.ok(r.gaps.some((g) => g.includes('pg_net')) && r.gaps.some((g) => g.includes('"empty"')));
  const broken = await run('create table x (id nonsense);', '');
  assert.ok(broken.gaps.some((g) => g.includes('did not apply')));
  assert.equal(broken.complete, false);
  assert.match(toMarkdown(broken, 'x'), /INCOMPLETE/);
});

test('demo app: every planted flaw is found, and the fixed copy is clean', async () => {
  const demo = (n) => audit(path.resolve(import.meta.dirname, '../demo', n));
  assert.deepEqual((await demo('broken')).findings.map((f) => f.id).sort(), [
    'bucket:passports', 'edge:send-receipt', 'forge:anon:invoices', 'forge:user:notes', 'promote:profiles.credits', 'promote:profiles.role',
    'read:anon:invoices', 'read:anon:order_summary', 'read:user:profiles', 'rpc:export_customers', 'secret:src/supabaseClient.ts:5', 'write:anon:invoices']);
  const fixed = await demo('fixed');
  assert.deepEqual(fixed.findings, []);
  assert.ok(fixed.works.every((w) => w.ok));
});

test('the SQL suggested in the report really closes the holes', async () => {
  const demo = path.resolve(import.meta.dirname, '../demo/broken');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rls-'));
  try {
    fs.cpSync(demo, dir, { recursive: true });
    const { findings } = await audit(dir);
    const drops = 'drop policy "profiles readable" on public.profiles; drop policy "insert notes" on public.notes;';
    const sql = findings.flatMap((f) => [...f.fix.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]));
    fs.writeFileSync(path.join(dir, 'supabase/migrations/002.sql'), [drops, ...new Set(sql)].join('\n'));
    const after = await audit(dir);
    assert.deepEqual(after.gaps, []);
    assert.deepEqual(after.findings.map((f) => f.id).sort(), ['edge:send-receipt', 'secret:src/supabaseClient.ts:5']);
    assert.ok(after.works.every((w) => w.ok));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
