import type { Body, Change, ChangeResult, MailError, Message, Page, PageRequest, Query, Result, Source } from "../shared/contract.ts";
import type { Account, Accounts, Cache, FetchPage, Sync } from "./state.ts";
import type { Key, RemotePage, Response, Send } from "./protocol.ts";
import { PAGE_SIZE, rawDocument } from "../shared/contract.ts";

type Check = (address:string,folder:string)=>boolean;
export const validUID = (n:unknown):n is number => typeof n==="number" && Number.isInteger(n) && n > 0 && n <= 0xffffffff;

export function sourceOf(source:Source, check:Check):Key|null {
  if (!source) return null;
  const {account,folder,uid,validity} = source;
  if (!check(account,folder) || !validUID(uid) || !validUID(validity)) return null;
  return {address:account,folder,uid,validity};
}

export function pageRequest({address,folder,before,validity,query="",filter="",local}:PageRequest, check:Check):Query|null {
  if (!check(address,folder) || typeof query !== "string" || !["","unread","flagged"].includes(filter)
      || typeof local !== "boolean" || (before !== undefined && (!validUID(before) || !validUID(validity)))
      || (validity !== undefined && !validUID(validity))) return null;
  return {address,folder,before,validity,query,filter};
}

export function mergePage({address,folder}:Query, data:RemotePage, known:Message[]):Page & {validity:number} {
  const {validity} = data;
  const messages = data.messages.map(m => {
    const old = known.find(k => k.uid === m.uid && k.validity === validity);
    return {...m, preview:old?.preview ?? m.preview, validity, account:address, folder};
  });
  return {...data, messages, next:data.next || 0};
}

export function sameSession(accounts:Accounts,address:string,owner:Account,session:number|undefined) {
  return accounts.get(address)===owner && !owner.removing && owner.session===session;
}

export async function remotePage(q:Query & {headersOnly?:boolean},accounts:Accounts,send:Send<"page">,limit:number,
  known:Message[]=[],signal?:AbortSignal):Promise<Result<RemotePage>> {
  const owner=accounts.get(q.address);
  if (!owner?.connected || owner.removing) return {error:"offline"};
  const session=owner.session;
  let before=q.before, generation=q.validity || known[0]?.validity || 0;
  while (true) {
    const data=await send({...q,op:"page",limit,before,validity:generation,
      known:known.filter(m=>m.validity===generation).map(m=>m.uid)});
    if (signal?.aborted || !owner.connected || !sameSession(accounts,q.address,owner,session)) return {error:"offline"};
    if (data.error) return data;
    if (before && generation!==data.validity) return {error:"expired"};
    if (data.messages.length || !data.next) return data;
    // Cross ranges containing only deleted mail without repeating a cursor.
    if (!validUID(data.next) || data.next>=(before ?? 2**32) || !validUID(data.validity)) return {error:"expired"};
    before=data.next;
    generation=data.validity;
  }
}

export async function fetchPage(q:Query, {accounts,cache,send}:{accounts:Accounts;cache:Pick<Cache,"cached"|"savePage">;send:Send<"page">}):Promise<Result<Page>> {
  const a = accounts.get(q.address);
  if (!a?.connected || a.removing) return {error:"offline"};
  const session = a.session;
  let known:Message[] = [];
  if (!q.query) {
    try { const saved = cache.cached(q); if (!saved.error) known = saved.messages.filter(m=>!rawDocument.test(m.preview)); } catch { /* read directly */ }
  }
  const data=await remotePage(q,accounts,send,PAGE_SIZE,known);
  if (!a.connected || !sameSession(accounts,q.address,a,session)) return {error:"offline"};
  if (data.error) return data;
  const page = mergePage(q,data,known);
  page.verified = {address:q.address,folder:q.folder,before:q.before,validity:page.validity,
    next:page.next,uids:page.messages.map(m=>m.uid)};
  // Search results are header-only and must not overwrite cached previews.
  if (!q.query) {
    try { cache.savePage(q,page); }
    catch { page.cacheError = true; }
  }
  if (q.folder==="INBOX") {
    if (a.inbox?.validity!==page.validity) a.inbox=undefined;
    if (!q.before && !q.filter && !q.query) a.inbox=page;
  }
  return page;
}

export async function change({source,unread,destination,createArchive}:Change, {accounts,check,send,cache,sync,fetchPage}:{
  accounts:Accounts; check:Check; send:Send<"move"|"seen">; cache:Pick<Cache,"changed">; sync:Sync; fetchPage:FetchPage
}):Promise<ChangeResult> {
  const rejected = (error:MailError):ChangeResult => ({outcome:"rejected",error,needsRefresh:false});
  const q = sourceOf(source,check);
  if (!q) return rejected("expired");
  const owner = accounts.get(q.address);
  if (!owner || owner.removing) return rejected("expired");
  const moving = unread === undefined;
  const create = createArchive === true && destination === "Archive";
  if (moving && (!destination || destination === q.folder || (!create && !check(q.address,destination)))) return rejected("destination");
  if ((!moving && (typeof unread !== "boolean" || destination !== undefined || createArchive !== undefined))
    || (createArchive !== undefined && !create)) return rejected("invalid");
  const result:Response<"move"|"seen"> = await send(moving
    ? {...q,op:"move",destination,createArchive:create}
    : {...q,op:"seen",unread}).catch(() => ({error:"offline" as const}));
  const outcome = result.outcome || ((result.error==="offline" || result.error==="network") ? "unknown" : "rejected");
  let needsRefresh = outcome === "unknown" || result.error === "expired";
  let cacheError = false;
  if (accounts.get(q.address)!==owner || owner.removing) return {outcome,error:result.error,needsRefresh:false};
  if (outcome === "confirmed") {
    const page = owner.inbox;
    if (page && q.folder==="INBOX" && page.validity===q.validity) {
      if (moving) {
        page.messages = page.messages.filter(m => m.uid!==q.uid);
        if (page.verified) page.verified.uids=page.messages.map(m=>m.uid);
      }
      else {
        const m = page.messages.find(m => m.uid===q.uid);
        if (m) m.unread = unread;
      }
    }
    try { cache.changed(q,unread); }
    catch { needsRefresh = cacheError = true; }
  }
  // No write retries. A lost acknowledgement is reconciled with a read.
  if (create || (moving && (outcome !== "rejected" || result.error==="expired"))) {
    try { if ((await sync(q.address,{relist:create})).error) needsRefresh = true; }
    catch { needsRefresh = true; }
  }
  if (needsRefresh && check(q.address,q.folder)) {
    const {address,folder,uid,validity} = q;
    try {
      const page = await fetchPage({address,folder,validity,query:"",filter:"",
        before:uid < 0xffffffff ? uid+1 : undefined});
      if (!page.error) cacheError ||= !!page.cacheError;
    } catch { /* client will retry the read */ }
  }
  return {outcome,needsRefresh,cacheError,error:result.error};
}

// Apply each UID exactly once, then reconcile each affected inbox once.
export async function changeMany(inputs:Change[],deps:Parameters<typeof change>[1]):Promise<ChangeResult[]> {
  if (!Array.isArray(inputs) || inputs.length>3*PAGE_SIZE) throw new Error("invalid");
  const refresh = new Set<string>();
  const seen = new Set<string>();
  const results:ChangeResult[]=[];
  for (const input of inputs) {
    const q=sourceOf(input?.source,deps.check);
    const id=JSON.stringify(q);
    if (!q || seen.has(id) || input.createArchive) {
      results.push({outcome:"rejected",error:"invalid",needsRefresh:false});
      continue;
    }
    seen.add(id);
    const result=await change(input,{...deps,sync:async address=>{
      refresh.add(address);
      return {};
    }}).catch(()=>({outcome:"unknown" as const,needsRefresh:true}));
    results.push(result);
  }
  for (const address of refresh) {
    const result=await deps.sync(address).catch(()=>({error:"offline" as const}));
    if (result.error) results.forEach((row,i)=>{
      if (inputs[i]?.source.account===address) row.needsRefresh=true;
    });
  }
  return results;
}

export function localPage(q:Query,{accounts,cache}:{accounts:Accounts;cache:Pick<Cache,"cached">}):Result<Page> {
  // Keep the entire bounded server page together. A sparse SQLite result
  // cannot reconstruct the cursor or the verified interval from row count.
  const page = accounts.get(q.address)?.inbox;
  if (!page || q.folder!=="INBOX" || q.before || q.filter || q.query) return cache.cached(q);
  if (q.validity && q.validity!==page.validity) return {error:"expired"};
  return page;
}

export async function getBody(q:Key,{accounts,cache,send}:{accounts:Accounts;cache:Pick<Cache,"body">;send:Send<"read">}):Promise<Result<Body>> {
  const owner = accounts.get(q.address);
  if (!owner || owner.removing) return {error:"expired"};
  const session = owner.session;
  let saved;
  try { saved = cache.body(q); } catch { /* cache unavailable */ }
  if (saved?.attachments && !saved.legacy && (saved.html || !rawDocument.test(saved.text))) return saved;
  const data = await send({...q,op:"read"});
  if (!sameSession(accounts,q.address,owner,session)) return {error:"expired"};
  if (data.error) return data.error==="expired" ? data : saved || data;
  const body = data;
  try { cache.body(q,body); } catch { /* already received from IMAP */ }
  return body;
}
