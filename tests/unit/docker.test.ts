import {test,expect} from "bun:test";
import {createMinecraftToggle,dockerStatus,minecraftStatus} from "../../src/docker";
function fake(...answers:string[]) {
 const calls:string[][]=[];return {calls,exec:async (...args:string[])=>{calls.push(args);if(!answers.length)throw Error("unexpected call");return answers.shift()!;}};
}
for(const [before,after,action] of [["exited","running","start"],["created","running","start"],["running","exited","stop"]] as const) test("toggle "+before,async()=>{
 const f=fake(before,"",after);expect(await createMinecraftToggle(f.exec)()).toContain(after);
 expect(f.calls[1]).toEqual(action==="stop"?["docker","stop","--time","30","minecraft-server"]:["docker","start","minecraft-server"]);
});
test("unsupported state is read only",async()=>{const f=fake("paused");expect(await createMinecraftToggle(f.exec)()).toContain("no action");expect(f.calls.length).toBe(1);});
test("concurrency and failure release lock",async()=>{let reject!: (e:Error)=>void;let count=0;const toggle=createMinecraftToggle(async()=>{if(count++===0)return new Promise<string>((_,r)=>{reject=r;});return "paused";});const pending=toggle();expect(await toggle()).toContain("already in progress");reject(Error("failure"));await expect(pending).rejects.toThrow("failure");expect(await toggle()).toContain("no action");});
test("docker status joins metrics",async()=>{const f=fake('{"Names":"a","Status":"Up"}\n{"Names":"b","Status":"Exited"}','{"Name":"a","CPUPerc":"1%","MemUsage":"2 MiB"}');expect(await dockerStatus(f.exec)).toBe("a — Up\nCPU 1% | RAM 2 MiB\n\nb — Exited");});
test("empty and malformed docker output",async()=>{expect(await dockerStatus(fake("","").exec)).toBe("No containers.");await expect(dockerStatus(fake("bad","").exec)).rejects.toThrow();});
test("minecraft stopped report",async()=>{const f=fake('{"Status":"exited","ExitCode":137,"FinishedAt":"then"}',"no");expect(await minecraftStatus(f.exec)).toContain("Exit code: 137");expect(f.calls.length).toBe(2);});
test("minecraft running report",async()=>{const f=fake('{"Status":"running","Health":{"Status":"healthy"},"StartedAt":"now"}',"no",'{"CPUPerc":"1%","MemUsage":"2 MiB"}');expect(await minecraftStatus(f.exec)).toContain("RAM: 2 MiB");});
