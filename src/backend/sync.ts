import type { diagnostics } from "./diagnostics.ts";
import type { Account, Accounts, Cache, FetchPage, Publish, Sync } from "./state.ts";
import type { Message, Page, Result } from "../shared/contract.ts";
import type { Listing, Send, WorkerEvent } from "./protocol.ts";

interface Dependencies {
  accounts:Accounts;
  log?:ReturnType<typeof diagnostics>;
  send:Send<"folders"|"login">;
  secrets:Pick<TinySecrets,"get">;
  cache:Pick<Cache,"folders">;
  fetchPage:FetchPage;
  publish:Publish;
  notifyIncoming:(address:string,messages:Message[])=>void;
}

export function pause(a:Account) {
  clearTimeout(a.timer);
  a.session = (a.session ?? 0)+1;
  a.connected = false;
  a.idle = false;
}

export function schedule(a:Account,address:string,sync:Sync,delay:number) {
  clearTimeout(a.timer);
  a.timer = setTimeout(()=>sync(address),delay);
}

function needsUser(a:Account) {
  return a.error==="login" || a.error==="provider" || a.error==="keychain";
}

function incoming(a:Account,page:Page) {
  const previous = a.validity===page.validity ? a.highest : undefined;
  a.highest = Math.max(previous ?? 0,...page.messages.map(m=>m.uid));
  a.validity = page.validity;
  if (previous===undefined) return [];
  return page.messages.filter(m=>m.unread && m.uid>previous).sort((a,b)=>b.uid-a.uid);
}

export function synchronizer({accounts,send,secrets,cache,fetchPage,publish,notifyIncoming,log}:Dependencies) {
  function event(message:WorkerEvent) {
    for (const address of message.event==="stopped" ? accounts.keys() : [message.account]) {
      const a = accounts.get(address);
      if (!a || a.removing || needsUser(a)) continue;
      if (message.event==="counts") {
        let changed=false;
        for (const update of message.folders) {
          const index=a.folders.findIndex(f=>f.name===update.name);
          const old=a.folders[index];
          if (!old && update.name!=="INBOX") continue;
          const next={...old,...update};
          if (old && old.unseen===next.unseen && old.total===next.total && old.flagged===next.flagged) continue;
          if (!changed) a.folders=a.folders.slice();
          a.folders[old?index:a.folders.length]=next;
          changed=true;
        }
        if (changed) {
          try { cache.folders(address,a.folders); }
          catch { void log?.("cache","local"); }
          publish();
        }
        continue;
      }
      if (message.event!=="change") {
        pause(a);
        a.error = "offline";
        publish();
      }
      schedule(a,address,sync,message.event==="change"?350:3000);
    }
  }

  async function loginOrList(address:string,a:Account):Promise<Result<Listing>> {
    if (a.connected) return send({op:"folders",address});
    let password;
    try { password=await secrets.get(address); }
    catch (error) { return {error:error instanceof Error && error.message==="network"?"network":"keychain"}; }
    if (!password) return {error:"login"};
    return send({op:"login",address,password});
  }

  function finish(a:Account,address:string) {
    a.busy=false;
    const permanent = needsUser(a);
    if (a.error) pause(a);
    publish(a.error ? undefined : address);
    if (permanent) a.pending=undefined;
    else if (a.pending) void sync(address);
    else if (a.error) schedule(a,address,sync,Math.min(300000,5000*2**a.attempt++));
  }

  const sync:Sync = async (address,{relist,login}={})=>{
    const a=accounts.get(address);
    if (!a || a.removing) return {error:"offline"};
    if (a.busy) {
      a.pending={relist:!!(a.pending?.relist || relist)};
      return {error:"busy"};
    }
    relist ||= a.pending?.relist;
    a.pending=undefined;
    clearTimeout(a.timer);
    a.busy=true;
    const session=a.session;
    const previousError=a.error;
    const start=Date.now();
    publish();
    try {
      if (login || !a.connected || relist) {
        const data = login ?? await loginOrList(address,a);
        if (session!==a.session) return {error:"offline"};
        if (data.error) {
          a.error=data.error;
          return data;
        }
        a.connected=true;
        a.idle=data.idle;
        a.folders=data.folders;
        try { cache.folders(address,data.folders); }
        catch { void log?.("cache","local"); }
      }
      const result = await fetchPage({address,folder:"INBOX",query:"",filter:""});
      if (session!==a.session) return {error:"offline"};
      a.error=result.error;
      if (result.error) return result;
      if (result.cacheError) void log?.("cache","local");
      a.idle=result.idle ?? a.idle;
      a.updated=Date.now();
      a.attempt=0;
      const fresh=incoming(a,result);
      if (fresh.length) notifyIncoming(address,fresh);
      return {};
    } catch {
      a.error="local";
      return {error:a.error};
    } finally {
      if (session===a.session) {
        const ms=Date.now()-start;
        if (a.error) void log?.("sync",a.error,ms);
        else if (previousError || ms>=5000) void log?.("sync",previousError?"recovered":"slow",ms);
      }
      finish(a,address);
    }
  };
  return {sync,event};
}
