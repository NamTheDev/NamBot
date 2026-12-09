# NamBot

A Discord bot for home server management, music playback, and chat automation.

Built with Bun, TypeScript, and discord.js, with Bend 2 for decision rules.

## AI Disclaimer

NamBot was developed with assistance from OpenAI's ChatGPT in implementation, documentation, debugging, and testing. AI-assisted output is not independently security audited.

See [AI_DISCLAIMER.md](AI_DISCLAIMER.md) for the full disclosure.

## Setup

Run `bun install`, copy `.env.example` to `.env` if absent, and set permissions with `chmod 600 .env`. Fill in the bot token, authorized Discord user ID and target guild ID locally. Never commit `.env`.

Invite the bot with bot and applications.commands scopes. No privileged intents or Administrator permission are required. Run `bun run start` to register ordinary commands globally, the owner menu and optional Keep code in the configured guild, and the same owner menu for User Install when available.

## Commands

- `/owner`: one private menu for host status, Minecraft, Firefox, Funnel, and system maintenance.
- `/status minecraft`: Minecraft container state, health and resources.
- `/status bot`: NamBot uptime, gateway latency and process resources.
- `/help`: display the command guide.
- `/autoresponse`: manage saved exact-match replies in the current channel.

Command replies are private. Music playback notices appear in the active regular voice channel’s chat. Automatic replies go only to the channel of their saved rule. Only `/status minecraft` and `/status bot` offer Reveal; `/owner` never offers Reveal. The owner can press Reveal to publish the exact original result in the same channel, subject to Discord permissions. Reveal expires after 15 minutes or a bot restart; no command is re-executed. Status reports omit hostnames, IP addresses, credentials, environment variables and raw logs. Container names and resource metrics are included.

Only the exact configured owner can start commands; Administrator does not bypass that check. In the configured guild, use `/owner` from the Guild Install. In a bot DM or a private channel that supports personal apps, use `/owner` from your own User Install. The bot rechecks the user ID and the authorizing installation on every click. The guild menu defaults disabled for regular members. Discord may still show its name to Administrators; if the configured owner is not an Administrator, an authorized server manager can grant access under **Server Settings → Integrations → NamBot**.

The menu has **Host status**, **Toggle Minecraft**, **Toggle Firefox** (when configured), **List public links** (read-only), and **Update & reboot** (when configured). Every result is private and has no Reveal. Keep’s workspace creation command stays separate as `/keep-code` in the configured guild. No guild role or permission override is modified by NamBot. The process requires Docker access; Docker group membership is root-equivalent.

## Presence

NamBot advertises Online and displays a random one-line way to say “Life is good” from 20 languages in [`src/presence.ts`](src/presence.ts) every 15 seconds. It sends the raw code without surrounding quotes and skips immediate repeats. The snippets are display-only: they are never executed, downloaded, or generated at runtime.

## Automatic replies

Only the configured owner can manage rules, only in the configured server. Each rule is local to the channel where it was created:

- `/autoresponse create trigger:<phrase> reply:<text>` saves an enabled rule. Triggers match the whole message, ignoring case and repeated spaces.
- `/autoresponse remove trigger:<phrase>` removes the rule.
- `/autoresponse list` shows the channel’s saved trigger names and on/off states.
- `/autoresponse toggle trigger:<phrase> enabled:<true|false>` changes a rule without deleting it. Remove and toggle suggest triggers only from the current channel.

By default, the phrase must follow a direct NamBot mention. For plain phrases too, enable **Message Content Intent** in the bot’s Discord Developer Portal and set `AUTORESPONSE_ALLOW_PLAIN=true` locally before restarting. Discord may provide content from other visible guild channels when that intent is enabled; NamBot skips channels without active rules before reading the content. Bot, webhook and system messages are ignored. There are no preconfigured rules. A person can receive at most one automatic reply per channel per 30 seconds in a running process, and the reply does not ping anyone. Rule state is stored locally in `state/autoresponses.json`; incoming messages are not written there.

TypeScript handles Discord, normalized rule lookup, cooldown clocks and atomic storage. The [Bend policy](src/bend/autoresponse/Policy.bend) returns Reply or Ignore; the [laws](src/bend/autoresponse/LAWS.bend) cover bot, cooldown, disabled and missing rules, and the plain-message opt-in. The runtime imports the generated JavaScript module; only development and CI need Bend 2.0.39.

```bash
bun run check:bend
```

The check verifies the proofs and compiled modules for each Bend feature, and rejects deliberately broken bot-message and owner-access guards.

## Bend policies

- `src/bend/autoresponse/`: eligibility to reply to a message.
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

Authorized commands have independent cooldowns: status 5 seconds (shared across subcommands), Minecraft toggle 10 seconds, help 1 second. Reveal remains single-use. CI pins actions to immutable commits and checks dependencies with Bun audit. Discord Administrator is unnecessary; existing guild roles must be changed by an authorized administrator.

## Local Jellyfin music

Set `JELLYFIN_MUSIC_DIR` in NamBot’s local `.env` to the absolute host path of the Jellyfin Music folder. The NamBot account needs read/traverse access, and `ffmpeg` with `libopus` must be on the service PATH. No Jellyfin API key is needed.

The configured owner runs normal music commands in the configured Discord server. A transferred host can use only host transfer and their own voice control settings. The guild-installed bot needs View Channel, Connect, and Speak in a regular voice channel.

- `/music search`: Browse a private list of albums and choose one from the dropdown. Pick a numbered track for its full details and local cover when available. **Add to queue** starts that track if playback is idle and you are in voice, or queues it if NamBot is already playing in your voice channel. Looking at a track alone never plays it.
- `/music play query`: Join the owner’s voice channel and play a unique match, or queue it if already playing. Choose a track from autocomplete or use a track ID returned by search to resolve multiple matches.
- `/music queue`, `/music skip`, `/music stop`: Inspect the queue, advance, or clear it and disconnect.
- `/music transfer-host`: The current host can choose another human in the same voice channel. This transfers only session hosting, never owner privileges. No automatic handoff occurs; playback ends when the current host leaves.

- `/music dashboard`: Open a private native Discord panel for available music actions. Only the person who opened the panel can use it. There is no bot-imposed countdown; opening a new panel replaces only that person’s previous one. If Discord dismisses it or NamBot restarts, open a new panel. Existing slash commands remain available. Only the owner can use ordinary playback controls; a transferred host can open their own panel for voice settings and transfer.

Play and queue confirmations put available artist, album, duration and track metadata in a Markdown embed description, with a full-size local cover when available. The album browser and Queue use Markdown descriptions too. A selected Search track has labeled metadata, including available release, recorded and tagged dates, album artist, genre and composer, plus its local cover when available. Dates are preserved only as tagged: the server never treats a file’s creation timestamp as a music date. Track IDs remain available as an optional way to select an exact result. All music slash and dashboard replies are private. Once a track actually starts, including queued tracks, NamBot posts Now Playing only in the active regular voice channel’s text chat if it can view and send messages there. It never posts to a fallback channel.

The queue holds 25 upcoming tracks and is not persisted. NamBot disconnects 30 seconds after the queue drains, or when the current playback host leaves the voice channel. Files are read-only; hidden entries, symlinks, arbitrary paths, and remote URLs are not accepted.


### Owner voice controls

- In the configured server, open `/music voice-control`. Choose **Opt in**, **Opt out**, or **Status**. Direct voice control starts off. For the configured owner, opt-in and opt-out persist locally across restarts in `state/voice-control` and never transfer to a different configured owner. A transferred host must opt in individually for their current host session; consent is cleared on transfer or disconnect. Other members are not processed. Opting out cancels in-flight recognition immediately. The retired `/voice-suggestions` command and settings do not authorize direct voice commands.
- Start music with `/music play` or **Add to queue** while in a regular voice channel. Say only **skip**. A longer phrase, repetition, or negation is ignored. NamBot checks that the exact opted-in Discord account is also the current playback host. It skips directly if that account is still eligible and the same track is playing, then acknowledges in the active voice channel’s text chat. There are no DMs or fallback channels. If the active voice chat cannot be verified or the bot cannot post there, it does not skip.
- Whisper transcribes one bounded host clip at a time while music plays; no language model classifies or acts on it. Temporary files use private RAM-backed storage and are removed afterward. Audio and transcripts are not retained, sent to a cloud service, or logged. Manual `/music skip` is still available.
- Music command replies and errors stay private. Actual playback notices go only to the voice channel’s text chat. Output does not include paths or credentials.

### Optional Keep code command

Set `KEEP_CODE_SIGNING_KEY_FILE` in the untracked `config.json` to enable `/keep-code`. It is registered only in the configured guild, and only the exact configured owner can use it. Former friend access is retired; pairing codes can still be shared to join an existing workspace. Each invocation signs a fresh, single-use code with the private local signing key (64 hex characters shared with the Keep API deployment). It expires after 10 minutes and is sent as a standalone, token-only code block in an ephemeral reply without Reveal. Instructions and the Keep link stay outside the block. No code-issuing endpoint exists on the public Keep API. Keep the signing-key file readable only by the bot’s service account, and never post issued codes in a public channel. It does not grant access to an existing Keep workspace or change the authorization of other commands. Never commit real Discord IDs or workspace credentials.

### Optional remote Firefox button

Set `FIREFOX_TOGGLE_PATH` in the untracked `.env` to an absolute path to the local Firefox toggle helper. NamBot runs it without a shell, arguments, or sudo. Only the configured owner can use **Toggle Firefox** under `/owner`. The result is private. The helper should only change the private browser container, not publish a public route.

### Homeserver operations

Use **List public links** in `/owner` to see public Funnel URLs. The list is read-only; NamBot does not provide a Funnel toggle.

**Update & reboot** updates running Jellyfin and File Browser images managed by the homeserver’s main Compose project, then upgrades Arch Linux with `pacman -Syu`. It does not upgrade pinned or locally built app images, start stopped services, remove volumes, or prune images. A failed update does not schedule a reboot. NamBot replies privately once to acknowledge the request. The configured server-log channel receives the update, reboot, startup, completion or failure notices, labeled **[SYSTEM OPERATION]**. Each notice includes its own native Discord timestamp (`<t:UNIX_SECONDS:f>`), displayed in the reader’s local date and time. Raw Docker and package output stays in the homeserver journal. Pressing the button starts maintenance without additional options.

These buttons require the configured owner and an authorized installation. Replies are private. Set `SERVER_UPDATE_CHANNEL_ID` locally to the designated guild text channel for maintenance notices. The bot needs View Channel and Send Messages there. Install `scripts/nambot-update-server` at `/usr/local/libexec/nambot-update-server`, owned by root and not writable by the bot user. This deployment relies on the homeserver’s existing user systemd and sudo configuration, and does not grant new privileges. Do not point it at a different machine without reviewing the Compose targets and permissions.

On invocation NamBot announces the update and records phase failures without exposing raw logs. It posts the pre-reboot notice before scheduling a reboot in one minute. After a changed boot ID and a Discord reconnect, it posts a startup notice and a completion notice. Use **Host status** in `/owner` for uptime and container details. Restarting only NamBot does not trigger a reboot notice. See the user worker journal and pacman log for local diagnostics. See [Tailscale’s Serve/Funnel behavior](https://tailscale.com/docs/features/tailscale-funnel#requirements-and-limitations) and [Arch system maintenance](https://wiki.archlinux.org/title/System_maintenance).

#### Report maintenance performed on the homeserver

After verifying a manual or Gateway maintenance operation, run this from the deployed NamBot checkout:

```bash
bun run notify:maintenance -- meditord removed retire-meditord-20261207
```

Use a supported service and outcome (`removed`, `stopped`, `started`, `updated`, or `failed`) and a unique lowercase operation ID. NamBot posts the operation, verified result and host uptime to its configured guild’s maintenance channel, then returns the Discord message ID. For `failed`, optionally append one safe error reason: `permission-denied`, `service-unhealthy`, `verification-failed`, `command-failed`, `timeout`, or `unknown`. Put `--preview` before the service to print the report without posting. It does not run maintenance, accept arbitrary text, post secrets, or watch shell activity. This is for locally authorized operators; it is not a Discord command. Check Discord before retrying an uncertain post. The same operation ID gives the same short-window Discord deduplication nonce.
