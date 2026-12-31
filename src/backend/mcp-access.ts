import { array, object, pipe, regex, safeParse, string } from "valibot";
import type { Language, McpDecision, McpPrompt } from "../shared/contract.ts";
import type { MailApp } from "./state.ts";

const grantsSchema=array(object({
  client:pipe(string(),regex(/^[a-zA-Z0-9@_./ +:-]{1,80}$/)),
  fingerprint:pipe(string(),regex(/^[a-f0-9]{64}$/))
}));
const storageKey="mcpGrants";

async function fingerprint(secret:string) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}

export async function mcpAccess(app:MailApp,store:MailApp["store"],changed:()=>void) {
  const saved=safeParse(grantsSchema,await store.get(storageKey));
  let grants=saved.success?saved.output:[];
  let pending:{id:string;prompt:McpPrompt;finish:(decision:McpDecision)=>void}|undefined;
  let generation=0;

  // Only the specific window opened for this request can read or answer it.
  function consent(input:unknown,instance?:TinyApp,meta?:TinyApiMeta) {
    if (!instance || !pending || meta?.origin!=="file://" || meta.window!==pending.id) throw new Error("forbidden");
    if (input==="prompt") return pending.prompt;
    if (input!=="deny" && input!=="session" && !(input==="always" && pending.prompt.remember)) throw new Error("invalid");
    pending.finish(input);
    return true;
  }

  function cancel() {
    generation++;
    pending?.finish("deny");
  }

  function ask(prompt:McpPrompt,signal:AbortSignal) {
    return new Promise<McpDecision>(resolve=>{
      const id="consent-"+crypto.randomUUID();
      const abort=()=>finish("deny");
      function finish(choice:McpDecision) {
        if (pending?.id!==id) return;
        pending=undefined;
        signal.removeEventListener("abort",abort);
        resolve(choice);
        app.win.close(id);
      }
      pending={id,prompt,finish};
      signal.addEventListener("abort",abort,{once:true});
      try {
        app.show();
        app.win.open(id,{page:"consent.html",title:"Tiny Mail · MCP",size:"520x370",minSize:"480x340"});
      } catch { abort(); }
    });
  }

  async function allow(client:string,credential:string,action:string,detail:string,language:Language,signal:AbortSignal) {
    const current=generation;
    const valid=()=>current===generation && !signal.aborted;
    const hash=credential?await fingerprint(credential):null;
    if (!valid() || pending) return false;
    if (hash && grants.some(g=>g.client===client && g.fingerprint===hash)) return true;
    const answer=await ask({client,action,detail,language,remember:!!hash},signal);
    if (!valid() || answer==="deny") return false;
    if (answer==="always" && hash) {
      const next=[...grants,{client,fingerprint:hash}];
      if (!await store.set(storageKey,next)) return false;
      if (!valid()) {
        await store.set(storageKey,grants);
        return false;
      }
      grants=next;
      changed();
    }
    return valid();
  }

  async function forget() {
    cancel();
    grants=[];
    changed();
    return store.set(storageKey,[]);
  }
  return {
    allow,consent,cancel,forget,
    clients:()=>grants.map(g=>g.client),
    closed(id:string) { if (pending?.id===id) pending.finish("deny"); }
  };
}
