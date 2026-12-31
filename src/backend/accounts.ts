import { provider } from "../shared/providers.ts";
import { pause, schedule } from "./sync.ts";
import { registry } from "./registry.ts";
import type { Account, Accounts, Cache, Publish, Sync } from "./state.ts";
import type { Credentials, Folder, MailError, Result } from "../shared/contract.ts";
import type { Listing, Send } from "./protocol.ts";

interface Dependencies {
  store:Pick<TinyApp["store"],"get"|"set">;
  secrets:Pick<TinySecrets,"get"|"set"|"delete">;
  cache:Pick<Cache,"folders"|"forget">;
  accounts:Accounts;
  send:Send<"login"> & Send<"disconnect">;
  sync:Sync;
  publish:Publish;
}

export function startup() {
  let finish:(ok:boolean)=>void = () => {};
  const ready = new Promise<boolean>(resolve => { finish = resolve; });
  return {
    async start(load:()=>Promise<void>) {
      try { await load(); finish(true); return true; }
      catch { finish(false); return false; }
    },
    async wait() { if (!await ready) throw new Error("local"); }
  };
}

export function accountManager({store, secrets, cache, accounts, send, sync, publish}:Dependencies) {
  let changing = false;
  const records = registry(store);
  function register(address:string, folders:Folder[]) {
    accounts.set(address, { folders, attempt: 0 });
  }
  async function restore() {
    const {accounts:saved,pendingRemoval:pending} = await records.load();
    for (const address of saved) {
      if (address===pending) continue;
      let folders:Folder[] = [];
      try { folders = cache.folders(address); }
      catch { /* Rebuild this account's listing from IMAP. */ }
      register(address,folders);
    }
    if (pending) {
      register(pending, []);
      await disconnect({address:pending});
    }
  }
  async function disconnect({address}:{address:string}):Promise<Result> {
    const a = accounts.get(address);
    if (!a || a.busy || a.sending || changing || (records.pending && records.pending !== address)) return {error:"busy"};
    changing = a.busy = true;
    try {
      if (!records.pending) await records.save([...accounts.keys()],address);
      pause(a);
      a.removing = true;
      a.folders = [];
      publish();
      const result = await send({op:"disconnect",address});
      if (result.error) throw new Error("disconnect");
      if (records.registered(address)) cache.forget(address);
      if (!await secrets.delete(address)) throw new Error("keychain");
      await records.save([...accounts.keys()].filter(key => key !== address),null);
      accounts.delete(address);
      return {};
    } catch {
      if (a.removing) a.error = "removal";
      return {error:a.error === "removal" ? "removal" : "local"};
    } finally {
      changing = a.busy = false;
      publish();
      if (!a.removing && a.pending) sync(address,{relist:a.pending.relist});
    }
  }
  async function connect({address,password,replace}:Credentials, microsoftSecret?:string):Promise<Result<{syncError?:MailError|undefined}>> {
    if (typeof address !== "string" || !address.trim() || typeof password !== "string" || !password) return {error:"login"};
    address = address.trim().toLowerCase();
    if ((provider(address)==="microsoft")!==!!microsoftSecret) return {error:"provider"};
    const secret=microsoftSecret ?? password;
    const existing = accounts.get(address);
    if (changing || records.pending || existing?.busy || existing?.sending) return {error:"busy"};
    if (existing && replace!==true) return {error:"alreadyConnected"};
    if (!existing && replace===true) return {error:"expired"};
    changing = true;
    if (existing) {
      pause(existing);
      existing.busy = true;
    }
    let login:Listing|undefined;
    try {
      const data = await send({op:"login",address,password});
      if (data.error) return data;
      if (existing) {
        const previous = await secrets.get(address);
        try {
          if (!await secrets.set(address,secret)) throw new Error("keychain");
        } catch (error) {
          // The macOS launcher may remove the old value before writing the new one.
          if (previous) await secrets.set(address,previous);
          throw error;
        }
      } else {
        // Until registration commits, restart must roll back this new secret.
        await records.save([...accounts.keys()],address);
        if (!await secrets.set(address,secret)) throw new Error("keychain");
        await records.save([...accounts.keys(),address],null);
        register(address, data.folders);
      }
      login = data;
    } catch {
      return { error:"local" };
    } finally {
      if (!login) {
        if (existing) schedule(existing,address,sync,3000);
        else if (records.pending===address) {
          register(address,[]);
          changing=false;
          await disconnect({address});
        } else await send({op:"disconnect",address}).catch(() => {});
      }
      if (existing) existing.busy = false;
      changing = false;
    }
    const result = await sync(address,{login});
    return {syncError:result.error};
  }
  function beginSubmit(owner:Account) {
    if (owner.removing || owner.sending || owner.busy) return false;
    owner.sending = true;
    return true;
  }
  function endSubmit(owner:Account) { owner.sending = false; }
  return {restore,connect,disconnect,beginSubmit,endSubmit};
}
