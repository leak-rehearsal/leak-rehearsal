#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { audit } from './audit.mjs';
import { toMarkdown } from './report.mjs';

// Node can deadlock when V8's Maglev compiler triggers a GC as the event loop drains:
// https://github.com/nodejs/node/issues/54918
v8.setFlagsFromString('--no-maglev');

const [dir, out] = process.argv.slice(2);
if (!dir) {
  console.error('usage: node src/cli.mjs <project-dir> [report.md]');
  process.exit(2);
}
const result = await audit(path.resolve(dir));
const md = toMarkdown(result, path.basename(path.resolve(dir)));
if (out) fs.writeFileSync(out, md); else console.log(md);
for (const f of result.findings) console.error(`${f.severity.padEnd(8)} ${f.id}`);
if (!result.complete) {
  console.error('INCOMPLETE: see the limits section of the report');
  process.exit(3);
}
process.exit(result.findings.some((f) => f.severity !== 'review') ? 1 : 0);
