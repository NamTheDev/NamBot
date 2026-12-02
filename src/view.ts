export const authorized = (id: string, owner: string) => id === owner;
export function statusView(kind: "server"|"docker", raw: string, expanded: boolean): string[] {
  let content: string;
  if (expanded) content = raw;
  else if (kind === "server") content = raw.split("\n").filter((line,i)=>i===0 || /^(CPU|RAM|Root disk|Uptime):/.test(line)).join("\n");
  else content = raw.split("\n\n").map(row=>row.split("\n")[0]).join("\n");
  return content.match(/[\s\S]{1,1900}/g) ?? ["No data."];
}
