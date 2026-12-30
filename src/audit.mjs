import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SUPPORTED_EXT = new Set(['pgcrypto', 'uuid-ossp', 'citext', 'pg_trgm', 'plpgsql']);
const PRIVILEGED = /^(role|user_role|is_admin|admin|is_superuser|is_staff|plan|tier|subscription\w*|credits?|balance|is_paid|is_premium|is_pro|is_verified)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'audit']);
const q = (id) => `"${id.replaceAll('"', '""')}"`;

async function openDatabase(dir, config) {
  const db = await PGlite.create({ extensions: { pgcrypto, uuid_ossp, citext, pg_trgm } });
  const gaps = [];
  const failed = [];
  await db.exec(fs.readFileSync(path.join(HERE, 'platform.sql'), 'utf8'));
  if (config.legacyGrants !== false) await db.exec(fs.readFileSync(path.join(HERE, 'grants.sql'), 'utf8'));

  const searchPath = 'set search_path to "$user", public, extensions;';
  await db.exec(searchPath);

  const migrations = path.join(dir, 'supabase/migrations');
  for (const file of fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(path.join(migrations, file), 'utf8')
      .replace(/create\s+extension\s+(?:if\s+not\s+exists\s+)?"?([\w-]+)"?[^;]*;/gi, (stmt, name) => {
        if (SUPPORTED_EXT.has(name.toLowerCase())) return stmt;
        gaps.push(`Extension "${name}" (${file}) is not available in the test database, so features built on it were not tested.`);
        return '';
      });
    try {
      await db.exec(sql);
    } catch (e) {
      await db.exec('rollback');
      failed.push(file);
      gaps.push(`Migration ${file} did not apply (${e.message}). Anything it defines was NOT tested.`);
    }
    await db.exec(`reset all; reset role; ${searchPath}`);
  }
  await db.exec(fs.readFileSync(path.join(dir, 'audit/seed.sql'), 'utf8'));
  return { db, gaps, failed };
}

// Runs fn as an API role inside a transaction that is always rolled back.
async function as(db, who, fn) {
  const claims = who.id ? { sub: who.id, role: 'authenticated' } : { role: 'anon' };
  await db.exec('begin');
  try {
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await db.exec(`set local role ${who.id ? 'authenticated' : 'anon'}`);
    return { value: await fn() };
  } catch (e) {
    return { code: e.code ?? 'unknown', message: e.message };
  } finally {
    await db.exec('rollback');
  }
}

// A constraint error (class 23) means the row already got past privileges and row level security.
const passedPolicy = (r) => r.code?.startsWith('23');

async function describeTables(db, config) {
  const { rows } = await db.query(`
    select c.oid::int as oid, c.relname as name, c.relkind::text as kind, c.relrowsecurity as rls
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m') order by c.relname`);
  const links = (await db.query(`
    select k.conrelid::int as source, k.confrelid::int as target, a.attname as col, a.attnum::int as pos,
      k.confrelid = 'auth.users'::regclass as direct,
      exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisprimary and i.indkey::text = a.attnum::text) as is_pk
    from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
    where k.contype = 'f' and array_length(k.conkey, 1) = 1 order by k.conkey[1]`)).rows;
  // Tables whose primary key is itself a user id (profiles, public.users); a foreign key to one of them also names a user.
  const userTables = new Set(links.filter((l) => l.direct && l.is_pk).map((l) => l.source));
  for (const t of rows) t.owner = links.find((l) => l.source === t.oid && (l.direct || userTables.has(l.target)))?.col;
  for (const t of rows) {
    t.owner = config.owners?.[t.name] ?? t.owner;
    t.isTable = t.kind === 'r' || t.kind === 'p';
    t.columns = (await db.query(`
      select a.attname as name, a.atthasdef as has_default, a.attnotnull as not_null,
        (a.attgenerated <> '' or a.attidentity = 'a') as generated, ty.typcategory::text as category, ty.oid::int as type,
        exists (select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)) as pk,
        has_column_privilege('anon', a.attrelid, a.attnum, 'UPDATE') as anon_update,
        has_column_privilege('authenticated', a.attrelid, a.attnum, 'UPDATE') as user_update
      from pg_attribute a join pg_type ty on ty.oid = a.atttypid
      where a.attrelid = $1 and a.attnum > 0 and not a.attisdropped order by a.attnum`, [t.oid])).rows;
  }
  return rows;
}

const count = async (db, sql, params = []) => Number((await db.query(sql, params)).rows[0].n);

async function probeTable(db, t, ctx) {
  const { A, B, config, add, gaps, works } = ctx;
  const rel = `public.${q(t.name)}`;
  const total = await count(db, `select count(*) n from ${rel}`);
  if (!total) return gaps.push(`Table "${t.name}" has no test rows, so it was not tested.`);

  const isPublic = config.publicTables?.includes(t.name);
  const foreign = t.owner ? `${q(t.owner)}::text is distinct from '${B.id}'` : 'true';
  const own = t.owner ? await count(db, `select count(*) n from ${rel} where ${q(t.owner)}::text = '${B.id}'`) : 0;
  const people = [
    { who: { }, label: 'a visitor who is not logged in', short: 'Anyone on the internet', sev: 'critical', grant: 'anon_update', key: 'anon' },
    { who: B, label: 'a different logged-in user', short: 'Any logged-in user', sev: 'high', grant: 'user_update', key: 'user' },
  ];

  if (!isPublic) {
    for (const p of people) {
      const sql = `select count(*) n from ${rel} where ${foreign}`;
      const r = await as(db, p.who, () => count(db, sql));
      if (!(r.value > 0)) continue;
      if (p.key === 'user' && config.sharedTables?.includes(t.name)) break;
      if (t.owner) {
        add({ id: `read:${p.key}:${t.name}`, severity: p.sev, title: `${p.short} can read other people's rows in "${t.name}"`,
          proof: `As ${p.label}: \`${sql}\` returned ${r.value} of ${total} rows.`, fix: readFix(t) });
      } else {
        add({ id: `read:${p.key}:${t.name}`, severity: 'review', title: `"${t.name}" is readable by ${p.key === 'anon' ? 'anyone' : 'every logged-in user'}. Is that intended?`,
          proof: `As ${p.label}: \`${sql}\` returned ${r.value} rows. The table has no owner column, so only you can say whether this is public data.`,
          fix: 'If it should be private, restrict its SELECT policy. If it is meant to be public, no change is needed.' });
      }
      break;
    }
  }

  if (t.isTable) {
    for (const p of people) {
      const cols = t.columns.filter((c) => c[p.grant] && !c.generated);
      const col = cols.find((c) => c.name !== t.owner && !c.pk) ?? cols[0];
      const hits = [];
      if (col) {
        const visible = `update ${rel} set ${q(col.name)} = ${q(col.name)} where ${foreign}`;
        const blindCol = cols.find((c) => c.name !== t.owner && !c.pk && (c.has_default || !c.not_null));
        const attempts = [[visible, 0], ...(blindCol ? [[`update ${rel} set ${q(blindCol.name)} = default`, own]] : [])];
        for (const [sql, mine] of attempts) {
          const r = await as(db, p.who, async () => (await db.query(sql)).affectedRows);
          if (r.value > mine) { hits.push(['change', sql, r.value - mine]); break; }
        }
      }
      const del = `delete from ${rel}`;
      const d = await as(db, p.who, async () => (await db.query(del)).affectedRows);
      if (d.value > own) hits.push(['delete', del, d.value - own]);
      if (!hits.length) continue;
      const verbs = hits.map((h) => h[0]).join(' and ');
      add({ id: `write:${p.key}:${t.name}`, severity: 'critical', title: `${p.short} can ${verbs} other people's rows in "${t.name}"`,
        proof: hits.map(([v, sql, n]) => `As ${p.label}: \`${sql}\` would ${v} ${n} row(s) belonging to someone else (rolled back).`).join('\n'), fix: writeFix(t) });
      break;
    }

    if (t.owner) {
      const sample = (await db.query(`select to_jsonb(x) j from ${rel} x where ${q(t.owner)}::text = $1 limit 1`, [A.id])).rows[0]?.j;
      if (sample) {
        const cols = t.columns.filter((c) => !c.generated && !(c.pk && c.has_default)).map((c) => q(c.name)).join(', ');
        const sql = `insert into ${rel} (${cols}) select ${cols} from jsonb_populate_record(null::${rel}, $1::jsonb)`;
        for (const p of people) {
          if (p.key === 'anon' && config.publicInserts?.includes(t.name)) continue;
          const r = await as(db, p.who, async () => (await db.query(sql, [JSON.stringify(sample)])).affectedRows);
          if (!(r.value > 0) && !passedPolicy(r)) continue;
          add({ id: `forge:${p.key}:${t.name}`, severity: 'high', title: `${p.short} can create "${t.name}" rows in someone else's name`,
            proof: `As ${p.label}: inserting a row whose \`${t.owner}\` is another user ${r.value ? 'succeeded (rolled back)' : `passed the security policy and was only stopped by a data constraint (${r.code})`}.`,
            fix: insertFix(t) });
          break;
        }
        const seen = await as(db, A, () => count(db, `select count(*) n from ${rel} where ${q(t.owner)}::text = '${A.id}'`));
        works.push({ table: t.name, ok: seen.value > 0 });
      }

      for (const c of t.columns.filter((c) => PRIVILEGED.test(c.name) && c.user_update && !c.generated)) {
        let next = c.category === 'N' ? `${q(c.name)} + 1000` : c.category === 'B' ? `not coalesce(${q(c.name)}, false)` : `'admin'`;
        if (c.category === 'E') {
          next = `(select e.enumlabel from pg_catalog.pg_enum e where e.enumtypid = ${c.type} and e.enumlabel <> ${q(c.name)}::text limit 1)::text::${(await db.query('select format_type($1, null) f', [c.type])).rows[0].f}`;
        }
        const before = (await db.query(`select ${q(c.name)}::text v from ${rel} where ${q(t.owner)}::text = $1`, [B.id])).rows[0]?.v;
        const sql = `update ${rel} set ${q(c.name)} = ${next} where ${q(t.owner)} = '${B.id}'`;
        const r = await as(db, B, async () => (await db.query(`${sql} returning ${q(c.name)}::text v`)).rows[0]?.v);
        if (r.value === undefined || r.value === before) continue;
        add({ id: `promote:${t.name}.${c.name}`, severity: 'critical', title: `Users can change their own "${c.name}" in "${t.name}"`,
          proof: `As an ordinary user: \`${sql}\` changed the value from \`${before}\` to \`${r.value}\` (rolled back).`, fix: promoteFix(t, c) });
      }
    }
  }
}

async function probeFunctions(db, { B, add }) {
  const { rows } = await db.query(`
    select p.oid::regprocedure::text as sig, p.proname as name, p.pronargs::int as args,
      has_function_privilege('anon', p.oid, 'EXECUTE') as anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') as usr
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prokind = 'f'
      and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1`);
  for (const f of rows.filter((f) => f.anon || f.usr)) {
    const who = f.anon ? 'anyone on the internet' : 'any logged-in user';
    const fix = `If only your server calls it:\n\n\`\`\`sql\nrevoke execute on function public.${f.sig} from public, anon, authenticated;\n\`\`\`\n\nOtherwise add an ownership check (\`auth.uid()\`) inside the function.`;
    if (f.args === 0) {
      const sql = `select * from public.${q(f.name)}()`;
      const r = await as(db, f.anon ? {} : B, async () => (await db.query(sql)).rows.length);
      if (r.value > 0) {
        add({ id: `rpc:${f.name}`, severity: 'high', title: `${who[0].toUpperCase() + who.slice(1)} can run "${f.name}", which ignores your security rules`,
          proof: `As ${f.anon ? 'a visitor who is not logged in' : 'an ordinary user'}: \`${sql}\` returned ${r.value} row(s). It is SECURITY DEFINER, so row level security does not apply inside it.`, fix });
        continue;
      }
    }
    add({ id: `rpc:${f.name}`, severity: 'review', title: `"${f.sig}" ignores your security rules and can be called by ${who}`,
      proof: 'It is SECURITY DEFINER and executable through the API. It was not proven exploitable; it needs a manual read.', fix });
  }
}

async function checkPolicies(db, add) {
  const { rows } = await db.query(`select tablename, policyname, coalesce(qual, '') || ' ' || coalesce(with_check, '') as body from pg_policies where schemaname in ('public', 'storage') order by 1, 2`);
  for (const p of rows.filter((p) => /user_meta_?data/.test(p.body))) {
    add({ id: `metadata:${p.tablename}:${p.policyname}`, severity: 'review', title: `Policy "${p.policyname}" on "${p.tablename}" trusts data that users can edit`,
      proof: `The policy reads user metadata: \`${p.body.trim()}\`. Any logged-in user can change their own user metadata with \`supabase.auth.updateUser()\`.`,
      fix: 'Keep roles in app metadata or in a table that users cannot write to, and check that instead.' });
  }
}

async function probeStorage(db, { A, B, config, add }) {
  const buckets = (await db.query('select id, public from storage.buckets order by id')).rows;
  for (const b of buckets) {
    if (config.publicBuckets?.includes(b.id)) continue;
    if (b.public) {
      add({ id: `bucket:${b.id}`, severity: 'high', title: `Storage bucket "${b.id}" is public`,
        proof: 'The bucket is flagged public. Files in a public bucket are served to anyone who has or guesses the URL, whatever the storage policies say.',
        fix: `\`\`\`sql\nupdate storage.buckets set public = false where id = '${b.id}';\n\`\`\`\n\nThen serve files with \`createSignedUrl()\`.` });
    }
    for (const [who, label] of [[{}, 'Anyone on the internet'], [B, 'Any logged-in user']]) {
      const r = await as(db, who, () => count(db, `select count(*) n from storage.objects where bucket_id = $1 and name like $2`, [b.id, `${A.id}/%`]));
      if (!(r.value > 0)) continue;
      add({ id: `files:${b.id}`, severity: 'high', title: `${label} can list and download other people's files in "${b.id}"`,
        proof: `${r.value} file(s) in another user's folder were visible.`,
        fix: `Limit the SELECT policy on \`storage.objects\` to \`bucket_id = '${b.id}' and (storage.foldername(name))[1] = auth.uid()::text\`.` });
      break;
    }
  }
}

function scanSource(dir, add) {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (SKIP_DIRS.has(e.name) ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]);
  const secret = (file, line, what, value) => add({
    id: `secret:${file}:${line}`, severity: 'critical', title: `${what} is written in ${file}`,
    proof: `${file}:${line} contains \`${value.slice(0, 6)}…\` (${value.length} characters, redacted).`,
    fix: 'Rotate this key now: removing it from the code is not enough, because it stays in git history and in every build already shipped. Then keep it only in server-side secrets.' });
  for (const full of walk(dir)) {
    const file = path.relative(dir, full);
    if (!/\.(m?[jt]sx?|json|env[\w.]*|html|vue|svelte|toml|ya?ml)$|(^|\/)\.env/.test(file) || fs.statSync(full).size > 2e6) continue;
    fs.readFileSync(full, 'utf8').split('\n').forEach((text, i) => {
      for (const jwt of text.match(/eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g) ?? []) {
        let role;
        try { role = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url')).role; } catch { continue; }
        if (role === 'service_role') secret(file, i + 1, 'The service_role key, which bypasses all security rules,', jwt);
      }
      for (const key of text.match(/\b(sb_secret_\w{10,}|sk_live_\w{10,}|sk-ant-[\w-]{20,}|sk-proj-[\w-]{20,})/g) ?? []) secret(file, i + 1, 'A secret key', key);
    });
  }
  const toml = path.join(dir, 'supabase/config.toml');
  if (!fs.existsSync(toml)) return;
  for (const [, name, body] of fs.readFileSync(toml, 'utf8').matchAll(/^\[functions\.([\w-]+)\]\n((?:(?!\[).*\n?)*)/gm)) {
    if (/^\s*verify_jwt\s*=\s*false/m.test(body)) {
      add({ id: `edge:${name}`, severity: 'review', title: `Edge function "${name}" accepts calls without login`,
        proof: `supabase/config.toml sets \`verify_jwt = false\` for it.`,
        fix: 'Correct for webhooks, as long as the function verifies the webhook signature. Otherwise set it to `true`.' });
    }
  }
}

const sqlBlock = (s) => `\`\`\`sql\n${s}\n\`\`\``;
const readFix = (t) => t.isTable
  ? `${t.rls ? 'Replace the current SELECT policy' : 'Row level security is switched off for this table'}:\n\n` + sqlBlock(
    `alter table public.${q(t.name)} enable row level security;\n${t.rls ? '-- first drop the existing permissive SELECT policy\n' : ''}create policy "read own ${t.name}" on public.${q(t.name)}\n  for select to authenticated using (auth.uid() = ${q(t.owner)});`)
  : t.kind === 'v'
    ? 'This is a view, and views skip the security rules of the tables behind them unless told otherwise:\n\n' + sqlBlock(`alter view public.${q(t.name)} set (security_invoker = true);`)
    : 'A materialized view cannot have security rules. Remove API access:\n\n' + sqlBlock(`revoke all on public.${q(t.name)} from anon, authenticated;`);
const writeFix = (t) => t.owner
  ? sqlBlock(`alter table public.${q(t.name)} enable row level security;\n-- drop any existing permissive UPDATE / DELETE policies first\ncreate policy "update own ${t.name}" on public.${q(t.name)}\n  for update to authenticated using (auth.uid() = ${q(t.owner)}) with check (auth.uid() = ${q(t.owner)});\ncreate policy "delete own ${t.name}" on public.${q(t.name)}\n  for delete to authenticated using (auth.uid() = ${q(t.owner)});`)
  : 'Enable row level security and allow writes only from your server or an admin role.';
const insertFix = (t) => sqlBlock(`-- drop the existing INSERT policy first\ncreate policy "insert own ${t.name}" on public.${q(t.name)}\n  for insert to authenticated with check (auth.uid() = ${q(t.owner)});`);
const promoteFix = (t, c) => {
  const safe = t.columns.filter((x) => !PRIVILEGED.test(x.name) && x.name !== t.owner && !x.pk && !x.generated).map((x) => q(x.name)).join(', ');
  return `A policy limits which rows a user can edit, not which columns. Grant only the safe columns (check this list before running it):\n\n` +
    sqlBlock(`revoke update on public.${q(t.name)} from anon, authenticated;\n${safe ? `grant update (${safe}) on public.${q(t.name)} to authenticated;` : ''}`) + `\n\nChange \`${c.name}\` only from your server.`;
};

export async function audit(dir) {
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'audit/audit.json'), 'utf8'));
  const { db, gaps, failed } = await openDatabase(dir, config);
  const findings = [];
  const works = [];
  const ctx = { A: { id: config.userA }, B: { id: config.userB }, config, gaps, works, add: (f) => findings.push(f) };
  try {
    const tables = await describeTables(db, config);
    const others = (await db.query(`select distinct n.nspname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r','p','v','m') and n.nspname not in ('public', 'auth', 'storage', 'extensions', 'information_schema') and n.nspname not like 'pg\\_%' order by 1`)).rows;
    for (const o of others) gaps.push(`Schema "${o.name}" was not tested. That only matters if it is listed under Exposed schemas in your API settings.`);
    for (const t of tables) await probeTable(db, t, ctx);
    await probeFunctions(db, ctx);
    await checkPolicies(db, ctx.add);
    await probeStorage(db, ctx);
    scanSource(dir, ctx.add);
    const order = ['critical', 'high', 'review'];
    findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
    const complete = failed.length === 0 && tables.length > 0;
    return { findings, gaps, works, complete, tables: tables.map((t) => t.name), legacyGrants: config.legacyGrants !== false };
  } finally {
    await db.close();
  }
}
