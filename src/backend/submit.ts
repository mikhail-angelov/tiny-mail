import type { Result, Submission } from "../shared/contract.ts";
import type { Send } from "./protocol.ts";
import type { draftStore } from "./draft-store.ts";
import type { drafts } from "./drafts.ts";
import type { Accounts } from "./state.ts";
import type { accountManager } from "./accounts.ts";

type Forward = (source:NonNullable<Submission["forward"]>,files:string[])=>Promise<Result>;

interface Dependencies {
  accounts:Accounts;
  manager:Pick<ReturnType<typeof accountManager>,"beginSubmit"|"endSubmit">;
  store:Pick<ReturnType<typeof draftStore>,"beginAttempt"|"finishAttempt"|"remove">|undefined;
  draftFiles:ReturnType<typeof drafts>;
  secrets:Pick<TinySecrets,"get">;
  send:Send<"submit">;
}

// A lost SMTP acknowledgement must leave the draft intact and require a
// deliberate user decision before sending again.
export function submissions({accounts,manager,store,draftFiles,secrets,send}:Dependencies) {
  let submitting = false;
  return async function submit(input:Submission,prepare:Forward):Promise<Result<{cleanupFailed?:boolean}>> {
    const {draft,fileIDs,address,to,subject,body,replyID,forward} = input;
    if (!store) return {error:"local"};
    if (submitting) return {error:"busy"};
    const owner = accounts.get(address);
    if (!owner || owner.removing) return {error:"login"};
    if (![to,subject,body,replyID].every(value=>typeof value==="string")) return {error:"invalid"};
    let files:string[];
    try { files = draftFiles.selectedFiles(draft,fileIDs); }
    catch { return {error:"file"}; }
    if (!manager.beginSubmit(owner)) return {error:"busy"};
    submitting = true;
    try {
      if (forward) {
        const prepared = await prepare(forward,files);
        if (prepared.error) return prepared;
      }
      let password;
      try { password=await secrets.get(address); }
      catch (error) { return {error:error instanceof Error && error.message==="network"?"network":"keychain"}; }
      if (!password) return {error:"login"};
      let attempt;
      try { attempt=store.beginAttempt(input); }
      catch { return {error:"local"}; }
      if (attempt==="blocked") return {error:"submission"};
      const result=await send({op:"submit",address,password,to,subject,body,replyID,files})
        .catch(()=>({error:"submission" as const}));
      if (result.error) {
        // Only a definite rejection can undo a first attempt. On a retry
        // the earlier delivery remains uncertain even if this one failed.
        if (!["recipient","format","size","file","login","smtpLogin"].includes(result.error)) {
          return {error:"submission"};
        }
        if (attempt==="started") {
          try { store.finishAttempt(draft,"rejected"); }
          catch { return {error:"submission"}; }
        }
        return result;
      }
      draftFiles.endDraft({draft});
      try {
        store.finishAttempt(draft,"sent");
        store.remove(draft);
      } catch { return {cleanupFailed:true}; }
      return {};
    } finally {
      manager.endSubmit(owner);
      submitting = false;
    }
  };
}
