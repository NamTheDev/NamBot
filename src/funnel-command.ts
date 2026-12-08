import { execFile } from "node:child_process";
import { promisify } from "node:util";
const PORT = "10000";
const PROXY = "http://127.0.0.1:5820";
const ts = "/usr/bin/tailscale";
const exec = promisify(execFile);
type Run = (args: string[]) => Promise<string>;
const obj = (v: unknown): Record<string,unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : {};
const publicEndpoint = /^[a-z0-9][a-z0-9.-]*\.ts\.net:(?:443|8443|10000)$/;
const readStatus: Run = async args => (await exec(ts, args, {timeout:10_000,maxBuffer:262_144})).stdout;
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
  return {publicRoutes, key, exact};
}

export function createFunnelList(read:Run=readStatus) {
  return async ():Promise<string> => {
    try {
      const before=state(JSON.parse(await read(["funnel","status","--json"])));
      const lines=before.publicRoutes.slice(0,12).map(key=>
        (before.exact && key===before.key ? "Keep API: " : "")+"https://"+key);
      if (before.publicRoutes.length>lines.length) lines.push("More routes exist; check the homeserver for the full list.");
      return lines.join("\n") || "No public Funnel routes.";
    } catch {
      return "Couldn’t read Funnel status.";
    }
  };
}
