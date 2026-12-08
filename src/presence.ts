import { ActivityType, type PresenceData } from "discord.js";

// Display-only TypeScript/JavaScript snippets. The bot never executes them.
export const codeSnippets = [
  "const unique = [...new Set(items)];",
  "const keys = Object.keys(config);",
  "const count = new Map<string, number>();",
  "const last = items.at(-1);",
  "const total = items.reduce((a, b) => a + b, 0);",
  "const pairs = Object.entries(config);",
  "const value = cache.get(key) ?? fallback;",
  "const clean = input.trim().toLowerCase();",
  "const [first, ...rest] = items;",
  "const ready = jobs.every(job => job.done);",
  "const pending = jobs.filter(job => !job.done);",
  "const ids = users.map(user => user.id);",
  "const result = await Promise.all(tasks);",
  "const safe = Number.isFinite(value);",
  "const n = Math.max(0, Math.min(value, 100));",
  "const copy = structuredClone(state);",
  "const sorted = items.toSorted((a, b) => a - b);",
  "const found = items.find(item => item.id === id);",
  "const bytes = new TextEncoder().encode(text);",
  "const params = new URLSearchParams(query);",
  "const hash = await crypto.subtle.digest('SHA-256', bytes);",
  "type Result<T> = { ok: true; value: T } | { ok: false };",
  "type Point = Readonly<{ x: number; y: number }>;",
  "const x = points.at(0)?.x ?? 0;",
  "const hex = n.toString(16).padStart(2, '0');",
  "const flat = rows.flatMap(row => row.cells);",
  "const chunk = bytes.subarray(start, end);",
  "const rolled = 1 + Math.floor(Math.random() * 6);",
  "const ms = performance.now() - started;",
  "const snapshot = { ...state, ready: true };",
  "const settled = await Promise.allSettled(tasks);",
  "const query = new URL(url).searchParams;"
] as const;
const activityIndexes = new Map<string, number>(codeSnippets.map((text, index) => [text, index]));

export function nextActivity(previous?: string) {
  const previousIndex = previous === undefined ? undefined : activityIndexes.get(previous);
  const eligibleCount = codeSnippets.length - (previousIndex === undefined ? 0 : 1);
  const rank = Math.floor(Math.random() * eligibleCount);
  // Skip the previous slot without copying the roster or rerolling.
  return codeSnippets[previousIndex !== undefined && rank >= previousIndex ? rank + 1 : rank]!;
}

export function codePresence(snippet: string): PresenceData {
  return { status: "online", activities: [{ name: "Custom Status", state: snippet, type: ActivityType.Custom }] };
}
