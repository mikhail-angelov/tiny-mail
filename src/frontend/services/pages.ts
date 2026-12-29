import type { Cursor, Filter, MailError, Page, PageRequest, Result } from "../../shared/contract.ts";
import type { Chunk, ListPage } from "./list.ts";
import { mergeChunks } from "./list.ts";

interface LoadInput {
  cursors:Cursor[]; local:boolean; scope:{type:string}; query:string; generation:number;
  current:()=>number; errors:Map<string,MailError|undefined>;
  request:(input:PageRequest)=>Promise<Result<Page>>;
  progress?:(done:number,total:number,preview?:ListPage)=>void;
}
export async function loadPage({cursors,local,scope,query,generation,current,errors,request,progress}:LoadInput) {
  const filter:Filter = (scope.type==="unread" || scope.type==="flagged") ? scope.type : "";
  const chunks:Chunk[]=[];
  const groups=new Map<string,Cursor[]>();
  for (const cursor of cursors) {
    const group=groups.get(cursor.address) ?? [];
    group.push(cursor);
    groups.set(cursor.address,group);
  }
  let previewed=false;
  // Go serializes IMAP per account. Keep at most one folder in flight per
  // account so a new query or an interactive read can interrupt the scan.
  await Promise.all([...groups.values()].map(async group=>{
    for (const cursor of group) {
      if (current()!==generation) return;
      const load = (local:boolean):Promise<Result<Page>> => request({...cursor,query,filter,local}).catch(() => ({error:"network"}));
      let data = await load(local);
      if (current()!==generation) return;
      let error = data.error || (local ? errors.get(cursor.address) : undefined);
      if (!local && error && error!=="expired") data = await load(true);
      if (current()!==generation) return;
      if (data.error==="expired") error = "expired";
      const page = data.error ? {messages:[],next:0} : data;
      const messages = [...page.messages].sort((a,b) => b.uid-a.uid);
      const chunk = {cursor,data:page,messages,error,retry:!query && !!error && error!=="expired"};
      chunks.push(chunk);
      if (progress && query && !local) {
        let preview:ListPage|undefined;
        if (!previewed && messages.length && chunks.length<cursors.length) {
          preview=mergeChunks([cursor],[{...chunk,messages:[...messages]}]);
          previewed=true;
        }
        progress(chunks.length,cursors.length,preview);
      }
    }
  }));
  if (current()!==generation) return null;
  // Original source order also breaks ties between identical timestamps.
  const order=new Map(cursors.map((c,i)=>[c,i]));
  chunks.sort((a,b)=>(order.get(a.cursor) ?? 0)-(order.get(b.cursor) ?? 0));
  const failed=chunks.filter(c=>c.error).map(c=>c.cursor);
  return {...mergeChunks(cursors,chunks),failed,expired:chunks.some(c=>c.error==="expired")};
}
