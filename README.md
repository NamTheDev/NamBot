# NamBot

A Discord bot for home server management and Discord music playback.

Built with Bun, TypeScript, and discord.js.

## AI Disclaimer

NamBot was developed with assistance from OpenAI's ChatGPT in implementation, documentation, debugging, and testing. AI-assisted output is not independently security audited.

See [AI_DISCLAIMER.md](AI_DISCLAIMER.md) for the full disclosure.

## Setup

Run `bun install`, copy `.env.example` to `.env` if absent, and set permissions with `chmod 600 .env`. Fill in the bot token, authorized Discord user ID and target guild ID locally. Never commit `.env`.

Invite the bot with bot and applications.commands scopes. No privileged intents or Administrator permission are required. Run `bun run start` to register help and music only in the configured guild. Optionally configure GUILD_MEMBER_IDS as a comma-separated private allowlist for help (including the owner).

## Commands

- `/help`: display the private command guide.
- `/music`: private music controls in the configured guild.

Server administration is performed outside Discord. Retired commands and stale controls are rejected. Music playback notices appear only in the active voice channel's chat. Only authorized callers can use commands; Administrator is not a bypass.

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

Help has a one-second cooldown. Music retains its existing authorization and control safeguards. CI pins actions to immutable commits and checks dependencies with Bun audit. Discord Administrator is unnecessary; existing guild roles must be changed by an authorized administrator.

## Local Jellyfin music

Set `JELLYFIN_MUSIC_DIR` in NamBot’s local `.env` to the absolute host path of the Jellyfin Music folder. The NamBot account needs read/traverse access, and `ffmpeg` with `libopus` must be on the service PATH. No Jellyfin API key is needed.

The configured owner runs normal music commands in the configured Discord server. A transferred host can use host transfer, not owner playback controls. The guild-installed bot needs View Channel, Connect, and Speak in a regular voice channel.

Run **`/music`** to open the private dashboard. No music subcommands are registered.
- **Play / Search:** enter a song, artist or album in a modal, then select a track to play or queue.
- **Albums:** browse album and track dropdowns, view metadata and cover art, then choose Add to queue.
- **Queue / Resume / Skip / Stop:** view, resume, advance or clear playback.
- **Refresh:** update the dashboard status and refresh stale playback controls.
- **Transfer music host:** choose another human in the same voice channel; available only to the current host. This does not transfer owner privileges.

The dashboard is bound to the actor, guild, channel and message. Reopening replaces that person's previous panel. Only the owner has normal playback controls; a transferred host can transfer hosting. If Discord dismisses the panel or NamBot restarts, run `/music` again.

Play and queue confirmations put available artist, album, duration and track metadata in a Markdown embed description, with a full-size local cover when available. The album browser and Queue use Markdown descriptions too. A selected Search track has labeled metadata, including available release, recorded and tagged dates, album artist, genre and composer, plus its local cover when available. Dates are preserved only as tagged: the server never treats a file’s creation timestamp as a music date. Track IDs remain available as an optional way to select an exact result. All music slash and dashboard replies are private. Once a track actually starts, including queued tracks, NamBot posts Now Playing only in the active regular voice channel’s text chat if it can view and send messages there. It never posts to a fallback channel.

The queue holds 25 upcoming tracks and is saved to private local SQLite (`state/music-queue.sqlite`, excluded from Git). It survives shutdown, restart and unexpected voice connection loss. The currently dequeued track is not saved or resumed mid-song. No automatic voice join occurs: use the dashboard Resume button to resume the saved order, or Play to start a selected track before saved entries. Stop clears the saved queue, as does the playback host leaving. Saved entries still undergo local file validation before playback. NamBot disconnects 30 seconds after the queue drains, or when the current playback host leaves the voice channel. Files are read-only; hidden entries, symlinks, arbitrary paths, and remote URLs are not accepted.


NamBot joins self-deafened: it plays music but does not listen to voice chat.

## Homeserver operations

Perform administrative operations outside Discord. Keep workspace pairing and existing workspaces are unaffected. The standalone maintenance reporter and startup notices remain available; no new Discord administration controls are registered.

HomeServer 2 recovery monitoring uses a separate restricted SSH status account, pinned host key and the existing HomeServer 1 monitor timer. `bun scripts/hs2-monitor.ts` checks authenticated connectivity, USB availability, backup/verification results and freshness, and emits only fault/recovery transitions after three failing samples. Discord delivery uses the existing configured guild text channel and receipt validation. No server administration or Discord history collection is enabled. The same monitor checks the primary off-device replication timer and persisted result at ~/.local/state/hs1-replication/status.json; failure, stale success (30 hours), or an inactive timer generates a receipt-gated alert after three samples.
