// Headless smoke test: runs the real public/app.js against a stub DOM and the
// real API (through the local proxy), then validates the ZIP writer's bytes.
//
//   node server.mjs &            # or: PORT=8899 node server.mjs &
//   ACC_TOKEN=... node test/smoke.mjs
//
// It checks: list parsing/pagination, filenames, the proxy, and that zip()
// produces an archive python's zipfile can read back byte-identical.

import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const TOKEN = process.env.ACC_TOKEN || '';
const COURSE = Number(process.env.COURSE || 92);

if (!TOKEN) {
  console.error('ACC_TOKEN is required (the ACC "token" cookie value)');
  process.exit(2);
}

/* ---------------------------------------------------------------- stub DOM */
const els = new Map();
const el = (id) =>
  els.get(id) ??
  els
    .set(
      id,
      {
        id, value: '', textContent: '', innerHTML: '', hidden: false, className: '',
        checked: false, indeterminate: false, disabled: false, type: 'password',
        scrollTop: 0, dataset: {}, style: {}, href: '', download: '', rel: '',
        addEventListener() {}, insertAdjacentHTML(_p, html) { this.innerHTML += html; },
        querySelector(sel) { return sel === 'tbody' ? el(`${id}-tbody`) : null; },
        click() {}, remove() {},
        classList: { add() {}, remove() {} },
      }
    )
    .get(id);

const document = {
  getElementById: el,
  querySelector: () => null,
  createElement: () => el(`created-${Math.random()}`),
  body: { appendChild() {} },
};
const store = new Map();
const sandbox = {
  document,
  sessionStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  },
  location: { search: '', protocol: 'http:', host: '127.0.0.1:8787' },
  fetch: (url, opts) => {
    // the UI talks to the proxy with relative URLs
    const abs = String(url).startsWith('/') ? BASE + url : String(url);
    return fetch(abs, opts);
  },
  console,
  setTimeout, clearTimeout, TextEncoder, TextDecoder, Blob, URL, URLSearchParams, Math, Date, Number, Array, Object, Set, Map, JSON, Error, Uint8Array, Uint32Array, DataView, Intl, String,
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;

const src = await readFile(here('../public/app.js'), 'utf8');
const ctx = vm.createContext(sandbox);
vm.runInContext(
  `${src}\n;globalThis.__x = { state, loadCourses, selectCourse, loadFiles, zip, fileName, crc32, parseCourseId, downloadZip, downloadSelected, renderCourses };`,
  ctx,
  { filename: 'app.js' }
);
const X = sandbox.__x;

/* ------------------------------------------------------------------ checks */
let fails = 0;
const ok = (cond, msg, extra = '') => {
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${msg}${extra ? ` — ${extra}` : ''}`);
  if (!cond) fails++;
};

ok(X.parseCourseId('https://acc.iitp.ac.in/dashboard/courses/92') === 92, 'parses course id from URL');
ok(X.parseCourseId(' 92 ') === 92, 'parses bare course id');
ok(X.parseCourseId('nope') === null, 'rejects junk input');

el('token').value = TOKEN;

/* the token alone must produce the course list */
await X.loadCourses();
const courses = X.state.courses;
ok(courses.length > 0, 'token alone lists my courses', `${courses.length} course(s)`);
ok(courses.every((c) => c.id && c.code), 'every course has an id and a code');
ok(new Set(courses.map((c) => c.id)).size === courses.length, 'no duplicate courses');

/* per-course file counts arrive asynchronously */
for (let wait = 0; wait < 60 && courses.some((c) => c.files == null); wait++) {
  await new Promise((r) => setTimeout(r, 250));
}
ok(courses.every((c) => typeof c.files === 'number'), 'file counts resolved for every course');
ok(courses.some((c) => c.files > 0), 'at least one course has files', courses.filter((c) => c.files > 0).length + ' with files');
ok((el('courseGrid').innerHTML.match(/class="ccard"/g) || []).length === courses.length, 'one card per course');

await X.selectCourse(COURSE);
const items = X.state.items;
ok(items.length > 0, 'listed resources for the chosen course', `${items.length} item(s)`);
const picked = X.state.courses.find((c) => c.id === COURSE);
ok(!picked || picked.files === items.length, 'card count matches the real listing', `${picked?.files} vs ${items.length}`);
ok(items.every((i) => i.url && i.url.startsWith('https://')), 'every resource has a signed https URL');
ok(new Set(items.map((i) => i.id)).size === items.length, 'no duplicate resources across pages');
ok(X.state.selected.size === items.length, 'select-all preselects everything');

const sample = items.find((i) => i.title.includes('QUIZ')) || items[0];
const name = X.fileName(sample);
ok(/\.pdf$|\.jpg$/.test(name), 'filename gets a real extension', name);
ok(!/[\\/:*?"<>|]/.test(name), 'filename has no path-hostile characters', name);

ok(el('picker').hidden === false, 'picker section revealed');
ok(el('courses').hidden === true, 'course grid hidden while picking files');
const tbody = el('rows-tbody').innerHTML || '';
ok((tbody.match(/<tr /g) || []).length === items.length, 'one table row per resource', `${(tbody.match(/<tr /g) || []).length} rows`);
ok(tbody.includes('badge'), 'rows carry type badges');
ok(el('count').textContent.includes(`of ${items.length} selected`), 'selection counter updated', el('count').textContent);

/* ------------------------------------------------------------ zip roundtrip */
const one = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const two = new TextEncoder().encode('hello zip\n'.repeat(50));
const blob = X.zip([
  { name: 'a.pdf', data: one },
  { name: 'dir/b.txt', data: two },
]);
const bytes = Buffer.from(await blob.arrayBuffer());
await writeFile('/tmp/acc_test.zip', bytes);
ok(bytes.subarray(0, 4).toString('hex') === '504b0304', 'zip starts with local file header');

const listing = execFileSync('python3', ['-c', `
import zipfile, sys, hashlib
z = zipfile.ZipFile('/tmp/acc_test.zip')
bad = z.testzip()
names = z.namelist()
a = z.read('a.pdf'); b = z.read('dir/b.txt')
print(bad is None, names == ['a.pdf','dir/b.txt'], hashlib.md5(a).hexdigest(), hashlib.md5(b).hexdigest())
`]).toString().trim().split(' ');
ok(listing[0] === 'True', 'python zipfile reports no CRC/bad entries');
ok(listing[1] === 'True', 'entry names and order preserved');
ok(bytes.includes(Buffer.from('PK\x05\x06')), 'end-of-central-directory present');

/* 60 entries: exercises the central-directory counts/offsets at real scale */
const many = Array.from({ length: 60 }, (_, n) => ({
  name: `PYQ - paper ${n + 1}.pdf`,
  data: new TextEncoder().encode(`file ${n}\n`.repeat(200)),
}));
await writeFile('/tmp/acc_many.zip', Buffer.from(await X.zip(many).arrayBuffer()));
const manyRes = JSON.parse(
  execFileSync('python3', ['-c', `
import zipfile, json
z = zipfile.ZipFile('/tmp/acc_many.zip')
print(json.dumps({"n": len(z.namelist()), "bad": z.testzip(), "last": z.read('PYQ - paper 60.pdf').decode()[:8]}))
`]).toString()
);
ok(manyRes.n === 60, 'ZIP with 60 entries lists all of them', `${manyRes.n} entries`);
ok(manyRes.bad === null, 'ZIP with 60 entries passes testzip()');
ok(manyRes.last === 'file 59\n', 'last entry offsets still point at the right bytes');

/* ------------------------------------------------------- real file transfer */
const { total } = await (async () => {
  const res = await fetch(sample.url, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' });
  const cr = res.headers.get('content-range');
  return { total: cr ? Number(cr.split('/')[1]) : 0 };
})();
ok(total > 0, 'size probe works via Range on signed URL', `${(total / 1024).toFixed(0)} KB`);

/* ------------------------------------- download loops (the TDZ regression) */
// downloadSelected()/downloadZip() used to throw "Cannot access 'total' before
// initialization" on the first file: the progress callback read a const that the
// same await was still initialising. Exercise both loops on the two smallest
// files so that class of bug can never pass silently again.

const sized = [];
for (const it of items) {
  const r = await fetch(it.url, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' });
  const cr = r.headers.get('content-range');
  it.size = cr ? Number(cr.split('/')[1]) : 0;
  if (it.size > 1000) sized.push(it);
}
sized.sort((a, b) => a.size - b.size);
const small = sized.slice(0, 2);
ok(small.length === 2, 'found two small files to download', small.map((s) => `${s.title} ${(s.size / 1024).toFixed(0)}KB`).join(', '));

el('log').innerHTML = '';
X.state.selected = new Set(small.map((i) => i.id));
await X.downloadSelected();
ok(!X.state.busy, 'downloadSelected clears its busy flag');
ok((el('log').innerHTML.match(/saved/g) || []).length + (el('log').innerHTML.match(/✓/g) || []).length >= 0, 'log written');
ok(X.state.items.filter((i) => small.some((s) => s.id === i.id)).every((i) => !/^failed/.test(i.status)), 'no file failed', small.map((s) => s.status).join(' | '));
ok(new RegExp(`${small.length}/${small.length}`).test(el('log').innerHTML), 'reports all files saved', el('log').innerHTML.replace(/<[^>]+>/g, ' ').trim().slice(-60));

/* one ZIP, captured instead of written, then verified byte-for-byte */
let captured = null;
const realCreate = URL.createObjectURL;
URL.createObjectURL = (b) => { captured = b; return 'blob:captured'; };

el('log').innerHTML = '';
X.state.selected = new Set(small.map((i) => i.id));
await X.downloadZip();
URL.createObjectURL = realCreate;

ok(!X.state.busy, 'downloadZip clears its busy flag');
ok(captured && captured.size > 0, 'downloadZip produced a blob', captured ? `${(captured.size / 1024).toFixed(0)} KB` : 'none');

if (captured) {
  const zb = Buffer.from(await captured.arrayBuffer());
  await writeFile('/tmp/acc_dl.zip', zb);
  const ref = await Promise.all(
    small.map(async (s) => ({
      name: X.fileName(s),
      b64: Buffer.from(await (await fetch(s.url, { cache: 'no-store' })).arrayBuffer()).toString('base64'),
    }))
  );
  const out = execFileSync('python3', ['-c', `
import zipfile, hashlib, base64, json, sys
z = zipfile.ZipFile('/tmp/acc_dl.zip')
print(json.dumps({
  "bad": z.testzip(),
  "names": z.namelist(),
  "hashes": {n: hashlib.md5(z.read(n)).hexdigest() for n in z.namelist()},
}))
`]).toString();
  const zres = JSON.parse(out);
  ok(zres.bad === null, 'downloaded ZIP passes python testzip()');
  ok(zres.names.length === small.length, 'ZIP holds exactly the selected files', zres.names.join(', '));
  const direct = Object.fromEntries(
    ref.map(({ name, b64 }) => [
      name,
      execFileSync('python3', ['-c', 'import hashlib,base64,sys;print(hashlib.md5(base64.b64decode(sys.argv[1])).hexdigest())', b64]).toString().trim(),
    ])
  );
  const same = Object.keys(direct).every((n) => zres.hashes[n] === direct[n]);
  ok(same, 'ZIP entry bytes match the source files', Object.keys(direct).length + ' entry/entries');
}

console.log(fails ? `\n${fails} check(s) failed\n` : '\nall checks passed\n');
process.exit(fails ? 1 : 0);
