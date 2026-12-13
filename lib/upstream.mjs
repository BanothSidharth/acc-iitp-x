// Shared upstream logic for both entry points:
//   server.mjs            local dev server (node server.mjs)
//   api/v1/[...path].js   Vercel serverless function
//
// The ACC API authenticates with `Cookie: token=<jwt>` and sends no
// Access-Control-Allow-Origin, so the browser cannot call it directly. This
// module is the only place that talks upstream: GET-only, allowlisted paths.

export const UPSTREAM = 'https://acc.iitp.ac.in';

export const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// read-only endpoints the UI needs — nothing that writes, nothing auth-related
export const ALLOWED = [
  /^\/courses(\/|$)/,
  /^\/resources(\/|$)/,
  /^\/dashboard\/public\//,
  /^\/getuser\/me$/,
];

export const isAllowed = (sub) => ALLOWED.some((re) => re.test(sub));

/**
 * @param {{ sub: string, search?: string, token: string }} args
 *   sub     path after /api/v1, e.g. "/resources"
 *   search  query string including "?", e.g. "?courseId=92&page=1"
 * @returns {Promise<{ status: number, contentType: string, body: string }>}
 */
export async function fetchUpstream({ sub, search = '', token }) {
  if (!token) return { status: 400, contentType: 'application/json', body: json({ error: 'NO_TOKEN', message: 'Send the ACC token in the x-acc-token header.' }) };
  if (!isAllowed(sub)) return { status: 403, contentType: 'application/json', body: json({ error: 'PATH_NOT_ALLOWED', message: `Refusing to proxy ${sub}` }) };

  const target = `${UPSTREAM}/api/v1${sub}${search}`;
  try {
    const upstream = await fetch(target, {
      headers: {
        accept: 'application/json',
        cookie: `token=${token}`,
        referer: `${UPSTREAM}/dashboard/courses`,
        'user-agent': UA,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    const body = await upstream.text();
    return {
      status: upstream.status,
      contentType: upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      body,
    };
  } catch (err) {
    return {
      status: 502,
      contentType: 'application/json',
      body: json({ error: 'UPSTREAM_FAILED', message: String(err?.message || err) }),
    };
  }
}

const json = (o) => JSON.stringify(o);
