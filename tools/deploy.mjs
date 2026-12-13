#!/usr/bin/env node
// Deploy this folder to Vercel with the REST API — no CLI install, no npm.
//
//   VERCEL_TOKEN=... node tools/deploy.mjs [--project acc-iitp-x] [--team team_xxx] [--dry-run]
//
// Note: this project is already connected to GitHub, so `git push` is the normal
// way to deploy. This script is the fallback when the Git link is unavailable.
//
// Why not `vercel deploy`? The CLI wants a global npm install; this only needs
// Node's fetch and a token from https://vercel.com/account/tokens.
//
// Files are uploaded inline (base64), which is fine for a project this small
// (~80 KB). .git, node_modules, .vercel and caches are skipped.

import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const API = 'https://api.vercel.com';
const TOKEN = process.env.VERCEL_TOKEN || '';
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const PROJECT = flag('project', 'acc-iitp-x');
const TEAM = flag('team', process.env.VERCEL_TEAM || '');
const q = TEAM ? `teamId=${TEAM}&` : '';
const DRY = args.includes('--dry-run');

const SKIP_DIRS = new Set(['.git', 'node_modules', '.vercel', '.npm-cache', '.DS_Store']);
const SKIP_FILES = [/\.log$/, /^\.env/, /^\.DS_Store$/];

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && SKIP_DIRS.has(entry.name)) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (!SKIP_FILES.some((re) => re.test(entry.name))) out.push(full);
  }
  return out;
}

const files = (await walk(ROOT)).map((full) => ({
  full,
  file: relative(ROOT, full).split(sep).join('/'),
}));

const payload = {
  name: PROJECT,
  target: 'production',
  files: await Promise.all(
    files.map(async ({ full, file }) => ({
      file,
      data: (await readFile(full)).toString('base64'),
    }))
  ),
  projectSettings: {
    framework: null,
    buildCommand: null,
    installCommand: null,
    outputDirectory: 'public',
    rootDirectory: null,
  },
  regions: ['bom1'],
};

console.log(`project : ${PROJECT}`);
console.log(`files   : ${files.length}`);
for (const { file } of files) console.log(`  · ${file}`);
console.log(`payload : ${(JSON.stringify(payload).length / 1024).toFixed(0)} KB\n`);

if (DRY) {
  console.log('dry run — not sending. Set VERCEL_TOKEN to deploy.');
  process.exit(0);
}
if (!TOKEN) {
  console.error('VERCEL_TOKEN is required. Create one at https://vercel.com/account/tokens');
  process.exit(2);
}

const post = await fetch(`${API}/v13/deployments?${q}forceNew=1&skipAutoDetectionConfirmation=1`, {
  method: 'POST',
  headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});

const created = await post.json();
if (!post.ok) {
  console.error(`deploy request failed (${post.status}):`);
  console.error(JSON.stringify(created, null, 2));
  process.exit(1);
}

const id = created.id;
console.log(`deployment ${id} queued (${created.url}) — waiting for READY…`);

let state = created.readyState;
for (let i = 0; i < 60 && !['READY', 'ERROR', 'CANCELED'].includes(state); i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const res = await fetch(`${API}/v13/deployments/${id}?${q}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  const d = await res.json();
  state = d.readyState;
  process.stdout.write(`\r  state: ${state}   `);
  if (state === 'READY') {
    console.log(`\n\n✓ https://${d.url}`);
    const aliases = (d.alias || []).map((a) => `https://${a}`);
    if (aliases.length) console.log(`  alias: ${aliases.join(', ')}`);
    if (d.errorMessage) console.log(`  note: ${d.errorMessage}`);
  }
  if (state === 'ERROR') {
    console.error(`\n\n✗ build failed: ${d.errorMessage || 'unknown error'}`);
    process.exit(1);
  }
}
if (state !== 'READY') {
  console.error(`\ntimed out in state ${state}`);
  process.exit(1);
}
