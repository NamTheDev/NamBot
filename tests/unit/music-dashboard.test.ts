import { expect, spyOn, test } from "bun:test";
import { ChannelType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { MusicDashboard, type MusicDashboardActions, type MusicDashboardRequest } from "../../src/music-dashboard";

type TestKind = "slash" | "button" | "modal" | "string" | "user";
type TestReply = { content: string; flags?: number | string[]; components?: readonly { toJSON(): unknown }[] };
type TestEvent = { kind: string; payload?: TestReply; modal?: { custom_id: string; components?: unknown[] } };
const ACTOR = "100000000000000001", TARGET = "100000000000000002";
const TRACK = "1827364aac12";
function mock(options: {
  kind?: TestKind; customId?: string; actor?: string; channel?: string; guild?: string; source?: string;
  responseId?: string; value?: string; values?: string[]; afterDefer?: () => void;
} = {}) {
  const { kind = "slash", customId = "", actor = ACTOR, guild = "music-guild", channel = "music-chat", source = "dashboard",
    responseId = "dashboard", value = "artist album", values = [], afterDefer } = options;
  const seen: TestEvent[] = [];
  const interaction = {
    customId, guildId: guild, channelId: channel,
    appPermissions: new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]),
    channel: { type: ChannelType.GuildText, id: channel, guildId: guild,
      send: async (payload: TestReply) => { seen.push({ kind: "send", payload }); } },
    user: { id: actor }, message: { id: source }, values,
    fields: { getTextInputValue: (field: string) => { expect(field).toBe("track-query"); return value; } },
    isButton: () => kind === "button", isStringSelectMenu: () => kind === "string",
    isUserSelectMenu: () => kind === "user", isModalSubmit: () => kind === "modal",
    isFromMessage: () => kind === "modal",
    reply: async (payload: TestReply) => { seen.push({ kind: "reply", payload }); return { resource: { message: { id: responseId } } }; },
    deferReply: async (payload: TestReply) => { seen.push({ kind: "defer", payload }); afterDefer?.(); },
    update: async (payload: TestReply) => { seen.push({kind:"update",payload}); },
    editReply: async (payload: TestReply) => { seen.push({ kind: "edit", payload }); return { id: responseId }; },
    followUp: async (payload: TestReply) => { seen.push({kind:"followup",payload}); return {id:responseId}; },
    deleteReply: async () => { seen.push({ kind: "delete" }); },
    showModal: async (modal: { toJSON(): { custom_id: string; components?: unknown[] } }) => { seen.push({ kind: "modal", modal: modal.toJSON() }); },
  };
  return { interaction, seen };
}
const panelId = (payload: TestReply | undefined, target: string) => {
  const rows = payload!.components!.map(row => row.toJSON() as {components: { custom_id: string }[]});
  const hit = rows.flatMap(row => row.components).find(item => item.custom_id.endsWith(":" + target));
  if (!hit) throw new Error("Missing interaction control");
  return hit.custom_id;
};
const resultId = (payload: TestReply | undefined) => {
  return (payload?.components?.[0]?.toJSON() as {components: {custom_id:string}[]}).components[0]!.custom_id;
};

function setup() {
  let browseCount=0, lastfmCount=0, stamp = Symbol("initial track and host"), allows=true, canPlay=true, onlyTransfer=false, findCount=0, inVoice=true;
  const calls: { request: MusicDashboardRequest; guard: unknown }[] = [];
  const reasons: MusicDashboardActions = {
    mayOpen: () => allows,
    voiceIssue: () => inVoice ? undefined : "Join a voice channel before using music controls.",
    may: (_i, action) => allows && (!onlyTransfer || action === "transfer-host") && (action !== "play" || canPlay),
    guard: () => stamp,
    browse: async () => { browseCount++; },
    lastfm: async () => { lastfmCount++; },
    find: (_i, query) => { findCount++; expect(query).toBe("artist album"); return [{ name: "Example Track — Example Album", value: TRACK }]; },
    run: (_i, request, guard) => { calls.push({ request, guard }); return { content: "Done", visible: true }; },
  };
  const ui = new MusicDashboard("music-guild", reasons);
  const open = async (options: Parameters<typeof mock>[0] = {}) => {
    const view = mock(options);
    await ui.show(view.interaction as unknown as ChatInputCommandInteraction);
    return view;
  };
  const hit = async (event: ReturnType<typeof mock>) => {
    expect(await ui.handle(event.interaction as unknown as Parameters<typeof ui.handle>[0])).toBe(true);
    return event.seen;
  };
  return { open, hit, calls, browses:()=>browseCount,lastfm:()=>lastfmCount, finds: () => findCount, stamp: () => stamp, change: () => { stamp = Symbol("new track and host"); },
    leave: () => { inVoice=false; }, join: () => { inVoice=true; },
    deny: () => { allows = false; }, denyPlay: () => { canPlay = false; }, transferOnly: () => { onlyTransfer = true; } };
}

test("panel is private, includes all requested controls, and binds the original actor, guild, channel and message", async () => {
  const f = setup(), view = await f.open(), payload=view.seen[0]?.payload;
  expect(payload?.flags).toBe(MessageFlags.Ephemeral);
  expect(payload?.components).toHaveLength(3);
  for (const name of ["play", "search", "queue", "skip", "stop", "resume", "albums", "refresh", "transfer-host", "lastfm"])
    expect(panelId(payload,name)).toEndWith(":" + name);
  const customId = panelId(payload, "queue");
  for (const extra of [{actor:TARGET},{guild:"other-guild"},{channel:"other-chat"},{source:"other-message"}]) {
    const denied=await f.hit(mock({kind:"button",customId,...extra}));
    expect(denied[0]?.payload?.content).toContain("unavailable");
    expect(denied[0]?.payload?.flags).toBe(MessageFlags.Ephemeral);
  }
  expect(f.calls).toHaveLength(0);
  const future = spyOn(Date,"now").mockReturnValue(Date.now() + 30 * 60_000);
  try {
    const events=await f.hit(mock({kind:"button",customId}));
    expect(events.map(event=>event.kind)).toEqual(["defer","edit"]);
    expect(events[0]?.payload?.flags).toBe(MessageFlags.Ephemeral);
    expect(f.calls).toHaveLength(1);
  } finally { future.mockRestore(); }
});

test("opening one user's new panel invalidates only their old panel and its dialog", async () => {
  const f=setup(), first=await f.open(), initial=first.seen[0]?.payload;
  const other=await f.open({actor:TARGET,responseId:"other-panel"});
  const otherId=panelId(other.seen[0]?.payload,"queue");
  const modal=(await f.hit(mock({kind:"button",customId:panelId(initial,"play")})))[0]?.modal?.custom_id;
  expect(modal).toBeDefined();
  const latest=await f.open({responseId:"latest-panel"});
  const oldId=panelId(initial,"queue"), latestId=panelId(latest.seen[0]?.payload,"queue");
  expect((await f.hit(mock({kind:"button",customId:oldId})))[0]?.kind).toBe("reply");
  expect((await f.hit(mock({kind:"modal",customId:modal})))[0]?.kind).toBe("reply");
  expect((await f.hit(mock({kind:"button",customId:otherId,actor:TARGET,source:"other-panel"}))).map(x=>x.kind)).toEqual(["defer","edit"]);
  expect((await f.hit(mock({kind:"button",customId:latestId,source:"latest-panel"}))).map(x=>x.kind)).toEqual(["defer","edit"]);
  expect(f.calls).toHaveLength(2);
});

test("rechecks authorization and playback guard after acknowledgement and refuses a stale transfer or stop", async () => {
  const f = setup(), view = await f.open(), payload=view.seen[0]?.payload;
  const stop=panelId(payload,"stop"), transfer=panelId(payload,"transfer-host");
  const reply=await f.hit(mock({kind:"button",customId:stop,afterDefer:f.change}));
  expect(reply.map(event=>event.kind)).toEqual(["defer","edit"]);
  expect(reply[1]?.payload?.content).toContain("changed");
  expect((await f.hit(mock({kind:"user",customId:transfer,values:[TARGET]})))[0]?.payload?.content).toContain("unavailable");
  expect(f.calls).toHaveLength(0);
  const current=await f.open(), currentTransfer=panelId(current.seen[0]?.payload,"transfer-host");
  expect((await f.hit(mock({kind:"user",customId:currentTransfer,values:[TARGET, ACTOR]})))[0]?.kind).toBe("reply");
  await f.hit(mock({kind:"user",customId:currentTransfer,values:[TARGET]}));
  expect(f.calls).toEqual([{request:{action:"transfer-host",target:TARGET},guard:f.stamp()}]);
  f.deny();
  const skip=panelId(current.seen[0]?.payload,"skip");
  expect((await f.hit(mock({kind:"button",customId:skip})))[0]?.kind).toBe("reply");
  expect(f.calls).toHaveLength(1);
});

test("Play/Search offer safe result slots and never accept track IDs that were not offered", async () => {
  const f = setup(), view = await f.open(), payload=view.seen[0]?.payload;
  for (const action of ["play","search"]) {
    const shown=(await f.hit(mock({kind:"button",customId:panelId(payload,action)})))[0]?.modal;
    const modal=shown?.custom_id;
    expect(modal).toBeDefined();
    expect(shown?.components?.[0]).toMatchObject({ type: 18, component: { type: 4, custom_id: "track-query" } });
    const other=await f.hit(mock({kind:"modal",customId:modal!,actor:TARGET}));
    expect(other[0]?.kind).toBe("reply");
    const query=await f.hit(mock({kind:"modal",customId:modal!,responseId:"result"}));
    const select=resultId(query[1]?.payload);
    expect((await f.hit(mock({kind:"string",customId:select,source:"wrong-result",values:["0"]})))[0]?.kind).toBe("reply");
    expect((await f.hit(mock({kind:"string",customId:select,source:"result",values:[TRACK]})))[0]?.kind).toBe("reply");
    const chosen=await f.hit(mock({kind:"string",customId:select,source:"result",values:["0"]}));
    expect(chosen.map(event => event.kind)).toEqual(["defer", "edit"]);
    expect((await f.hit(mock({kind:"string",customId:select,source:"result",values:["0"]})))[0]?.kind).toBe("reply");
  }
  expect(f.finds()).toBe(2);
  expect(f.calls.map(call=>call.request)).toEqual([{action:"play",query:TRACK},{action:"play",query:TRACK}]);
});

test("search-only actors cannot use results to play, and retired dashboard controls are denied", async () => {
  const f=setup(), view=await f.open(), payload=view.seen[0]?.payload;
  const search=panelId(payload,"search");
  const modal=(await f.hit(mock({kind:"button",customId:search})))[0]?.modal?.custom_id;
  f.denyPlay();
  const query=await f.hit(mock({kind:"modal",customId:modal!}));
  expect(query[1]?.payload?.components).toBeUndefined();
  expect(query[1]?.payload?.content).toContain("Example Track");
  expect(JSON.stringify(payload?.components)).not.toContain("voice-control");
  const retired=search.replace(/:search$/,":voice-control");
  expect((await f.hit(mock({kind:"string",customId:retired,values:["opt-in"]})))[0]?.kind).toBe("reply");
  expect(f.calls).toHaveLength(0);
});

test("a transferred host sees only the handoff control", async () => {
  const f = setup();
  f.transferOnly();
  const view = await f.open(), payload=view.seen[0]?.payload;
  expect(payload?.components).toHaveLength(2);
  expect(panelId(payload,"transfer-host")).toEndWith(":transfer-host");
  expect(payload?.flags).toBe(MessageFlags.Ephemeral);
});

test("Resume is routed through the private authorized dashboard", async () => {
  const f = setup(), view = await f.open();
  const customId = panelId(view.seen[0]?.payload, "resume");
  expect((await f.hit(mock({kind:"button",customId,actor:TARGET})))[0]?.kind).toBe("reply");
  expect((await f.hit(mock({kind:"button",customId}))).map(x=>x.kind)).toEqual(["defer","edit"]);
  expect(f.calls).toEqual([{request:{action:"resume"},guard:undefined}]);
});


test("Albums is available only from the authorized dashboard", async()=> {
 const f=setup(), view=await f.open(), customId=panelId(view.seen[0]?.payload,"albums");
 await f.hit(mock({kind:"button",customId,actor:TARGET}));
 expect(f.browses()).toBe(0);
 await f.hit(mock({kind:"button",customId}));
 expect(f.browses()).toBe(1);
});

test("Refresh re-arms stale playback controls without another slash command",async()=>{
 const f=setup(), view=await f.open(), payload=view.seen[0]?.payload;
 const stop=panelId(payload,"stop");
 f.change();
 expect((await f.hit(mock({kind:"button",customId:stop})))[0]?.kind).toBe("reply");
 const refreshed=await f.hit(mock({kind:"button",customId:panelId(payload,"refresh")}));
 expect(refreshed[0]?.kind).toBe("update");
 await f.hit(mock({kind:"button",customId:stop}));
 expect(f.calls).toEqual([{request:{action:"stop"},guard:f.stamp()}]);
});

test("Last.fm configuration inherits the original dashboard requester guard",async()=>{
 const f=setup(), view=await f.open(),customId=panelId(view.seen[0]?.payload,"lastfm");
 await f.hit(mock({kind:"button",customId,actor:TARGET}));
 expect(f.lastfm()).toBe(0);
 await f.hit(mock({kind:"button",customId}));
 expect(f.lastfm()).toBe(1);
});

test("every music control requires voice, but Last.fm configuration does not",async()=>{
  const f=setup(), view=await f.open(), payload=view.seen[0]?.payload;
  f.leave();
  for(const action of ["play","search","queue","skip","stop","resume","refresh","albums","transfer-host"]){
    const r=await f.hit(mock({kind:action==="transfer-host"?"user":"button",customId:panelId(payload,action),values:[TARGET]}));
    expect(r[0]?.payload?.content).toContain("Join a voice channel");
    expect(r[0]?.payload?.flags).toBe(MessageFlags.Ephemeral);
  }
  await f.hit(mock({kind:"button",customId:panelId(payload,"lastfm")}));
  expect(f.lastfm()).toBe(1);expect(f.calls).toHaveLength(0);expect(f.browses()).toBe(0);expect(f.finds()).toBe(0);
  f.join();
  expect((await f.hit(mock({kind:"button",customId:panelId(payload,"play")})))[0]?.kind).toBe("modal");
});
test("leaving voice after opening a modal, before selecting, or after acknowledgement is denied",async()=>{
  const f=setup(), view=await f.open(), p=view.seen[0]?.payload;
  const play=panelId(p,"play"), queue=panelId(p,"queue");
  let modal=(await f.hit(mock({kind:"button",customId:play})))[0]?.modal?.custom_id;
  f.leave();
  let r=await f.hit(mock({kind:"modal",customId:modal}));
  expect(r[0]?.payload?.content).toContain("Join a voice channel");expect(f.finds()).toBe(0);
  f.join();modal=(await f.hit(mock({kind:"button",customId:play})))[0]?.modal?.custom_id;
  r=await f.hit(mock({kind:"modal",customId:modal,responseId:"result"}));
  const select=resultId(r[1]?.payload);
  f.leave();
  r=await f.hit(mock({kind:"string",customId:select,source:"result",values:["0"]}));
  expect(r[0]?.payload?.content).toContain("Join a voice channel");expect(f.calls).toHaveLength(0);
  f.join();
  r=await f.hit(mock({kind:"button",customId:queue,afterDefer:f.leave}));
  expect(r[1]?.payload?.content).toContain("Join a voice channel");expect(f.calls).toHaveLength(0);
});
