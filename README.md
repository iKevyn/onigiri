<p align="center">
  <img src="assets/onigiri.png" alt="Onigiri mascot" width="140">
</p>

<h1 align="center">Onigiri</h1>

<p align="center">An autonomous sales assistant CRM: it finds leads, audits their websites,<br>drafts outreach with a local AI and keeps every WhatsApp conversation in one pipeline.</p>

<p align="center">
  <img src="docs/screenshots/pipeline.jpg" alt="Leads table with lead details" width="860">
</p>

> The interface is in Brazilian Portuguese. Screenshots are design mockups with fictional data.

## What it does

- **Lead collection.** Searches Google Maps (free scraping or the Places API), online stores by niche and platform, advertisers in the public Meta Ad Library, and newly registered companies (Brazilian CNPJ open data). Duplicates are merged, never re-created.
- **Site audits.** Opens each lead's site on an emulated phone, measures speed and page weight, checks WhatsApp buttons, reviews, ad pixels and platform, and scores it from 0 to 100. Can export a one-page PDF diagnosis to send to the lead.
- **AI outreach.** Drafts first messages and reply suggestions with a local model through [Ollama](https://ollama.com) (free, on-device), or any OpenAI-compatible API. A per-team knowledge base shapes the tone and the pitch.
- **WhatsApp inbox.** Connects one or more numbers per team via linked devices ([Baileys](https://github.com/WhiskeySockets/Baileys)), sends rate-limited first contacts during business hours, and shows conversations next to the lead. Voice notes are transcribed locally with whisper.cpp.
- **Pipeline.** Kanban and table views, follow-ups, tags, deal value, activity history, CSV export and an optional Google Sheets mirror.
- **Metrics.** Funnel, reply rates by message, source, niche and city, response time, lost reasons, best time to send.
- **Multi-team.** Workspaces with invites, roles and several WhatsApp numbers each; one person can belong to several teams.

<p align="center">
  <img src="docs/screenshots/inbox.jpg" alt="Conversations with AI reply suggestion" width="49%">
  <img src="docs/screenshots/metrics.jpg" alt="Metrics dashboard" width="49%">
</p>

## Architecture

```
 Browser / Mac app ──HTTPS──▶  Panel (Cloudflare Workers)  ──▶  Postgres (e.g. Supabase)
                                 worker.js → src/app.js              ▲
                                 static files from public/           │ task queue, heartbeats,
                                                                     │ realtime pings
                               Robot (Node on a Mac, launchd) ───────┘
                                 src/robot.js
                                 Playwright · Baileys · Ollama · whisper.cpp
```

- **Panel**: the same Express 5 app (`src/app.js`) runs on Cloudflare Workers through `cloudflare:node` (`worker.js`). It serves the API; `public/` is served as static assets. It can also run locally with `npm start`.
- **Robot**: a long-running Node process on a Mac (`src/robot.js`). It polls the `robot_tasks` queue in Postgres and does everything that needs a real machine: headless Chrome scraping and audits, WhatsApp sessions, local AI and transcription. It sends a heartbeat so the panel shows when it is online.
- **Database**: plain Postgres. Supabase Realtime is optional and only used for "something changed" pings; without it the panel polls.
- **Mac app** (`mac/`): a small native WKWebView wrapper around the panel with native notifications.

## Stack

Node.js 22+, Express 5, vanilla JS/CSS frontend, Postgres (`postgres` driver), Cloudflare Workers + Wrangler, Playwright with Google Chrome, Baileys, Ollama, whisper.cpp, Swift/AppKit for the Mac wrapper.

## Setup

### 1. Database

Create a Postgres database (Supabase works well; use the transaction pooler URL, port 6543), then apply the schema and the migrations in order:

```bash
psql "$DATABASE_URL" -f db/schema.sql
for f in db/migrations/*.sql; do psql "$DATABASE_URL" -f "$f"; done
```

The `scripts/migrate-*.mjs` helpers apply individual migrations inside a transaction if you prefer Node over `psql`.

### 2. Environment

```bash
cp .env.example .env
npm install
```

Fill in at least `DATABASE_URL` and `AUTH_SECRET` (32+ characters). Every variable the code reads is documented in [`.env.example`](.env.example). API keys for Google Places, Serper, Brave, PageSpeed and similar are entered per team in the panel settings, not in env files.

### 3. Users and teams

```bash
node --env-file=.env scripts/user.mjs equipe criar "Sales"            # create a team
node --env-file=.env scripts/user.mjs convidar you@example.com "You" https://your-panel.example.com
```

The invite command prints a one-time link (valid for 7 days) where the user sets a password. To make yourself admin: `UPDATE users SET is_admin = 1 WHERE email = 'you@example.com';`

### 4. Panel

Run locally:

```bash
npm start            # http://localhost:4321
```

Or deploy to Cloudflare Workers:

```bash
npx wrangler secret put DATABASE_URL
npx wrangler secret put AUTH_SECRET
npx wrangler secret put SUPABASE_URL              # optional
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY  # optional
npx wrangler deploy
```

### 5. Robot (macOS)

Requirements: Google Chrome, and optionally `brew install ollama whisper-cpp` (then `ollama pull qwen2.5:3b`).

```bash
node --env-file=.env src/robot.js   # try it in the foreground first
```

To keep it running in the background, copy `build/onigiri-robot.plist.example` to `~/Library/LaunchAgents/com.example.onigiri-robot.plist`, replace `/path/to/onigiri` with the project path, check the `node` path, and load it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.example.onigiri-robot.plist
```

Open the panel, go to the automation tab and scan the WhatsApp QR code from the phone you want to connect (Linked devices).

### 6. Mac app (optional)

```bash
defaults write dev.onigiri.mac PanelURL https://your-panel.example.com/
./mac/build.sh   # builds Onigiri.app and installs it to /Applications (macOS 26+)
```

## A note on WhatsApp

Connecting through linked devices is unofficial and can get a number banned if volume grows quickly. Use a dedicated number, start with a few messages a day and keep the built-in limits on (daily cap, random intervals, business hours, opt-out tags). For high volume, use the official WhatsApp Business API.

## License

[MIT](LICENSE) © 2026 Kevyn Jesus
