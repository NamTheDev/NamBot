# NamBot

A Discord bot for home server management and Discord music playback.

Built with Bun, TypeScript, and discord.js.

## AI Disclaimer

NamBot was developed with assistance from OpenAI's ChatGPT in implementation, documentation, debugging, and testing. AI-assisted output is not independently security audited.

See [AI_DISCLAIMER.md](AI_DISCLAIMER.md) for the full disclosure.

## Setup

Run `bun install`, copy `.env.example` to `.env` if absent, and set permissions with `chmod 600 .env`. Fill in the bot token, authorized Discord user ID and target guild ID locally. Never commit `.env`.

Invite the bot with bot and applications.commands scopes. No privileged intents or Administrator permission are required. Run `bun run start` to register /music globally for guild installations and /help in the configured Archive guild. Optionally configure GUILD_MEMBER_IDS as a comma-separated private allowlist for help (including the owner).

## Commands

- `/help`: display the private command guide.
- `/music`: private music controls in any guild where NamBot is installed.

Server administration is performed outside Discord. Retired commands and stale controls are rejected. YouTube Music playback notices appear only in the active voice channel's chat; Jellyfin metadata stays in private replies. Administrator is not a bypass for the Jellyfin whitelist.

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

Help has a one-second cooldown. Music is guild-scoped, voice-host-controlled, and source-authorized on every action; the whitelist is configured separately from help. CI pins actions to immutable commits and checks dependencies with Bun audit. Discord Administrator is unnecessary; existing guild roles must be changed by an authorized administrator.

## Music

Install `yt-dlp` and `ffmpeg` with libopus support. Install Python dependencies in an independent virtual environment: `python3 -m venv /path/to/venv`, then `/path/to/venv/bin/python -m pip install -r requirements-music.txt`. Set `YTMUSIC_PYTHON` in the private .env to that Python executable. YouTube Music uses public song metadata from ytmusicapi, a validated video ID, and an audio-only yt-dlp pipe to Ogg Opus FFmpeg output for Discord. Nothing is downloaded to a persistent media file; no cookies, credentials or arbitrary media URLs are accepted.

Set `JELLYFIN_MUSIC_DIR` to an absolute, read-only local music directory if available. Set `MUSIC_SOURCE_USER_IDS` to a private comma-separated allowlist containing the configured owner; if omitted only the owner can switch. Never commit user IDs or credentials. The default is YouTube Music for every member; only this allowlist can switch to Jellyfin per guild. Local album browsing and saved Archive queue are only available on Jellyfin. Source choice resets at restart. Jellyfin playback is only allowed in rooms containing whitelisted users and NamBot: it stops if another listener joins. Jellyfin names and covers are never publicly announced.

Run **`/music`** to open the private dashboard. No subcommands are registered. Play/Search returns a private track picker, Queue shows upcoming tracks, Resume restarts a saved queue, Skip/Stop are host-controlled during playback, Refresh updates status, and Transfer music host requires another human in the same voice room (Jellyfin hosts must also be whitelisted). Source switching invalidates prior result controls; switching doesn't interrupt another active source. Only one playback session per guild and up to four simultaneous streams across the bot. Separate per-guild queues, controls, and source preferences; YouTube and non-Archive queues are memory-only. The original Archive Jellyfin queue remains in its private SQLite scope. Maximum 25 upcoming tracks, no automatic join, idle disconnect after 30 seconds. Host departure ends playback. NamBot joins self-deafened and uses only View Channel, Connect, Speak (plus optional Send Messages/Embed Links/Attach Files for public YouTube now-playing notices).

## Homeserver operations

Perform administrative operations outside Discord. Keep workspace pairing and existing workspaces are unaffected. The standalone maintenance reporter and startup notices remain available; no new Discord administration controls are registered.

HomeServer 2 recovery monitoring uses a separate restricted SSH status account, pinned host key and the existing HomeServer 1 monitor timer. `bun scripts/hs2-monitor.ts` checks authenticated connectivity, USB availability, backup/verification results and freshness, and emits only fault/recovery transitions after three failing samples. Discord delivery uses the existing configured guild text channel and receipt validation. No server administration or Discord history collection is enabled. The same monitor checks the primary off-device replication timer and persisted result at ~/.local/state/hs1-replication/status.json; failure, stale success (30 hours), or an inactive timer generates a receipt-gated alert after three samples.
