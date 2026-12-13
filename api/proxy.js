// Vercel serverless function: the ACC API proxy.
//
// A browser cannot set a Cookie header, and /api/v1/* sends no CORS headers, so
// the JSON calls have to be made server-side. This function is reached through a
// rewrite (see vercel.json) that turns
//
//     GET /api/v1/courses/my?x=1   ->   GET /api/proxy?__p=courses/my&x=1
//
// A plain function + rewrite is deliberate: a catch-all route file
// (api/v1/[...path].js) was not registered by Vercel's static build and returned
// 404s, while ordinary files in api/ work.
//
// Read-only, GET-only, allowlisted paths (see lib/upstream.mjs). The caller's
// token arrives in the x-acc-token header and is forwarded as a cookie; it is
// never logged or stored.

import { fetchUpstream } from '../lib/upstream.mjs';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
  }

  const sub = '/' + String(req.query?.__p || '').replace(/^\/+/, '');

  // rebuild the query string without our own routing parameter
  const url = new URL(req.url || '/', 'http://placeholder');
  url.searchParams.delete('__p');
  const search = url.searchParams.toString() ? `?${url.searchParams.toString()}` : '';

  const token = String(req.headers['x-acc-token'] || '').trim();
  const { status, contentType, body } = await fetchUpstream({ sub, search, token });

  res.status(status);
  res.setHeader('content-type', contentType);
  res.setHeader('cache-control', 'no-store');
  res.end(body);
}
