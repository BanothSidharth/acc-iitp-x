// ACC IIT Patna course-file downloader — local dev server.
//
// Why a server at all? Two browser limits make a pure static page impossible:
//   1. JS cannot set a `Cookie` header, and the API only accepts `Cookie: token=<jwt>`.
//   2. /api/v1/* answers without Access-Control-Allow-Origin, so a page on
//      localhost cannot read it cross-origin.
// So this process forwards the JSON calls (adding the cookie server-side) and
// serves the UI. File bytes are fetched by the browser straight from the signed
// /media/ URLs, which *are* CORS-open and need no cookie.
//
// On Vercel the same job is done by api/v1/[...path].js; both share lib/upstream.mjs.
//
//   node server.mjs          -> http://127.0.0.1:8787

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchUpstream } from './lib/upstream.mjs';

const ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
};

async function proxy(req, res, pathname, search) {
  const token = String(req.headers['x-acc-token'] || '').trim();
  const sub = pathname.replace(/^\/api\/v1/, '');
  const { status, contentType, body } = await fetchUpstream({ sub, search, token });
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
  const who = status === 401 ? ' (bad or expired token)' : '';
  console.log(`  proxy ${status} ${sub}${search}${who}`);
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = normalize(join(ROOT, rel));
  if (!file.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep) && file !== join(ROOT, 'index.html')) {
    return json(res, 403, { error: 'FORBIDDEN' });
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    res.end(body);
  } catch {
    json(res, 404, { error: 'NOT_FOUND', message: `No such file: ${rel}` });
  }
}

const server = createServer(async (req, res) => {
  const { pathname, search } = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  if (pathname === '/healthz') return json(res, 200, { ok: true });
  if (pathname.startsWith('/api/v1/')) return proxy(req, res, pathname, search);
  return serveStatic(res, pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`\n  ACC downloader  ->  http://${HOST}:${PORT}\n`);
  console.log(`  serving ${ROOT}`);
  console.log('  proxying https://acc.iitp.ac.in/api/v1/* (read-only: courses, resources)\n');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is busy. Try:  PORT=8899 node server.mjs\n`);
    process.exit(1);
  }
  throw err;
});
