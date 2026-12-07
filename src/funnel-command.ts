import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SlashCommandBuilder } from "discord.js";

export const funnelCommand = new SlashCommandBuilder()
  .setName("funnel").setDescription("Inspect or toggle approved public Tailscale routes")
  .addSubcommand(s => s.setName("list").setDescription("List public Tailscale Funnel endpoints"))
  .addSubcommand(s => s.setName("toggle").setDescription("Switch Keep between public and tailnet-only access")
    .addStringOption(o => o.setName("service").setDescription("The route to switch")
      .addChoices({name:"Keep API", value:"keep"})));

const PORT = "10000";
const PROXY = "http://127.0.0.1:5820";
const ts = "/usr/bin/tailscale";
const exec = promisify(execFile);
type Run = (args: string[]) => Promise<string>;
type Action = "list" | "toggle";
const obj = (v: unknown): Record<string,unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : {};
const publicEndpoint = /^[a-z0-9][a-z0-9.-]*\.ts\.net:(?:443|8443|10000)$/;
const readStatus: Run = async args => (await exec(ts, args, {timeout:10_000,maxBuffer:262_144})).stdout;
const changeStatus: Run = async args => (await exec("/usr/bin/systemd-run",
  ["--user","--unit=nambot-funnel-switch","--wait","--pipe","--collect","--quiet",
    "--property=RuntimeMaxSec=20s","/usr/bin/sudo","-n",ts,...args],
  {timeout:25_000,maxBuffer:32_768})).stdout;

function state(config: unknown) {
  const table = obj(config);
  const allowed = obj(table.AllowFunnel);
  const web = obj(table.Web);
  const tcp = obj(table.TCP);
  const publicRoutes = Object.keys(allowed).filter(key => publicEndpoint.test(key) && allowed[key] === true).sort();
  const matching = Object.keys(web).filter(key => key.endsWith(":"+PORT));
  const key = matching.length===1 ? matching[0]! : "";
  const handlers = obj(obj(web[key]).Handlers);
  const tls = obj(tcp[PORT]);
  const root = obj(handlers["/"]);
  const conflicting = Object.keys(allowed).some(k => k.endsWith(":"+PORT) && k !== key);
  const exact = publicEndpoint.test(key) && !conflicting && Object.keys(tls).length===1 &&
    tls.HTTPS===true && Object.keys(handlers).length===1 && Object.keys(root).length===1 && root.Proxy===PROXY;
  return {publicRoutes, key, exact, isPublic: allowed[key]===true};
}

export function createFunnelControl(read:Run=readStatus, change:Run=changeStatus) {
  let busy = false;
  return async (action:Action, service?:string):Promise<string> => {
    if (action==="toggle" && service!==undefined && service!=="keep") return "That service isn’t approved for Funnel.";
    if (action==="toggle" && busy) return "A Funnel change is already in progress.";
    if (action==="toggle") busy=true;
    try {
      const before=state(JSON.parse(await read(["funnel","status","--json"])));
      if (action==="list") {
        const lines=before.publicRoutes.slice(0,12).map(key => (before.exact && key===before.key ? "Keep API: " : "")+"https://"+key);
        if (before.publicRoutes.length>lines.length) lines.push("More routes exist; check the homeserver for the full list.");
        return lines.join("\n") || "No public Funnel routes.";
      }
      if (!before.exact) return "Keep’s route no longer matches its approved configuration. Nothing changed.";
      await change([before.isPublic ? "serve" : "funnel", "--bg", "--https="+PORT, PROXY]);
      const after=state(JSON.parse(await read(["funnel","status","--json"])));
      if (!after.exact || after.key!==before.key || after.isPublic===before.isPublic)
        return "Couldn’t verify the change. Run /funnel list before retrying.";
      return after.isPublic ? "Keep API is public: https://"+after.key
        : "Keep API is tailnet-only. Public Keep sync won’t work without Tailscale.";
    } catch {
      return action==="list" ? "Couldn’t read Funnel status." : "Couldn’t verify the change. Run /funnel list before retrying.";
    } finally { if (action==="toggle") busy=false; }
  };
}
