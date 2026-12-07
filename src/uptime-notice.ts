import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { formatUptime } from "./maintenance-notice";

const snowflake = /^\d{17,20}$/;
type Marker = { channelId: string; messageId: string; previousId?: string };
type Target = {
  id: string;
  post: (content: string, nonce: string) => Promise<string>;
  remove: (messageId: string) => Promise<void>;
};

export function createUptimeNotice(path: string, uptime: () => number, now = Date.now) {
  let running = false;
  let marker: Marker | undefined;

  async function load(): Promise<Marker | undefined> {
    let raw: string;
    try { raw = await readFile(path, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
    const value = JSON.parse(raw) as Partial<Marker> | null;
    if (!value || typeof value.channelId !== "string" || typeof value.messageId !== "string" ||
        !snowflake.test(value.channelId) || !snowflake.test(value.messageId) ||
        (value.previousId !== undefined && (typeof value.previousId !== "string" ||
         !snowflake.test(value.previousId) || value.previousId === value.messageId))) {
      throw Error("Invalid uptime message state.");
    }
    return {channelId:value.channelId,messageId:value.messageId,previousId:value.previousId};
  }

  async function save(value: Marker): Promise<void> {
    const temp = path + "." + randomBytes(6).toString("hex") + ".tmp";
    await mkdir(dirname(path), {recursive:true,mode:0o700});
    try {
      await writeFile(temp, JSON.stringify(value)+"\n", {flag:"wx",mode:0o600,flush:true});
      await rename(temp,path);
    } finally { await rm(temp,{force:true}); }
  }

  async function finishCleanup(target: Target, value: Marker): Promise<Marker> {
    if (!value.previousId) return value;
    try { await target.remove(value.previousId); }
    catch (e) {
      if (Number((e as {code?:unknown} | null)?.code) !== 10008) throw e;
    }
    const clean = {channelId:value.channelId,messageId:value.messageId};
    await save(clean);
    return clean;
  }

  return async (targetFor: () => Promise<Target>): Promise<string | undefined> => {
    if (running) return;
    running = true;
    try {
      const target = await targetFor();
      if (!snowflake.test(target.id)) throw Error("Invalid uptime destination.");
      marker ??= await load();
      if (marker && marker.channelId !== target.id) throw Error("Uptime channel changed; review the saved message state.");
      // If Discord rejected cleanup earlier, retry it before creating another post.
      if (marker?.previousId) marker = await finishCleanup(target,marker);
      const content = "**Homeserver uptime**\nUptime: " + formatUptime(uptime()) +
        "\nLast checked: <t:" + Math.floor(now()/1000) + ":R>";
      const nonce = createHash("sha256").update("uptime-replace:"+target.id+":"+(marker?.messageId??"initial")).digest("hex").slice(0,24);
      const messageId = await target.post(content,nonce);
      if (!snowflake.test(messageId) || messageId === marker?.messageId) throw Error("Invalid uptime delivery receipt.");
      const next = {channelId:target.id,messageId,previousId:marker?.messageId};
      await save(next);
      marker = next;
      marker = await finishCleanup(target,next);
      return messageId;
    } finally { running = false; }
  };
}
