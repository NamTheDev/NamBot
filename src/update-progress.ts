const stages: Readonly<Record<string,string>> = {
  preflight: "Checking update and reboot permissions.",
  "jellyfin-pull": "Jellyfin: pulling the current image.",
  "jellyfin-apply": "Jellyfin: applying the update and waiting for health checks.",
  "jellyfin-done": "Jellyfin: update step finished.",
  "jellyfin-skip": "Jellyfin: skipped because it was stopped or its state changed.",
  "filebrowser-pull": "File Browser: pulling the current image.",
  "filebrowser-apply": "File Browser: applying the update and waiting for health checks.",
  "filebrowser-done": "File Browser: update step finished.",
  "filebrowser-skip": "File Browser: skipped because it was stopped or its state changed.",
  arch: "Arch Linux: running the full package upgrade.",
  "arch-done": "Arch Linux: package upgrade finished.",
};
export function readProgress(raw: string, token: string, seen: Set<string>): string[] {
  if (!/^[0-9a-f]{20}$/.test(token)) throw Error("Invalid progress token.");
  const lead = "NAMBOT_PROGRESS " + token + " ";
  const messages: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.startsWith(lead)) continue;
    const code = line.slice(lead.length);
    if (!Object.hasOwn(stages,code) || seen.has(code)) continue;
    seen.add(code);
    messages.push(stages[code]!);
  }
  return messages;
}

export function createProgressReply(
  edit: (content: string) => Promise<unknown>,
  created: number,
  now = Date.now,
) {
  let rows: string[] = [];
  return async (message: string) => {
    if (now() - created >= 14 * 60_000 + 30_000) return;
    rows.push(...message.split("\n").filter(Boolean).map(line=>line.slice(0,280)));
    rows=rows.slice(-8);
    const prefix = "**Homeserver update**\n";
    while ((prefix + rows.join("\n")).length > 1900) rows.shift();
    await edit(prefix + rows.join("\n"));
  };
}
