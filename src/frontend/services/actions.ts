import { t } from "./i18n.ts";
import { computed, signal } from "@preact/signals-core";
import type { Api, Change, ChangeResult, Folder, Message } from "../../shared/contract.ts";
import type { Context, Reader, Viewport } from "./context.ts";
import { key } from "./list.ts";
import { errors, source } from "./messages.ts";

type Actions = Context & Pick<Reader,"reconcile"|"openMessage"> & {
  api:Api<"change"|"changeMany"|"markFolderRead">;viewport:Viewport;notify:(text:string)=>void;
  role:(f:Folder)=>string;refresh:()=>Promise<void>;
};

export function createActions({api,viewport,notify,model,getAccounts,getScope,role,refresh,reconcile,openMessage}:Actions) {
  const markingFolder=signal(false);
  const writes=signal(new Set<string>());
  const autoReads=signal(new Set<string>());
  const folderBusy=computed(()=>markingFolder.value || writes.value.size>0 || autoReads.value.size>0);
  function destination(selected:Message,type:string) {
    const folders = getAccounts().find(a => a.address===selected.account)?.folders || [];
    const matches = folders.filter(f => role(f)===type &&
      !(f.attrs ?? []).some(a=>["\\noselect","\\nonexistent"].includes(a.toLowerCase())));
    const target = matches.find(f => f.attrs?.some(a=>a.toLowerCase()==="\\"+type)) ?? matches[0];
    if (target) return target.name;
    if (type==="archive") return folders.find(f => role(f)==="all")?.name;
  }

  const toolbar=computed(()=>{
    const selected=model.selected;
    const items=model.chosen;
    const many=items.length>1;
    const busy=markingFolder.value || items.some(m=>writes.value.has(key(m)));
    const savingReadFlag=items.some(m=>autoReads.value.has(key(m)));
    const unread=items.some(m=>m.unread);
    const sameAccount=items.every(m=>m.account===selected?.account);
    const folders=sameAccount?getAccounts().find(a=>a.address===selected?.account)?.folders ?? []:[];
    const targets=folders.filter(f=>items.every(m=>m.folder!==f.name) &&
      !f.attrs?.some(a=>["\\noselect","\\nonexistent"].includes(a.toLowerCase())));
    const archiveDisabled=items.some(m=>{
      const target=destination(m,"archive");
      return target===m.folder || (many && !target);
    });
    const missing=items.some(m=>!destination(m,"trash"));
    const inTrash=items.some(m=>m.folder===destination(m,"trash"));
    return {selected,many,busy,savingReadFlag,unread,sameAccount,targets,archiveDisabled,missing,inTrash};
  });

  async function markFolderRead(address:string,folder:string) {
    if (folderBusy.value) return;
    markingFolder.value=true;
    try {
      const result=await api.markFolderRead({address,folder});
      if (!result) return;
      if (result.error) {
        const unknown=result.outcome==="unknown" || result.error==="offline" || result.error==="network";
        notify(unknown?errors.uncertain:errors[result.error]);
        if (unknown) await refresh();
        return;
      }
      const applied=new Map<string,boolean>();
      for (const page of model.pages) {
        for (const m of page.messages) {
          if (m.account===address && m.folder===folder && m.validity===result.validity && m.uid<=result.through)
            applied.set(key(m),false);
        }
      }
      const unreadOnly=getScope().type==="unread";
      model.keepPosition(viewport,()=>model.apply(applied,unreadOnly));
      if (applied.size) reconcile();
      notify(result.cacheError?errors.cache:t("Письма в папке отмечены прочитанными"));
      if ((unreadOnly && applied.size) || result.cacheError) await refresh();
    } catch {
      notify(errors.uncertain);
    } finally { markingFolder.value=false; }
  }

  async function apply(changes:Change[],automatic=false) {
    const scope=getScope(), query=model.query;
    const first=changes[0];
    if (!first) return;
    const active=automatic?autoReads:writes;
    active.value=new Set([...active.value,...changes.map(c=>key(c.source))]);
    let results:ChangeResult[];
    try {
      results=changes.length===1?[await api.change(first)]:await api.changeMany(changes);
    } catch { results=[]; }
    const remaining=new Set(active.value);
    const applied=new Map<string,boolean|undefined>();
    let failed=0, unknown=0, reload=false, cacheError=false;
    for (const [i,c] of changes.entries()) {
      const result=results[i];
      remaining.delete(key(c.source));
      reload ||= !result || result.needsRefresh;
      if (result?.outcome==="confirmed") {
        cacheError ||= !!result.cacheError;
        applied.set(key(c.source),c.unread);
      } else if (result?.outcome==="rejected") failed++;
      else unknown++;
    }
    const confirmed=applied.size;
    model.keepPosition(viewport,()=>{
      active.value=remaining;
      // A late read acknowledgement must not reveal a row queued for trash.
      if (first.destination) model.setPending(changes.map(c=>key(c.source)),false);
      model.apply(applied,!automatic && getScope().type==="unread");
    });
    reconcile();
    if (failed || unknown) {
      if (changes.length===1) notify(unknown?errors.uncertain:errors[results[0]?.error ?? "write"]);
      else notify(t("Выполнено: ")+confirmed+t(" · Ошибок: ")+failed+t(" · Нет подтверждения: ")+unknown);
    } else if (cacheError) notify(errors.cache);
    else if (first.destination) notify(changes.length===1?t("Перемещено в «")+first.destination+"»":t("Перемещено писем: ")+confirmed);
    // A confirmed move publishes an inbox sync. Refill an exhausted list
    // immediately, but avoid fetching the same populated inbox twice.
    const inbox=!query && (scope.type==="inbox" || scope.folder==="INBOX");
    if (scope===getScope() && query===model.query && (reload || (!automatic && confirmed &&
        (first.destination || scope.type==="unread") && (!model.messages.length || (!inbox && viewport.top<30))))) {
      await refresh();
    }
  }

  // While undo is offered, the original UIDs remain untouched on the server.
  // Keep the exclusion separate from the pages so a sync cannot revive a row.
  const pending:{changes:Change[];timer:ReturnType<typeof setTimeout>;deadline:number}[]=[];
  let tick:ReturnType<typeof setTimeout>|undefined;
  const undoLabel=signal("");
  function updateUndo() {
    const last=pending.at(-1);
    clearTimeout(tick);
    if (!last) {undoLabel.value="";return;}
    const seconds=Math.max(1,Math.ceil((last.deadline-Date.now())/1000));
    undoLabel.value=t("В корзину через ")+seconds+t(" с · ")+last.changes.length+t(" шт.");
    tick=setTimeout(updateUndo,1000);
  }
  function finish(changes:Change[]|undefined,undo:boolean) {
    if (!changes) return;
    const index=pending.findIndex(p=>p.changes===changes);
    if (index<0) return;
    const [item]=pending.splice(index,1);
    if (!item) return;
    clearTimeout(item.timer);
    updateUndo();
    if (!undo) return void apply(changes);
    const ids=new Set(changes.map(c=>key(c.source)));
    model.setPending(ids,false);
    const restored=model.messages.filter(m=>ids.has(key(m)));
    if (restored.length) {
      model.selectMany(restored);
      if (restored.length===1 && restored[0]) void openMessage(restored[0]);
      else reconcile();
    }
    notify(t("Удаление отменено"));
  }
  function queue(changes:Change[]) {
    model.keepPosition(viewport,()=>model.setPending(changes.map(c=>key(c.source)),true));
    pending.push({changes,deadline:Date.now()+8000,timer:setTimeout(()=>finish(changes,false),8000)});
    updateUndo();
    reconcile();
  }
  function change(action:"seen"|"move"|"trash"|"archive",dest?:string) {
    const items=model.chosen;
    const {busy,savingReadFlag,missing,inTrash,targets}=toolbar.value;
    if (!items.length || busy || (savingReadFlag && action!=="trash")) return;
    if (action==="trash" && (missing || inTrash)) {
      notify(missing?t("Не найдена корзина ящика"):t("Письмо уже в корзине"));
      return;
    }
    if (action==="move" && !targets.some(f=>f.name===dest)) return;
    const unread=!items.some(m=>m.unread);
    const changes:Change[]=[];
    for (const m of items) {
      if (action==="seen") changes.push({source:source(m),unread});
      else {
        const target=action==="move"?dest:destination(m,action);
        if (target===m.folder) return;
        if (target) changes.push({source:source(m),destination:target});
        else if (action==="archive" && items.length===1) changes.push({source:source(m),destination:"Archive",createArchive:true});
        else return;
      }
    }
    if (action==="trash" || (action==="move" && items.every(m=>dest===destination(m,"trash")))) queue(changes);
    else void apply(changes);
  }
  function markRead(m:Message) {
    const id=key(m);
    if (!writes.value.has(id) && !autoReads.value.has(id) && model.selection===id && model.chosen.length===1) {
      return apply([{source:source(m),unread:false}],true);
    }
  }
  const undo=()=>finish(pending.at(-1)?.changes,true);
  const commit=()=>finish(pending.at(-1)?.changes,false);
  return {toolbar,markFolderRead,folderBusy,change,undoLabel,undo,commit,markRead};
}
