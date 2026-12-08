// The page someone with no account opens from an upload link, to send
// survey footage to the team that asked for it. Kept apart from the app (it is
// put on the web on its own, see docs/upload-page.md), so it imports nothing.
//
// The link is  <page>#<link id>. The page shows who is asking, then takes the
// sender's name and the 8-character code they were given. A right code lets
// them add jobs (5 GB in all): each folder, or each batch of videos, dropped or
// chosen becomes a job of its own, shown as a section that opens and closes,
// with its job number at the top: read from the folder or file name where it
// starts with one (as the office's own folders do: "12345 High Street"), else
// typed. A folder holding several job folders becomes one job each. They go up in 6 MB pieces straight to the
// team's private footage store, carrying on if the connection drops. When all
// are up, sending is finished and the code is used up. Everything it may do is
// decided by the database (supabase/upload-links.sql), not by this page.
//
// startUploadPage(root, { url, key, linkId, fetch, store }) draws the page into
// root. fetch and store (localStorage) can be swapped for the tests.

const PIECE = 6 * 1024 * 1024; // the store takes pieces of exactly 6 MB
const KINDS = ['mp4', 'm4v', 'mov', 'avi', 'mpg', 'mpeg', 'wmv', 'mkv', 'webm', 'asf', 'vob', 'mts', 'm2ts', 'ts', '3gp'];
const TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', avi: 'video/x-msvideo', mpg: 'video/mpeg', mpeg: 'video/mpeg', wmv: 'video/x-ms-wmv', mkv: 'video/x-matroska' };
const extOf = (name) => (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
export const okKind = (name) => KINDS.includes(extOf(name));
export const showSize = (n) => (n >= 1024 ** 3 ? `${+(n / 1024 ** 3).toFixed(2)} GB` : n >= 1024 ** 2 ? `${Math.max(1, Math.round(n / 1024 ** 2))} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const cleanCode = (t) => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const showCode = (c) => (c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c);
const b64 = (t) => btoa(unescape(encodeURIComponent(t)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The job number in a video's folder or file name: a number of 3 or more
// digits at the start ("12345 High St", "Job 12345", "J12345 MH1-MH2.mp4"),
// nearest folder first, then the file name. Dates and camera time stamps at
// the start of a name are not job numbers. Gives '' when none.
const JOB = /^\s*(?:job\s*(?:no\.?|number)?|j)?\s*[:#.-]?\s*(\d{3,})(?!\d)/i;
const DATED = /^\s*(\d{4}[-_. ]\d{1,2}[-_. ]\d{1,2}|\d{1,2}[-_. ]\d{1,2}[-_. ]\d{2,4}|(19|20)\d{2}[01]\d[0-3]\d)/;
export function jobFromPath(rel) {
  const parts = String(rel || '').split('/').filter(Boolean);
  const name = (parts.pop() || '').replace(/\.[^.]+$/, '');
  for (const seg of [...parts.reverse(), name]) {
    const m = seg.match(JOB);
    if (m && !DATED.test(seg)) return m[1];
  }
  return '';
}

// a small element maker: h('p.note', 'text'), h('input', { type: 'text' })
function h(spec, ...kids) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  if (kids[0] && typeof kids[0] === 'object' && !(kids[0] instanceof Node) && !Array.isArray(kids[0])) {
    for (const [k, v] of Object.entries(kids.shift())) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) node.addEventListener(k.slice(2), v); else if (k in node && k !== 'list') node[k] = v; else node.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat()) if (k != null && k !== false) node.append(k instanceof Node ? k : String(k));
  return node;
}

// Splits what was dropped or chosen at once into jobs: each top folder is a
// job, or one job per job number found inside it if its folders name several
// ("Jobs/12345 A/..." and "Jobs/67890 B/..."); loose videos together make one
// job. found: [{ file, rel }]. Gives [{ job, label, files }]: job is the job
// number read from the names ('' when none, or when they disagree), label the
// folder's name.
export function groupJobs(found) {
  const tops = new Map();
  for (const x of found) {
    const top = x.rel.includes('/') ? x.rel.split('/')[0] : '';
    if (!tops.has(top)) tops.set(top, []);
    tops.get(top).push(x);
  }
  const out = [];
  for (const [top, items] of tops) {
    const jobs = new Map();
    for (const x of items) { const j = jobFromPath(x.rel); if (!jobs.has(j)) jobs.set(j, []); jobs.get(j).push(x); }
    const named = [...jobs.keys()].filter(Boolean);
    if (top && named.length > 1) {
      // several job folders inside: one job each (videos with no number go with the first)
      const loose = jobs.get('') || [];
      named.forEach((j, i) => {
        const files = [...jobs.get(j), ...(i === 0 ? loose : [])];
        const folder = files[0].rel.split('/').slice(0, -1).find((s) => jobFromPath(`${s}/x`) === j) || top;
        out.push({ job: j, label: folder, files });
      });
    } else out.push({ job: named.length === 1 ? named[0] : '', label: top, files: items });
  }
  return out;
}

const SAYS = {
  missing: ['This link does not work', 'Check you have the whole link. If it still does not open, ask whoever sent it for a new one.'],
  off: ['This link has been switched off', 'Ask whoever sent it if they still need the footage.'],
  expired: ['This link has run out', 'Ask whoever sent it for a new link.'],
  sent: ['Footage already sent', 'This code has been used. To send more footage, ask for a new code.'],
  locked: ['Too many wrong codes', 'The link is locked for safety. Ask whoever sent it for a new code.'],
};

export function startUploadPage(root, { url, key, linkId, fetch: get = (...a) => fetch(...a), store = window.localStorage } = {}) {
  url = String(url || '').replace(/\/$/, '');
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const call = async (fn, args) => {
    let res;
    try { res = await get(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(args) }); } catch { throw new Error('Could not connect. Check your internet connection and try again.'); }
    const text = await res.text();
    if (!res.ok) { let m = ''; try { m = JSON.parse(text).message; } catch { /* plain text */ } throw new Error(m || `The service said ${res.status}.`); }
    return text ? JSON.parse(text) : null;
  };
  const saved = `upload:${linkId}`;
  const remembered = () => { try { return JSON.parse(store.getItem(saved) || 'null'); } catch { return null; } };

  let info = null, name = '', code = '', jobs = []; // jobs: [{ job, label, files: [{ file, rel }], open }]
  const allFiles = () => jobs.flatMap((j, at) => j.files.map((f) => ({ ...f, job: j.job, at })));
  const page = h('main.up');
  root.replaceChildren(page);

  const header = () => h('header.up-head',
    info?.logo ? h('img.up-logo', { src: info.logo, alt: '' }) : null,
    h('div', h('h1', info?.org || 'Send footage'), h('p.up-sub', 'Survey footage')));
  const show = (...kids) => page.replaceChildren(header(), h('section.up-card', ...kids));
  const stop = (state) => { const [t, s] = SAYS[state] || SAYS.missing; show(h('h2', t), h('p', s)); };

  async function begin() {
    page.replaceChildren(h('p.up-wait', 'Opening…'));
    if (!/^[0-9a-f-]{36}$/i.test(linkId || '')) return stop('missing');
    try { info = await call('upload_link_info', { p_link: linkId }); } catch (err) { info = null; return show(h('h2', 'Could not open the link'), h('p', err.message), h('button.up-btn', { onclick: begin }, 'Try again')); }
    if (!['open', 'uploading'].includes(info.state)) return stop(info.state);
    const last = remembered();
    if (last) name = last.name || '';
    askCode();
  }

  // 1. the sender's name and the code
  function askCode(error = '') {
    const nameBox = h('input.up-input', { value: name, autocomplete: 'name', maxLength: 60, 'aria-label': 'Your name' });
    const codeBox = h('input.up-input.up-code', { value: showCode(code), autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: false, 'aria-label': 'Code', placeholder: 'XXXX-XXXX' });
    codeBox.addEventListener('input', () => { const c = cleanCode(codeBox.value); codeBox.value = showCode(c); });
    const msg = h('p.up-error', { role: 'alert' }, error);
    const go = h('button.up-btn', { type: 'submit' }, 'Continue');
    const form = h('form.up-form', { onsubmit: async (e) => {
      e.preventDefault();
      name = nameBox.value.trim(); code = cleanCode(codeBox.value);
      if (!name) return (msg.textContent = 'Type your name.', nameBox.focus());
      if (code.length !== 8) return (msg.textContent = 'The code has 8 letters and numbers.', codeBox.focus());
      go.disabled = true; msg.textContent = '';
      try {
        const r = await call('upload_link_check', { p_link: linkId, p_code: code });
        if (r.ok) return chooseFiles();
        if (r.state === 'wrong') { msg.textContent = `That code is not right. ${r.left} ${r.left === 1 ? 'try' : 'tries'} left.`; go.disabled = false; codeBox.select(); return; }
        return stop(r.state);
      } catch (err) { msg.textContent = err.message; go.disabled = false; }
    } },
    h('p', `${info.org} has asked you to send survey footage.`, info.note ? h('span.up-note', info.note) : null),
    h('label.up-field', h('span', 'Your name'), nameBox),
    h('label.up-field', h('span', 'Code'), codeBox, h('small', `The 8-character code ${info.org} gave you with this link.`)),
    msg, go);
    show(form);
    setTimeout(() => (name ? codeBox : nameBox).focus(), 30);
  }

  // 2. the jobs: each folder or batch of videos is a section with its job number
  function chooseFiles(error = '') {
    const limit = info.limit || 5 * 1024 ** 3;
    const accept = KINDS.map((k) => `.${k}`).join(',') + ',video/*';
    let into = null; // the job the picker adds to (null: a new job)
    const pick = h('input', { type: 'file', multiple: true, accept, hidden: true, onchange: () => { take([...pick.files].map((file) => ({ file, rel: file.name })), into); pick.value = ''; } });
    const pickFolder = h('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true, onchange: () => { take([...pickFolder.files].map((file) => ({ file, rel: file.webkitRelativePath || file.name })), null); pickFolder.value = ''; } });
    const sections = h('div.up-jobs'), total = h('div.up-total'), msg = h('p.up-error', { role: 'alert' }, error);
    const send = h('button.up-btn', { onclick: () => {
      const missing = jobs.findIndex((j) => !j.job.trim());
      if (missing >= 0) { jobs[missing].open = true; paint(); msg.textContent = `Type the job number for job ${missing + 1}.`; sections.querySelectorAll('.up-jobno')[missing]?.focus(); return; }
      sendAll();
    } }, 'Send Footage');
    // drops: on the big box a new job; on a job, more videos for it
    const dropOn = (node, target) => {
      node.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); node.classList.add('on'); });
      node.addEventListener('dragleave', (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove('on'); });
      node.addEventListener('drop', async (e) => {
        e.preventDefault(); e.stopPropagation(); node.classList.remove('on');
        const entries = [...(e.dataTransfer.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
        take(entries.length ? await readEntries(entries) : [...e.dataTransfer.files].map((file) => ({ file, rel: file.name })), target());
      });
    };
    const drop = h('div.up-drop', { tabIndex: 0, onclick: () => { into = null; pick.click(); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); into = null; pick.click(); } } },
      h('strong', jobs.length ? 'Add another job' : 'Add a job'), h('span', 'Drop a job folder or its videos here, or click to choose videos'), pick);
    dropOn(drop, () => null);

    // adds what was dropped or chosen: as new jobs, or to one job
    function take(found, job) {
      const skipped = found.filter((x) => !okKind(x.file.name) && !/^\./.test(x.file.name)).map((x) => x.file.name);
      found = found.filter((x) => okKind(x.file.name));
      if (job) {
        for (const x of found) if (!job.files.some((f) => f.rel === x.rel && f.file.size === x.file.size)) job.files.push(x);
        job.open = true;
      } else if (found.length) {
        for (const j of jobs) j.open = false; // the new one open, the rest folded away
        for (const g of groupJobs(found)) jobs.push({ ...g, open: true });
      }
      msg.textContent = skipped.length ? `Not a video, so left out: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ` and ${skipped.length - 5} more` : ''}` : '';
      paint();
    }

    function section(j, i) {
      const size = j.files.reduce((n, f) => n + f.file.size, 0);
      const jobNo = h('input.up-input.up-jobno', { value: j.job, maxLength: 60, placeholder: 'Job number', 'aria-label': `Job number for job ${i + 1}`,
        oninput: () => { j.job = jobNo.value.trim(); box.classList.toggle('up-nojob', !j.job); if (j.job && /job number for job/.test(msg.textContent)) msg.textContent = ''; } });
      const toggle = h('button.up-fold', { 'aria-expanded': String(j.open), 'aria-label': j.open ? `Fold job ${i + 1}` : `Open job ${i + 1}`, onclick: () => { j.open = !j.open; paint(); } }, h('span.up-chev', '›'));
      const head = h('div.up-job-head', toggle,
        h('div.up-job-title', h('b', `Job ${i + 1}`), h('span.up-size', `${j.files.length} ${j.files.length === 1 ? 'video' : 'videos'} · ${showSize(size)}${j.label ? ` · ${j.label}` : ''}`)),
        jobNo,
        h('button.up-x', { 'aria-label': `Take out job ${i + 1}`, title: 'Take out this job', onclick: () => { jobs.splice(i, 1); paint(); } }, '×'));
      const body = j.open ? h('div.up-job-body',
        h('ul.up-files', ...j.files.map((f, k) => h('li',
          h('span.up-name', f.file.name, f.rel.includes('/') ? h('small', f.rel.slice(0, f.rel.lastIndexOf('/'))) : null),
          h('span.up-size', showSize(f.file.size)),
          h('button.up-x', { 'aria-label': `Take out ${f.file.name}`, title: 'Take out', onclick: () => { j.files.splice(k, 1); if (!j.files.length) jobs.splice(i, 1); paint(); } }, '×')))),
        h('button.up-link', { onclick: () => { into = j; pick.click(); } }, 'Add more videos to this job')) : null;
      const box = h(`section.up-job${j.open ? '.open' : ''}${j.job ? '' : '.up-nojob'}`, head, body);
      dropOn(box, () => j);
      return box;
    }

    function paint() {
      const sum = allFiles().reduce((n, f) => n + f.file.size, 0), count = allFiles().length, over = sum > limit;
      sections.replaceChildren(...jobs.map(section));
      drop.querySelector('strong').textContent = jobs.length ? 'Add another job' : 'Add a job';
      total.replaceChildren(h('div.up-bar', h('i', { style: `width:${Math.min(100, (sum / limit) * 100)}%` })),
        h('span', count ? `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'}, ${count} ${count === 1 ? 'video' : 'videos'}, ${showSize(sum)} of ${showSize(limit)}` : `Up to ${showSize(limit)} in all`));
      total.classList.toggle('over', over);
      if (over) msg.textContent = `That is more than ${showSize(limit)}. Take some out, and ask ${info.org} for another code for the rest.`;
      else if (/more than/.test(msg.textContent)) msg.textContent = '';
      if (count > 50) msg.textContent = 'Up to 50 videos at a time. Take some out, and ask for another code for the rest.';
      send.disabled = !count || over || count > 50;
    }
    show(h('p', `Sending as ${name}.`),
      h('p.up-small', 'Add each job separately: drop one job\'s folder (or its videos) at a time, and each becomes its own job below. Check the job number at the top of each one.'),
      sections, drop,
      h('div.up-more', h('button.up-link', { onclick: () => pickFolder.click() }, 'Choose a job folder'), pickFolder),
      total, msg,
      h('p.up-small', 'You can send once with this code. Check you have every job before you press Send Footage.'), send);
    paint();
  }

  // the files in dropped folders, with their paths: [{ file, rel }]
  async function readEntries(entries) {
    const out = [];
    const walk = async (entry, path) => {
      if (entry.isFile) { const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null); if (file) out.push({ file, rel: `${path}${file.name}` }); return; }
      if (!entry.isDirectory) return;
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej)).catch(() => []);
        if (!batch.length) break;
        for (const e of batch) await walk(e, `${path}${entry.name}/`);
      }
    };
    for (const e of entries) await walk(e, '');
    return out;
  }

  // 3. sending
  async function sendAll() {
    const files = allFiles();
    const rows = new Map(files.map((f) => [f, { bar: h('i'), note: h('span.up-size', 'Waiting') }]));
    const status = h('p', 'Sending… Keep this page open until it says the footage is sent.');
    show(status, h('div.up-jobs.up-sending', ...jobs.map((j, i) => h('section.up-job.open',
      h('div.up-job-head', h('div.up-job-title', h('b', `Job ${j.job}`), h('span.up-size', `${j.files.length} ${j.files.length === 1 ? 'video' : 'videos'}`))),
      h('ul.up-files', ...files.filter((f) => f.at === i).map((f) => { const r = rows.get(f); return h('li', h('span.up-name', f.file.name), r.note, h('div.up-bar', r.bar)); }))))));
    let r;
    try {
      r = await call('upload_link_start', { p_link: linkId, p_code: code, p_name: name, p_files: files.map((f) => ({ name: f.file.name, size: f.file.size, job: f.job || '' })), p_session: remembered()?.session || null });
    } catch (err) { return chooseFiles(err.message); }
    if (!r.ok) {
      if (r.state === 'big') return chooseFiles(`That is more than ${showSize(r.limit)} in all, counting what was sent before.`);
      if (r.state === 'kind') return chooseFiles(`${r.name} is not a video that can be sent.`);
      if (r.state === 'job') return chooseFiles(`The job number for ${r.name} is too long.`);
      if (r.state === 'starts') return stop('locked');
      if (r.state === 'wrong') return askCode('That code is not right.');
      if (SAYS[r.state]) return stop(r.state);
      return chooseFiles('Something about the videos was not accepted. Check them and try again.');
    }
    store.setItem(saved, JSON.stringify({ session: r.session, name }));
    const todo = r.files.map((p) => ({ ...p, f: files.find((f) => f.file.name === p.name && f.file.size === p.size && (f.job || '') === (p.job || '')) })).filter((p) => p.f);
    try {
      for (const p of todo) {
        const row = rows.get(p.f);
        const progress = (done) => { row.bar.style.width = `${(done / p.size) * 100}%`; row.note.textContent = done >= p.size ? 'Sent' : `${Math.floor((done / p.size) * 100)}%`; };
        if (p.done) { progress(p.size); continue; }
        progress(0);
        await sendFile(p.f.file, p.path, progress);
      }
      const end = await call('upload_link_finish', { p_link: linkId, p_session: r.session });
      if (!end.ok) throw new Error(end.state === 'nothing' ? 'None of the videos arrived.' : 'Sending could not be finished.');
      store.removeItem(saved);
      show(h('h2', 'Footage sent'), h('p', `${info.org} now has your ${end.files === 1 ? 'video' : `${end.files} videos`} (${showSize(end.bytes)}). Thank you.`),
        h('p.up-small', `This code has now been used. To send more footage, ask ${info.org} for a new code.`));
    } catch (err) {
      status.replaceChildren(h('strong', 'Sending stopped. '), err.message, ' ');
      status.append(h('button.up-btn.up-soft', { onclick: () => sendAll() }, 'Carry On Sending'));
      status.className = 'up-error';
    }
  }

  // One video in 6 MB pieces (a resumable upload), carrying on from where the
  // store says it got to if a piece fails.
  async function sendFile(file, path, progress) {
    const ext = extOf(file.name), tus = { ...headers, 'Tus-Resumable': '1.0.0' };
    const start = await get(`${url}/storage/v1/upload/resumable`, { method: 'POST', headers: { ...tus, 'Upload-Length': String(file.size), 'x-upsert': 'false',
      'Upload-Metadata': `bucketName ${b64('footage')},objectName ${b64(path)},contentType ${b64(TYPES[ext] || 'application/octet-stream')},cacheControl ${b64('3600')}` } })
      .catch(() => { throw new Error('Could not connect. Check your internet connection.'); });
    if (start.status !== 201 || !start.headers.get('location')) throw new Error(start.status === 403 ? 'The video was refused. Ask for a new code and try again.' : `The video could not be started (${start.status}).`);
    const at = new URL(start.headers.get('location'), url).href;
    let offset = 0, tries = 0;
    while (offset < file.size) {
      const piece = file.slice(offset, Math.min(file.size, offset + PIECE));
      let res = null;
      try { res = await get(at, { method: 'PATCH', headers: { ...tus, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' }, body: piece }); } catch { res = null; }
      if (res?.status === 204) { offset = +res.headers.get('upload-offset') || offset + piece.size; tries = 0; progress(offset); continue; }
      if (res && [400, 403, 404, 410, 413].includes(res.status)) throw new Error(`${file.name} was refused (${res.status}).`);
      if (++tries > 6) throw new Error(`${file.name} could not be sent: the connection keeps dropping.`);
      await wait(Math.min(30000, 1500 * 2 ** tries));
      const head = await get(at, { method: 'HEAD', headers: tus }).catch(() => null);
      if (head?.headers.get('upload-offset')) { offset = +head.headers.get('upload-offset'); progress(offset); }
    }
  }

  begin();
  return { again: begin };
}
