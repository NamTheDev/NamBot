# NamBot

Private Discord bot using Bun, TypeScript and discord.js.

## Setup

Run `bun install`, copy `.env.example` to `.env` if absent, and set permissions with `chmod 600 .env`. Fill in the bot token, authorized Discord user ID and target guild ID locally. Never commit `.env`.

Invite the bot with bot and applications.commands scopes. No privileged intents or Administrator permission are required. Run `bun run start` to register guild commands and connect.

## Commands

- `/status server`: CPU, memory, swap, root filesystem, uptime, temperature.
- `/status docker`: all containers and live resource usage.
- `/mc`: start or gracefully stop the existing minecraft-server container.

Only the configured user in the configured guild can execute commands. Responses are ephemeral. The process requires Docker access; Docker group membership is effectively root-equivalent. Never expose arbitrary shell commands through Discord.

## Checks

`bun run check` and `bun test`. Live status tests do not change containers. Minecraft toggle and Discord registration require separate integration testing.
