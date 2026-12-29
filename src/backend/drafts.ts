import type { Draft, DraftFile } from "../shared/contract.ts";

interface Session {id:string;files:(DraftFile & {path:string})[];revision:number}

export function drafts(openFiles:()=>Promise<string[]|null>) {
  let active:Session|undefined;
  function resume(id:string) {
    active = {id, files:[], revision:0};
    return active.id;
  }
  function current(draft:string) {
    if (!active || active.id !== draft) throw new Error("expired");
    return active;
  }
  async function pickFiles({draft}:Draft) {
    const session = current(draft);
    const revision = ++session.revision;
    const paths = await openFiles();
    if (current(draft).revision !== revision) throw new Error("expired");
    if (paths?.length) {
      session.files = paths.map(path => ({id:crypto.randomUUID(), name:path.slice(path.lastIndexOf("/")+1), path}));
    }
    return session.files.map(({id,name}) => ({id,name}));
  }
  function clearFiles({draft}:Draft) {
    const session = current(draft);
    session.revision++;
    session.files = [];
    return [];
  }
  function endDraft({draft}:Draft) {
    if (active?.id === draft) active = undefined;
  }
  function selectedFiles(draft:string, ids:unknown) {
    const files = current(draft).files;
    if (!Array.isArray(ids) || ids.length !== files.length || files.some((f,i) => f.id !== ids[i])) throw new Error("expired");
    return files.map(f => f.path);
  }
  return {beginDraft:()=>resume(crypto.randomUUID()),resume,current,pickFiles,clearFiles,endDraft,selectedFiles};
}
