// Crew Call web app: Discord login, LFG posts, join requests, live updates.
import express from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { readFileSync } from 'node:fs';
import { openDb } from './db.js';
import * as O from './options.js';
import { fetchCitizen } from './rsi.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const SESSION_DAYS = 30;
const here = dirname(fileURLToPath(import.meta.url));

export function createApp(cfg) {
  const db = openDb(cfg.dbFile);
  const app = express();
  const secureCookies = cfg.baseUrl.startsWith('https://');
  const admins = new Set(cfg.adminIds);
  // is_admin: 0 = player, 1 = admin, 2 = owner (claimed with ADMIN_CLAIM_CODE).
  // Owners (and ADMIN_DISCORD_IDS) can make and remove admins; admins do everything else.
  const isAdmin = (id) => admins.has(id) || !!q('SELECT is_admin FROM users WHERE id = ?').get(id)?.is_admin;
  const isOwner = (id) => admins.has(id) || q('SELECT is_admin FROM users WHERE id = ?').get(id)?.is_admin === 2;
  // The app may live under a sub-path (e.g. https://example.com/crewcall). The
  // proxy strips that prefix; we only need it for redirects and cookie paths.
  const home = `${new URL(cfg.baseUrl).pathname.replace(/\/$/, '')}/`;
  const termsVersion = cfg.termsVersion || '2026-12-24';
  const requireRsi = cfg.requireRsi !== false;
  const minAccountDays = cfg.minAccountDays ?? 30;
  const rsiAuto = !!cfg.rsiAutoVerify;
  const rsiFetch = cfg.rsiFetch || fetch;
  if (cfg.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // ---------- helpers ----------
  const now = () => Date.now();
  const q = (sql) => db.prepare(sql);
  const token = () => randomBytes(32).toString('base64url');

  function parseCookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  function setCookie(res, name, value, maxAgeSec) {
    const bits = [`${name}=${encodeURIComponent(value)}`, `Path=${home}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (secureCookies) bits.push('Secure');
    res.append('Set-Cookie', bits.join('; '));
  }

  class Bad extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }
  const wrap = (fn) => (req, res) => {
    try {
      const out = fn(req, res);
      if (out instanceof Promise) out.catch((e) => fail(res, e));
    } catch (e) { fail(res, e); }
  };
  function fail(res, e) {
    if (!(e instanceof Bad)) console.error(e);
    if (!res.headersSent) res.status(e.code || 500).json({ error: e instanceof Bad ? e.message : 'Server error' });
  }

  // Simple per-user rate limit: max `n` hits per `windowMs` for a key.
  const hits = new Map();
  function limit(key, n, windowMs) {
    const t = now();
    const list = (hits.get(key) || []).filter((x) => t - x < windowMs);
    if (list.length >= n) throw new Bad('Slow down a little and try again later.', 429);
    list.push(t);
    hits.set(key, list);
  }

  // Validation
  const str = (v, max, name, required = false) => {
    const s = typeof v === 'string' ? v.trim().replace(/\s+/g, (m) => (m.includes('\n') ? '\n' : ' ')) : '';
    if (required && !s) throw new Bad(`${name} is required.`);
    if (s.length > max) throw new Bad(`${name} is too long (max ${max}).`);
    return s;
  };
  const pick = (v, list, name) => {
    if (!O.ids(list).includes(v)) throw new Bad(`Pick a valid ${name}.`);
    return v;
  };
  const int = (v, min, max, name) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Bad(`${name} must be ${min}-${max}.`);
    return n;
  };

  // ---------- sessions ----------
  function currentUser(req) {
    const sid = parseCookies(req).cc_sid;
    if (!sid) return null;
    const row = q(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                   WHERE s.id = ? AND s.expires_at > ?`).get(sid, now());
    if (!row || row.banned) return null;
    return row;
  }
  function startSession(res, userId) {
    const sid = token();
    q('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(sid, userId, now() + SESSION_DAYS * DAY);
    setCookie(res, 'cc_sid', sid, SESSION_DAYS * 86400);
  }
  function upsertUser(u) {
    const t = now();
    q(`INSERT INTO users (id, username, global_name, avatar, created_at, last_seen)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET username = excluded.username, global_name = excluded.global_name,
         avatar = excluded.avatar, last_seen = excluded.last_seen`)
      .run(u.id, u.username, u.global_name || null, u.avatar || null, t, t);
    return q('SELECT * FROM users WHERE id = ?').get(u.id);
  }

  // Public view of a user (what anyone can see).
  const pub = (u) => ({
    id: u.id,
    name: u.global_name || u.username,
    avatar: u.avatar && !u.id.startsWith('dev-')
      ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null,
    rsi: u.rsi_handle || null,
    verified: !!u.rsi_verified,
  });

  // Discord ids are snowflakes: the top bits are the account's creation time.
  const discordCreatedAt = (id) => /^\d{15,20}$/.test(id) ? Number((BigInt(id) >> 22n) + 1420070400000n) : null;

  // ---------- security headers + body ----------
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://cdn.discordapp.com; " +
        "style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });
  app.use(express.json({ limit: '32kb' }));

  // Mutating API calls must carry this header. Browsers can't add it cross-site
  // without a CORS preflight (which we never allow), so it blocks CSRF.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.get('X-CrewCall') !== '1') return res.status(403).json({ error: 'Missing header' });
    req.user = currentUser(req);
    next();
  });
  const needUser = (req) => { if (!req.user) throw new Bad('Log in with Discord first.', 401); return req.user; };
  // Posting and joining also need the current Terms accepted and an RSI handle.
  const needReady = (req) => {
    const u = needUser(req);
    if (u.tos_version !== termsVersion) throw new Bad('Please accept the Terms of Service first.', 403);
    if (requireRsi && !u.rsi_handle) throw new Bad('Add your RSI handle to your profile first.', 403);
    return u;
  };

  // ---------- live updates (Server-Sent Events) ----------
  const streams = new Set();
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const s = { res, userId: req.user?.id || null };
    streams.add(s);
    res.write('retry: 5000\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); streams.delete(s); });
  });
  function broadcast(type, data, onlyUserIds) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const s of streams) if (!onlyUserIds || onlyUserIds.includes(s.userId)) s.res.write(msg);
  }
  const notify = (userIds, text, postId) => broadcast('notify', { text, postId }, userIds.filter(Boolean));

  // ---------- auth ----------
  app.get('/auth/login', (req, res) => {
    if (!cfg.discord.clientId) return res.status(500).send('Discord login is not configured. See README.');
    const state = token();
    setCookie(res, 'cc_state', state, 600);
    const p = new URLSearchParams({
      client_id: cfg.discord.clientId, response_type: 'code', scope: 'identify',
      redirect_uri: `${cfg.baseUrl}/auth/callback`, state, prompt: 'none',
    });
    res.redirect(`https://discord.com/oauth2/authorize?${p}`);
  });

  app.get('/auth/callback', async (req, res) => {
    try {
      const { code, state } = req.query;
      if (!code || !state || state !== parseCookies(req).cc_state) return res.redirect(home + '?login=failed');
      setCookie(res, 'cc_state', '', 0);
      const tok = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.discord.clientId, client_secret: cfg.discord.clientSecret,
          grant_type: 'authorization_code', code: String(code), redirect_uri: `${cfg.baseUrl}/auth/callback`,
        }),
      }).then((r) => r.json());
      if (!tok.access_token) return res.redirect(home + '?login=failed');
      const me = await fetch('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${tok.access_token}` },
      }).then((r) => r.json());
      if (!me.id) return res.redirect(home + '?login=failed');
      // Throwaway accounts: Discord account must be at least N days old.
      const created = discordCreatedAt(me.id);
      if (minAccountDays && created && now() - created < minAccountDays * DAY) return res.redirect(home + '?login=tooyoung');
      const user = upsertUser(me);
      if (user.banned) return res.redirect(home + '?login=banned');
      startSession(res, user.id);
      res.redirect(home);
    } catch (e) {
      console.error('Discord login failed:', e.message);
      res.redirect(home + '?login=failed');
    }
  });

  // Local testing without a Discord app: DEV_LOGIN=1, then /auth/dev?name=Alice
  if (cfg.devLogin) {
    app.get('/auth/dev', (req, res) => {
      const name = String(req.query.name || 'Tester').replace(/[^\w-]/g, '').slice(0, 24) || 'Tester';
      const user = upsertUser({ id: `dev-${name.toLowerCase()}`, username: name.toLowerCase(), global_name: name });
      startSession(res, user.id);
      res.redirect(home);
    });
  }

  app.post('/auth/logout', (req, res) => {
    const sid = parseCookies(req).cc_sid;
    if (sid) q('DELETE FROM sessions WHERE id = ?').run(sid);
    setCookie(res, 'cc_sid', '', 0);
    res.json({ ok: true });
  });

  // ---------- profile ----------
  app.get('/api/options', (req, res) => res.json(O.ALL));
  app.get('/api/config', (req, res) => res.json({
    devLogin: cfg.devLogin, siteName: cfg.siteName, termsVersion, requireRsi, minAccountDays, rsiAutoVerify: rsiAuto,
  }));

  app.get('/api/me', wrap((req, res) => {
    if (!req.user) return res.json({ user: null });
    const u = req.user;
    res.json({ user: {
      ...pub(u), username: u.username, region: u.region, bio: u.bio, admin: isAdmin(u.id), owner: isOwner(u.id),
      termsAccepted: u.tos_version === termsVersion,
      verifyCode: u.rsi_verified ? null : u.rsi_code, verifyRequested: !!u.rsi_requested,
    } });
  }));

  app.post('/api/me/terms', wrap((req, res) => {
    const u = needUser(req);
    if (req.body.accept !== true) throw new Bad('You need to accept the Terms to use Crew Call.');
    q('UPDATE users SET tos_version = ?, tos_at = ? WHERE id = ?').run(termsVersion, now(), u.id);
    res.json({ ok: true });
  }));

  app.patch('/api/me', wrap((req, res) => {
    const u = needUser(req);
    const rsi = str(req.body.rsi, 40, 'RSI handle');
    if (rsi && !/^[\w-]{3,40}$/.test(rsi)) throw new Bad('RSI handles use letters, numbers, - and _ only.');
    if (requireRsi && !rsi) throw new Bad('Your RSI handle is required.');
    if (rsi) {
      const taken = q('SELECT id FROM users WHERE rsi_handle = ? COLLATE NOCASE AND rsi_verified = 1 AND id != ?').get(rsi, u.id);
      if (taken) throw new Bad('That RSI handle is verified on another account. Contact a moderator if it is yours.');
    }
    const region = req.body.region ? pick(req.body.region, O.REGIONS, 'region') : null;
    const bio = str(req.body.bio, 300, 'About you');
    // Changing the handle drops any earlier verification.
    const changed = (rsi || null)?.toLowerCase() !== (u.rsi_handle || null)?.toLowerCase();
    q(`UPDATE users SET rsi_handle = ?, region = ?, bio = ?,
       rsi_verified = CASE WHEN ? THEN 0 ELSE rsi_verified END,
       rsi_requested = CASE WHEN ? THEN 0 ELSE rsi_requested END,
       rsi_code = CASE WHEN ? THEN NULL ELSE rsi_code END WHERE id = ?`)
      .run(rsi || null, region, bio, changed ? 1 : 0, changed ? 1 : 0, changed ? 1 : 0, u.id);
    res.json({ ok: true });
  }));

  // Delete everything we store about you. Posts you host are removed too.
  app.delete('/api/me', wrap((req, res) => {
    const u = needUser(req);
    q('DELETE FROM users WHERE id = ?').run(u.id);
    setCookie(res, 'cc_sid', '', 0);
    broadcast('posts', {});
    res.json({ ok: true });
  }));

  // RSI verification: the player puts a code in their RSI profile bio.
  // With RSI_AUTO_VERIFY on, Crew Call reads that one public profile page to
  // find it (when the player presses Check, and every few minutes while a
  // request is open). Otherwise a moderator checks it by hand.
  // Note: RSI's Terms of Service restrict automated access to their website;
  // whoever runs a Crew Call server decides whether to turn this on.
  app.post('/api/me/verify', wrap((req, res) => {
    const u = needUser(req);
    if (!u.rsi_handle) throw new Bad('Add your RSI handle first.');
    if (u.rsi_verified) throw new Bad('Your RSI handle is already verified.');
    limit(`verify:${u.id}`, 5, DAY);
    const code = u.rsi_code || `CREWCALL-${randomBytes(4).toString('hex').toUpperCase()}`;
    q('UPDATE users SET rsi_code = ?, rsi_requested = 1, rsi_requested_at = ? WHERE id = ?').run(code, now(), u.id);
    res.json({ code });
  }));

  // One RSI page check for one user. -> { verified, message }
  let lastRsiFetch = 0;
  async function checkRsi(uid) {
    const u = q('SELECT * FROM users WHERE id = ?').get(uid);
    if (!u?.rsi_handle || !u.rsi_code || u.rsi_verified) return { verified: !!u?.rsi_verified, message: 'Nothing to check.' };
    // Never more than one RSI request every 2 seconds from this server.
    const wait = lastRsiFetch + 2000 - now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRsiFetch = now();
    q('UPDATE users SET rsi_checked_at = ? WHERE id = ?').run(now(), uid);
    const page = await fetchCitizen(u.rsi_handle, rsiFetch);
    if (page.status === 'notfound') return { verified: false, message: `No RSI citizen called "${u.rsi_handle}". Check the spelling in your profile.` };
    if (page.status !== 'ok') return { verified: false, message: 'Could not reach the RSI website right now. Try again in a few minutes.' };
    if (!page.bio.toUpperCase().includes(u.rsi_code.toUpperCase())) {
      return { verified: false, message: `The code is not in the bio of ${page.handle} yet. RSI can take a minute to show a saved bio.` };
    }
    const fresh = q('SELECT * FROM users WHERE id = ?').get(uid);
    if (!fresh || fresh.rsi_handle?.toLowerCase() !== page.handle.toLowerCase()) return { verified: false, message: 'Your handle changed, start again.' };
    const taken = q('SELECT id FROM users WHERE rsi_handle = ? COLLATE NOCASE AND rsi_verified = 1 AND id != ?').get(page.handle, uid);
    if (taken) return { verified: false, message: 'That RSI handle is verified on another account. Contact a moderator if it is yours.' };
    q('UPDATE users SET rsi_handle = ?, rsi_verified = 1, rsi_requested = 0 WHERE id = ?').run(page.handle, uid);
    notify([uid], `Your RSI handle ${page.handle} is verified. You can remove the code from your RSI bio now.`);
    return { verified: true, message: `${page.handle} is verified. You can remove the code from your bio now.` };
  }

  app.post('/api/me/verify/check', wrap(async (req, res) => {
    const u = needUser(req);
    if (!rsiAuto) throw new Bad('Automatic checks are off on this server: a moderator will check your profile.');
    if (!u.rsi_code) throw new Bad('Start verification first.');
    if (u.rsi_verified) return res.json({ verified: true, message: 'Already verified.' });
    limit(`rsicheck:${u.id}`, 6, HOUR);
    limit('rsicheck:all', 60, 60_000);
    res.json(await checkRsi(u.id));
  }));

  // Open requests are re-checked in the background: every 3 minutes for the
  // first hour, then every 30 minutes, for up to 2 days.
  let rsiBusy = false;
  async function rsiSweep() {
    if (!rsiAuto || rsiBusy) return;
    rsiBusy = true;
    try {
      const t = now();
      const due = q(`SELECT id FROM users WHERE rsi_requested = 1 AND rsi_verified = 0 AND rsi_code IS NOT NULL
        AND rsi_handle IS NOT NULL AND rsi_requested_at > ?
        AND (rsi_checked_at IS NULL OR rsi_checked_at < ? - CASE WHEN rsi_requested_at > ? THEN 180000 ELSE 1800000 END)
        ORDER BY rsi_checked_at LIMIT 10`).all(t - 2 * DAY, t, t - HOUR);
      for (const { id } of due) await checkRsi(id);
    } catch (e) { console.error('RSI sweep failed:', e.message); }
    finally { rsiBusy = false; }
  }

  // ---------- posts ----------
  function readPostBody(b) {
    const activity = pick(b.activity, O.ACTIVITIES, 'activity');
    const startNow = b.startNow !== false;
    let startAt = now();
    if (!startNow) {
      startAt = Number(b.startAt);
      if (!Number.isFinite(startAt) || startAt < now() - 15 * 60_000 || startAt > now() + 14 * DAY) {
        throw new Bad('Start time must be within the next 14 days.');
      }
    }
    const roles = Array.isArray(b.roles) ? [...new Set(b.roles)].slice(0, 12) : [];
    roles.forEach((r) => pick(r, O.ROLES, 'role'));
    return {
      title: str(b.title, 80, 'Title', true),
      description: str(b.description, 1000, 'Description'),
      activity,
      mission: str(b.mission, 120, 'Mission'),
      system: pick(b.system, O.SYSTEMS, 'system'),
      location: str(b.location, 80, 'Location'),
      crew_needed: int(b.crewNeeded, 1, 50, 'Crew needed'),
      focus: pick(b.focus, O.FOCUS, 'focus'),
      style: pick(b.style, O.STYLES, 'play style'),
      roles: JSON.stringify(roles),
      region: pick(b.region, O.REGIONS, 'region'),
      language: pick(b.language, O.LANGUAGES, 'language'),
      voice: pick(b.voice, O.VOICE, 'voice option'),
      experience: pick(b.experience, O.EXPERIENCE, 'experience level'),
      legality: pick(b.legality, O.LEGALITY, 'legality'),
      risk: pick(b.risk, O.RISK, 'PvP option'),
      payout: pick(b.payout, O.PAYOUT, 'payout'),
      ship: str(b.ship, 60, 'Ship'),
      start_at: startAt,
      duration_min: int(b.durationMin, 15, 12 * 60, 'Duration (minutes)'),
    };
  }
  const expiresFor = (p) => p.start_at + (p.duration_min + 60) * 60_000;

  const getPost = (id) => q('SELECT * FROM posts WHERE id = ?').get(Number(id));
  const crewOf = (postId) => q(`SELECT m.*, u.username, u.global_name, u.avatar, u.rsi_handle, u.rsi_verified, u.id AS uid
                                FROM members m JOIN users u ON u.id = m.user_id
                                WHERE m.post_id = ? ORDER BY m.created_at`).all(postId);

  // Shape a post for one viewer. Contact details (Discord usernames) are only
  // shown to the host and accepted crew, so posting never exposes anyone.
  function view(p, viewer, full = false) {
    const host = q('SELECT * FROM users WHERE id = ?').get(p.host_id);
    const crew = crewOf(p.id);
    const accepted = crew.filter((m) => m.status === 'accepted');
    const mine = viewer ? crew.find((m) => m.user_id === viewer.id) : null;
    const isHost = viewer?.id === p.host_id;
    const inCrew = isHost || mine?.status === 'accepted';
    const out = {
      id: p.id, title: p.title, description: p.description, activity: p.activity, mission: p.mission,
      system: p.system, location: p.location, crewNeeded: p.crew_needed, crewCount: accepted.length,
      focus: p.focus, style: p.style, roles: JSON.parse(p.roles), region: p.region, language: p.language,
      voice: p.voice, experience: p.experience, legality: p.legality, risk: p.risk, payout: p.payout,
      ship: p.ship, startAt: p.start_at, durationMin: p.duration_min, status: p.status,
      createdAt: p.created_at, expiresAt: p.expires_at,
      host: pub(host), isHost, myStatus: mine?.status || null,
      pendingCount: isHost ? crew.filter((m) => m.status === 'pending').length : undefined,
    };
    if (full) {
      out.crew = accepted.map((m) => ({ ...pub({ ...m, id: m.uid }), role: m.role,
        discord: inCrew ? m.username : undefined }));
      if (inCrew) out.hostDiscord = host.username;
      if (isHost) {
        out.requests = crew.filter((m) => m.status === 'pending')
          .map((m) => ({ ...pub({ ...m, id: m.uid }), role: m.role, message: m.message, at: m.created_at }));
      }
      if (mine) out.myMessage = mine.message;
    }
    return out;
  }

  function closeExpired() {
    const r = q("UPDATE posts SET status = 'closed' WHERE status = 'open' AND expires_at <= ?").run(now());
    if (r.changes) broadcast('posts', {});
  }

  app.get('/api/posts', wrap((req, res) => {
    closeExpired();
    const f = req.query;
    const where = ["status = 'open'"];
    const args = [];
    for (const [key, col] of [['activity', 'activity'], ['system', 'system'], ['focus', 'focus'],
      ['style', 'style'], ['region', 'region'], ['language', 'language'], ['legality', 'legality'],
      ['risk', 'risk'], ['experience', 'experience']]) {
      if (f[key]) { where.push(`${col} = ?`); args.push(String(f[key])); }
    }
    if (f.when === 'now') { where.push('start_at <= ?'); args.push(now() + 30 * 60_000); }
    if (f.when === 'later') { where.push('start_at > ?'); args.push(now() + 30 * 60_000); }
    if (f.q) {
      where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR mission LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\' OR ship LIKE ? ESCAPE '\\')");
      const like = `%${String(f.q).slice(0, 60).replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      args.push(like, like, like, like, like);
    }
    let rows = q(`SELECT * FROM posts WHERE ${where.join(' AND ')} ORDER BY start_at ASC LIMIT 200`).all(...args);
    let posts = rows.map((p) => view(p, req.user));
    if (f.role) posts = posts.filter((p) => p.roles.includes(f.role) || p.roles.includes('any') || !p.roles.length);
    if (f.open === '1') posts = posts.filter((p) => p.crewCount < p.crewNeeded);
    res.json({ posts });
  }));

  app.get('/api/posts/:id', wrap((req, res) => {
    const p = getPost(req.params.id);
    if (!p) throw new Bad('That post does not exist.', 404);
    res.json({ post: view(p, req.user, true) });
  }));

  app.get('/api/my', wrap((req, res) => {
    const u = needUser(req);
    closeExpired();
    const hosting = q("SELECT * FROM posts WHERE host_id = ? AND status = 'open' ORDER BY start_at").all(u.id);
    const joined = q(`SELECT p.* FROM posts p JOIN members m ON m.post_id = p.id
                      WHERE m.user_id = ? AND m.status IN ('pending','accepted') AND p.status = 'open'
                      ORDER BY p.start_at`).all(u.id);
    res.json({ hosting: hosting.map((p) => view(p, u)), joined: joined.map((p) => view(p, u)) });
  }));

  app.post('/api/posts', wrap((req, res) => {
    const u = needReady(req);
    closeExpired();
    const open = q("SELECT COUNT(*) AS n FROM posts WHERE host_id = ? AND status = 'open'").get(u.id).n;
    if (open >= cfg.maxOpenPosts) throw new Bad(`You already have ${open} open post(s). Close one first.`);
    const p = readPostBody(req.body || {});
    limit(`post:${u.id}`, 6, HOUR); // counts only valid posts
    const t = now();
    const cols = Object.keys(p);
    const r = q(`INSERT INTO posts (host_id, ${cols.join(', ')}, created_at, expires_at)
                 VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?)`)
      .run(u.id, ...Object.values(p), t, expiresFor(p));
    const post = getPost(r.lastInsertRowid);
    broadcast('posts', { id: post.id });
    sendWebhook(post, u);
    res.json({ post: view(post, u, true) });
  }));

  function hostPost(req) {
    const u = needUser(req);
    const p = getPost(req.params.id);
    if (!p) throw new Bad('That post does not exist.', 404);
    if (p.host_id !== u.id && !isAdmin(u.id)) throw new Bad('Only the host can do that.', 403);
    return { u, p };
  }

  app.patch('/api/posts/:id', wrap((req, res) => {
    const { u, p } = hostPost(req);
    if (p.status !== 'open') throw new Bad('This post is closed.');
    const next = readPostBody(req.body || {});
    const accepted = crewOf(p.id).filter((m) => m.status === 'accepted').length;
    if (next.crew_needed < accepted) throw new Bad(`You already have ${accepted} crew accepted.`);
    const cols = Object.keys(next);
    q(`UPDATE posts SET ${cols.map((c) => `${c} = ?`).join(', ')}, expires_at = ? WHERE id = ?`)
      .run(...Object.values(next), expiresFor(next), p.id);
    broadcast('posts', { id: p.id });
    res.json({ post: view(getPost(p.id), u, true) });
  }));

  app.post('/api/posts/:id/close', wrap((req, res) => {
    const { p } = hostPost(req);
    q("UPDATE posts SET status = 'closed' WHERE id = ?").run(p.id);
    const crew = crewOf(p.id).filter((m) => ['pending', 'accepted'].includes(m.status)).map((m) => m.user_id);
    broadcast('posts', { id: p.id });
    notify(crew, `"${p.title}" was closed by the host.`, p.id);
    res.json({ ok: true });
  }));

  app.post('/api/posts/:id/join', wrap((req, res) => {
    const u = needReady(req);
    limit(`join:${u.id}`, 30, HOUR);
    const p = getPost(req.params.id);
    if (!p || p.status !== 'open' || p.expires_at <= now()) throw new Bad('This post is no longer open.');
    if (p.host_id === u.id) throw new Bad('You are the host of this post.');
    const existing = q('SELECT * FROM members WHERE post_id = ? AND user_id = ?').get(p.id, u.id);
    if (existing && ['kicked', 'declined'].includes(existing.status)) throw new Bad('The host did not accept you for this one.');
    if (existing && ['pending', 'accepted'].includes(existing.status)) throw new Bad('You already asked to join.');
    const role = req.body.role ? pick(req.body.role, O.ROLES, 'role') : 'any';
    const message = str(req.body.message, 300, 'Message');
    q(`INSERT INTO members (post_id, user_id, status, role, message, created_at) VALUES (?, ?, 'pending', ?, ?, ?)
       ON CONFLICT(post_id, user_id) DO UPDATE SET status = 'pending', role = excluded.role,
       message = excluded.message, created_at = excluded.created_at`).run(p.id, u.id, role, message, now());
    broadcast('posts', { id: p.id });
    notify([p.host_id], `${pub(u).name} wants to join "${p.title}".`, p.id);
    res.json({ ok: true });
  }));

  app.post('/api/posts/:id/leave', wrap((req, res) => {
    const u = needUser(req);
    const p = getPost(req.params.id);
    if (!p) throw new Bad('That post does not exist.', 404);
    const r = q("UPDATE members SET status = 'left' WHERE post_id = ? AND user_id = ? AND status IN ('pending','accepted')")
      .run(p.id, u.id);
    if (r.changes) {
      broadcast('posts', { id: p.id });
      notify([p.host_id], `${pub(u).name} left "${p.title}".`, p.id);
    }
    res.json({ ok: true });
  }));

  app.post('/api/posts/:id/members/:uid', wrap((req, res) => {
    const { p } = hostPost(req);
    const action = req.body.action;
    const m = q('SELECT * FROM members WHERE post_id = ? AND user_id = ?').get(p.id, req.params.uid);
    if (!m) throw new Bad('That player is not on this post.', 404);
    if (action === 'accept') {
      if (m.status !== 'pending') throw new Bad('That request is not pending.');
      const accepted = crewOf(p.id).filter((x) => x.status === 'accepted').length;
      if (accepted >= p.crew_needed) throw new Bad('Your crew is full. Raise "crew needed" first.');
      q("UPDATE members SET status = 'accepted' WHERE post_id = ? AND user_id = ?").run(p.id, m.user_id);
      notify([m.user_id], `You're in! "${p.title}" accepted you. Open it to see how to meet up.`, p.id);
    } else if (action === 'decline' || action === 'kick') {
      q('UPDATE members SET status = ? WHERE post_id = ? AND user_id = ?')
        .run(action === 'kick' ? 'kicked' : 'declined', p.id, m.user_id);
      notify([m.user_id], `Your spot on "${p.title}" didn't work out this time.`, p.id);
    } else throw new Bad('Unknown action.');
    broadcast('posts', { id: p.id });
    res.json({ ok: true });
  }));

  app.post('/api/posts/:id/report', wrap((req, res) => {
    const u = needUser(req);
    limit(`report:${u.id}`, 10, HOUR);
    const p = getPost(req.params.id);
    if (!p) throw new Bad('That post does not exist.', 404);
    const reason = str(req.body.reason, 500, 'Reason', true);
    q('INSERT INTO reports (post_id, reporter_id, reason, created_at) VALUES (?, ?, ?, ?)').run(p.id, u.id, reason, now());
    res.json({ ok: true });
  }));

  // ---------- moderation ----------
  const needAdmin = (req) => { const u = needUser(req); if (!isAdmin(u.id)) throw new Bad('Admins only.', 403); return u; };

  app.get('/api/admin/reports', wrap((req, res) => {
    needAdmin(req);
    const rows = q(`SELECT r.*, p.title, p.host_id, u.username AS reporter FROM reports r
                    LEFT JOIN posts p ON p.id = r.post_id JOIN users u ON u.id = r.reporter_id
                    WHERE r.resolved = 0 ORDER BY r.created_at DESC LIMIT 200`).all();
    res.json({ reports: rows });
  }));
  app.post('/api/admin/reports/:id/resolve', wrap((req, res) => {
    needAdmin(req);
    q('UPDATE reports SET resolved = 1 WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  }));
  // First admin: open <site>/?claim=<ADMIN_CLAIM_CODE> while logged in. Works once.
  app.post('/api/admin/claim', wrap((req, res) => {
    const u = needUser(req);
    limit(`claim:${u.id}`, 5, HOUR);
    const want = Buffer.from(String(cfg.adminClaimCode || ''));
    const got = Buffer.from(String(req.body.code || ''));
    if (!want.length || want.length !== got.length || !timingSafeEqual(want, got)) throw new Bad('Wrong claim code.', 403);
    if (q('SELECT 1 FROM users WHERE is_admin = 2').get()) throw new Bad('An admin was already claimed.', 409);
    q('UPDATE users SET is_admin = 2 WHERE id = ?').run(u.id);
    res.json({ ok: true });
  }));

  // ---------- admin: users ----------
  const adminUser = (u) => ({
    ...pub(u), username: u.username, banned: !!u.banned, admin: isAdmin(u.id), owner: isOwner(u.id),
    requested: !!u.rsi_requested, code: u.rsi_verified ? null : u.rsi_code,
    joinedAt: u.created_at, lastSeen: u.last_seen, discordCreatedAt: discordCreatedAt(u.id),
    openPosts: q("SELECT COUNT(*) AS n FROM posts WHERE host_id = ? AND status = 'open'").get(u.id).n,
  });
  app.get('/api/admin/users', wrap((req, res) => {
    needAdmin(req);
    const text = String(req.query.q || '').trim().slice(0, 60);
    const like = `%${text.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const where = {
      all: '1', admins: 'is_admin > 0', banned: 'banned = 1', verified: 'rsi_verified = 1',
      unverified: 'rsi_verified = 0', waiting: 'rsi_requested = 1 AND rsi_verified = 0',
    }[req.query.filter] || '1';
    let rows = q(`SELECT * FROM users WHERE ${where} AND (? = '' OR id = ? OR username LIKE ? ESCAPE '\\'
      OR global_name LIKE ? ESCAPE '\\' OR rsi_handle LIKE ? ESCAPE '\\') ORDER BY last_seen DESC LIMIT 100`)
      .all(text, text, like, like, like);
    if (req.query.filter === 'admins') rows = rows.concat(q('SELECT * FROM users WHERE is_admin = 0').all().filter((u) => admins.has(u.id)));
    res.json({ users: rows.map(adminUser), total: q('SELECT COUNT(*) AS n FROM users').get().n });
  }));

  // One endpoint for every user action. Body: { action, rsi? }
  app.post('/api/admin/users/:uid', wrap((req, res) => {
    const me = needAdmin(req);
    const u = q('SELECT * FROM users WHERE id = ?').get(req.params.uid);
    if (!u) throw new Bad('No such user.', 404);
    const action = req.body.action;
    switch (action) {
      case 'verify': {
        // Verify by hand, with or without the bio code. Optionally set/correct the handle.
        let handle = u.rsi_handle;
        if (req.body.rsi !== undefined && req.body.rsi !== '') {
          handle = str(req.body.rsi, 40, 'RSI handle');
          if (!/^[\w-]{3,40}$/.test(handle)) throw new Bad('RSI handles use letters, numbers, - and _ only.');
        }
        if (!handle) throw new Bad('This player has no RSI handle yet: type one in.');
        const taken = q('SELECT id FROM users WHERE rsi_handle = ? COLLATE NOCASE AND rsi_verified = 1 AND id != ?').get(handle, u.id);
        if (taken) throw new Bad('That handle is already verified on another account.');
        q('UPDATE users SET rsi_handle = ?, rsi_verified = 1, rsi_requested = 0 WHERE id = ?').run(handle, u.id);
        notify([u.id], `Your RSI handle ${handle} was verified by a moderator.`);
        break;
      }
      case 'unverify':
        q('UPDATE users SET rsi_verified = 0, rsi_requested = 0 WHERE id = ?').run(u.id);
        break;
      case 'reject':
        q('UPDATE users SET rsi_requested = 0 WHERE id = ?').run(u.id);
        notify([u.id], 'We could not find your code on your RSI profile. Check your bio and ask again.');
        break;
      case 'ban':
        if (u.id === me.id) throw new Bad('You cannot ban yourself.');
        if (isAdmin(u.id)) throw new Bad('Remove their admin role first.');
        q('UPDATE users SET banned = 1 WHERE id = ?').run(u.id);
        q('DELETE FROM sessions WHERE user_id = ?').run(u.id);
        q("UPDATE posts SET status = 'closed' WHERE host_id = ? AND status = 'open'").run(u.id);
        break;
      case 'unban':
        q('UPDATE users SET banned = 0 WHERE id = ?').run(u.id);
        break;
      case 'admin':
      case 'unadmin':
        if (!isOwner(me.id)) throw new Bad('Only the owner can change admins.', 403);
        if (isOwner(u.id)) throw new Bad('Owners cannot be changed here.');
        if (action === 'admin' && u.banned) throw new Bad('Unban them first.');
        q('UPDATE users SET is_admin = ? WHERE id = ?').run(action === 'admin' ? 1 : 0, u.id);
        if (action === 'admin') notify([u.id], 'You are now a Crew Call admin. Reload the page to see the Admin tab.');
        break;
      default:
        throw new Bad('Unknown action.');
    }
    broadcast('posts', {});
    res.json({ user: adminUser(q('SELECT * FROM users WHERE id = ?').get(u.id)) });
  }));

  // ---------- admin: posts ----------
  app.get('/api/admin/posts', wrap((req, res) => {
    needAdmin(req);
    const text = String(req.query.q || '').trim().slice(0, 60);
    const like = `%${text.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const status = ['open', 'closed'].includes(req.query.status) ? req.query.status : null;
    const rows = q(`SELECT p.id, p.title, p.activity, p.status, p.created_at, p.expires_at, p.crew_needed,
        u.id AS uid, u.username, u.global_name, u.avatar, u.rsi_handle, u.rsi_verified,
        (SELECT COUNT(*) FROM members m WHERE m.post_id = p.id AND m.status = 'accepted') AS crew,
        (SELECT COUNT(*) FROM reports r WHERE r.post_id = p.id AND r.resolved = 0) AS reports
      FROM posts p JOIN users u ON u.id = p.host_id
      WHERE (? IS NULL OR p.status = ?) AND (? = '' OR p.title LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\'
        OR u.global_name LIKE ? ESCAPE '\\' OR u.rsi_handle LIKE ? ESCAPE '\\')
      ORDER BY p.created_at DESC LIMIT 100`).all(status, status, text, like, like, like, like);
    res.json({ posts: rows.map((r) => ({
      id: r.id, title: r.title, activity: r.activity, status: r.status, createdAt: r.created_at, expiresAt: r.expires_at,
      crew: r.crew, crewNeeded: r.crew_needed, reports: r.reports,
      host: { ...pub({ id: r.uid, username: r.username, global_name: r.global_name, avatar: r.avatar, rsi_handle: r.rsi_handle, rsi_verified: r.rsi_verified }), username: r.username },
    })) });
  }));
  app.delete('/api/admin/posts/:id', wrap((req, res) => {
    needAdmin(req);
    const r = q('DELETE FROM posts WHERE id = ?').run(Number(req.params.id));
    if (!r.changes) throw new Bad('No such post.', 404);
    broadcast('posts', {});
    res.json({ ok: true });
  }));

  app.get('/api/admin/verify', wrap((req, res) => {
    needAdmin(req);
    const rows = q(`SELECT * FROM users WHERE rsi_requested = 1 AND rsi_verified = 0 AND rsi_handle IS NOT NULL
                    AND banned = 0 ORDER BY last_seen DESC LIMIT 200`).all();
    res.json({ queue: rows.map((u) => ({ ...pub(u), username: u.username, code: u.rsi_code })) });
  }));
  app.post('/api/admin/verify/:uid', wrap((req, res) => {
    needAdmin(req);
    const u = q('SELECT * FROM users WHERE id = ?').get(req.params.uid);
    if (!u) throw new Bad('No such user.', 404);
    if (req.body.approve === true) {
      const taken = q('SELECT id FROM users WHERE rsi_handle = ? COLLATE NOCASE AND rsi_verified = 1 AND id != ?').get(u.rsi_handle, u.id);
      if (taken) throw new Bad('That handle is already verified on another account.');
      q('UPDATE users SET rsi_verified = 1, rsi_requested = 0 WHERE id = ?').run(u.id);
      notify([u.id], 'Your RSI handle is verified. You can remove the code from your RSI bio now.');
    } else {
      q('UPDATE users SET rsi_requested = 0 WHERE id = ?').run(u.id);
      notify([u.id], 'We could not find your code on your RSI profile. Check your bio and ask again.');
    }
    broadcast('posts', {});
    res.json({ ok: true });
  }));
  app.post('/api/admin/ban/:uid', wrap((req, res) => {
    needAdmin(req);
    const uid = req.params.uid;
    if (isAdmin(uid)) throw new Bad('Cannot ban an admin.');
    q('UPDATE users SET banned = 1 WHERE id = ?').run(uid);
    q('DELETE FROM sessions WHERE user_id = ?').run(uid);
    q("UPDATE posts SET status = 'closed' WHERE host_id = ? AND status = 'open'").run(uid);
    broadcast('posts', {});
    res.json({ ok: true });
  }));

  // ---------- optional Discord webhook for new posts ----------
  function sendWebhook(post, host) {
    if (!cfg.webhookUrl) return;
    const label = (list, id) => list.find((o) => o.id === id)?.label || id;
    const where = [label(O.SYSTEMS, post.system), post.location].filter(Boolean).join(' / ');
    fetch(cfg.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        embeds: [{
          title: post.title.slice(0, 250),
          url: `${cfg.baseUrl}/#post-${post.id}`,
          description: post.description.slice(0, 500),
          color: 0x2ec4f1,
          fields: [
            { name: 'Activity', value: label(O.ACTIVITIES, post.activity), inline: true },
            { name: 'Where', value: where || 'Flexible', inline: true },
            { name: 'Crew needed', value: String(post.crew_needed), inline: true },
            { name: 'Focus', value: label(O.FOCUS, post.focus), inline: true },
            { name: 'Style', value: label(O.STYLES, post.style), inline: true },
            { name: 'Region', value: label(O.REGIONS, post.region), inline: true },
          ],
          footer: { text: `Hosted by ${pub(host).name}` },
          timestamp: new Date(post.start_at).toISOString(),
        }],
      }),
    }).catch((e) => console.error('Webhook failed:', e.message));
  }

  // ---------- housekeeping + static files ----------
  const sweep = setInterval(() => {
    closeExpired();
    rsiSweep();
    q('DELETE FROM sessions WHERE expires_at <= ?').run(now());
    q("DELETE FROM posts WHERE status = 'closed' AND expires_at <= ?").run(now() - 30 * DAY);
    for (const [k, list] of hits) if (!list.some((t) => now() - t < DAY)) hits.delete(k);
  }, 60_000);
  sweep.unref();

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  // index.html asks for app.js/style.css with ?v=<server start>, so each deploy gets fresh URLs
  // (Cloudflare forces a 4 h browser cache on .js/.css whatever we send).
  const build = Date.now().toString(36);
  const indexHtml = readFileSync(join(here, '..', 'public', 'index.html'), 'utf8')
    .replace('href="style.css"', `href="style.css?v=${build}"`).replace('src="app.js"', `src="app.js?v=${build}"`);
  app.get(['/', '/index.html'], (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(indexHtml));
  // no-cache: browsers re-check (cheap ETag 304) on every load, so updates show up right away.
  app.use(express.static(join(here, '..', 'public'), {
    extensions: ['html'], setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
  }));
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  app.close = () => { clearInterval(sweep); for (const s of streams) s.res.end(); db.close(); };
  return app;
}
