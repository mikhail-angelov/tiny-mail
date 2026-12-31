import type { AgentOperation } from "./agent.ts";
import { errorCodes } from "../shared/contract.ts";
import type { MailError, Methods } from "../shared/contract.ts";

type Operation = AgentOperation | keyof Methods | "agent" | "startup" | "window" | "cache" | "drafts" | "sync" | "helper" | "notify";
type Status = "cancelled" | "approved" | "denied" | "enabled" | "disabled" | MailError | "ready" | "recovered" | "slow" | "exception" | "unknown";

const limit = 512 * 1024;

// Only fixed operation names and status codes cross this boundary. Never
// serialize command arguments, provider responses, URLs or exception text.
export function diagnostics(directory:string, version:string) {
  const path = directory + "/events.log";
  const session = crypto.randomUUID().slice(0,8);
  let pending = Promise.resolve();
  let queued = 0;

  async function append(bytes:Uint8Array) {
    const file = await tjs.lstat(path).catch(()=>undefined);
    if (file && !file.isFile) return;
    if (file && file.size + bytes.length > limit) await tjs.rename(path,path+".1");
    const handle = await tjs.open(path,"a",0o600);
    try { await handle.write(bytes); }
    finally { await handle.close(); }
  }

  return function log(operation:Operation,status:Status,ms?:number) {
    if (queued >= 64) return pending;
    const line = JSON.stringify({time:new Date().toISOString(),version,session,operation,status,ms});
    const bytes = new TextEncoder().encode(line+"\n");
    queued++;
    pending = pending.then(()=>append(bytes)).catch(()=>{
      // Logging must not break mail when the disk is full or read-only.
    }).finally(()=>{ queued--; });
    return pending;
  };
}

export function failure(result:unknown):Status|undefined {
  if (Array.isArray(result)) {
    for (const item of result) {
      const problem = failure(item);
      if (problem) return problem;
    }
  } else if (result && typeof result==="object") {
    if ("error" in result && result.error) {
      return errorCodes.find(code=>code===result.error) ?? "unknown";
    }
    if ("outcome" in result && result.outcome==="unknown") return "unknown";
    if (("cacheError" in result && result.cacheError) ||
        ("cleanupFailed" in result && result.cleanupFailed)) return "local";
  }
}
