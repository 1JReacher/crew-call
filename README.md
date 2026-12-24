# Crew Call

*A PULSAR Corp creation.*

A looking-for-group board for Star Citizen players. Sign in with Discord, post the run you want to do, and pick up temporary crew. **No org required, and nobody gets pulled into one.**

Built for solo players and small groups who just need a gunner, a medic, a mining crew or someone to cause trouble with tonight.

## What you can set on a post

| | |
|---|---|
| **The run** | Title, activity (bounty, bunkers, cargo, mining, salvage, piracy, racing, shenanigans...), the mission or mission set, free-text details |
| **Where & when** | System (Stanton, Pyro, Nyx, anywhere) and meet-up spot, start now or schedule up to 14 days ahead, expected length |
| **Crew** | How many players you need, ship side / ground / both, roles needed (pilot, gunner, engineer, medic, ground team, escort...), the ship you are bringing |
| **Vibe** | Casual / roleplay / focused / chill, experience level (new players welcome), voice comms, lawful or outlaw, PvE / PvP, payout split, region, language |

Players filter the board on all of these, ask to join with the role they want and a short message, and the host accepts or declines. **Discord usernames are only shown to the host and accepted crew**, so posting or asking never exposes you to everyone. Posts close themselves when the run is over.

### Keeping it to real players

- **RSI handle required.** Before posting or joining, players add the Star Citizen handle they play on. It links to their public RSI profile so hosts can look them up.
- **Verified badge.** A player puts a code in their RSI profile bio. With `RSI_AUTO_VERIFY=1` (default) Crew Call reads that one public citizen page to find the code: only for players who asked, when they press *Check now* and every few minutes while the request is open (for up to 2 days), never more than one RSI request every 2 seconds. One verified handle per account. **Heads-up for self-hosters:** the [RSI Terms of Service](https://robertsspaceindustries.com/tos) restrict bots and scrapers on their website. Whether you turn this on is your call; with `RSI_AUTO_VERIFY=0` a moderator opens the profile in a normal browser and approves it from the Reports tab instead.
- **No throwaway Discord accounts.** Accounts younger than `MIN_DISCORD_ACCOUNT_DAYS` (default 30) can't log in. The age comes from the Discord id itself, no extra permission needed.
- **Terms of Service gate.** Everyone accepts the Terms once (and again when `TERMS_VERSION` changes) before they can post or join.
- Reports, bans, and "delete my account" (removes everything stored about you).

Also included: live updates (no refresh needed), in-page and desktop notifications, admin page (search players, verify anyone by hand with or without the code, make or remove admins, ban and unban, close or delete posts, reports, verification queue), optional Discord webhook that posts new LFGs into a channel, and a phone-friendly layout.

## Run it

Needs [Node.js](https://nodejs.org) 22.13 or newer. No database server: data lives in one SQLite file.

```bash
git clone <this repo> crew-call
cd crew-call
npm install
cp .env.example .env    # then fill it in, see below
npm start               # http://localhost:3000
```

### Discord login setup

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create an application.
2. **OAuth2** page: copy the Client ID and Client Secret into `.env`.
3. **OAuth2 > Redirects**: add `<BASE_URL>/auth/callback` (for example `http://localhost:3000/auth/callback`).

Crew Call only asks for the `identify` scope: your Discord id, name and avatar. It never sees your email, servers or messages.

### Settings (`.env`)

| Setting | What it does |
|---|---|
| `BASE_URL` | Public address of the site, no trailing slash |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | From your Discord application |
| `DISCORD_WEBHOOK_URL` | Optional: post every new LFG into a Discord channel |
| `ADMIN_DISCORD_IDS` | Comma-separated Discord user ids that are owners (can moderate and make or remove admins) |
| `MAX_OPEN_POSTS` | Open posts one person may host at once (default 2) |
| `DB_FILE` | SQLite file location (default `data/crewcall.db`) |
| `TRUST_PROXY` | `1` when behind nginx / Caddy / IIS / a tunnel |
| `REQUIRE_RSI_HANDLE` | `1` (default) = RSI handle needed to post or join |
| `RSI_AUTO_VERIFY` | `1` (default) = check the verify code on the public RSI profile automatically, `0` = moderators check by hand |
| `MIN_DISCORD_ACCOUNT_DAYS` | Minimum Discord account age to log in (default 30, `0` = off) |
| `TERMS_VERSION` | Bump when you change the Terms: everyone accepts again |
| `ADMIN_CLAIM_CODE` | One-time code to make yourself the owner from the browser |
| `DEV_LOGIN` | `1` for local testing: fake users at `/auth/dev?name=Alice`. Ignored when `NODE_ENV=production` |

### Hosting

Run it behind any HTTPS reverse proxy (Caddy, nginx, IIS + ARR) with `TRUST_PROXY=1` and an `https://` `BASE_URL` (cookies are then marked Secure). Keep the proxy from buffering `/api/events`, which is a Server-Sent Events stream used for live updates. Back up the `data/` folder.

### Running your own copy

The Terms in `public/terms.html` are PULSAR Corp's terms for the official instance. If you host your own copy, replace them with your own (and bump `TERMS_VERSION`). To make yourself admin, set `ADMIN_DISCORD_IDS`, or set `ADMIN_CLAIM_CODE`, log in, and open `<BASE_URL>/?claim=<code>` once.

## Customising

All choices (activities, systems and locations, roles, regions, languages...) live in [`src/options.js`](src/options.js). Add a station or a new activity there and it appears in the form, the filters and the validation.

## Development

```bash
npm run dev                 # restarts on file changes
npm test                    # API tests (in-memory database)
DEV_LOGIN=1 npm start       # then: node scripts/seed.mjs  to add sample posts
node scripts/shots.mjs "<path to chrome or msedge>"   # screenshot tour into the current folder
```

Stack: Node + Express 5, built-in `node:sqlite`, plain HTML/CSS/JS front end (no build step). User text is only ever rendered with `textContent`, mutating API calls need a custom header (CSRF guard), sessions are random server-side tokens in HttpOnly SameSite cookies, and a strict Content-Security-Policy is sent.

## Disclaimer

Crew Call is an unofficial, fan-made community tool. It is not affiliated with or endorsed by Cloud Imperium Games or Roberts Space Industries. Star Citizen®, Roberts Space Industries® and Cloud Imperium® are trademarks of Cloud Imperium Rights LLC.

## License

[MIT](LICENSE)
