import {test,expect} from "bun:test";
import {serverStatus} from "../../src/system";
import {dockerStatus,minecraftStatus} from "../../src/docker";
test("live host status",async()=>expect(await serverStatus()).toContain("RAM:"));
test("live docker status",async()=>expect(await dockerStatus()).toContain("minecraft-server"),50000);
test("live minecraft status",async()=>expect(await minecraftStatus()).toContain("State:"),50000);
