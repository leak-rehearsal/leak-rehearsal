const LABEL = { critical: 'Critical', high: 'High', review: 'Needs your decision' };

export function toMarkdown({ findings, gaps, works, tables, legacyGrants, complete }, name) {
  const n = (s) => findings.filter((f) => f.severity === s).length;
  const blocking = n('critical') + n('high');
  const broken = works.filter((w) => !w.ok).map((w) => w.table);
  const out = [`# Security review: ${name}`, '',
    ...(complete ? [] : ['**INCOMPLETE: this is not a clean bill of health.** Part of the database could not be rebuilt or had no tables to test. See the limits section.', '']),
    blocking ? `**Do not launch yet.** ${blocking} proven problem(s) let people reach data or actions they should not.`
      : '**No proven access problem was found** in the parts that were tested.', '',
    '| Critical | High | Needs your decision |', '|---|---|---|', `| ${n('critical')} | ${n('high')} | ${n('review')} |`, '',
    '## How this was tested', '',
    `Your database was rebuilt from your migration files on an isolated machine and filled with made-up users. ${tables.length} tables and views were then attacked as a stranger and as a second user. Your live database was never touched.`, ''];
  findings.forEach((f, i) => out.push(`## ${i + 1}. ${f.title}`, '', `**Severity:** ${LABEL[f.severity]}`, '', `**Proof**`, '', f.proof, '', '**Fix**', '', f.fix, ''));
  out.push('## Still works for the right people', '');
  const ok = works.filter((w) => w.ok).map((w) => `"${w.table}"`);
  if (ok.length) out.push(`Owners can read their own rows in ${ok.join(', ')}.`, '');
  if (broken.length) out.push(`Owners can NOT read their own rows in ${broken.map((t) => `"${t}"`).join(', ')}. This may be a bug.`, '');
  out.push('## Limits of this review', '',
    ...gaps.map((g) => `- ${g}`),
    legacyGrants ? '- Assumes the API roles have Supabase\'s older default access to every public table. Projects or tables created under the 2026 defaults may already be more closed than this.' : '- Assumes only the access that your migrations grant explicitly.',
    '- Changes made by hand in the dashboard are only covered if they are in the migration files.',
    '- The test database is a local Postgres with stand-ins for Supabase login and storage, not a copy of your hosted project.',
    '- This is not a penetration test or a guarantee. It does not cover business logic, payments, hosting or third-party services.', '');
  return out.join('\n');
}
