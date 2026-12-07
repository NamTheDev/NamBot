# NamBot

Private Discord bot using Bun, TypeScript and discord.js.

## AI Disclaimer

NamBot was developed with assistance from OpenAI's ChatGPT in implementation, documentation, debugging, and testing. AI-assisted output is not independently security audited.

See [AI_DISCLAIMER.md](AI_DISCLAIMER.md) for the full disclosure.

## Setup

Run `bun install`, copy `.env.example` to `.env` if absent, and set permissions with `chmod 600 .env`. Fill in the bot token, authorized Discord user ID and target guild ID locally. Never commit `.env`.

Invite the bot with bot and applications.commands scopes. No privileged intents or Administrator permission are required. Run `bun run start` to register global commands (with a guild-only fallback) and connect.

## Commands

- `/status server`: CPU, memory, swap, root filesystem, uptime, temperature, and Docker containers.
- `/status minecraft`: Minecraft container state, health and resources.
- `/status bot`: NamBot uptime, gateway latency and process resources.
- `/mc`: start or gracefully stop the existing minecraft-server container.
- `/help`: display the command guide.

All commands reply privately. Only status commands offer Reveal. The owner can press Reveal to publish the exact original result in the same channel, subject to Discord permissions. Reveal expires after 15 minutes or a bot restart; no command is re-executed. Status reports omit hostnames, IP addresses, credentials, environment variables and raw logs. Container names and resource metrics are included.

Only the configured owner can execute commands. Commands may also work with owner-authorized User Install outside the configured guild. The process requires Docker access; Docker group membership is effectively root-equivalent. Never expose arbitrary shell commands through Discord.

## Presence

NamBot explicitly advertises Online with a randomly rotating quoted custom meme status every 15 seconds. The 100 phrases are curated locally, without external APIs; some are classic memes rather than recent trends. Discord client display may differ from actual gateway connectivity.

## Development conventions

Commit messages must follow [commit_message_format.txt](commit_message_format.txt). GitHub Actions validate AI disclosure formatting and newly introduced commit messages on push and pull request.

## Checks

`bun run check` and `bun test`. Live status tests do not change containers. Minecraft toggle and Discord registration require separate integration testing.

### Automated verification

Run `bun run check` and `bun run test` for TypeScript and isolated unit tests. GitHub Actions runs both on pushes and pull requests without Discord credentials or live Docker access. Run `bun run test:integration` on the Homeserver for read-only host and Docker checks. Integration tests never toggle Minecraft.

### Security

Authorized commands have independent cooldowns: status 5 seconds (shared across subcommands), Minecraft toggle 10 seconds, help 1 second. Reveal remains single-use. CI pins actions to immutable commits and checks dependencies with Bun audit. Discord Administrator is unnecessary; existing guild roles must be changed by an authorized administrator.

## Local Jellyfin music

Set `JELLYFIN_MUSIC_DIR` in NamBot’s local `.env` to the absolute host path of the Jellyfin Music folder. The NamBot account needs read/traverse access, and `ffmpeg` with `libopus` must be on the service PATH. No Jellyfin API key is needed.

Music commands are private to the configured owner in the configured Discord server. The guild-installed bot needs View Channel, Connect, and Speak in a regular voice channel.

- `/music search query`: Find an artist, album, or track.
- `/music play query`: Join the owner’s voice channel and play a unique match, or queue it if already playing. Use a track ID returned by search to resolve multiple matches.
- `/music queue`, `/music skip`, `/music stop`: Inspect the queue, advance, or clear it and disconnect.

The queue holds 25 upcoming tracks and is not persisted. NamBot disconnects 30 seconds after the queue drains, or when the owner leaves the voice channel. Files are read-only; hidden entries, symlinks, arbitrary paths, and remote URLs are not accepted.


### Optional Keep code command

Set both `KEEP_CODE_FRIEND_ID` and `KEEP_CODE_FILE` in the untracked `config.json` to enable `/keep-code`. It is registered only in the configured guild, and only the owner and that exact Discord member can use it. The command reads the owner-only local workspace creation-code file at request time and replies ephemerally without Reveal. It does not grant access to an existing Keep workspace or change the authorization of other commands. Never commit real Discord IDs or workspace credentials.

### Optional remote Firefox command

Set `FIREFOX_TOGGLE_PATH` in the untracked `.env` to an absolute path to the local Firefox toggle helper. NamBot runs it without a shell, arguments, or sudo. Only the configured owner in the configured Discord server can use `/firefox`; the result is private. The helper should only change the private browser container, not publish a public route.

### Homeserver operations

`/funnel list` shows public Funnel URLs. `/funnel toggle` switches only the configured Keep API route between public access and private Tailscale Serve. If its port or proxy mapping is unexpected, it refuses to change it. Vaultwarden, Joplin, and Firefox are not toggle targets.

`/update-system confirm:True` updates running Jellyfin and File Browser images managed by the homeserver’s main Compose project, then upgrades Arch Linux with `pacman -Syu`. It does not upgrade pinned or locally built app images, start stopped services, remove volumes, or prune images. A failed update does not schedule a reboot. NamBot refreshes the same private reply with recent update stages every few seconds when there is new progress. Raw Docker and package output stays in the homeserver journal. If Discord expires the private reply, progress edits stop, but the configured channel still receives the maintenance outcome or reboot notices. Discord requires the boolean `confirm` option; only `True` starts maintenance.

Both commands require the configured owner and guild. Command replies are private. Set `SERVER_UPDATE_CHANNEL_ID` locally to the designated guild text channel for maintenance notices. The bot needs View Channel and Send Messages there. Install `scripts/nambot-update-server` at `/usr/local/libexec/nambot-update-server`, owned by root and not writable by the bot user. This deployment relies on the homeserver’s existing user systemd and sudo configuration, and does not grant new privileges. Do not point it at a different machine without reviewing the Compose targets and permissions.

On confirmation NamBot announces the update and records phase failures without exposing raw logs. It posts the pre-reboot notice before scheduling a reboot in one minute. After a changed boot ID and a Discord reconnect, it posts a startup notice, uptime, and the reported states of the always-on containers. Restarting only NamBot does not trigger a reboot notice. See the user worker journal and pacman log for local diagnostics. See [Tailscale’s Serve/Funnel behavior](https://tailscale.com/docs/features/tailscale-funnel#requirements-and-limitations) and [Arch system maintenance](https://wiki.archlinux.org/title/System_maintenance).

#### Report maintenance performed on the homeserver

After verifying a manual or Gateway maintenance operation, run this from the deployed NamBot checkout:

```bash
bun run notify:maintenance -- meditord removed retire-meditord-20261207
```

Use a supported service and outcome (`removed`, `stopped`, `started`, `updated`, or `failed`) and a unique lowercase operation ID. NamBot posts the operation, verified result and host uptime to its configured guild’s maintenance channel, then returns the Discord message ID. For `failed`, optionally append one safe error reason: `permission-denied`, `service-unhealthy`, `verification-failed`, `command-failed`, `timeout`, or `unknown`. Put `--preview` before the service to print the report without posting. It does not run maintenance, accept arbitrary text, post secrets, or watch shell activity. This is for locally authorized operators; it is not a Discord command. Check Discord before retrying an uncertain post. The same operation ID gives the same short-window Discord deduplication nonce.

#### Live homeserver uptime

Set `SERVER_UPTIME_ENABLED=true` locally to post a fresh uptime message in the configured maintenance channel every 60 seconds, then remove NamBot’s previous uptime post. It shows the last successful check, which goes stale if the bot or server is offline. The message ID persists across restarts. If the message is deleted while enabled, NamBot creates a replacement; disable the setting and restart the bot to stop updates. Each update is a new Discord message, with no mentions. If cleanup fails, NamBot retries it before posting again.
