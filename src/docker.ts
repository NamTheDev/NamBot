import { MinecraftPolicy } from "./policy/decisions";
import { run } from "./system";
type Container = { Names: string; Status: string };
type Stats = { Name: string; CPUPerc: string; MemUsage: string };
const rows = <T>(s: string): T[] => s ? s.split("\n").map(x=>JSON.parse(x) as T) : [];
export async function dockerStatus(exec = run) {
  const containers = rows<Container>(await exec("docker","ps","-a","--format","{{json .}}"));
  const stats = rows<Stats>(await exec("docker","stats","--no-stream","--format","{{json .}}"));
  return containers.map(c=>{ const s=stats.find(x=>x.Name===c.Names); return c.Names+" — "+c.Status+(s ? "\nCPU "+s.CPUPerc+" | RAM "+s.MemUsage : ""); }).join("\n\n") || "No containers.";
}
export function createMinecraftToggle(exec = run) {
let busy = false;
return async function toggleMinecraft() {
  if (busy) return "Minecraft operation already in progress.";
  busy = true;
  try {
    const state = await exec("docker","inspect","--format","{{.State.Status}}","minecraft-server");
    const decision=MinecraftPolicy.minecraft({$:state==="running"?"Running":
      state==="exited"||state==="created"?"Stopped":"OtherContainerState"}).$;
    if(decision!=="StartContainer"&&decision!=="StopContainer") return "Minecraft is in state "+state+"; no action taken.";
    const stop=decision==="StopContainer";
    await exec("docker", ...(stop ? ["stop","--time","30","minecraft-server"] : ["start","minecraft-server"]));
    const after = await exec("docker","inspect","--format","{{.State.Status}}","minecraft-server");
    return "Minecraft container: "+after+(after==="running" ? " (game may still be loading)" : "");
  } finally { busy = false; }
}

}
export const toggleMinecraft = createMinecraftToggle();

export async function minecraftStatus(exec = run) {
  const state = JSON.parse(await exec("docker","inspect","--format","{{json .State}}","minecraft-server")) as {Status:string; Health?:{Status:string}; StartedAt:string; FinishedAt:string; ExitCode:number};
  const restart = await exec("docker","inspect","--format","{{.HostConfig.RestartPolicy.Name}}","minecraft-server");
  const lines = ["Container: minecraft-server", "State: "+state.Status, "Health: "+(state.Health?.Status ?? "Not reported"), "Restart policy: "+restart];
  if(state.Status==="running") {
    lines.push("Started: "+state.StartedAt);
    const stats = rows<Stats>(await exec("docker","stats","--no-stream","--format","{{json .}}","minecraft-server"))[0];
    if(stats) lines.push("CPU: "+stats.CPUPerc, "RAM: "+stats.MemUsage);
  } else lines.push("Exit code: "+state.ExitCode, "Last stopped: "+state.FinishedAt);
  return lines.join("\n");
}
