// Start Crew Call. Settings come from environment variables (or a .env file,
// loaded by `npm start`). See .env.example.
import { createApp } from './app.js';

const env = process.env;
const port = Number(env.PORT || 3000);
const host = env.HOST || '0.0.0.0'; // 127.0.0.1 = only reachable through a local reverse proxy
const cfg = {
  siteName: env.SITE_NAME || 'Crew Call',
  baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  dbFile: env.DB_FILE || 'data/crewcall.db',
  discord: { clientId: env.DISCORD_CLIENT_ID || '', clientSecret: env.DISCORD_CLIENT_SECRET || '' },
  webhookUrl: env.DISCORD_WEBHOOK_URL || '',
  adminIds: (env.ADMIN_DISCORD_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
  maxOpenPosts: Number(env.MAX_OPEN_POSTS || 2),
  trustProxy: env.TRUST_PROXY === '1',
  devLogin: env.DEV_LOGIN === '1' && env.NODE_ENV !== 'production',
  termsVersion: env.TERMS_VERSION || '2026-12-24',
  requireRsi: env.REQUIRE_RSI_HANDLE !== '0',
  minAccountDays: Number(env.MIN_DISCORD_ACCOUNT_DAYS ?? 30),
  adminClaimCode: env.ADMIN_CLAIM_CODE || '',
  rsiAutoVerify: env.RSI_AUTO_VERIFY !== '0',
};

if (!cfg.discord.clientId && !cfg.devLogin) {
  console.warn('DISCORD_CLIENT_ID is not set: Discord login will not work. Copy .env.example to .env.');
}
if (cfg.devLogin) console.warn('DEV_LOGIN is on: anyone can log in as anyone. Never use this on a public server.');

const app = createApp(cfg);
app.listen(port, host, () => console.log(`${cfg.siteName} running at ${cfg.baseUrl} (${host}:${port})`));
