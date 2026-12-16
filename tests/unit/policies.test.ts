import {expect,test} from "bun:test";
import {CommandPolicy,MaintenancePolicy,MinecraftPolicy,MusicPolicy,PresencePolicy,actor,bit,permits} from "../../src/policy/decisions";
import {authorized} from "../../src/auth";
import {Cooldowns} from "../../src/cooldown";
import {RevealStore} from "../../src/reveal";

const booleans=[false,true] as const;

test("TypeScript preserves ordinary, strict-owner and guild-command authorization tables",()=>{
  for(const own of booleans) for(const guild of booleans) for(const personal of booleans){
    expect(permits(CommandPolicy.ordinary(actor(own),bit(guild),bit(personal)))).toBe(own&&(guild||personal));
    for(const scope of ["HomeGuild","Private","Elsewhere"] as const)
      expect(permits(CommandPolicy.owner_control(actor(own),{$:scope},bit(guild),bit(personal))))
        .toBe(own&&(scope==="HomeGuild"?guild:scope==="Private"?personal:false));
    expect(permits(CommandPolicy.guild_command(bit(guild),bit(personal),bit(own)))).toBe(guild&&personal&&own);
  }
  // These distinct Discord IDs round to the same JS Number. Never compare them numerically.
  expect(authorized("123456789012345678","guild",undefined,"123456789012345679","guild")).toBe(false);
});

test("TypeScript preserves reveal, busy and cooldown decisions and exact expiry boundaries",()=>{
  for(const expired of booleans) for(const channel of booleans) for(const user of booleans)
    expect(permits(CommandPolicy.reveal_access(bit(expired),bit(channel),bit(user)))).toBe(!expired&&channel&&user);
  for(const busy of booleans) for(const wait of booleans)
    expect(CommandPolicy.owner_operation(bit(busy),bit(wait)).$).toBe(busy?"Busy":wait?"Throttle":"Proceed");
  let now=100;
  const reveal=new RevealStore(()=>now,100,5);
  const id=reveal.add("title",["data"],"channel","owner");
  now=105;
  expect(reveal.take(id,"other","owner")).toBeUndefined();
  expect(reveal.take(id,"channel","owner")?.parts).toEqual(["data"]);
  expect(reveal.take(id,"channel","owner")).toBeUndefined();
  const cooldown=new Cooldowns(()=>now);
  expect(cooldown.take("status")).toBe(0);
  now+=4999;
  expect(cooldown.take("status")).toBe(1);
  now+=1;
  expect(cooldown.take("status")).toBe(0);
});

test("TypeScript preserves container and music routing priorities",()=>{
  for(const [phase,action] of [["Running","StopContainer"],["Stopped","StartContainer"],["OtherContainerState","LeaveContainer"]] as const)
    expect(MinecraftPolicy.minecraft({$:phase}).$).toBe(action);
  for(const other of booleans) for(const full of booleans) for(const playing of booleans)
    expect(MusicPolicy.voice_enqueue(bit(other),bit(full),bit(playing)).$)
      .toBe(other?"OtherChannel":full?"VoiceFull":playing?"Enqueue":"StartPlayback");
  for(const exact of booleans) for(const partial of booleans) for(const phrase of booleans)
    expect(MusicPolicy.music_score(bit(exact),bit(partial),bit(phrase))).toBe(exact?3:partial?2:phrase?1:0);
  for(const guild of booleans) for(const configured of booleans)
    expect(MusicPolicy.music_access(bit(guild),bit(configured)).$).toBe(!guild?"WrongGuild":!configured?"NoLibrary":"MusicReady");
});

test("TypeScript preserves maintenance admission, notice destinations and fixed timing",()=>{
  for(const confirmed of booleans) for(const busy of booleans)
    expect(MaintenancePolicy.update_entry(bit(confirmed),bit(busy)).$).toBe(!confirmed?"Unconfirmed":busy?"UpdateBusy":"CanCheckUpdate");
  for(const expired of booleans) for(const changed of booleans)
    expect(MaintenancePolicy.startup_notice(bit(expired),bit(changed)).$).toBe(expired?"DropMarker":changed?"DeliverNotice":"KeepMarker");
  for(const channel of booleans) for(const guild of booleans) for(const text of booleans)
    expect(permits(MaintenancePolicy.destination(bit(channel),bit(guild),bit(text)))).toBe(channel&&guild&&text);
  for(const service of booleans) for(const outcome of booleans) for(const operation of booleans) for(const reason of booleans)
    expect(permits(MaintenancePolicy.report_input(bit(service),bit(outcome),bit(operation),bit(reason)))).toBe(service&&outcome&&operation&&reason);
  for(const [command,ms] of [["MinecraftCommand",10000],["StatusCommand",5000],["OtherCommand",1000]] as const)
    expect(CommandPolicy.cooldown_ms({$:command})).toBe(ms);
  for(let rank=0;rank<20;rank++) for(const skip of booleans)
    expect(PresencePolicy.presence_slot(bit(skip),rank)).toBe(rank+Number(skip));
});
