import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoResponses, autoresponseCommand } from "../../src/autoresponse";

const guild = "100000000000000001";
const channel = "100000000000000002";
const otherChannel = "100000000000000003";
const emptyChannel = "100000000000000004";

function choice(trigger: string) { return {name:trigger,value:trigger}; }

test("only saved trigger selectors request Discord autocomplete", () => {
  const options = (autoresponseCommand.toJSON().options ?? [])
    .flatMap(sub => "options" in sub ? (sub.options ?? []).map(option => ({
      path: sub.name + "/" + option.name,
      enabled: "autocomplete" in option && option.autocomplete === true,
    })) : []);
  expect(options.filter(o => o.enabled).map(o => o.path)).toEqual(["remove/trigger","toggle/trigger"]);
  expect(options.filter(o => !o.enabled).map(o => o.path)).toEqual(["create/trigger","create/reply","toggle/enabled"]);
});

test("autocomplete returns the invoking channel's matching triggers and does not write state", async () => {
  const dir = await mkdtemp(join(tmpdir(),"nambot-trigger-completion-"));
  try {
    const file = join(dir,"autoresponses.json");
    const reply = "never suggest reply text";
    const rules = [
      {channelId:channel,trigger:"say hello",reply,enabled:true},
      {channelId:channel,trigger:"hello world",reply,enabled:true},
      {channelId:channel,trigger:"hello",reply,enabled:false},
      {channelId:channel,trigger:"help",reply,enabled:true},
      {channelId:otherChannel,trigger:"hello",reply,enabled:true},
      ...Array.from({length:15}, (_,i)=>({channelId:otherChannel,trigger:"other rule "+i,reply,enabled:true})),
    ];
    const state = JSON.stringify({version:1,guildId:guild,rules});
    await writeFile(file,state,{mode:0o600});
    const saved = await AutoResponses.open(file,guild);
    expect(saved.autocomplete(channel,"  HeLLo  ")).toEqual([choice("hello"),choice("hello world"),choice("say hello")]);
    expect(saved.autocomplete(channel,"HELLO   W")).toEqual([choice("hello world")]);
    expect(saved.autocomplete(channel,"  ")).toEqual(["hello","hello world","help","say hello"].map(choice));
    expect(saved.autocomplete(channel,"never")).toEqual([]);
    expect(saved.autocomplete(channel,"hello\n")).toEqual([]);
    expect(saved.autocomplete(channel," ").every(c=>c.name===c.value)).toBe(true);
    expect(saved.autocomplete(otherChannel,"")).toHaveLength(16);
    expect(saved.autocomplete(otherChannel,"hello")).toEqual([choice("hello")]);
    expect(saved.autocomplete(emptyChannel,"")).toEqual([]);
    expect(await readFile(file,"utf8")).toBe(state);
  } finally {await rm(dir,{recursive:true,force:true});}
});
