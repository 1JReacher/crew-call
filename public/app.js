// Crew Call front end. No framework: every element is built with h(), which
// only ever sets textContent, so user text can never inject HTML.

const $ = (s) => document.querySelector(s);
const state = { me: null, opt: null, posts: [], tab: 'board', detailId: null, editing: null };

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value') el.value = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', 'X-CrewCall': '1' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(text, { err = false, postId = null } = {}) {
  const t = h('div', { class: `toast${err ? ' err' : ''}`, text });
  t.onclick = () => { t.remove(); if (postId) openDetail(postId); };
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 7000);
}

// ---------- labels & formatting ----------
const label = (list, id) => (list.find((o) => (o.id ?? o) === id)?.label) ?? id;
const L = {
  activity: (id) => label(state.opt.activities, id),
  system: (id) => label(state.opt.systems, id),
  focus: (id) => label(state.opt.focus, id),
  style: (id) => label(state.opt.styles, id),
  role: (id) => label(state.opt.roles, id),
  region: (id) => label(state.opt.regions, id),
  voice: (id) => label(state.opt.voice, id),
  experience: (id) => label(state.opt.experience, id),
  legality: (id) => label(state.opt.legality, id),
  risk: (id) => label(state.opt.risk, id),
  payout: (id) => label(state.opt.payout, id),
};

function whenText(ms) {
  const diff = ms - Date.now();
  if (diff <= 5 * 60_000) return { text: 'Starting now', now: true };
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return { text: `in ${mins} min` };
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return { text: sameDay ? `Today ${time}` : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${time}` };
}
const durText = (m) => (m < 60 ? `${m} min` : `${Math.round(m / 6) / 10} h`);

function avatar(user, big = false) {
  if (user?.avatar) return h('img', { class: `avatar${big ? ' big' : ''}`, src: user.avatar, alt: '' });
  return h('span', { class: `avatar${big ? ' big' : ''}`, text: (user?.name || '?').slice(0, 1).toUpperCase() });
}

// ---------- header / user ----------
function renderUser() {
  const box = $('#userBox');
  box.replaceChildren();
  if (state.me) {
    const menu = h('button', { class: 'user-chip', title: 'Your profile', onclick: openProfile },
      avatar(state.me), h('span', { text: state.me.name }),
      state.me.owner ? h('span', { class: 'tag owner', text: 'Owner' }) : state.me.admin ? h('span', { class: 'tag admin', text: 'Admin' }) : null);
    const out = h('button', { class: 'btn ghost small', text: 'Log out', onclick: logout });
    box.append(h('div', { class: 'actions' }, menu, out));
  } else {
    box.append(h('a', { class: 'btn discord', href: 'auth/login', text: 'Log in with Discord' }));
    if (state.devLogin) {
      box.append(' ', h('a', { class: 'btn ghost small', href: 'auth/dev?name=Tester', text: 'Dev login' }));
    }
  }
  $('#adminTab').classList.toggle('hidden', !state.me?.admin);
}

async function logout() {
  await fetch('auth/logout', { method: 'POST' });
  state.me = null;
  renderUser();
  refresh();
}

function needLogin() {
  if (state.me) return false;
  toast('Log in with Discord first. It only shares your Discord name and avatar.');
  return true;
}

// Logged in + Terms accepted + RSI handle set (needed to post or join).
function needReady() {
  if (needLogin()) return true;
  if (!state.me.termsAccepted) { openTerms(); return true; }
  if (state.requireRsi && !state.me.rsi) {
    toast('Add the RSI handle you play on first, so crews can find you in game.');
    openProfile();
    return true;
  }
  return false;
}

const rsiUrl = (handle) => `https://robertsspaceindustries.com/citizens/${encodeURIComponent(handle)}`;
// "RSI: Handle ✓" with a link to the public profile (opened by a person, never fetched by us).
function rsiLine(user, extra = []) {
  const bits = [...extra];
  return h('div', { class: 'sub' },
    user.rsi ? ['RSI: ', h('a', { href: rsiUrl(user.rsi), target: '_blank', rel: 'noopener noreferrer', text: user.rsi }),
      user.verified ? h('span', { class: 'verified', title: 'RSI handle verified', text: ' ✓ verified' }) : null]
      : 'No RSI handle set',
    bits.length ? ` · ${bits.join(' · ')}` : '');
}

function openTerms() {
  $('#termsCheck').checked = false;
  $('#termsAccept').disabled = true;
  if (!$('#termsDialog').open) $('#termsDialog').showModal();
}

// ---------- filters ----------
const FILTERS = [
  ['activity', 'Activity', () => state.opt.activities],
  ['system', 'System', () => state.opt.systems],
  ['focus', 'Focus', () => state.opt.focus],
  ['style', 'Play style', () => state.opt.styles],
  ['role', 'I can fill', () => state.opt.roles],
  ['region', 'Region', () => state.opt.regions],
  ['language', 'Language', () => state.opt.languages.map((l) => ({ id: l, label: l }))],
  ['experience', 'Experience', () => state.opt.experience],
  ['legality', 'Legality', () => state.opt.legality],
  ['risk', 'PvP', () => state.opt.risk],
  ['when', 'When', () => [{ id: 'now', label: 'Starting now / soon' }, { id: 'later', label: 'Scheduled for later' }]],
];

function buildFilters() {
  const box = $('#filterFields');
  for (const [key, text, list] of FILTERS) {
    const sel = h('select', { id: `f-${key}`, onchange: refresh },
      h('option', { value: '', text: 'Any' }),
      list().map((o) => h('option', { value: o.id, text: o.label })));
    box.append(h('label', {}, text, sel));
  }
  let timer;
  $('#search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(refresh, 250); });
  $('#fOpen').addEventListener('change', refresh);
  // Admin page controls
  let aTimer;
  const adminLater = () => { clearTimeout(aTimer); aTimer = setTimeout(() => refreshAdmin().catch((e) => toast(e.message, { err: true })), 250); };
  document.querySelectorAll('#adminTabs [data-atab]').forEach((b) => { b.onclick = () => setAdminTab(b.dataset.atab); });
  for (const id of ['#userSearch', '#postSearch']) $(id).addEventListener('input', adminLater);
  for (const id of ['#userFilter', '#postFilter']) $(id).addEventListener('change', adminLater);
  $('#clearFilters').onclick = () => {
    for (const [key] of FILTERS) $(`#f-${key}`).value = '';
    $('#search').value = '';
    $('#fOpen').checked = false;
    refresh();
  };
  $('#toggleFilters').onclick = () => $('#filters').classList.toggle('show');
}

function filterQuery() {
  const p = new URLSearchParams();
  for (const [key] of FILTERS) { const v = $(`#f-${key}`).value; if (v) p.set(key, v); }
  if ($('#search').value.trim()) p.set('q', $('#search').value.trim());
  if ($('#fOpen').checked) p.set('open', '1');
  return p.toString();
}

// ---------- cards ----------
function card(p) {
  const w = whenText(p.startAt);
  const seats = h('div', { class: 'seats', title: `${p.crewCount} of ${p.crewNeeded} crew found` },
    Array.from({ length: Math.min(p.crewNeeded, 10) }, (_, i) => h('span', { class: `seat${i < p.crewCount ? ' full' : ''}` })),
    h('span', { text: ` ${p.crewCount}/${p.crewNeeded}` }));
  const where = [L.system(p.system), p.location].filter(Boolean).join(' · ');
  return h('article', { class: `card${p.isHost ? ' mine' : ''}`, onclick: () => openDetail(p.id) },
    h('div', { class: 'card-top' },
      h('h3', { text: p.title }),
      h('span', { class: `when${w.now ? ' now' : ''}`, text: w.text })),
    h('div', { class: 'meta', text: `${L.activity(p.activity)}${p.mission ? ` - ${p.mission}` : ''}` }),
    h('div', { class: 'meta', text: `📍 ${where}${p.ship ? `  ·  🚀 ${p.ship}` : ''}` }),
    h('div', { class: 'tags' },
      h('span', { class: `tag ${p.focus}`, text: L.focus(p.focus) }),
      h('span', { class: `tag ${p.style}`, text: L.style(p.style) }),
      h('span', { class: 'tag', text: L.region(p.region) }),
      p.legality === 'outlaw' && h('span', { class: 'tag outlaw', text: 'Outlaw' }),
      p.risk !== 'pve' && h('span', { class: `tag ${p.risk === 'pvp' ? 'pvp' : ''}`, text: L.risk(p.risk) }),
      p.experience === 'new_friendly' && h('span', { class: 'tag', text: 'New players welcome' }),
      p.voice === 'required' && h('span', { class: 'tag', text: 'Voice' })),
    h('div', { class: 'card-foot' },
      h('div', { class: 'host' }, avatar(p.host), h('span', { text: p.host.name }), p.host.verified && h('span', { class: 'verified', title: 'RSI handle verified', text: '✓' })),
      p.isHost && p.pendingCount ? h('span', { class: 'status-pill pending', text: `${p.pendingCount} request(s)` })
        : p.myStatus === 'accepted' ? h('span', { class: 'status-pill accepted', text: "You're in" })
          : p.myStatus === 'pending' ? h('span', { class: 'status-pill pending', text: 'Requested' }) : null,
      seats));
}

function emptyBox(text, ...extra) { return h('div', { class: 'empty' }, h('p', { text }), ...extra); }

// ---------- views ----------
async function refresh() {
  try {
    if (state.tab === 'board') {
      const { posts } = await api(`api/posts?${filterQuery()}`);
      state.posts = posts;
      $('#countLine').textContent = `${posts.length} crew${posts.length === 1 ? '' : 's'} looking for players`;
      $('#postList').replaceChildren(...(posts.length ? posts.map(card)
        : [emptyBox('No posts match right now. Be the first: post what you want to run.',
          h('button', { class: 'btn primary', text: '+ Post LFG', onclick: () => openPostForm() }))]));
    } else if (state.tab === 'mine') {
      if (!state.me) {
        $('#hostingList').replaceChildren(emptyBox('Log in to see your crews.'));
        $('#joinedList').replaceChildren();
        return;
      }
      const { hosting, joined } = await api('api/my');
      $('#hostingList').replaceChildren(...(hosting.length ? hosting.map(card) : [emptyBox('You are not hosting anything.')]));
      $('#joinedList').replaceChildren(...(joined.length ? joined.map(card) : [emptyBox('You have not joined a crew yet.')]));
    } else if (state.tab === 'admin') {
      await refreshAdmin();
    }
    updateBadge();
  } catch (e) { toast(e.message, { err: true }); }
}

async function updateBadge() {
  if (!state.me) return $('#mineBadge').classList.add('hidden');
  try {
    const { hosting } = await api('api/my');
    const n = hosting.reduce((a, p) => a + (p.pendingCount || 0), 0);
    $('#mineBadge').textContent = n;
    $('#mineBadge').classList.toggle('hidden', !n);
  } catch { /* ignore */ }
}

// ---------- admin page ----------
state.adminTab = 'users';
const dateText = (ms) => (ms ? new Date(ms).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : '?');
const rsiLink = (handle) => h('a', { href: rsiUrl(handle), target: '_blank', rel: 'noopener noreferrer', text: handle });

async function refreshAdmin() {
  const [{ reports }, { queue }] = await Promise.all([api('api/admin/reports'), api('api/admin/verify')]);
  for (const [id, n] of [['#reportBadge', reports.length], ['#verifyBadge', queue.length]]) {
    $(id).textContent = n; $(id).classList.toggle('hidden', !n);
  }
  const t = state.adminTab;
  if (t === 'reports') $('#reportList').replaceChildren(...(reports.length ? reports.map(reportRow) : [emptyBox('No open reports.')]));
  if (t === 'verify') $('#verifyList').replaceChildren(...(queue.length ? queue.map(verifyRow) : [emptyBox('Nobody is waiting.')]));
  if (t === 'users') {
    const qs = new URLSearchParams({ q: $('#userSearch').value, filter: $('#userFilter').value });
    const { users, total } = await api(`api/admin/users?${qs}`);
    $('#userCount').textContent = `${users.length} shown · ${total} players in total`;
    $('#userList').replaceChildren(...(users.length ? users.map(userRow) : [emptyBox('No players match.')]));
  }
  if (t === 'posts') {
    const qs = new URLSearchParams({ q: $('#postSearch').value, status: $('#postFilter').value });
    const { posts } = await api(`api/admin/posts?${qs}`);
    $('#adminPostList').replaceChildren(...(posts.length ? posts.map(adminPostRow) : [emptyBox('No posts match.')]));
  }
}

function setAdminTab(tab) {
  state.adminTab = tab;
  document.querySelectorAll('#adminTabs [data-atab]').forEach((b) => b.classList.toggle('on', b.dataset.atab === tab));
  document.querySelectorAll('#adminView [data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== tab));
  refreshAdmin().catch((e) => toast(e.message, { err: true }));
}

async function userAction(u, action, body = {}) {
  try {
    await api(`api/admin/users/${encodeURIComponent(u.id)}`, { method: 'POST', body: { action, ...body } });
    if (u.id === state.me.id) await loadMe();
    await refreshAdmin();
  } catch (e) { toast(e.message, { err: true }); }
}

function userRow(u) {
  const tags = [
    u.owner ? h('span', { class: 'tag owner', text: 'Owner' }) : u.admin ? h('span', { class: 'tag admin', text: 'Admin' }) : null,
    u.verified ? h('span', { class: 'tag good', text: '✓ Verified' }) : u.requested ? h('span', { class: 'tag', text: 'Waiting for verification' }) : null,
    u.banned ? h('span', { class: 'tag bad', text: 'Banned' }) : null,
  ].filter(Boolean);
  const btn = (text, cls, fn) => h('button', { type: 'button', class: `btn small ${cls}`, text, onclick: fn });
  const actions = [];
  if (!u.verified) {
    actions.push(btn('Verify', 'good', () => {
      const handle = prompt(`Verify ${u.name}. RSI handle (no bio code needed):`, u.rsi || '');
      if (handle === null) return;
      userAction(u, 'verify', { rsi: handle.trim() });
    }));
  } else actions.push(btn('Remove badge', '', () => confirm(`Remove the verified badge from ${u.name}?`) && userAction(u, 'unverify')));
  if (state.me.owner && !u.owner) {
    actions.push(u.admin
      ? btn('Remove admin', '', () => confirm(`Remove admin from ${u.name}?`) && userAction(u, 'unadmin'))
      : !u.banned && btn('Make admin', '', () => confirm(`Make ${u.name} an admin? They can verify, ban and delete posts.`) && userAction(u, 'admin')));
  }
  if (u.id !== state.me.id && !u.admin) {
    actions.push(u.banned
      ? btn('Unban', '', () => userAction(u, 'unban'))
      : btn('Ban', 'danger', () => confirm(`Ban ${u.name}? Their open posts close and they cannot log in again.`) && userAction(u, 'ban')));
  }
  return h('div', { class: 'report-row admin-row' }, avatar(u),
    h('div', { class: 'grow' },
      h('div', {}, h('b', { text: u.name }), ' ', h('span', { class: 'meta', text: `@${u.username}` }), ' ', ...tags),
      h('div', { class: 'meta' },
        'RSI: ', u.rsi ? rsiLink(u.rsi) : 'not set',
        u.code ? [' · code ', h('span', { class: 'code small', text: u.code })] : null,
        ` · ${u.openPosts} open post${u.openPosts === 1 ? '' : 's'} · joined ${dateText(u.joinedAt)} · last seen ${dateText(u.lastSeen)}`
          + (u.discordCreatedAt ? ` · Discord account from ${dateText(u.discordCreatedAt)}` : "")),
      h('div', { class: 'meta id', text: `Discord id ${u.id}` })),
    h('div', { class: 'actions' }, ...actions.filter(Boolean)));
}

function adminPostRow(p) {
  const btn = (text, cls, fn) => h('button', { type: 'button', class: `btn small ${cls}`, text, onclick: fn });
  const run = async (fn) => { try { await fn(); await refreshAdmin(); } catch (e) { toast(e.message, { err: true }); } };
  return h('div', { class: 'report-row admin-row' }, avatar(p.host),
    h('div', { class: 'grow' },
      h('div', {}, h('b', { text: p.title }), ' ',
        h('span', { class: `tag ${p.status === 'open' ? 'good' : ''}`, text: p.status === 'open' ? 'Open' : 'Closed' }),
        p.reports ? h('span', { class: 'tag bad', text: `${p.reports} report${p.reports === 1 ? '' : 's'}` }) : null),
      h('div', { class: 'meta', text: `${p.host.name} (@${p.host.username})${p.host.rsi ? ` · RSI ${p.host.rsi}` : ''} · crew ${p.crew}/${p.crewNeeded} · posted ${dateText(p.createdAt)}` })),
    h('div', { class: 'actions' },
      btn('Open', '', () => openDetail(p.id)),
      p.status === 'open' && btn('Close', '', () => confirm(`Close "${p.title}"?`) && run(() => api(`api/posts/${p.id}/close`, { method: 'POST' }))),
      btn('Delete', 'danger', () => confirm(`Delete "${p.title}" for good? This cannot be undone.`) && run(() => api(`api/admin/posts/${p.id}`, { method: 'DELETE' }))),
      btn('Ban host', 'danger', () => confirm(`Ban ${p.host.name}? Their open posts close and they cannot log in again.`)
        && run(() => api(`api/admin/users/${encodeURIComponent(p.host.id)}`, { method: 'POST', body: { action: 'ban' } })))));
}

function verifyRow(u) {
  const decide = (approve) => async () => {
    try { await api(`api/admin/verify/${u.id}`, { method: 'POST', body: { approve } }); refreshAdmin(); }
    catch (e) { toast(e.message, { err: true }); }
  };
  return h('div', { class: 'report-row' }, avatar(u),
    h('div', { class: 'grow' },
      h('b', { text: `${u.name} (Discord: ${u.username})` }),
      h('div', { class: 'meta' }, 'RSI: ', rsiLink(u.rsi), ' · look for code ', h('span', { class: 'code small', text: u.code }))),
    h('button', { class: 'btn small good', text: 'Verify', onclick: decide(true) }),
    h('button', { class: 'btn small danger', text: 'Not found', onclick: decide(false) }));
}

function reportRow(r) {
  const run = async (fn) => { try { await fn(); await refreshAdmin(); } catch (e) { toast(e.message, { err: true }); } };
  return h('div', { class: 'report-row' },
    h('div', { class: 'grow' },
      h('b', { text: r.title || '(deleted post)' }), h('div', { class: 'meta', text: `by ${r.reporter}: ${r.reason}` })),
    r.post_id && h('button', { class: 'btn small', text: 'Open', onclick: () => openDetail(r.post_id) }),
    r.post_id && h('button', { class: 'btn small danger', text: 'Delete post', onclick: () => confirm('Delete this post for good?')
      && run(() => api(`api/admin/posts/${r.post_id}`, { method: 'DELETE' })) }),
    r.host_id && h('button', { class: 'btn small danger', text: 'Ban host', onclick: () => confirm('Ban this host? Their posts close and they cannot log in again.')
      && run(() => api(`api/admin/users/${encodeURIComponent(r.host_id)}`, { method: 'POST', body: { action: 'ban' } })) }),
    h('button', { class: 'btn small', text: 'Resolve', onclick: () => run(() => api(`api/admin/reports/${r.id}/resolve`, { method: 'POST' })) }));
}

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#boardView').classList.toggle('hidden', tab !== 'board');
  $('#mineView').classList.toggle('hidden', tab !== 'mine');
  $('#adminView').classList.toggle('hidden', tab !== 'admin');
  refresh();
}

// ---------- post form ----------
const DURATIONS = [30, 60, 90, 120, 180, 240, 360, 480];

function segmented(name, list, value) {
  const wrap = h('div', { class: 'seg', dataset: { name, value } });
  for (const o of list) {
    wrap.append(h('button', { type: 'button', class: `chip${o.id === value ? ' on' : ''}`, text: o.label, onclick: (e) => {
      wrap.dataset.value = o.id;
      wrap.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === e.currentTarget));
      wrap.dispatchEvent(new Event('change'));
    } }));
  }
  return wrap;
}
const select = (name, list, value) => h('select', { name },
  list.map((o) => h('option', { value: o.id ?? o, text: o.label ?? o, selected: (o.id ?? o) === value })));
const field = (text, input, wide = false) => h('label', { class: wide ? 'wide' : null }, text, input);

function toLocalInput(ms) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

function openPostForm(post = null) {
  if (needReady()) return;
  state.editing = post;
  const o = state.opt;
  const p = post || {
    title: '', description: '', activity: 'shenanigans', mission: '', system: 'stanton', location: '',
    crewNeeded: 2, focus: 'both', style: 'casual', roles: [], region: state.me.region || 'na', language: 'English',
    voice: 'preferred', experience: 'any', legality: 'lawful', risk: 'pve', payout: 'equal', ship: '',
    startAt: Date.now(), durationMin: 120,
  };
  const scheduled = post ? post.startAt > Date.now() + 5 * 60_000 : false;

  const locList = h('datalist', { id: 'locList' });
  const sysSel = select('system', o.systems, p.system);
  const fillLocs = () => locList.replaceChildren(...(o.systems.find((s) => s.id === sysSel.value)?.locations || [])
    .map((l) => h('option', { value: l })));
  sysSel.addEventListener('change', fillLocs);
  fillLocs();

  const startSeg = segmented('startMode', [{ id: 'now', label: 'Now' }, { id: 'later', label: 'Schedule' }], scheduled ? 'later' : 'now');
  const startInput = h('input', { type: 'datetime-local', name: 'startAt',
    value: toLocalInput(scheduled ? p.startAt : Date.now() + 3600_000), class: scheduled ? null : 'hidden' });
  startSeg.addEventListener('change', () => startInput.classList.toggle('hidden', startSeg.dataset.value !== 'later'));

  const roleChips = h('div', { class: 'chips', dataset: { name: 'roles' } },
    o.roles.map((r) => h('button', { type: 'button', class: `chip${p.roles.includes(r.id) ? ' on' : ''}`, dataset: { id: r.id },
      text: r.label, onclick: (e) => e.currentTarget.classList.toggle('on') })));

  $('#postFields').replaceChildren(
    h('h3', { text: 'The run' }),
    field('Title', h('input', { name: 'title', maxlength: 80, required: true, value: p.title,
      placeholder: 'e.g. Need 2 gunners for bounty hunting in my Redeemer' }), true),
    field('Activity', select('activity', o.activities, p.activity)),
    field('Mission / mission set (optional)', h('input', { name: 'mission', maxlength: 120, value: p.mission,
      placeholder: 'e.g. VHRT bounties, Jumptown, cargo route...' })),
    field('Details (optional)', h('textarea', { name: 'description', rows: 3, maxlength: 1000, value: p.description,
      placeholder: 'What the plan is, what to bring, gear/ship requirements, how you like to play...' }), true),

    h('h3', { text: 'Where & when' }),
    field('System', sysSel),
    field('Meet-up location', h('input', { name: 'location', list: 'locList', maxlength: 80, value: p.location,
      placeholder: 'Pick or type a station, city, outpost...' })),
    locList,
    h('label', {}, 'Start', startSeg, startInput),
    field('Expected length', select('durationMin', DURATIONS.map((m) => ({ id: m, label: durText(m) })),
      DURATIONS.includes(p.durationMin) ? p.durationMin : 120)),

    h('h3', { text: 'Crew' }),
    field('Players needed (not counting you)', h('input', { name: 'crewNeeded', type: 'number', min: 1, max: 50, value: p.crewNeeded })),
    field('Ship you are bringing (optional)', h('input', { name: 'ship', maxlength: 60, value: p.ship,
      placeholder: 'e.g. Cutlass Black, or "need someone with a ship"' })),
    h('label', { class: 'wide' }, 'Focus', segmented('focus', o.focus, p.focus)),
    h('label', { class: 'wide' }, 'Roles needed (optional, pick any)', roleChips),

    h('h3', { text: 'Vibe' }),
    h('label', { class: 'wide' }, 'Play style', segmented('style', o.styles, p.style)),
    field('Experience', select('experience', o.experience, p.experience)),
    field('Voice comms', select('voice', o.voice, p.voice)),
    field('Legality', select('legality', o.legality, p.legality)),
    field('PvP', select('risk', o.risk, p.risk)),
    field('Payout', select('payout', o.payout, p.payout)),
    field('Region', select('region', o.regions, p.region)),
    field('Language', select('language', o.languages, p.language)),
  );
  $('#postFormTitle').textContent = post ? 'Edit your post' : 'Post a looking-for-group';
  $('#postSubmit').textContent = post ? 'Save changes' : 'Post it';
  $('#postError').textContent = '';
  closeDialog($('#detailDialog'));
  $('#postDialog').showModal();
}

function readPostForm() {
  const f = $('#postForm');
  const val = (n) => f.elements[n]?.value;
  const seg = (n) => f.querySelector(`.seg[data-name="${n}"]`).dataset.value;
  const later = seg('startMode') === 'later';
  return {
    title: val('title'), description: val('description'), activity: val('activity'), mission: val('mission'),
    system: val('system'), location: val('location'), crewNeeded: Number(val('crewNeeded')),
    focus: seg('focus'), style: seg('style'),
    roles: [...f.querySelectorAll('[data-name="roles"] .chip.on')].map((c) => c.dataset.id),
    region: val('region'), language: val('language'), voice: val('voice'), experience: val('experience'),
    legality: val('legality'), risk: val('risk'), payout: val('payout'), ship: val('ship'),
    startNow: !later, startAt: later ? new Date(val('startAt')).getTime() : undefined,
    durationMin: Number(val('durationMin')),
  };
}

async function submitPost(e) {
  e.preventDefault();
  const btn = $('#postSubmit');
  btn.disabled = true;
  try {
    const body = readPostForm();
    const { post } = state.editing
      ? await api(`api/posts/${state.editing.id}`, { method: 'PATCH', body })
      : await api('api/posts', { method: 'POST', body });
    closeDialog($('#postDialog'));
    toast(state.editing ? 'Post updated.' : 'Your post is live. You will get a ping here when someone asks to join.');
    await refresh();
    openDetail(post.id);
  } catch (err) {
    $('#postError').textContent = err.message;
  } finally { btn.disabled = false; }
}

// ---------- detail ----------
async function openDetail(id) {
  try {
    const { post: p } = await api(`api/posts/${id}`);
    state.detailId = p.id;
    if (location.hash !== `#post-${p.id}`) history.replaceState(null, '', `#post-${p.id}`);
    renderDetail(p);
    const d = $('#detailDialog');
    if (!d.open) d.showModal();
  } catch (e) { toast(e.message, { err: true }); history.replaceState(null, '', location.pathname); }
}

function fact(name, value) { return h('div', { class: 'fact' }, h('b', { text: name }), value); }

function renderDetail(p) {
  $('#detailTitle').textContent = p.title;
  const w = whenText(p.startAt);
  const closed = p.status !== 'open';
  const body = [];
  if (closed) body.push(h('div', { class: 'contact', text: 'This post is closed.' }));

  body.push(h('div', { class: 'detail-grid' },
    fact('Activity', L.activity(p.activity)),
    p.mission && fact('Mission', p.mission),
    fact('Meet up', [L.system(p.system), p.location].filter(Boolean).join(' · ')),
    fact('Start', `${w.text} (${new Date(p.startAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })})`),
    fact('Length', `~${durText(p.durationMin)}`),
    fact('Crew', `${p.crewCount} of ${p.crewNeeded} found`),
    fact('Focus', L.focus(p.focus)),
    fact('Play style', L.style(p.style)),
    p.ship && fact('Ship', p.ship),
    fact('Roles', p.roles.length ? p.roles.map(L.role).join(', ') : 'Anything'),
    fact('Experience', L.experience(p.experience)),
    fact('Voice', L.voice(p.voice)),
    fact('Legality', L.legality(p.legality)),
    fact('PvP', L.risk(p.risk)),
    fact('Payout', L.payout(p.payout)),
    fact('Region / language', `${L.region(p.region)} · ${p.language}`)));

  if (p.description) body.push(h('div', { class: 'desc', text: p.description }));

  body.push(h('h3', { text: 'Host' }),
    h('div', { class: 'person' }, avatar(p.host, true),
      h('div', { class: 'grow' }, h('div', { text: p.host.name }),
        rsiLine(p.host))));

  if (p.hostDiscord) {
    body.push(h('div', { class: 'contact' },
      h('b', { text: p.isHost ? 'Your crew can see your contact details.' : "You're on the crew! How to meet up:" }),
      h('div', { text: `Host Discord: ${p.hostDiscord}${p.host.rsi ? `  ·  In game: ${p.host.rsi}` : ''}` }),
      !p.isHost && h('div', { class: 'sub meta', text: `Add them on Discord or send an in-game friend/party invite, then head to ${p.location || L.system(p.system)}.` })));
  }

  body.push(h('h3', { text: `Crew (${p.crewCount}/${p.crewNeeded})` }));
  body.push(h('div', { class: 'people' }, p.crew.length ? p.crew.map((m) => h('div', { class: 'person' }, avatar(m),
    h('div', { class: 'grow' }, h('div', { text: m.name }),
      rsiLine(m, [L.role(m.role), m.discord && `Discord: ${m.discord}`].filter(Boolean))),
    p.isHost && !closed && h('button', { class: 'btn small danger', text: 'Remove', onclick: () => memberAction(p, m.id, 'kick') })))
    : h('div', { class: 'meta', text: 'Nobody yet.' })));

  if (p.isHost && !closed) {
    body.push(h('h3', { text: `Join requests (${p.requests.length})` }));
    body.push(h('div', { class: 'people' }, p.requests.length ? p.requests.map((r) => h('div', { class: 'person' }, avatar(r),
      h('div', { class: 'grow' }, h('div', { text: r.name }), rsiLine(r),
        h('div', { class: 'sub', text: `Wants: ${L.role(r.role)}${r.message ? ` · "${r.message}"` : ''}` })),
      h('button', { class: 'btn small good', text: 'Accept', onclick: () => memberAction(p, r.id, 'accept') }),
      h('button', { class: 'btn small danger', text: 'Decline', onclick: () => memberAction(p, r.id, 'decline') })))
      : h('div', { class: 'meta', text: 'No requests yet. You will get a ping here when someone asks.' })));
    body.push(h('div', { class: 'actions' },
      h('button', { class: 'btn', text: 'Edit post', onclick: () => openPostForm(p) }),
      h('button', { class: 'btn danger', text: 'Close post', onclick: async () => {
        if (!confirm('Close this post? Your crew will be told.')) return;
        await api(`api/posts/${p.id}/close`, { method: 'POST' });
        closeDialog($('#detailDialog')); refresh();
      } })));
  } else if (!closed) {
    if (!state.me) {
      body.push(h('div', { class: 'join-box' }, h('div', { text: 'Log in with Discord to ask to join this crew.' }),
        h('a', { class: 'btn discord', href: 'auth/login', text: 'Log in with Discord' })));
    } else if (p.myStatus === 'pending' || p.myStatus === 'accepted') {
      body.push(h('div', { class: 'actions' },
        h('span', { class: `status-pill ${p.myStatus}`, text: p.myStatus === 'pending' ? 'Waiting for the host to answer' : "You're on this crew" }),
        h('button', { class: 'btn danger small', text: p.myStatus === 'pending' ? 'Cancel request' : 'Leave crew', onclick: async () => {
          await api(`api/posts/${p.id}/leave`, { method: 'POST' }); openDetail(p.id); refresh();
        } })));
    } else if (p.myStatus === 'declined' || p.myStatus === 'kicked') {
      body.push(h('div', { class: 'meta', text: 'The host picked someone else for this one.' }));
    } else {
      const roleSel = h('select', {}, h('option', { value: 'any', text: 'Whatever is needed' }),
        state.opt.roles.filter((r) => r.id !== 'any').map((r) => h('option', { value: r.id, text: r.label, selected: p.roles[0] === r.id })));
      const msg = h('textarea', { rows: 2, maxlength: 300, placeholder: 'Say hi: experience, what you fly, when you can be there...' });
      const btn = h('button', { class: 'btn primary', text: p.crewCount >= p.crewNeeded ? 'Ask anyway (crew is full)' : 'Ask to join', onclick: async () => {
        if (needReady()) return;
        btn.disabled = true;
        try {
          await api(`api/posts/${p.id}/join`, { method: 'POST', body: { role: roleSel.value, message: msg.value } });
          toast('Request sent. You will get a ping here when the host answers.');
          openDetail(p.id); refresh();
        } catch (e) { toast(e.message, { err: true }); btn.disabled = false; }
      } });
      if (!state.me.rsi) body.push(h('div', { class: 'meta' }, 'Tip: ', h('button', { class: 'link', text: 'add your RSI handle', onclick: openProfile }), ' so the host can invite you in game.'));
      body.push(h('div', { class: 'join-box' }, h('label', {}, 'Role you want', roleSel), h('label', {}, 'Message to the host (optional)', msg), h('div', {}, btn)));
    }
  }

  if (state.me && !p.isHost) {
    body.push(h('div', { class: 'actions' }, h('button', { class: 'link', text: 'Report this post', onclick: async () => {
      const reason = prompt('What is wrong with this post? (scam, harassment, spam...)');
      if (!reason) return;
      try { await api(`api/posts/${p.id}/report`, { method: 'POST', body: { reason } }); toast('Thanks, a moderator will look at it.'); }
      catch (e) { toast(e.message, { err: true }); }
    } })));
  }
  $('#detailBody').replaceChildren(...body.filter(Boolean));
}

async function memberAction(p, uid, action) {
  try {
    await api(`api/posts/${p.id}/members/${uid}`, { method: 'POST', body: { action } });
    openDetail(p.id); refresh();
  } catch (e) { toast(e.message, { err: true }); }
}

// ---------- profile ----------
function openProfile() {
  const f = $('#profileForm');
  $('#profileRegion').replaceChildren(h('option', { value: '', text: 'Not set' }),
    ...state.opt.regions.map((r) => h('option', { value: r.id, text: r.label })));
  f.elements.rsi.value = state.me.rsi || '';
  f.elements.region.value = state.me.region || '';
  f.elements.bio.value = state.me.bio || '';
  $('#profileError').textContent = '';
  renderVerify();
  if (!$('#profileDialog').open) $('#profileDialog').showModal();
}

function renderVerify() {
  const me = state.me;
  const box = $('#verifyBox');
  if (!me.rsi) { box.replaceChildren(h('div', { class: 'meta', text: 'Save your RSI handle, then you can get a verified badge.' })); return; }
  if (me.verified) { box.replaceChildren(h('div', { class: 'verified', text: `✓ ${me.rsi} is verified` })); return; }
  const steps = me.verifyCode ? [
    h('div', {}, '1. Copy this code: ', h('span', { class: 'code', text: me.verifyCode })),
    h('div', {}, '2. Paste it anywhere in the "Short Bio" of your ',
      h('a', { href: 'https://robertsspaceindustries.com/account/profile', target: '_blank', rel: 'noopener noreferrer', text: 'RSI profile' }),
      ' and save.'),
    h('div', { text: state.rsiAuto
      ? '3. Press "Check now". We also keep checking by ourselves for a while, and ping you when it is done.'
      : me.verifyRequested
        ? '3. Done. A moderator will check your profile and you will get a ping here. Leave the code until then.'
        : '3. Ask again below once the code is in your bio.' }),
  ] : [];
  const status = h('div', { class: 'meta' });
  const start = async () => {
    try { await api('api/me/verify', { method: 'POST' }); await loadMe(); renderVerify(); }
    catch (e) { $('#profileError').textContent = e.message; }
  };
  const check = async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true; status.textContent = 'Checking your RSI profile…';
    try {
      const r = await api('api/me/verify/check', { method: 'POST' });
      status.textContent = r.message;
      if (r.verified) { await loadMe(); renderVerify(); toast(r.message); }
    } catch (e) { status.textContent = e.message; }
    finally { btn.disabled = false; }
  };
  let button = null;
  if (!me.verifyCode) button = h('button', { type: 'button', class: 'btn small', text: 'Start verification', onclick: start });
  else if (state.rsiAuto) button = h('button', { type: 'button', class: 'btn small', text: 'Check now', onclick: check });
  else if (!me.verifyRequested) button = h('button', { type: 'button', class: 'btn small', text: 'The code is in my bio, check it', onclick: start });
  box.replaceChildren(...[
    h('b', { text: 'Get a verified badge (optional)' }),
    h('div', { class: 'meta', text: state.rsiAuto
      ? 'Shows hosts and crews that this RSI handle is really yours. Crew Call reads your public RSI profile once to find the code.'
      : 'Shows hosts and crews that this RSI handle is really yours. A moderator checks your public RSI profile.' }),
    ...steps,
    button && h('div', {}, button),
    status,
  ].filter(Boolean));
}

async function saveProfile(e) {
  e.preventDefault();
  const f = $('#profileForm');
  try {
    await api('api/me', { method: 'PATCH', body: { rsi: f.elements.rsi.value, region: f.elements.region.value || null, bio: f.elements.bio.value } });
    const hadRsi = !!state.me.rsi;
    await loadMe();
    if (!hadRsi && state.me.rsi) { renderVerify(); toast('Profile saved. You can post and join crews now.'); return; }
    closeDialog($('#profileDialog'));
    toast('Profile saved.');
  } catch (err) { $('#profileError').textContent = err.message; }
}

// ---------- dialogs, live updates, boot ----------
function closeDialog(d) {
  if (!d.open) return;
  d.close();
  if (d.id === 'detailDialog') { state.detailId = null; history.replaceState(null, '', location.pathname); }
}

function liveUpdates() {
  const es = new EventSource('api/events');
  let timer;
  // If a proxy buffers the event stream, fall back to checking every 20 s.
  let live = false;
  es.addEventListener('open', () => { live = true; });
  es.addEventListener('error', () => { live = false; });
  setInterval(() => { if (!live) { refresh(); if (state.detailId && $('#detailDialog').open) openDetail(state.detailId); } }, 20_000);
  es.addEventListener('posts', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { refresh(); if (state.detailId && $('#detailDialog').open) openDetail(state.detailId); }, 400);
  });
  es.addEventListener('notify', (e) => {
    const { text, postId } = JSON.parse(e.data);
    toast(text, { postId });
    if (!postId) loadMe().then(() => { if ($('#profileDialog')?.open) renderVerify(); }).catch(() => {});
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('Crew Call', { body: text });
  });
}

async function loadMe() {
  const { user } = await api('api/me');
  state.me = user;
  renderUser();
}

async function boot() {
  const [opt, cfg] = await Promise.all([api('api/options'), api('api/config')]);
  state.opt = opt;
  state.devLogin = cfg.devLogin;
  state.rsiAuto = !!cfg.rsiAutoVerify;
  state.requireRsi = cfg.requireRsi;
  $('#siteName').textContent = cfg.siteName;
  await loadMe();
  buildFilters();

  document.querySelectorAll('.tab').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
  $('#newPostBtn').onclick = () => openPostForm();
  $('#postForm').addEventListener('submit', submitPost);
  $('#profileForm').addEventListener('submit', saveProfile);
  $('#termsCheck').onchange = () => { $('#termsAccept').disabled = !$('#termsCheck').checked; };
  $('#termsLater').onclick = () => closeDialog($('#termsDialog'));
  $('#termsAccept').onclick = async () => {
    try {
      await api('api/me/terms', { method: 'POST', body: { accept: true } });
      await loadMe();
      closeDialog($('#termsDialog'));
      if (state.requireRsi && !state.me.rsi) openProfile();
    } catch (e) { toast(e.message, { err: true }); }
  };
  $('#deleteAccount').onclick = async () => {
    if (!confirm('Delete your Crew Call account? Your posts, requests and profile are removed for good.')) return;
    try {
      await api('api/me', { method: 'DELETE' });
      closeDialog($('#profileDialog'));
      state.me = null; renderUser(); refresh();
      toast('Your account and data were deleted.');
    } catch (e) { toast(e.message, { err: true }); }
  };
  document.querySelectorAll('dialog').forEach((d) => {
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) closeDialog(d); });
    d.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(d); });
  });
  window.addEventListener('hashchange', () => { const m = location.hash.match(/^#post-(\d+)$/); if (m) openDetail(m[1]); });

  const params = new URLSearchParams(location.search);
  if (params.get('login') === 'failed') toast('Discord login did not finish. Please try again.', { err: true });
  if (params.get('login') === 'banned') toast('This account is banned from Crew Call.', { err: true });
  if (params.get('login') === 'tooyoung') toast(`Your Discord account is too new. Accounts must be at least ${cfg.minAccountDays} days old.`, { err: true });
  if (params.has('claim') && state.me) {
    try { await api('api/admin/claim', { method: 'POST', body: { code: params.get('claim') } }); await loadMe(); toast('You are now an admin.'); }
    catch (e) { toast(e.message, { err: true }); }
  }
  if (params.has('login') || params.has('claim')) history.replaceState(null, '', location.pathname + location.hash);
  if (state.me && !state.me.termsAccepted) openTerms();
  else if (state.me && state.requireRsi && !state.me.rsi) openProfile();

  await refresh();
  liveUpdates();
  setInterval(refresh, 60_000); // keeps "in 12 min" labels fresh and drops expired posts
  const m = location.hash.match(/^#post-(\d+)$/);
  if (m) openDetail(m[1]);
  if (state.me && 'Notification' in window && Notification.permission === 'default') {
    document.addEventListener('click', () => Notification.requestPermission(), { once: true });
  }
}

boot().catch((e) => toast(`Could not start: ${e.message}`, { err: true }));
