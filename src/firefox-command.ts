import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
type Run = (path: string) => Promise<string>;
const exec = promisify(execFile);
const runFirefox: Run = async path => {
  const {stdout} = await exec(path, [], {timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 16_384, encoding:"utf8"});
  return stdout;
};

export function firefoxTogglePath(value: string | undefined): string | null {
  return value && isAbsolute(value) && !value.includes("\0") ? value : null;
}

export async function togglePrivateFirefox(path: string, run: Run = runFirefox): Promise<string> {
  if (!firefoxTogglePath(path)) return "Firefox toggle is not configured.";
  try {
    return (await run(path)).trim().slice(0,1900) || "Firefox toggle finished. Check its state on the homeserver.";
  } catch {
    return "Firefox could not be toggled. Check its state on the homeserver before retrying.";
  }
}
