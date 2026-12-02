import { readFile, readdir, statfs } from "node:fs/promises";
import { hostname, loadavg, uptime, cpus } from "node:os";
export async function run(...args: string[]) {
  const p = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => p.kill(), 45000);
  try {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(`Command failed: ${args[0]} (${code})`);
    return out.trim();
  } finally { clearTimeout(timer); }
}
export const gib = (n: number) => (n / 1024 ** 3).toFixed(2) + " GiB";
export function memory(text: string) {
  const m = Object.fromEntries([...text.matchAll(/^(\w+):\s+(\d+) kB/gm)].map(x => [x[1], Number(x[2]) * 1024]));
  return { total: m.MemTotal ?? 0, used: (m.MemTotal ?? 0) - (m.MemAvailable ?? 0), swap: m.SwapTotal ?? 0, swapUsed: (m.SwapTotal ?? 0) - (m.SwapFree ?? 0) };
}
async function cpuSample() {
  const n = (await readFile("/proc/stat", "utf8")).split("\n")[0]!.trim().split(/\s+/).slice(1,9).map(Number);
  return { total: n.reduce((a,b)=>a+b,0), idle: n[3]! + n[4]! };
}
export async function serverStatus() {
  const a = await cpuSample(); await Bun.sleep(500); const b = await cpuSample();
  const m = memory(await readFile("/proc/meminfo","utf8"));
  const d = await statfs("/");
  const temps: string[] = [];
  for (const zone of await readdir("/sys/class/thermal").catch(()=>[])) {
    if (!zone.startsWith("thermal_zone")) continue;
    try { const base = "/sys/class/thermal/" + zone; const t = Number(await readFile(base+"/temp","utf8"))/1000; const type = (await readFile(base+"/type","utf8")).trim(); if (Number.isFinite(t)) temps.push(type+": "+t.toFixed(1)+"°C"); } catch {}
  }
  return [hostname(), `CPU: ${(100*(1-(b.idle-a.idle)/Math.max(1,b.total-a.total))).toFixed(1)}% (${cpus().length} threads)`, `Load: ${loadavg().map(x=>x.toFixed(2)).join(" / ")}`, `RAM: ${gib(m.used)} / ${gib(m.total)}`, `Swap: ${gib(m.swapUsed)} / ${gib(m.swap)}`, `Root disk: ${gib((d.blocks-d.bfree)*d.bsize)} / ${gib(d.blocks*d.bsize)}`, `Uptime: ${Math.floor(uptime()/86400)}d ${Math.floor(uptime()/3600)%24}h ${Math.floor(uptime()/60)%60}m`, "Temperature: "+(temps.join(", ") || "Unavailable")].join("\n");
}
