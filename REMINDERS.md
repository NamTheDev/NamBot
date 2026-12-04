# Discord DM reminders

NamBot posts reminders only to the Discord user configured as OWNER_ID in
config.json. Delivery opens and verifies that account's DM; no guild fallback
is allowed. Existing Discord channel alerts and Minecraft are unaffected.

## Operator commands

From the normal NamBot working directory (`~/git/repos/NamBot`), use
`/usr/bin/bun src/reminder-cli.ts` followed by one of:

| Command | Inputs |
| --- | --- |
| `add` | JSON on stdin: `{"id":"stable-request-id","message":"Practice drums","at":"2026-12-05T20:00:00+07:00","repeat":"once"}` |
| `edit` | JSON on stdin: active reminder `id`, plus any of `message`, `at`, or `repeat`. |
| `list`, `history`, `status` | No arguments. List shows active reminders; history shows recent outcomes. |
| `cancel ID` | Cancel an active reminder by its ID. |
| `pause TIMESTAMP` | Pause reminder DMs until an ISO timestamp with explicit offset. |
| `resume` | End the active pause now. |
| `tick` | Worker only: deliver up to five due items. |

Use an idempotent ID tied to the actual request so a retry does not enqueue
twice. Supported frequencies are `once`, `daily`, and `weekly` (fixed intervals
for Vietnam time; no DST adjustments). Do not create recurring reminders from
calendar or routine notes unless the owner authorizes the cadence and time.

State is private SQLite at `$XDG_STATE_HOME/nambot/reminders.sqlite` or
`~/.local/state/nambot/reminders.sqlite` (directory 0700, database 0600).
The service and CLI must share the same state directory. If an explicit
XDG_STATE_HOME is configured, set the same value for both.

## Deployment

1. Verify the existing checkout, Bun path and user systemd setup.
2. Set any requested initial pause using the CLI before enabling the timer.
3. Install the sample `nambot-reminders.service` and `nambot-reminders.timer`
   in `~/.config/systemd/user/`, adjusting the checkout path if needed.
4. Run `systemctl --user daemon-reload`, then
   `systemctl --user enable --now nambot-reminders.timer`.
5. Verify the timer and CLI status. Only queue a real test DM when authorized.

The timer runs independently of the NamBot Discord bot service and reuses the
local `.env` token and `config.json`. While paused, no new sends are claimed;
an already in-flight send cannot be recalled. A one-off due during the observed
pause waits until it ends and then has a 60-minute delivery window. Other
one-offs expire after 60 minutes; recurring occurrences expire after 10
minutes, skip quiet hours, and do not replay a backlog. Definitive Discord
failures and ambiguous/crash-interrupted attempts are exposed in history,
with neither automatically retried. A run is marked sent only when Discord
returns a matching message receipt.

Disable reminders with `systemctl --user disable --now nambot-reminders.timer`
without removing the queue or changing the existing bot or channel alerts.
