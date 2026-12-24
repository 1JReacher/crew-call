// End-to-end API tests with dev logins and an in-memory database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { parseCitizen } from '../src/rsi.js';

// Fake RSI website: handle (lower case) -> bio. Unknown handles get a 404.
const rsiBios = new Map();
const citizenPage = (handle, bio) => `<p class="entry"><span class="label">Handle name</span>
  <strong class="value">${handle}</strong></p><div class="entry bio"><span class="label">Bio</span>
  <div class="value">${bio}</div></div>`;
const fakeRsi = async (url) => {
  const handle = decodeURIComponent(url.split('/').pop());
  const hit = [...rsiBios].find(([k]) => k === handle.toLowerCase());
  if (!hit) return new Response('nope', { status: 404 });
  return new Response(citizenPage(hit[1].handle, hit[1].bio), { status: 200 });
};

let server, base;
before(async () => {
  const app = createApp({
    siteName: 'Crew Call', baseUrl: 'http://localhost', dbFile: ':memory:', discord: {},
    webhookUrl: '', adminIds: ['dev-admin'], maxOpenPosts: 2, trustProxy: false, devLogin: true, adminClaimCode: 'CLAIM-TEST-1',
    rsiAutoVerify: true, rsiFetch: fakeRsi,
  });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  server.on('close', () => app.close());
});
after(() => { server.closeAllConnections(); server.close(); });

// Logs in a dev user. By default also accepts the Terms and sets an RSI handle.
async function login(name, { ready = true } = {}) {
  const res = await fetch(`${base}/auth/dev?name=${name}`, { redirect: 'manual' });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const call = async (path, { method = 'GET', body, header = true } = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json', ...(header ? { 'X-CrewCall': '1' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: await r.json() };
  };
  if (ready) {
    await call('/api/me/terms', { method: 'POST', body: { accept: true } });
    await call('/api/me', { method: 'PATCH', body: { rsi: `${name}_SC` } });
  }
  return call;
}

const post = {
  title: 'Bounty run in my Redeemer', description: 'Need gunners', activity: 'bounty', mission: 'VHRT',
  system: 'stanton', location: 'Area18', crewNeeded: 1, focus: 'ship', style: 'casual', roles: ['gunner'],
  region: 'na', language: 'English', voice: 'preferred', experience: 'any', legality: 'lawful', risk: 'pve',
  payout: 'equal', ship: 'Redeemer', startNow: true, durationMin: 120,
};

test('full flow: post, request, accept, contact details, full crew, close', async () => {
  const alice = await login('Alice');
  const bob = await login('Bob');
  const carl = await login('Carl');

  const created = await alice('/api/posts', { method: 'POST', body: post });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const id = created.data.post.id;

  const list = await bob('/api/posts?activity=bounty&focus=ship');
  assert.equal(list.data.posts.length, 1);
  assert.equal((await bob('/api/posts?focus=ground')).data.posts.length, 0);
  assert.equal((await bob('/api/posts?q=redeemer')).data.posts.length, 1);

  // Before being accepted Bob can't see Alice's Discord name.
  assert.equal((await bob(`/api/posts/${id}`)).data.post.hostDiscord, undefined);

  assert.equal((await bob(`/api/posts/${id}/join`, { method: 'POST', body: { role: 'gunner', message: 'hi' } })).status, 200);
  assert.equal((await carl(`/api/posts/${id}/join`, { method: 'POST', body: {} })).status, 200);

  const hostView = (await alice(`/api/posts/${id}`)).data.post;
  assert.equal(hostView.requests.length, 2);
  assert.equal(hostView.requests[0].message, 'hi');

  // Bob can't accept himself.
  assert.equal((await bob(`/api/posts/${id}/members/dev-bob`, { method: 'POST', body: { action: 'accept' } })).status, 403);
  assert.equal((await alice(`/api/posts/${id}/members/dev-bob`, { method: 'POST', body: { action: 'accept' } })).status, 200);

  const bobView = (await bob(`/api/posts/${id}`)).data.post;
  assert.equal(bobView.hostDiscord, 'alice');
  assert.equal(bobView.myStatus, 'accepted');
  // Carl (still pending) still sees no contact details.
  assert.equal((await carl(`/api/posts/${id}`)).data.post.hostDiscord, undefined);

  // Crew of 1 is full now.
  const full = await alice(`/api/posts/${id}/members/dev-carl`, { method: 'POST', body: { action: 'accept' } });
  assert.equal(full.status, 400);
  assert.equal((await bob('/api/posts?open=1')).data.posts.length, 0);

  assert.equal((await alice(`/api/posts/${id}/close`, { method: 'POST' })).status, 200);
  assert.equal((await bob('/api/posts')).data.posts.length, 0);
});

test('validation, CSRF header, limits, admin', async () => {
  const dana = await login('Dana');
  assert.equal((await dana('/api/posts', { method: 'POST', body: post, header: false })).status, 403);
  assert.equal((await dana('/api/posts', { method: 'POST', body: { ...post, focus: 'space-magic' } })).status, 400);
  assert.equal((await dana('/api/posts', { method: 'POST', body: { ...post, title: '' } })).status, 400);
  assert.equal((await dana('/api/posts', { method: 'POST', body: { ...post, crewNeeded: 0 } })).status, 400);
  assert.equal((await dana('/api/posts', { method: 'POST', body: { ...post, startNow: false, startAt: Date.now() + 30 * 86400_000 } })).status, 400);

  const a = await dana('/api/posts', { method: 'POST', body: post });
  await dana('/api/posts', { method: 'POST', body: post });
  const third = await dana('/api/posts', { method: 'POST', body: post });
  assert.equal(third.status, 400, 'max 2 open posts');

  const anon = await fetch(`${base}/api/posts`, { method: 'POST', headers: { 'X-CrewCall': '1', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(anon.status, 401);

  const eve = await login('Eve');
  assert.equal((await eve(`/api/posts/${a.data.post.id}/report`, { method: 'POST', body: { reason: 'spam' } })).status, 200);
  assert.equal((await eve('/api/admin/reports')).status, 403);
  const admin = await login('Admin');
  const reports = (await admin('/api/admin/reports')).data.reports;
  assert.equal(reports.length, 1);
  assert.equal((await admin('/api/admin/ban/dev-dana', { method: 'POST' })).status, 200);
  assert.equal((await dana('/api/me')).data.user, null, 'banned user is logged out');
  assert.equal((await eve('/api/posts')).data.posts.length, 0, 'banned host posts closed');
});

test('profile', async () => {
  const fin = await login('Fin');
  assert.equal((await fin('/api/me', { method: 'PATCH', body: { rsi: 'bad handle!' } })).status, 400);
  assert.equal((await fin('/api/me', { method: 'PATCH', body: { rsi: 'Fin_SC', region: 'eu', bio: 'Hauler' } })).status, 200);
  const me = (await fin('/api/me')).data.user;
  assert.equal(me.rsi, 'Fin_SC');
  assert.equal(me.region, 'eu');
});

test('terms gate, RSI handle required, moderator verification, delete account', async () => {
  const gus = await login('Gus', { ready: false });
  const me0 = (await gus('/api/me')).data.user;
  assert.equal(me0.termsAccepted, false);
  assert.equal((await gus('/api/posts', { method: 'POST', body: post })).status, 403, 'terms not accepted');
  assert.equal((await gus('/api/me/terms', { method: 'POST', body: {} })).status, 400);
  assert.equal((await gus('/api/me/terms', { method: 'POST', body: { accept: true } })).status, 200);
  const blocked = await gus('/api/posts', { method: 'POST', body: post });
  assert.equal(blocked.status, 403, 'no RSI handle yet');
  assert.match(blocked.data.error, /RSI handle/);
  assert.equal((await gus('/api/me', { method: 'PATCH', body: { rsi: '' } })).status, 400, 'handle required');
  assert.equal((await gus('/api/me', { method: 'PATCH', body: { rsi: 'Gus_SC' } })).status, 200);

  // Verification: code issued, queued for a moderator, approved by hand.
  const { code } = (await gus('/api/me/verify', { method: 'POST' })).data;
  assert.match(code, /^CREWCALL-[0-9A-F]{8}$/);
  assert.equal((await gus('/api/admin/verify')).status, 403);
  const admin = await login('Admin');
  const queue = (await admin('/api/admin/verify')).data.queue;
  assert.equal(queue.find((u) => u.id === 'dev-gus').code, code);
  assert.equal((await admin('/api/admin/verify/dev-gus', { method: 'POST', body: { approve: true } })).status, 200);
  assert.equal((await gus('/api/me')).data.user.verified, true);

  // Someone else can't claim a verified handle; changing your own handle drops the badge.
  const hal = await login('Hal');
  assert.equal((await hal('/api/me', { method: 'PATCH', body: { rsi: 'gus_sc' } })).status, 400);
  assert.equal((await gus('/api/me', { method: 'PATCH', body: { rsi: 'Gus_Alt' } })).status, 200);
  assert.equal((await gus('/api/me')).data.user.verified, false);

  const created = await gus('/api/posts', { method: 'POST', body: post });
  assert.equal(created.status, 200);
  assert.equal(created.data.post.host.rsi, 'Gus_Alt');
  assert.equal((await gus('/api/me', { method: 'DELETE' })).status, 200);
  assert.equal((await gus('/api/me')).data.user, null);
  assert.equal((await hal(`/api/posts/${created.data.post.id}`)).status, 404, 'posts removed with the account');
});

test('admin claim code works once', async () => {
  const ivy = await login('Ivy');
  assert.equal((await ivy('/api/admin/claim', { method: 'POST', body: { code: 'nope' } })).status, 403);
  assert.equal((await ivy('/api/admin/claim', { method: 'POST', body: { code: 'CLAIM-TEST-1' } })).status, 200);
  assert.equal((await ivy('/api/me')).data.user.admin, true);
  assert.equal((await ivy('/api/admin/verify')).status, 200);
  const jo = await login('Jo');
  assert.equal((await jo('/api/admin/claim', { method: 'POST', body: { code: 'CLAIM-TEST-1' } })).status, 409);
});

test('automatic RSI verification', async () => {
  assert.deepEqual(parseCitizen(citizenPage('Kit_SC', 'Hi &amp; o7<br>CREWCALL-ABCD1234')), { handle: 'Kit_SC', bio: 'Hi & o7 CREWCALL-ABCD1234' });
  const kit = await login('Kit');
  assert.equal((await kit('/api/me/verify/check', { method: 'POST' })).status, 400, 'no code yet');
  const { code } = (await kit('/api/me/verify', { method: 'POST' })).data;

  let r = await kit('/api/me/verify/check', { method: 'POST' });
  assert.equal(r.data.verified, false);
  assert.match(r.data.message, /No RSI citizen/);

  rsiBios.set('kit_sc', { handle: 'Kit_SC', bio: 'just a pilot' });
  r = await kit('/api/me/verify/check', { method: 'POST' });
  assert.equal(r.data.verified, false);
  assert.match(r.data.message, /not in the bio/);

  rsiBios.set('kit_sc', { handle: 'Kit_SC', bio: `o7 ${code.toLowerCase()} see you out there` });
  r = await kit('/api/me/verify/check', { method: 'POST' });
  assert.equal(r.data.verified, true, r.data.message);
  const me = (await kit('/api/me')).data.user;
  assert.equal(me.verified, true);
  assert.equal(me.rsi, 'Kit_SC', 'handle takes the RSI spelling');

  // The same handle can't be verified twice.
  const lee = await login('Lee');
  assert.equal((await lee('/api/me', { method: 'PATCH', body: { rsi: 'KIT_SC' } })).status, 400);
});

test('admin tools: players, manual verify, admins, bans, posts', async () => {
  const owner = await login('Admin'); // ADMIN_DISCORD_IDS = owner
  assert.equal((await owner('/api/me')).data.user.owner, true);
  const mo = await login('Mo', { ready: false });
  await mo('/api/me/terms', { method: 'POST', body: { accept: true } });

  // Find players
  let r = await owner('/api/admin/users?q=Mo');
  assert.ok(r.data.users.some((u) => u.id === 'dev-mo'));
  assert.equal((await mo('/api/admin/users')).status, 403);

  // Verify by hand without a code; a player with no handle needs one typed in.
  assert.equal((await owner('/api/admin/users/dev-mo', { method: 'POST', body: { action: 'verify' } })).status, 400);
  r = await owner('/api/admin/users/dev-mo', { method: 'POST', body: { action: 'verify', rsi: 'Mo_Real' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.verified, true);
  assert.equal(r.data.user.rsi, 'Mo_Real');
  assert.equal((await owner('/api/admin/users?filter=verified')).data.users.some((u) => u.id === 'dev-mo'), true);
  r = await owner('/api/admin/users/dev-mo', { method: 'POST', body: { action: 'unverify' } });
  assert.equal(r.data.user.verified, false);

  // Owner verifies themself.
  r = await owner('/api/admin/users/dev-admin', { method: 'POST', body: { action: 'verify' } });
  assert.equal(r.data.user.verified, true);

  // Owner makes an admin; that admin can moderate but not make admins or ban admins.
  r = await owner('/api/admin/users/dev-mo', { method: 'POST', body: { action: 'admin' } });
  assert.equal(r.data.user.admin, true);
  const nia = await login('Nia');
  assert.equal((await mo('/api/admin/users/dev-nia', { method: 'POST', body: { action: 'admin' } })).status, 403);
  assert.equal((await mo('/api/admin/users/dev-admin', { method: 'POST', body: { action: 'ban' } })).status, 400);
  assert.equal((await mo('/api/admin/users/dev-admin', { method: 'POST', body: { action: 'unadmin' } })).status, 403);

  // Ban / unban
  const { data: np } = await nia('/api/posts', { method: 'POST', body: post });
  r = await mo('/api/admin/users/dev-nia', { method: 'POST', body: { action: 'ban' } });
  assert.equal(r.data.user.banned, true);
  assert.equal((await nia('/api/me')).data.user, null, 'banned user is logged out');
  assert.equal((await owner(`/api/posts/${np.post.id}`)).data.post.status, 'closed');
  r = await mo('/api/admin/users/dev-nia', { method: 'POST', body: { action: 'unban' } });
  assert.equal(r.data.user.banned, false);

  // Posts: list, delete
  r = await mo('/api/admin/posts?status=all&q=Bounty');
  assert.ok(r.data.posts.some((p) => p.id === np.post.id));
  assert.equal((await mo(`/api/admin/posts/${np.post.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await owner(`/api/posts/${np.post.id}`)).status, 404);
  assert.equal((await nia(`/api/admin/posts/1`, { method: 'DELETE' })).status, 401);

  // Owner removes the admin again.
  r = await owner('/api/admin/users/dev-mo', { method: 'POST', body: { action: 'unadmin' } });
  assert.equal(r.data.user.admin, false);
});
