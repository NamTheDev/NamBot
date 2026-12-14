# NamBot

A Discord bot for home server management and Discord music playback.

Built with Bun, TypeScript, and discord.js, with Bend 2 for decision rules.

## AI Disclaimer

NamBot was developed with assistance from OpenAI's ChatGPT in implementation, documentation, debugging, and testing. AI-assisted output is not independently security audited.

See [AI_DISCLAIMER.md](AI_DISCLAIMER.md) for the full disclosure.

## Setup

Run `bun install`, copy `.env.example` to `.env` if absent, and set permissions with `chmod 600 .env`. Fill in the bot token, authorized Discord user ID and target guild ID locally. Never commit `.env`.

Invite the bot with bot and applications.commands scopes. No privileged intents or Administrator permission are required. Run `bun run start` to register help globally (including User Install when enabled) and music in the configured guild.

## Commands

- `/help`: display the private command guide.
- `/music`: private music controls in the configured guild.

Server administration is performed outside Discord. Retired commands and stale controls are rejected. Music playback notices appear only in the active voice channel's chat. Only authorized callers can use commands; Administrator is not a bypass.

## Presence

NamBot advertises Online and displays a random one-line way to say “Life is good” from 20 languages in [`src/presence.ts`](src/presence.ts) every 15 seconds. It sends the raw code without surrounding quotes and skips immediate repeats. The snippets are display-only: they are never executed, downloaded, or generated at runtime.

## Bend policies

- `src/bend/commands/`: Discord command permissions, Reveal access, owner operation gating, and command cooldowns.
- `src/bend/maintenance/`: server update confirmation, startup notices, and maintenance report validation and routing.
- `src/bend/minecraft/`: container actions for the Minecraft toggle.
- `src/bend/music/`: music library access, search ranking, and queue admission.
- `src/bend/presence/`: rotating status selection without repeating the previous slot.
- `src/bend/shared/`: common Bend data types and corresponding TypeScript declarations.

`src/policy/decisions.ts` exposes the policy modules by feature. Discord IDs stay strings; TypeScript gathers inputs and owns state, clocks, and side effects. The bot loads generated JavaScript, so it does not need Bend or Lean at runtime.

Each feature has `Policy.bend`, `LAWS.bend`, `PROOF.bend`, the generated `Policy.mjs`, and its TypeScript declaration. From a feature folder, use Bend 2.0.39 to regenerate it with `bend Policy.bend -o Policy.mjs`. CI checks all feature proofs and compiled modules. For an independent Lean check, use Lean 4.34.0 and run `bash scripts/check-bend.sh --verdict`, or manually run the **Tests** GitHub workflow. The laws cover the inputs to the policies, not Discord, JavaScript, or host operations.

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

- `/music search`: Browse a private list of albums and choose one from the dropdown. Pick a numbered track for its full details and local cover when available. **Add to queue** starts that track if playback is idle and you are in voice, or queues it if NamBot is already playing in your voice channel. Looking at a track alone never plays it.
- `/music play query`: Join the owner’s voice channel and play a unique match, or queue it if already playing. Choose a track from autocomplete or use a track ID returned by search to resolve multiple matches.
- `/music resume`: Resume saved upcoming tracks in your current permitted voice channel.
- `/music queue`, `/music skip`, `/music stop`: Inspect the queue, advance, or clear it and disconnect.
- `/music transfer-host`: The current host can choose another human in the same voice channel. This transfers only session hosting, never owner privileges. No automatic handoff occurs; playback ends when the current host leaves.

- `/music dashboard`: Open a private native Discord panel for available music actions. Only the person who opened the panel can use it. There is no bot-imposed countdown; opening a new panel replaces only that person’s previous one. If Discord dismisses it or NamBot restarts, open a new panel. Existing slash commands remain available. Only the owner can use ordinary playback controls; a transferred host can open their own panel for host transfer.

Play and queue confirmations put available artist, album, duration and track metadata in a Markdown embed description, with a full-size local cover when available. The album browser and Queue use Markdown descriptions too. A selected Search track has labeled metadata, including available release, recorded and tagged dates, album artist, genre and composer, plus its local cover when available. Dates are preserved only as tagged: the server never treats a file’s creation timestamp as a music date. Track IDs remain available as an optional way to select an exact result. All music slash and dashboard replies are private. Once a track actually starts, including queued tracks, NamBot posts Now Playing only in the active regular voice channel’s text chat if it can view and send messages there. It never posts to a fallback channel.

The queue holds 25 upcoming tracks and is saved to private local SQLite (`state/music-queue.sqlite`, excluded from Git). It survives shutdown, restart and unexpected voice connection loss. The currently dequeued track is not saved or resumed mid-song. No automatic voice join occurs: use `/music resume` or the dashboard Resume button to resume the saved order, or Play to start a selected track before saved entries. Stop clears the saved queue, as does the playback host leaving. Saved entries still undergo local file validation before playback. NamBot disconnects 30 seconds after the queue drains, or when the current playback host leaves the voice channel. Files are read-only; hidden entries, symlinks, arbitrary paths, and remote URLs are not accepted.


NamBot joins self-deafened: it plays music but does not listen to voice chat.

## Homeserver operations

Perform administrative operations outside Discord. Keep workspace pairing and existing workspaces are unaffected. The standalone maintenance reporter and startup notices remain available; no new Discord administration controls are registered.
