# NamBot

A Discord bot for home server management and Discord music playback.

Built with Bun, TypeScript, and discord.js.

## AI Disclaimer

NamBot was developed with assistance from OpenAI's ChatGPT in implementation, documentation, debugging, and testing. AI-assisted output is not independently security audited.

See [AI_DISCLAIMER.md](AI_DISCLAIMER.md) for the full disclosure.

## Setup

Run `bun install`, copy `.env.example` to `.env` if absent, and set permissions with `chmod 600 .env`. Fill in the bot token, authorized Discord user ID and target guild ID locally. Never commit `.env`.

Invite the bot with bot and applications.commands scopes. Administrator permission is not required. Enable Message Content Intent for autoresponses; other features continue operating without it. Run `bun run start` to register /music, /help, /autoresponse and /afk globally for guild installations. Optionally configure GUILD_MEMBER_IDS as a comma-separated private allowlist for autoresponse configuration (including the owner).

## Commands

- `/help`: display the command guide privately for all users in every installed guild.
- `/music`: private music dashboard and successful results in any guild where NamBot is installed.
- `/autoresponse`: private dashboard for that server’s independent text triggers; configuration remains allowlisted.
- `/afk`: open a private dashboard with a single Start / End button and recent mentions, newest first, with message links and native Discord timestamps.

AFK status persists across restarts but automatically clears when its owner sends a message in any guild channel (including threads), or when the owner presses End. A short public welcome-back reply is deleted after 10 seconds. Direct user mentions in ordinary guild text channels receive one public reply identifying AFK members, without mention notifications; this notice is also deleted after 10 seconds. A two-second guild cooldown limits public notices without dropping mention history. Only mentions received while AFK are recorded; per-guild/user mention history is limited to 15 entries and shown newest-first (12 at a time). The SQLite store retains a short message preview (up to 160 characters), source message ID/channel ID and timestamp, then prunes records older than seven days when accessed. Message bodies are never fetched retroactively. Without Message Content Intent, only the message link and a no-text placeholder may be available. Replies require View Channel, Send Messages and Read Message History; permissions are not granted automatically. AFK status and history are stored in the existing private state/afk.sqlite file.

Server administration is performed outside Discord. Retired commands and stale controls are rejected. YouTube Music playback notices appear only in the active voice channel's chat. Local library playback is retired.

## Autoresponses

Only users in the existing private GUILD_MEMBER_IDS allowlist may configure rules, and only in the actual guild installation. The dashboard, successful updates and failures are private; all controls check the whitelist and guild. Up to ten rules per guild are stored locally in state/autoresponse-v2.sqlite, with 80-character triggers and 250-character responses. New human messages in ordinary guild text channels match the entire trigger, case-insensitively after trimming. Triggers are stored and displayed in lowercase, including existing rules; response capitalization remains unchanged. NamBot sends a new message, not a reply; user mentions in configured responses are enabled (use Discord's user mention syntax, e.g. `<@USER_ID>`); role mentions, @everyone and @here are disabled. GIF and link previews are allowed when Discord supports them and the bot has Embed Links permission. Dashboard mentions remain disabled. A two-second guild cooldown prevents floods. DMs, bots, webhooks, system messages and threads are ignored. No incoming messages are stored, logged or fetched from history. Enable Message Content Intent in the Developer Portal and restart if automatic sending is inactive.

## Presence

NamBot advertises Online and displays a random one-line way to say “Life is good” from 20 languages in [`src/presence.ts`](src/presence.ts) every 15 seconds. It sends the raw code without surrounding quotes and skips immediate repeats. The snippets are display-only: they are never executed, downloaded, or generated at runtime.

## Decision policies

Native TypeScript rules in `src/policy/decisions.ts` cover authorization, maintenance, container actions, music routing and presence selection. Unit tests cover the decision tables and boundary conditions. Discord IDs remain strings.

## Development conventions

Commit messages must follow [commit_message_format.txt](commit_message_format.txt). GitHub Actions validate AI disclosure formatting and newly introduced commit messages on push and pull request.

## Checks

`src/` contains application code and its runtime assets. Tests live separately.

- `bun run check` type-checks both application code and tests.
- `bun run test` runs `tests/unit/` without Discord credentials or live Docker access. GitHub Actions runs this on pushes and pull requests.
- `bun run test:integration` runs the read-only host and Docker checks in `tests/integration/` on the homeserver. This suite does not toggle Minecraft or register Discord commands.

### Security

Help has a one-second cooldown. Music is guild-scoped and voice-host-controlled. Authorization checks derive from the actual guild installation; help is open to all human users in matching guild installations. CI pins actions to immutable commits and checks dependencies with Bun audit. Discord Administrator is unnecessary; existing guild roles must be changed by an authorized administrator.

## Music

Install `yt-dlp` and `ffmpeg` with libopus support. Install Python dependencies in an independent virtual environment: `python3 -m venv /path/to/venv`, then `/path/to/venv/bin/python -m pip install -r requirements-music.txt`. Set `YTMUSIC_PYTHON` in the private .env to that Python executable. YouTube Music uses public song metadata from ytmusicapi, a validated video ID, and an audio-only yt-dlp pipe to Ogg Opus FFmpeg output for Discord. Nothing is downloaded to a persistent media file; no cookies, credentials or arbitrary media URLs are accepted.

YouTube Music is the only active source for every user in every installed guild. No local library, source selector, private media, or former Jellyfin SQLite queue is loaded. The former local implementation and its regression fixtures are retained as historical code but are not exposed through the production guild runtime.

Run **`/music`** to open the private dashboard. Only its opener can use its controls. Join a regular voice channel before using any music control (including search and refresh); Last.fm account settings are available outside voice. Existing host and active-room rules remain. Search results, action results and failures are private. Now Playing notices in the voice chat remain unchanged. No subcommands are registered. Play/Search offers a private track picker bound to its original requester, Queue shows upcoming tracks, Resume restarts a queued session if available, Skip/Stop are host-controlled during playback, Refresh updates status, and Transfer music host requires another human in the same voice room. Only one playback session per guild and up to four simultaneous streams across the bot. Queues are per guild, memory-only, limited to 25 upcoming tracks; no automatic join, idle disconnect after 30 seconds. Host departure ends playback. NamBot joins self-deafened and uses only View Channel, Connect, Speak (plus optional Send Messages/Embed Links/Attach Files for public now-playing notices).

## Last.fm

The **Last.fm** button in /music opens a private, per-user configuration embed. Install the standalone GPL-3.0 [hauzer/scrobbler](https://github.com/hauzer/scrobbler) at revision 15a8560d28939247d2f9508d149cc445f30f5138 in state/lastfm-client/client, with a Python venv at state/lastfm-client/venv containing lfmh==1.1.1, appdirs==1.4.4 and docopt==0.6.2. The unmodified client handles its own authentication; no NamBot API account or credential extraction is needed. Users individually authorize the client in their browser, finish linking in Discord, then explicitly enable scrobbling. Linking defaults to off. Session files are per account in state/lastfm-sessions (0700 directories, 0600 databases). Disconnect removes the local session; users can revoke the client in Last.fm settings. No passwords or incoming audio are collected. If the client is unavailable, playback still works.

Scrobbling uses YouTube Music metadata and actual playback duration; only opted-in human listeners connected and undeafened at track start who remain present qualify. Tracks must exceed 30 seconds and play for half their duration or four minutes, whichever is shorter. Joining mid-track, pauses or interruptions conservatively cancel eligibility for that track. Now Playing and scrobble calls are bounded, non-blocking, and fail without stopping playback; failed or interrupted requests are not retried. The account connection applies across installed guilds. Users who also use .fmbot can view the resulting Last.fm statistics; disable redundant bot scrobbling if necessary.

## Homeserver operations

Perform administrative operations outside Discord. Keep workspace pairing and existing workspaces are unaffected. The standalone maintenance reporter and startup notices remain available; no new Discord administration controls are registered.

HomeServer 2 recovery monitoring uses a separate restricted SSH status account, pinned host key and the existing HomeServer 1 monitor timer. `bun scripts/hs2-monitor.ts` checks authenticated connectivity, USB availability, backup/verification results and freshness, and emits only fault/recovery transitions after three failing samples. Discord delivery uses the existing configured guild text channel and receipt validation. No server administration or Discord history collection is enabled. The same monitor checks the primary off-device replication timer and persisted result at ~/.local/state/hs1-replication/status.json; failure, stale success (30 hours), or an inactive timer generates a receipt-gated alert after three samples.
