// Tests the Vercel function handler (api/v1/[...path].js) without deploying:
// mock req/res, hit the real upstream, assert status + shape + allowlist.
//
//   ACC_TOKEN=... node test/handler.mjs

import handler from '../api/proxy.js';

const TOKEN = process.env.ACC_TOKEN || '';
if (!TOKEN) {
  console.error('ACC_TOKEN is required');
  process.exit(2);
}

function mockRes() {
  const r = { statusCode: 0, headers: {}, body: '' };
  r.status = (c) => { r.statusCode = c; return r; };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; return r; };
  r.end = (b) => { r.body = b ?? ''; return r; };
  r.json = (o) => { r.setHeader('content-type', 'application/json'); r.body = JSON.stringify(o); return r; };
  return r;
}

async function call(url, { token = TOKEN, method = 'GET' } = {}) {
  const u = new URL(url, 'https://acc-iitp-x.vercel.app');
  // what Vercel hands the function after the rewrite in vercel.json
  const sub = u.pathname.replace(/^\/api\/v1\/?/, '');
  const qs = new URLSearchParams(u.search);
  qs.set('__p', sub);
  const req = { method, url: `/api/proxy?${qs}`, query: Object.fromEntries(qs), headers: {} };
  if (token) req.headers['x-acc-token'] = token;
  const res = mockRes();
  await handler(req, res);
  return res;
}

let fails = 0;
const ok = (c, m, extra = '') => {
  console.log(`${c ? '  ok  ' : ' FAIL '} ${m}${extra ? ` — ${extra}` : ''}`);
  if (!c) fails++;
};

const my = await call('/api/v1/courses/my');
ok(my.statusCode === 200, 'GET /api/v1/courses/my -> 200', String(my.statusCode));
const parsed = JSON.parse(my.body);
const courses = Array.isArray(parsed.data) ? parsed.data : [];
ok(courses.length > 0, 'returns the enrolled course list', `${courses.length} courses`);
ok(my.headers['cache-control'] === 'no-store', 'response is not cacheable');

const res = await call('/api/v1/resources?courseId=92&page=1&limit=5');
ok(res.statusCode === 200, 'query string survives the catch-all route', String(res.statusCode));
ok(Array.isArray(JSON.parse(res.body).data), 'resources payload is an array');

const noTok = await call('/api/v1/courses/my', { token: '' });
ok(noTok.statusCode === 400, 'missing token -> 400', String(noTok.statusCode));

const badTok = await call('/api/v1/courses/my', { token: 'garbage' });
ok(badTok.statusCode === 401, 'bad token -> 401', String(badTok.statusCode));

const blocked = await call('/api/v1/auth/login');
ok(blocked.statusCode === 403, 'non-allowlisted path -> 403', String(blocked.statusCode));

const post = await call('/api/v1/courses/my', { method: 'POST' });
ok(post.statusCode === 405, 'POST -> 405', String(post.statusCode));

const missing = await call('/api/v1/resources?courseId=999999&limit=1');
ok(missing.statusCode >= 200, 'unknown course does not 5xx', String(missing.statusCode));

console.log(fails ? `\n${fails} check(s) failed\n` : '\nall checks passed\n');
process.exit(fails ? 1 : 0);
