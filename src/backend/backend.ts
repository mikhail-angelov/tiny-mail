import { diagnostics, failure } from "./diagnostics.ts";
import { microsoftAuth } from "./microsoft.ts";
import { appearance, preferences } from "./appearance.ts";
import { confirmedStore } from "./store.ts";
import { submissions } from "./submit.ts";
import type { Accounts, Cache, MailApp, Sync } from "./state.ts";
import type { AccountInfo, Events, Handlers, Message, Methods, Preferences, Query, Source } from "../shared/contract.ts";
import { accountManager, startup } from "./accounts.ts";
import { openDraftStore } from "./draft-store.ts";
import { drafts } from "./drafts.ts";
import { synchronizer } from "./sync.ts";
import * as mailbox from "./mailbox.ts";
import { download, forwardFiles } from "./files.ts";
import type { worker } from "./worker.ts";

// Mail remains online if the local index cannot open. Never report a
// successful purge or a durable write when the database is unavailable.
function unavailableCache():Cache {
  function failed():never { throw new Error("cache"); }
  return {
    folders:()=>[],cached:()=>({error:"local"}),body:()=>undefined,
    savePage:failed,changed:failed,forget:failed,close(){}
  };
}

interface Dependencies {
  openCache:(directory:string)=>Promise<Cache>;
  createWorker:typeof worker;
}

export function createBackend({openCache,createWorker}:Dependencies) {
  const accounts:Accounts = new Map();
  let app:MailApp;
  let log:ReturnType<typeof diagnostics>;
  let store:MailApp["store"];
  let prefs:Preferences={theme:"system",autoRead:true,notifications:true};
  const tr=(ru:string,en:string)=>prefs.language==="en"?en:ru;
  function setMenu() {
    app.menu.set([{role:"app",items:[{id:"settings",label:tr("Настройки…","Settings…"),key:","}]}]);
  }
  function openSettings() {
    // Tiny.js brings an existing named window to the front.
    app.win.open("settings",{page:"settings.html",title:tr("Настройки","Settings"),size:"640x480",minSize:"540x410"});
  }
  function onMenu(id:string) {
    if (id==="settings") openSettings();
  }
  let cache:Cache;
  let auth:ReturnType<typeof microsoftAuth>;
  let manager:ReturnType<typeof accountManager>;
  let sync:Sync;
  let send:ReturnType<typeof worker>;
  const ready = startup();
  let saved:Awaited<ReturnType<typeof openDraftStore>>|undefined;
  function localDrafts() {
    if (!saved) throw new Error("local");
    return saved;
  }
  const draftFiles = drafts(() => app.dialog.openFiles());
  let notificationPermission:TinyPermissionStatus = "undetermined";
  let submit:ReturnType<typeof submissions>;
  const notificationTargets = new Map<string,string>();

  function push<K extends keyof Events>(name:K,data:Events[K]) {
    app.push(name,data);
  }

  function state():AccountInfo[] {
    return [...accounts].map(([address, a]) => ({
      address, folders: a.folders, updated: a.updated, error: a.error, idle: a.idle, busy: a.busy, removing: a.removing
    }));
  }

  let badge:string|undefined;
  function publish(changed?:string) {
    let count = 0;
    for (const account of accounts.values()) {
      if (!account.removing) count += account.unseen ?? 0;
    }
    const label = count ? String(count) : "";
    if (badge!==label && app.badge(label)) badge=label;
    const list = state();
    const mode = list.some(a => a.error) ? tr("Ошибка","Error") : list.some(a => a.busy) ? tr("Обновление","Syncing")
      : list.length && list.every(a => a.idle) ? "IDLE" : "IMAP";
    app.setTitle("Tiny Mail · " + mode);
    push("accounts", { accounts: list, changed });
  }

  const fetchPage = (q:Query) => mailbox.fetchPage(q,{accounts,cache,send});
  const sourceOf = (source:Source) => mailbox.sourceOf(source,check);

  function notifyIncoming(address:string, fresh:Message[]) {
    if (!prefs.notifications || notificationPermission !== "granted") return;
    const newest = fresh[0];
    if (!newest) return;
    const id = "inbox-" + crypto.randomUUID();
    notificationTargets.set(id, address);
    const oldest = notificationTargets.keys().next().value;
    if (notificationTargets.size > 32 && oldest) notificationTargets.delete(oldest);
    app.notify(fresh.length === 1 ? newest.sender : tr("Новых писем — ","New messages — ") + fresh.length,
      newest.subject, { id, sound: true }).catch(() => log("notify","exception"));
  }

  function onNotificationClick(id:string) {
    app.show();
    const address = notificationTargets.get(id);
    if (address && accounts.has(address)) push("showInbox", address);
  }

  function onNavigate(info:TinyNavEvent) {
    if (info.kind !== "policy") return;
    const link = /^tinymail-link:(\d+)$/.exec(info.url);
    if (link && info.window==="main" && info.isMainFrame===false) push("link", Number(link[1]));
    return "deny";
  }

  async function init(instance:MailApp) {
    app = instance;
    store=confirmedStore(instance.store);
    const started = Date.now();
    const ok = await ready.start(async () => {
      const {cache:directory,data,logs} = await app.paths();
      const info = await app.info().catch(()=>({version:"unknown"}));
      log = diagnostics(logs,info.version);
      app.setHideOnClose(true);
      const initial=preferences(await store.get("preferences"));
      const oldLayout=appearance(await store.get("appearance"));
      const locale=initial || oldLayout ? null : await app.system?.locale().catch(()=>null);
      const language=locale && !(locale.system[0] ?? locale.language).toLowerCase().startsWith("ru")?"en":"ru";
      prefs={language,...(initial ?? {...prefs,theme:oldLayout?.theme ?? "system"})};
      setMenu();
      saved=await openDraftStore(data).catch(()=>undefined);
      if (!saved) void log("drafts","local");
      try { cache = await openCache(directory); }
      catch { void log("cache","local"); cache = unavailableCache(); }
      try {
        send = createWorker(app,data => {
          if (data.event==="stopped") void log("helper","offline");
          if (data.event==="offline") void log("sync","offline");
          service.event(data);
        });
        auth = microsoftAuth(app.secrets,(credentials,secret)=>manager.connect(credentials,secret));
        const service = synchronizer({accounts,send,secrets:auth,cache,fetchPage,publish,notifyIncoming,log});
        sync = service.sync;
        manager = accountManager({store,secrets:app.secrets,accounts,send,sync,publish,
          cache:{folders:cache.folders,forget(address) {
            cache.forget(address);
            localDrafts().forget(address);
          }}
        });
        submit = submissions({accounts,manager,store:saved,draftFiles,secrets:auth,send});
        await manager.restore();
        notificationPermission = await app.permissions.check("notifications").catch(() => "unsupported" as const);
      } catch (error) {
        saved?.close();
        cache.close();
        throw error;
      }
    });
    await log?.("startup",ok?"ready":"exception",Date.now()-started);
    if (ok) for (const address of accounts.keys()) sync(address);
  }

  function check(address:string, folder:string) {
    const a = accounts.get(address);
    return !!a && !a.removing && (folder === "INBOX" || a.folders.some(f => f.name === folder));
  }

  const handlers:Handlers = {
    status:state,
    openSettings,
    preferences:()=>prefs,
    async savePreferences(input) {
      const next=preferences(input);
      if (!next) return false;
      if (!await store.set("preferences",next)) return false;
      const changed=prefs.language!==next.language;
      prefs=next;
      if (changed) { setMenu(); publish(); }
      push("preferences",prefs);
      return true;
    },
    async resetWidths() {
      if (!await store.set("appearance",{theme:prefs.theme})) return false;
      push("resetWidths",true);
      return true;
    },
    async appearance() {
      return {...appearance(await store.get("appearance")),theme:prefs.theme};
    },
    async saveAppearance(input) {
      const value = appearance(input);
      return value ? store.set("appearance",{...value,theme:prefs.theme}) : false;
    },
    async page(input) {
      const q = mailbox.pageRequest(input,check);
      if (!q) return {error:"invalid"};
      if (!input.local) return fetchPage(q);
      return mailbox.localPage(q,{accounts,cache});
    },
    async read(source) {
      const q = sourceOf(source);
      if (!q) return {error:"expired"};
      return mailbox.getBody(q,{accounts,cache,send});
    },
    async notifications({enable}) {
      notificationPermission = await app.permissions.check("notifications");
      if (enable && notificationPermission !== "granted") {
        notificationPermission = await app.permissions.request("notifications");
      }
      return notificationPermission;
    },
    async link({url}) {
      let dest;
      try { dest = new URL(url); } catch { return false; }
      if (!["https:", "http:"].includes(dest.protocol) || dest.username || dest.password) return false;
      const ok = await app.dialog.confirm(tr("Открыть ","Open ") + dest.hostname + tr(" в браузере?"," in your browser?"), {
        detail: dest.href, ok:tr("Открыть","Open"), cancel:tr("Отмена","Cancel")
      });
      if (ok && !await app.shell.open(dest.href)) throw new Error("open");
      return ok;
    },
    change: input => mailbox.change(input,{accounts,check,send,cache,sync,fetchPage}),
    changeMany: inputs => mailbox.changeMany(inputs,{accounts,check,send,cache,sync,fetchPage}),
    async attachment({source, index, preview}) {
      const q = sourceOf(source);
      if (!q) return {error:"expired"};
      const data = await mailbox.getBody(q,{accounts,cache,send});
      if (data.error) return data;
      return download(app,send,q,data.attachments,index,preview===true);
    },
    beginDraft:draftFiles.beginDraft,
    saveDraft(input) {
      draftFiles.current(input.draft);
      if (!check(input.address,"INBOX")) throw new Error("expired");
      localDrafts().save(input);
    },
    listDrafts:()=>localDrafts().list().filter(d=>check(d.address,"INBOX")),
    resumeDraft({draft}) {
      const data=localDrafts().read(draft);
      if (!check(data.address,"INBOX")) throw new Error("expired");
      draftFiles.resume(draft);
      return data;
    },
    discardDraft({draft}) {
      draftFiles.current(draft);
      saved?.remove(draft);
      draftFiles.endDraft({draft});
    },
    pickFiles:draftFiles.pickFiles,
    clearFiles:draftFiles.clearFiles,
    endDraft:draftFiles.endDraft,
    async submit(input) {
      let dir:string|undefined;
      try {
        return await submit(input,async (forward,files) => {
          const original = sourceOf(forward);
          if (!original) return {error:"expired"};
          try {
            dir = await tjs.makeTempDir(tjs.tmpDir + "/tm-forward-XXXXXX");
            const data = await mailbox.getBody(original,{accounts,cache,send});
            if (data.error) return data;
            return await forwardFiles(send,original,data.attachments,dir,files);
          } catch { return {error:"file"}; }
        });
      } finally {
        if (dir) await tjs.remove(dir).catch(() => {});
      }
    },
    async refresh() { await Promise.all([...accounts.keys()].map(address => sync(address, { relist: true }))); },
    startMicrosoft: input => auth.start(input),
    finishMicrosoft: input => auth.finish(input),
    connect: input => manager.connect(input),
    async disconnect(input) {
      const result=await manager.disconnect(input);
      if (!result.error) auth.forget(input.address);
      return result;
    }
  };

  function whenReady<K extends keyof Methods>(key:K) {
    return async (input:Methods[K]["input"])=>{
      await ready.wait();
      const start = Date.now();
      try {
        const result = await handlers[key](input);
        const ms = Date.now()-start;
        const problem = result===false && key!=="link" ? "local" : failure(result);
        if (problem || ms>=5000) void log(key,problem ?? "slow",ms);
        return result;
      } catch (error) {
        void log?.(key,"exception",Date.now()-start);
        throw error;
      }
    };
  }

  const commands = {
    openSettings:whenReady("openSettings"), preferences:whenReady("preferences"),
    savePreferences:whenReady("savePreferences"), resetWidths:whenReady("resetWidths"),
    appearance:whenReady("appearance"), saveAppearance:whenReady("saveAppearance"),
    status:whenReady("status"), page:whenReady("page"), read:whenReady("read"),
    startMicrosoft:whenReady("startMicrosoft"), finishMicrosoft:whenReady("finishMicrosoft"),
    refresh:whenReady("refresh"), connect:whenReady("connect"), disconnect:whenReady("disconnect"),
    change:whenReady("change"), changeMany:whenReady("changeMany"), link:whenReady("link"), attachment:whenReady("attachment"),
    saveDraft:whenReady("saveDraft"), listDrafts:whenReady("listDrafts"),
    resumeDraft:whenReady("resumeDraft"), discardDraft:whenReady("discardDraft"),
    beginDraft:whenReady("beginDraft"), endDraft:whenReady("endDraft"),
    pickFiles:whenReady("pickFiles"), clearFiles:whenReady("clearFiles"),
    submit:whenReady("submit"), notifications:whenReady("notifications")
  } satisfies Handlers;

  return {init,commands,onMenu,onNotificationClick,onNavigate};
}
