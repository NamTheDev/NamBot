import {test,expect} from "bun:test";
import {authorized,statusView} from "./view";
test("only owner authorized",()=>{expect(authorized("1","1")).toBe(true);expect(authorized("2","1")).toBe(false)});
test("server details",()=>{const raw="host\nCPU: 1%\nSwap: 0\nTemperature: 35";expect(statusView("server",raw,false)[0]).not.toContain("Swap");expect(statusView("server",raw,true)[0]).toBe(raw)});
test("docker details",()=>{const raw="mc — Up\nCPU 1% | RAM 2\n\nweb — Exited";expect(statusView("docker",raw,false)[0]).toBe("mc — Up\nweb — Exited");expect(statusView("docker",raw,true)[0]).toBe(raw)});
