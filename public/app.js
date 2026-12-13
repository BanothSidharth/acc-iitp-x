/* ACC course files — bulk downloader (browser side).
 *
 * Flow: parse the course id from the URL, pull the resource list through the
 * local proxy (/api/v1/... -> server.mjs adds the token cookie), let the user
 * tick files, then fetch each file from its signed /media/ URL (CORS-open, no
 * cookie needed) and save it — or assemble everything into a ZIP locally.
 */

const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has('demo');

const state = {
  token: '',
  courseId: null,
  course: null,
  items: [],
  selected: new Set(),
  filter: 'ALL',
  busy: false,
  cancel: false,
  sizes: new Map(),
};

/* ------------------------------------------------------------------ utils */
const fmt = (n) => {
  if (!n && n !== 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
};

const safeName = (s, max = 110) =>
  (s || '')
    .replace(/[^\w\s.\-()&+]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/^[._\s]+|[._\s]+$/g, '');

const EXT = ['.pdf', '.jpeg', '.jpg', '.png', '.webp', '.docx', '.doc', '.zip', '.ppt', '.pptx', '.xlsx'];

const extOf = (it) => {
  const src = (it.filePath || it.fileURL || '').split('?')[0].toLowerCase();
  const hit = EXT.find((e) => src.endsWith(e));
  return hit === '.jpeg' ? '.jpg' : hit || '.pdf';
};

const fileName = (it) => {
  const stem = [it.resourceType, it.title].filter(Boolean).join(' - ') || `resource_${it.id}`;
  const base = safeName(stem) || `resource_${it.id}`;
  return base.toLowerCase().endsWith(extOf(it)) ? base : base + extOf(it);
};

const badge = (t) => `<span class="badge ${t || ''}">${(t || 'FILE').replace(/_/g, ' ')}</span>`;

function notice(kind, msg) {
  const el = $('notice');
  el.className = `notice ${kind}`;
  el.textContent = msg;
  el.hidden = !msg;
}

function log(line) {
  const el = $('log');
  el.hidden = false;
  el.insertAdjacentHTML('beforeend', `<div>${line}</div>`);
  el.scrollTop = el.scrollHeight;
}

function prog(pct, text) {
  $('progBox').hidden = false;
  $('bar').style.width = `${Math.max(0, Math.min(100, pct))}%`;
  if (text) $('progText').textContent = text;
}

/* ------------------------------------------------------------- course id */
function parseCourseId(raw) {
  const s = (raw || '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/courses\/(\d+)/) || s.match(/[?&]course(?:Id)?=(\d+)/);
  return m ? Number(m[1]) : null;
}

/* ---------------------------------------------------------------- proxy IO */
async function apiGet(path) {
  const res = await fetch(`/api/v1${path}`, { headers: { 'x-acc-token': state.token } });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 200) }; }
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const asList = (p) => {
  let n = p;
  for (let i = 0; i < 4; i++) {
    if (Array.isArray(n)) return n;
    if (!n || typeof n !== 'object') return [];
    n = n.data ?? n.resources ?? n.items ?? n.results ?? n.files;
  }
  return Array.isArray(n) ? n : [];
};

/* ------------------------------------------------------------- auth errors */
function explain(err) {
  if (err.status === 401)
    return 'The token was rejected (401). It is probably expired, or copied incompletely — grab the whole "token" cookie value and try again.';
  if (err.status === 400) return 'The local proxy did not receive a token.';
  return `Request failed: ${err.message}`;
}

/* ------------------------------------------------------------- my courses */
async function loadCourses() {
  const token = $('token').value.trim();
  if (!token) {
    notice('err', 'Paste your ACC token first — the cookie named "token".');
    $('token').focus();
    return;
  }

  state.token = token;
  sessionStorage.setItem('acc_token', token);

  const btn = $('load');
  btn.disabled = true;
  btn.textContent = 'Loading…';
  notice('info', 'Reading your enrolled courses from /courses/my…');

  try {
    const payload = await apiGet('/courses/my');
    const list = asList(payload);

    apiGet('/getuser/me')
      .then((me) => {
        const u = me.data || me;
        const who = u.displayName || u.name || u.email || '';
        if (who) $('whoami').textContent = who;
      })
      .catch(() => {});
    state.courses = list
      .map((c) => ({
        id: c.id,
        code: c.courseCode || c.code || '',
        name: c.name || c.title || '',
        instructor: c.instructor || '',
        credits: c.credits || '',
        files: null,
      }))
      .sort((a, b) => String(a.code).localeCompare(String(b.code)));

    if (!state.courses.length) {
      notice('info', 'This token sees no enrolled courses. If that looks wrong, open a course by link below.');
      $('courses').hidden = false;
      $('courseGrid').innerHTML = '';
      $('courseCount').textContent = '';
      return;
    }

    notice('ok', `${state.courses.length} course(s) on this account — pick one to see its files.`);
    $('courseCount').textContent = `${state.courses.length} enrolled`;
    $('picker').hidden = true;
    $('go').hidden = true;
    $('courses').hidden = false;
    renderCourses();
    loadCounts();
  } catch (err) {
    notice('err', explain(err));
    $('courses').hidden = true;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Load my courses';
  }
}

/* file counts per course, so the picker says what you are walking into */
async function loadCounts() {
  const queue = state.courses.filter((c) => c.files == null);
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const c = queue[cursor++];
      try {
        const payload = await apiGet(`/dashboard/public/resource-count/${c.id}`);
        const byType = payload.data || {};
        c.files = Object.values(byType).reduce((n, v) => n + (Number(v) || 0), 0);
        c.types = byType;
      } catch {
        c.files = -1; // unknown
      }
      updateCourseCard(c);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}

function courseCard(c) {
  const meta =
    c.files == null
      ? '<span class="dots">···</span>'
      : c.files < 0
        ? 'files unknown'
        : c.files === 0
          ? 'no files yet'
          : `<b>${c.files}</b> file${c.files === 1 ? '' : 's'}`;
  return `<button class="ccard" data-course="${c.id}" ${c.files === 0 ? 'data-empty="1"' : ''}>
      <span class="ccode">${escapeHtml(c.code || `course ${c.id}`)}</span>
      <span class="cname">${escapeHtml(c.name)}</span>
      ${c.instructor ? `<span class="cinstr">${escapeHtml(c.instructor)}</span>` : ''}
      <span class="cmeta">${meta}${c.credits ? ` · ${escapeHtml(c.credits)} credits` : ''}</span>
    </button>`;
}

function renderCourses() {
  $('courseGrid').innerHTML = state.courses.map(courseCard).join('');
}

function updateCourseCard(c) {
  const btn = document.querySelector(`.ccard[data-course="${c.id}"]`);
  if (!btn) return;
  const meta = btn.querySelector('.cmeta');
  if (!meta) return;
  const files =
    c.files == null
      ? '<span class="dots">···</span>'
      : c.files < 0
        ? 'files unknown'
        : c.files === 0
          ? 'no files yet'
          : `<b>${c.files}</b> file${c.files === 1 ? '' : 's'}`;
  meta.innerHTML = `${files}${c.credits ? ` · ${escapeHtml(c.credits)} credits` : ''}`;
}

async function selectCourse(id) {
  const c = state.courses.find((x) => x.id === id) || { id, code: '', name: '' };
  state.courseId = id;
  state.course = { id, code: c.code, name: c.name };
  sessionStorage.setItem('acc_course', String(id));

  $('courseTitle').textContent = [c.code, c.name].filter(Boolean).join(' · ') || `course ${id}`;
  $('courses').hidden = true;
  $('picker').hidden = false;
  $('go').hidden = true;
  $('log').innerHTML = '';
  $('log').hidden = true;
  $('progBox').hidden = true;
  await loadFiles(id);
}

/* ------------------------------------------------------------- file list */
async function loadFiles(id) {
  notice('info', 'Fetching the file list…');
  state.items = [];
  state.selected = new Set();
  render();

  try {
    const info = await apiGet(`/courses/${id}`);
    const meta = info.data?.course || info.data || info;
    if (!state.course?.code && meta) {
      state.course = { code: meta.courseCode || '', name: meta.name || meta.title || '', id };
      $('courseTitle').textContent = [state.course.code, state.course.name].filter(Boolean).join(' · ') || `course ${id}`;
    }

    const items = [];
    const seen = new Set();
    for (let page = 1; page <= 200; page++) {
      const payload = await apiGet(`/resources?courseId=${id}&page=${page}&limit=50`);
      const batch = asList(payload);
      if (!batch.length) break;
      let fresh = 0;
      for (const it of batch) {
        const key = it.id ?? it.fileURL ?? it.filePath;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(it);
        fresh++;
      }
      if (!fresh || batch.length < 50) break;
    }

    if (!items.length) {
      notice('info', 'This course has no files yet — try another one.');
      $('picker').hidden = true;
      $('go').hidden = true;
      return;
    }

    state.items = items.map((it) => ({
      id: it.id,
      title: it.title || it.name || it.fileName || `item ${it.id}`,
      type: it.resourceType || '',
      url: it.fileURL || it.fileUrl || it.url || '',
      path: it.filePath || '',
      size: null,
      status: '',
    }));
    state.selected = new Set(state.items.map((i) => i.id));
    state.filter = 'ALL';

    const c = state.courses.find((x) => x.id === id);
    if (c) c.files = state.items.length;

    notice('ok', `${state.items.length} file${state.items.length === 1 ? '' : 's'} in ${state.course.code || `course ${id}`} — all selected, untick what you do not want.`);
    $('picker').hidden = false;
    $('go').hidden = false;
    render();
    probeSizes();
  } catch (err) {
    notice('err', explain(err));
    $('picker').hidden = true;
    $('go').hidden = true;
  }
}

/* sizes are not in the JSON; ask the object store for 1 byte and read the total */
async function probeSizes() {
  const queue = state.items.filter((i) => i.size == null && i.url);
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const it = queue[cursor++];
      try {
        const res = await fetch(it.url, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' });
        const cr = res.headers.get('content-range');
        const total = cr ? Number(cr.split('/')[1]) : Number(res.headers.get('content-length')) || null;
        if (total) state.sizes.set(it.id, total);
        if (total) it.size = total;
      } catch { /* ignore, show — */ }
      renderFoot();
      updateRowSize(it);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}

function updateRowSize(it) {
  const cell = document.querySelector(`[data-size="${it.id}"]`);
  if (cell) cell.textContent = fmt(it.size);
  renderFoot();
}

/* ------------------------------------------------------------------ render */
function visible() {
  return state.items.filter((i) => state.filter === 'ALL' || i.type === state.filter);
}

function render() {
  const types = [...new Set(state.items.map((i) => i.type).filter(Boolean))].sort();
  $('filters').innerHTML = ['ALL', ...types]
    .map((t) => `<button class="chip ${state.filter === t ? 'on' : ''}" data-filter="${t}">${t === 'ALL' ? `All (${state.items.length})` : t.replace(/_/g, ' ')}</button>`)
    .join('');

  const rows = visible()
    .map(
      (it) => `
      <tr data-id="${it.id}" class="${state.selected.has(it.id) ? 'sel' : ''}">
        <td class="c-check"><input type="checkbox" data-check="${it.id}" ${state.selected.has(it.id) ? 'checked' : ''} /></td>
        <td>
          <span class="fname">${escapeHtml(it.title)}</span>
          <span class="fmeta">${escapeHtml(it.path || it.url.split('?')[0].split('/').pop() || '')}</span>
        </td>
        <td class="c-type">${badge(it.type)}</td>
        <td class="c-size"><span class="size" data-size="${it.id}">${fmt(it.size)}</span></td>
        <td class="c-status"><span class="st" data-st="${it.id}">${escapeHtml(it.status || '')}</span></td>
      </tr>`
    )
    .join('');

  $('rows').querySelector('tbody').innerHTML = rows;
  $('log').hidden = !$('log').textContent;
  renderFoot();
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderFoot() {
  const sel = state.items.filter((i) => state.selected.has(i.id));
  const known = sel.reduce((n, i) => n + (i.size || 0), 0);
  const unknown = sel.filter((i) => !i.size).length;
  const vis = visible();
  const allVis = vis.length > 0 && vis.every((i) => state.selected.has(i.id));

  $('count').textContent = `${sel.length} of ${state.items.length} selected`;
  $('all').checked = allVis;
  $('all').indeterminate = !allVis && vis.some((i) => state.selected.has(i.id));
  $('dlSelected').textContent = `Download selected${sel.length ? ` (${sel.length})` : ''}`;
  $('dlSelected').disabled = state.busy || !sel.length;
  $('dlZip').disabled = state.busy || !sel.length;
  $('estimate').textContent = sel.length
    ? `≈ ${fmt(known)}${unknown ? ` + ${unknown} of unknown size` : ''}`
    : '';
}

/* ------------------------------------------------------------------- setup */
function selectAll(on) {
  for (const it of visible()) {
    if (on) state.selected.add(it.id);
    else state.selected.delete(it.id);
  }
  render();
  renderCourses();
}

/* --------------------------------------------------------------- download */
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function getBlob(it, onProgress) {
  if (!it.url) throw new Error('no file URL on this resource');
  const res = await fetch(it.url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || it.size || 0;
  if (!res.body) return { blob: await res.blob(), total };

  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    if (state.cancel) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new Error('cancelled');
    }
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress?.(got, total);
  }
  return { blob: new Blob(chunks, { type: res.headers.get('content-type') || '' }), total: total || got };
}

function setStatus(id, text, cls = '') {
  const el = document.querySelector(`[data-st="${id}"]`);
  if (!el) return;
  el.className = `st ${cls}`;
  el.textContent = text;
}

async function downloadSelected() {
  const list = state.items.filter((i) => state.selected.has(i.id));
  if (!list.length || state.busy) return;

  state.busy = true;
  state.cancel = false;
  $('cancel').hidden = false;
  renderFoot();
  log(`<b>${list.length}</b> file(s) → separate downloads`);

  const grand = list.reduce((n, i) => n + (i.size || 0), 0);
  let doneBytes = 0;
  let ok = 0;
  let i = 0;

  for (const it of list) {
    i++;
    if (state.cancel) break;
    setStatus(it.id, 'downloading…', 'run');
    const base = doneBytes;
    try {
      // NB: the progress callback must use its own `t` argument — reading the
      // outer `total` here would hit the TDZ, since that const is only
      // initialised once this very await settles.
      const res = await getBlob(it, (got, t) => {
        const pct = grand ? ((base + got) / grand) * 100 : (i / list.length) * 100;
        prog(pct, `${i}/${list.length} · ${it.title} — ${fmt(got)}${t ? ` / ${fmt(t)}` : ''}`);
        setStatus(it.id, `${Math.round((got / (t || got || 1)) * 100)}%`, 'run');
      });
      const blob = res.blob;
      saveBlob(blob, fileName(it));
      doneBytes = base + (res.total || blob.size);
      setStatus(it.id, `saved · ${fmt(blob.size)}`, 'ok');
      ok++;
      await new Promise((r) => setTimeout(r, 350));
    } catch (err) {
      setStatus(it.id, err.message === 'cancelled' ? 'cancelled' : `failed (${err.message})`, 'err');
      log(`<span style="color:#dc2626">✗</span> ${escapeHtml(it.title)} — ${escapeHtml(err.message)}`);
      if (state.cancel) break;
    }
    renderFoot();
  }

  state.busy = false;
  $('cancel').hidden = true;
  renderFoot();
  prog(100, state.cancel ? 'cancelled' : `done — ${ok}/${list.length} saved`);
  log(`<b>${ok}/${list.length}</b> saved${state.cancel ? ' (cancelled)' : ''}.`);
  if (!state.cancel) setTimeout(() => { $('progBox').hidden = true; }, 2500);
}

/* --- minimal STORE-only ZIP writer (no deps, PDFs barely compress anyway) - */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function zip(entries) {
  const enc = new TextEncoder();
  const { time, date } = dosTime();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const size = data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x0800, true); // UTF-8 names
    dv.setUint16(8, 0, true); // store
    dv.setUint16(10, time, true);
    dv.setUint16(12, date, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, size, true);
    dv.setUint32(22, size, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    parts.push(local, data);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);

    offset += local.length + size;
  }

  const cdStart = offset;
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);

  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

async function downloadZip() {
  const list = state.items.filter((i) => state.selected.has(i.id));
  if (!list.length || state.busy) return;

  const total = list.reduce((n, i) => n + (i.size || 0), 0);
  if (total > 1.6e9) {
    notice('err', `That ZIP would be ${fmt(total)} — too big to build in browser memory. Use "Download selected" instead.`);
    return;
  }

  state.busy = true;
  state.cancel = false;
  $('cancel').hidden = false;
  renderFoot();
  log(`<b>${list.length}</b> file(s) → one ZIP (${fmt(total)})`);

  const entries = [];
  let doneBytes = 0;
  let i = 0;
  const sizes = new Map();
  const dupes = new Map();

  try {
    for (const it of list) {
      i++;
      if (state.cancel) throw new Error('cancelled');
      setStatus(it.id, 'fetching…', 'run');
      const base = doneBytes;
      // same TDZ trap as downloadSelected(): use the callback's own `t`
      const res = await getBlob(it, (got, t) => {
        const pct = total ? ((base + got) / total) * 100 : (i / list.length) * 100;
        prog(pct, `zipping ${i}/${list.length} · ${it.title} — ${fmt(got)}${t ? ` / ${fmt(t)}` : ''}`);
        setStatus(it.id, `${Math.round((got / (t || got || 1)) * 100)}%`, 'run');
      });
      const blob = res.blob;
      const t = res.total;
      const data = new Uint8Array(await blob.arrayBuffer());
      let name = fileName(it);
      if (dupes.has(name)) {
        const n = dupes.get(name) + 1;
        dupes.set(name, n);
        name = name.replace(/(\.[^.]+)$/, ` (${n})$1`);
      } else dupes.set(name, 1);
      entries.push({ name, data });
      sizes.set(it.id, data.length);
      doneBytes = base + (t || data.length);
      setStatus(it.id, `queued · ${fmt(data.length)}`, 'ok');
      renderFoot();
    }

    prog(100, `building ZIP with ${entries.length} file(s)…`);
    const blob = zip(entries);
    const stem = safeName([state.course?.code, state.course?.name].filter(Boolean).join(' ') || `course-${state.courseId}`) || `course-${state.courseId}`;
    saveBlob(blob, `${stem}.zip`);
    log(`<span style="color:#059669">✓</span> ${escapeHtml(`${stem}.zip`)} — ${fmt(blob.size)}`);
    prog(100, `done — ${stem}.zip (${fmt(blob.size)})`);
    notice('ok', `ZIP ready: ${stem}.zip — ${entries.length} files, ${fmt(blob.size)}.`);
  } catch (err) {
    if (err.message === 'cancelled') {
      prog(0, 'cancelled');
      log('cancelled.');
    } else {
      notice('err', `ZIP failed: ${err.message}`);
      log(`<span style="color:#dc2626">✗</span> ${escapeHtml(err.message)}`);
    }
  } finally {
    state.busy = false;
    $('cancel').hidden = true;
    renderFoot();
    if (!state.cancel) setTimeout(() => { $('progBox').hidden = true; }, 4000);
  }
}

/* ------------------------------------------------------------------- wiring */
$('load').addEventListener('click', loadCourses);
$('token').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadCourses(); });

$('courseGrid').addEventListener('click', (e) => {
  const card = e.target.closest('[data-course]');
  if (card) selectCourse(Number(card.dataset.course));
});

$('back').addEventListener('click', () => {
  $('picker').hidden = true;
  $('go').hidden = true;
  $('courses').hidden = state.courses.length === 0;
  notice('ok', `${state.courses.length} course(s) on this account — pick one to see its files.`);
  renderCourses();
});

$('openLink').addEventListener('click', () => {
  const id = parseCourseId($('courseLink').value);
  if (!id) return notice('err', 'Could not find a course id in that. Use a link like …/dashboard/courses/92, or just 92.');
  selectCourse(id);
});
$('courseLink').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('openLink').click();
});

$('eye').addEventListener('click', () => {
  const t = $('token');
  const show = t.type === 'password';
  t.type = show ? 'text' : 'password';
  $('eye').textContent = show ? 'hide' : 'show';
});

$('all').addEventListener('change', (e) => selectAll(e.target.checked));

$('filters').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-filter]');
  if (!btn) return;
  state.filter = btn.dataset.filter;
  render();
});

$('rows').addEventListener('change', (e) => {
  const box = e.target.closest('[data-check]');
  if (!box) return;
  const id = Number(box.dataset.check);
  if (box.checked) state.selected.add(id);
  else state.selected.delete(id);
  render();
});

$('dlSelected').addEventListener('click', downloadSelected);
$('dlZip').addEventListener('click', downloadZip);
$('cancel').addEventListener('click', () => {
  state.cancel = true;
  $('cancel').textContent = 'cancelling…';
  setTimeout(() => { $('cancel').textContent = 'cancel'; }, 1200);
});

$('ver').textContent = `course ${state.courseId ?? ''}`.trim();

/* restore the last token for this tab (session-scoped, never persisted to disk)
   and, if one is there, walk straight to the course list */
if (!DEMO) {
  const t = sessionStorage.getItem('acc_token');
  if (t) {
    $('token').value = t;
    loadCourses();
  }
}

/* ?demo — fake data so the layout can be inspected without credentials */
if (DEMO) {
  state.courses = [
    { id: 94, code: 'CS1201', name: 'Data Structure', instructor: 'Dr. Arijit Roy', credits: '4.5', files: 55 },
    { id: 92, code: 'MA1201', name: 'Probability Theory and Ordinary Differential Equation', instructor: 'Dr. A. K. Lal', credits: '4', files: 5 },
    { id: 91, code: 'CS1101', name: 'Introduction to Programming', instructor: 'Dr. Jimson Mathew', credits: '4.5', files: 85 },
    { id: 77, code: 'CE1101/CE1201', name: 'Engineering Graphics', instructor: '', credits: '2.5', files: 0 },
  ];
  $('courses').hidden = false;
  $('courseCount').textContent = '4 enrolled';
  state.courseId = 92;
  state.course = { code: 'MA1201', name: 'Probability Theory and Ordinary Differential Equation', id: 92 };
  const fake = [
    ['MA1201-QUIZ', 'PYQ', 1_339_229],
    ['Lecture 15-17', 'LECTURE_SLIDE', 272_384],
    ['Tutorial 5', 'TUTORIAL', 123_904],
    ['SL Ross Book pdf', 'BOOK', 139_247_616],
    ['Endsem 2026', 'PYQ', 122_880],
  ];
  state.items = fake.map(([t, ty, s], n) => ({
    id: n + 1, title: t, type: ty, url: 'about:blank', path: `resources/x-${n}.pdf`, size: s, status: '',
  }));
  state.items[2].status = 'saved · 121 KB';
  state.selected = new Set([1, 2, 4]);
  $('courseTitle').textContent = 'MA1201 · Probability Theory and Ordinary Differential Equation';
  $('picker').hidden = false;
  $('go').hidden = false;
  $('progBox').hidden = false;
  $('bar').style.width = '62%';
  $('progText').textContent = '4/5 · Lecture 15-17 — 170 KB / 266 KB';
  $('log').hidden = false;
  $('log').innerHTML = '<div>✓ MA1201-QUIZ — 1.3 MB</div><div>✓ Tutorial 5 — 121 KB</div>';
  render();
  renderCourses();
}
