// Vercel serverless function: /api/v1/*  ->  https://acc.iitp.ac.in/api/v1/*
//
// Exists because a browser cannot set a Cookie header and the API sends no CORS
// headers. Read-only, GET-only, allowlisted paths (see lib/upstream.mjs).
//
// This is a root-level catch-all (`api/[...path].js`) rather than
// `api/v1/[...path].js`: Vercel registers the former reliably, while a catch-all
// nested one directory down was not routed and returned 404s.
//
//   GET /api/v1/courses/my
//   GET /api/v1/resources?courseId=92&page=1&limit=50
//
// The caller's token arrives in the x-acc-token header and is forwarded as a
// cookie. It is not logged and not stored.

import { fetchUpstream } from '../lib/upstream.mjs';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
  }

  const raw = req.query?.path;
  const seg = (Array.isArray(raw) ? raw : [String(raw || '')]).join('/').split('/').filter(Boolean);
  if (seg[0] === 'v1') seg.shift(); // /api/v1/... -> /api/...
  const sub = '/' + seg.join('/');

  const qs = (req.url || '').includes('?') ? '?' + req.url.split('?')[1] : '';
  const token = String(req.headers['x-acc-token'] || '').trim();

  const { status, contentType, body } = await fetchUpstream({ sub, search: qs, token });

  res.status(status);
  res.setHeader('content-type', contentType);
  res.setHeader('cache-control', 'no-store');
  res.end(body);
}
