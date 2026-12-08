import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoResponses, autoresponseCommand } from "../../src/autoresponse";
import Policy from "../../src/bend/autoresponse/Policy.mjs";

const guild = "100000000000000001";
const channel = "100000000000000002";
const bot = "100000000000000003";
const author = "100000000000000004";
const msgId = "100000000000000005";
const other = "100000000000000006";
const leading = "<@" + bot + "> ";
const bit = (yes: boolean) => ({$:yes ? "Yes" as const : "No" as const});

test("compiled Bend policy matches its truth table for all 72 input combinations", () => {
  for (const human of [false, true]) for (const cooling of [false, true])
    for (const rule of ["Missing","Disabled","Active"] as const)
      for (const address of ["NotAddressed","Direct","Plain"] as const)
        for (const optIn of [false,true]) {
          const reply = human && !cooling && rule === "Active" && (address === "Direct" || (address === "Plain" && optIn));
          expect(Policy.decide(bit(human),bit(cooling),{$:rule},{$:address},bit(optIn)).$).toBe(reply ? "Reply" : "Ignore");
        }
});

test("registration provides create, remove, list and toggle", () => {
  expect(autoresponseCommand.toJSON().options?.map(s=>s.name)).toEqual(["create","remove","list","toggle"]);
});

async function fixture(f: (ctx: Awaited<ReturnType<typeof setup>>) => Promise<void>, allowPlain = false) {
  const dir = await mkdtemp(join(tmpdir(),"nambot-reply-test-"));
  try { await f(await setup(dir,allowPlain)); }
  finally { await rm(dir,{recursive:true,force:true}); }
}

async function setup(dir: string, allowPlain: boolean) {
  const file = join(dir,"autoresponses.json");
  let now = 0;
  let app = await AutoResponses.open(file,guild,allowPlain,()=>now);
  const admin: {content?: string; embeds?: {description:string}[]; flags: number}[] = [];
  const replies: {content:string; allowedMentions:{parse:unknown[]; repliedUser:boolean}; nonce:string; enforceNonce:boolean}[] = [];
  async function command(op: string, options: {trigger?: string; reply?: string; enabled?: boolean} = {}) {
    await app.command({
      channelId:channel, options:{getSubcommand:()=>op,getString:(name:keyof typeof options)=>options[name],getBoolean:()=>options.enabled},
      reply:async (data: typeof admin[number])=>{admin.push(data);},
    } as unknown as Parameters<AutoResponses["command"]>[0]);
  }
  async function message(content: string, extras: {
    guildId?: string; channelId?: string; person?: string; botAuthor?: boolean; mentioned?: boolean;
    webhookId?: string; system?: boolean; fail?: boolean;
  } = {}) {
    await app.message({
      id:msgId, guildId:extras.guildId??guild, channelId:extras.channelId??channel,
      author:{id:extras.person??author,bot:extras.botAuthor??false}, content,
      webhookId:extras.webhookId??null, system:extras.system??false,
      mentions:{users:{has:()=>extras.mentioned??content.startsWith(leading)}},
      reply:async(data: typeof replies[number])=>{if(extras.fail)throw new Error("fake Discord failure"); replies.push(data);},
    } as unknown as Parameters<AutoResponses["message"]>[0],bot);
  }
  return {admin, replies, command, message, file, advance:()=>{now += 30_000;},
    reopen:async()=>{app=await AutoResponses.open(file,guild,allowPlain,()=>now);}};
}

test("no rules means no reply and no state file", ()=>fixture(async f=>{
  await f.message(leading+"hello");
  expect(f.replies).toHaveLength(0);
  await expect(readFile(f.file)).rejects.toMatchObject({code:"ENOENT"});
}));

test("create normalizes exact trigger, list is private, and saved rules survive reopening", ()=>fixture(async f=>{
  await f.command("create",{trigger:"HELLO  WORLD",reply:"Hi there"});
  await f.command("create",{trigger:"hello world",reply:"Do not replace"});
  expect(f.admin.at(-1)?.content).toContain("already saved");
  await f.command("list");
  expect(f.admin.at(-1)?.embeds?.[0]?.description).toContain("hello world (on)");
  expect(f.admin.at(-1)?.flags).toBe(64);
  expect((await stat(f.file)).mode & 0o777).toBe(0o600);
  await f.reopen();
  await f.message(leading+"Hello WORLD");
  expect(f.replies).toEqual([{content:"Hi there",allowedMentions:{parse:[],repliedUser:false},nonce:msgId,enforceNonce:true}]);
}));

test("mention-only mode ignores unrelated text; opted-in mode supports plain exact matches", async ()=>{
  await fixture(async f=>{
    await f.command("create",{trigger:"hello",reply:"hi"});
    await f.message("hello");
    await f.message(leading+"hello world");
    await f.message("more "+leading+"hello",{mentioned:true});
    await f.message(leading+"hello",{mentioned:false});
    expect(f.replies).toHaveLength(0);
    await f.message(leading+"hello");
    expect(f.replies).toHaveLength(1);
  });
  await fixture(async f=>{
    await f.command("create",{trigger:"hello",reply:"hi"});
    await f.message("hello world");
    expect(f.replies).toHaveLength(0);
    await f.message("HELLO");
    expect(f.replies).toHaveLength(1);
  },true);
});

test("ignores other channels, guilds, bot authors, webhooks and system events", ()=>fixture(async f=>{
  await f.command("create",{trigger:"hello",reply:"hi"});
  await f.message("hello",{guildId:other});
  await f.message("hello",{channelId:other});
  await f.message("hello",{botAuthor:true});
  await f.message("hello",{person:bot});
  await f.message("hello",{webhookId:other});
  await f.message("hello",{system:true});
  expect(f.replies).toHaveLength(0);
},true));

test("toggle and remove stop replies, including after reload", ()=>fixture(async f=>{
  await f.command("create",{trigger:"hello",reply:"hi"});
  await f.command("toggle",{trigger:"hello",enabled:false});
  await f.reopen();
  await f.message(leading+"hello");
  expect(f.replies).toHaveLength(0);
  await f.command("toggle",{trigger:"hello",enabled:true});
  await f.message(leading+"hello");
  expect(f.replies).toHaveLength(1);
  await f.command("remove",{trigger:"hello"});
  await f.reopen();
  await f.message(leading+"hello");
  expect(f.replies).toHaveLength(1);
}));

test("a burst or failed send cannot bypass the cooldown, and other users are independent", ()=>fixture(async f=>{
  await f.command("create",{trigger:"hello",reply:"hi"});
  await expect(f.message(leading+"hello",{fail:true})).rejects.toThrow("fake Discord failure");
  await Promise.all([f.message(leading+"hello"),f.message(leading+"hello")]);
  expect(f.replies).toHaveLength(0);
  await f.message(leading+"hello",{person:other});
  expect(f.replies).toHaveLength(1);
  f.advance();
  await Promise.all([f.message(leading+"hello"),f.message(leading+"hello")]);
  expect(f.replies).toHaveLength(2);
}));

test("a corrupted file is rejected without overwriting it", ()=>fixture(async f=>{
  await writeFile(f.file,"broken");
  await expect(f.reopen()).rejects.toThrow();
  expect(await readFile(f.file,"utf8")).toBe("broken");
}));
