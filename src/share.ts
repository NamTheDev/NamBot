export const publicSummaries = {
  server: "🖥️ Homeserver is online and responding.",
  docker: "🐳 Docker is responding.",
  mc: "🎮 Minecraft management request completed.",
  help: "NamBot provides private homeserver and Minecraft management."
} as const;
export type ShareKind = keyof typeof publicSummaries;
export function publicSummary(kind: string): string | undefined {
  return Object.hasOwn(publicSummaries, kind) ? publicSummaries[kind as ShareKind] : undefined;
}
