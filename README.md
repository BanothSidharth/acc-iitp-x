# ACC course files — bulk downloader

A small local web app: paste your ACC IIT Patna session token, and it lists every
course you are enrolled in. Pick one, tick the files, download them one by one or
as a single ZIP — with live progress.

![flow: connect → pick → download](public/index.html)

```
node server.mjs      →  http://127.0.0.1:8787
```

No dependencies, no build step, no `npm install`. Node 18+ (developed on Node 26).

## Why it needs a tiny server

Two browser rules make a purely static page impossible here:

| Problem | Consequence |
| --- | --- |
| JS cannot set a `Cookie` request header, and `/api/v1/*` only accepts `Cookie: token=<jwt>` | the browser cannot call the API with your token itself |
| `/api/v1/*` replies **without** `Access-Control-Allow-Origin` | a page on `localhost` cannot read the response cross-origin either |

So `server.mjs` serves the UI and forwards just the read-only JSON calls
(`/api/v1/courses/*`, `/api/v1/courses/my`, `/api/v1/resources*`,
`/api/v1/dashboard/public/*`, `/api/v1/getuser/me`),
adding the cookie server-side. Everything else — the file bytes — the browser
fetches **directly** from the signed `/media/` URLs, which *are* CORS-open
(`Access-Control-Allow-Origin` is reflected, `Content-Range` exposed) and need
no cookie at all. Your files never pass through this process.

## Using it

1. `node server.mjs`, open <http://127.0.0.1:8787>.
2. Paste the token: DevTools → **Application** → **Cookies** → `https://acc.iitp.ac.in` →
   the cookie named `token`. (Or Network → any `/api/v1/…` request → `Cookie: token=…`.)
3. **Load my courses** — the token identifies the account, so the course list comes straight
   from `GET /api/v1/courses/my`; each card shows its code, instructor, credits and file count.
4. Pick a course → tick what you want (filter chips by PYQ / lecture slides / tutorials / books).
5. **Download selected** saves each file separately; **Download as ZIP** builds one archive locally.

If a course is missing from the list (you are not enrolled / it is an admin-only course),
"Course missing? Open it by link" takes a `/dashboard/courses/<id>` URL instead.

The token lives in `sessionStorage` for this tab only — not in `localStorage`,
not in a cookie of this app, never written to disk.

## Details worth knowing

- **Sizes** aren't in the JSON, so each row is measured with a one-byte `Range`
  request (six in parallel) reading `Content-Range`.
- **Signed URLs expire** about an hour after the listing is fetched. If a download
  starts returning 403, hit *Fetch files* again.
- **The ZIP is store-only** (no deflate): PDFs barely compress, and this keeps the
  writer ~70 lines with no dependencies. It is built in memory, so it refuses to
  start above ~1.6 GB and asks you to use per-file downloads instead.
- **Token lifetime** is ~48 h from login; signing out of ACC revokes it.
- Nothing is proxied for writing: `POST`/`PUT`/`DELETE` are refused, and the
  allowlist blocks paths like `/auth/login`.

## Deploy (Vercel)

The local `server.mjs` and the deployed `api/v1/[...path].js` share
`lib/upstream.mjs`, so behaviour is identical — only the entry point differs.

```bash
VERCEL_TOKEN=... node tools/deploy.mjs            # REST API, no CLI install
# or: import github.com/BanothSidharth/acc-iitp-x in the Vercel dashboard
```

`vercel.json` pins `outputDirectory: public` (static UI) and `regions: ["bom1"]`
(Mumbai, next to the upstream). The project is named `acc-iitp-x`, which is what
produces `acc-iitp-x.vercel.app`.

A public deployment is a public convenience, not a public credential: every
visitor still needs their own token, which is forwarded to IITP and never stored
or logged. It does mean anyone can use the function as a read-only proxy to the
allowlisted endpoints, so keep the allowlist narrow.

## Tests

```bash
node server.mjs &
ACC_TOKEN='<jwt>' node test/smoke.mjs     # browser flow via the dev server
ACC_TOKEN='<jwt>' node test/handler.mjs   # the Vercel function, mocked req/res
```

The harness runs the real `public/app.js` against a stub DOM and the live API
through the proxy, then checks the ZIP bytes with Python's `zipfile`
(`testzip()` + byte-identical contents). It verifies: token→course list, per-course counts,
id parsing, listing and pagination, dedupe, filenames, row rendering, size probing,
both download loops, and ZIP structure/contents.

## Endpoints used

| Call | Why |
| --- | --- |
| `GET /api/v1/courses/my` | the course picker |
| `GET /api/v1/dashboard/public/resource-count/{id}` | "55 files" on each card |
| `GET /api/v1/getuser/me` | shows whose token this is |
| `GET /api/v1/courses/{id}` | course code/name for the header |
| `GET /api/v1/resources?courseId={id}&page=&limit=` | the file list |
| `GET /media/…?X-Amz-…` (signed, no cookie) | the file bytes |

## Files

```
lib/upstream.mjs      allowlist + upstream call, shared by both entry points
server.mjs            local dev: static files + /api/v1/* proxy (Node stdlib)
api/proxy.js          same proxy as a Vercel function
vercel.json           outputDirectory public, region bom1, /api/v1 -> proxy rewrite
public/index.html     UI
public/app.js         listing, selection, downloads, ZIP writer
public/styles.css     styles
test/smoke.mjs        headless end-to-end checks (browser flow, via dev server)
test/handler.mjs      the Vercel function, mocked req/res, against the live API
tools/deploy.mjs      deploy through the Vercel REST API (no CLI install)
```

### Why a rewrite instead of a catch-all route

`api/v1/[...path].js` looks like the natural shape, but Vercel's static build did
not register that route — `/api/v1/courses/my` returned 404 while a plain
`api/ping.js` worked. So the URL is rewritten to a normal function instead:

```json
{ "source": "/api/v1/:path*", "destination": "/api/proxy?__p=:path*" }
```

`api/proxy.js` reads `__p` for the upstream path and rebuilds the query string
without it. Verified live: `/api/v1/resources?courseId=91&page=2` returns the
second page of 35 items.
