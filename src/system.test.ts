import { test, expect } from "bun:test";
import { memory, gib, serverStatus } from "./system";
import { dockerStatus } from "./docker";
test("memory accounting",()=>expect(memory("MemTotal: 100 kB\nMemAvailable: 40 kB\nSwapTotal: 20 kB\nSwapFree: 10 kB")).toEqual({total:102400,used:61440,swap:20480,swapUsed:10240}));
test("GiB formatting",()=>expect(gib(1024**3)).toBe("1.00 GiB"));
test("live host status",async()=>expect(await serverStatus()).toContain("RAM:"));
test("live docker status",async()=>expect(await dockerStatus()).toContain("minecraft-server"),15000);
