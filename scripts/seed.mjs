// Fill a local DEV_LOGIN server with sample posts: node scripts/seed.mjs [baseUrl]
const base = process.argv[2] || 'http://localhost:3000';

async function login(name) {
  const res = await fetch(`${base}/auth/dev?name=${name}`, { redirect: 'manual' });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('Dev login failed: start the server with DEV_LOGIN=1');
  const call = (path, body, method = 'POST') => fetch(base + path, {
    method, headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-CrewCall': '1' },
    body: JSON.stringify(body),
  }).then((r) => r.json());
  await call('/api/me/terms', { accept: true });
  await call('/api/me', { rsi: name }, 'PATCH');
  return call;
}

const base_ = { language: 'English', voice: 'preferred', experience: 'any', legality: 'lawful', risk: 'pve',
  payout: 'equal', startNow: true, durationMin: 120, region: 'na', roles: [], description: '', mission: '', ship: '' };
const samples = [
  ['Nyx_Runner', { title: 'Need 2 turret gunners for VHRT bounties', activity: 'bounty', mission: 'VHRT / ERT bounties',
    system: 'stanton', location: 'Area18', crewNeeded: 2, focus: 'ship', style: 'casual', roles: ['gunner'], ship: 'Redeemer',
    description: 'Chill bounty loop, I pilot, you shoot. Equal split of the payout.' }],
  ['MedicMara', { title: 'Bunker clearing, new players welcome', activity: 'bunker', system: 'stanton', location: 'Lorville',
    crewNeeded: 3, focus: 'ground', style: 'chill', roles: ['ground', 'medic'], experience: 'new_friendly', voice: 'text' }],
  ['Captain_Vex', { title: 'Pirate crew wanted - Pyro shenanigans', activity: 'piracy', system: 'pyro', location: 'Ruin Station',
    crewNeeded: 4, focus: 'both', style: 'roleplay', legality: 'outlaw', risk: 'pvp', ship: 'Cutlass Black', region: 'eu',
    description: 'In-character pirate crew. Arrr optional but encouraged.', voice: 'required' }],
  ['RockHound', { title: 'Mole mining, need 2 laser operators', activity: 'mining_ship', system: 'stanton', location: 'Everus Harbor',
    crewNeeded: 2, focus: 'ship', style: 'chill', roles: ['miner'], ship: 'MOLE', startNow: false,
    startAt: Date.now() + 3 * 3600_000, durationMin: 180 }],
];

for (const [name, p] of samples) {
  const post = await login(name);
  const r = await post('/api/posts', { ...base_, ...p });
  console.log(r.post ? `posted #${r.post.id} ${p.title}` : `failed: ${r.error}`);
}
