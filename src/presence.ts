export const activities = [
  "the RAM get mogged",
  "67 containers (source: trust me bro)",
  "aura farming in /proc",
  "the low taper fade of CPU usage",
  "the unemployed Docker containers",
  "Minecraft before GTA VI",
  "the server enter its locked-in arc",
  "the sigma scheduler",
  "the Wi-Fi do absolutely nothing",
  "the CPU fan cook",
] as const;
export function nextActivity(previous?: string) {
  const choices = activities.filter(x=>x!==previous);
  return choices[Math.floor(Math.random()*choices.length)]!;
}
