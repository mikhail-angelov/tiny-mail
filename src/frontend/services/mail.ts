import { batch, computed, signal } from "@preact/signals-core";
import type { AccountInfo, Api, Cursor, Folder, Message, Update } from "../../shared/contract.ts";
import { accountUpdate, searchSources, sourcesFor, type Scope, type Viewport } from "./context.ts";
import { MessageList, key } from "./list.ts";
import { createLoader } from "./loader.ts";
import { errors } from "./messages.ts";
import { createReader } from "./reader.ts";

export const names:Record<string,string> = { sent:"Отправленные", trash:"Корзина", drafts:"Черновики", junk:"Спам", archive:"Архив", all:"Вся почта", flagged:"С флажком" };
export function role(f:Folder) {
  const attrs = (f.attrs || []).map(x => x.slice(1).toLowerCase());
  const known = attrs.find(x => names[x]);
  if (known) return known;
  const conventional:Record<string,string> = { "корзина":"trash", trash:"trash", "deleted items":"trash", "архив":"archive", archive:"archive", "отправленные":"sent", sent:"sent", "черновики":"drafts", drafts:"drafts" };
  const parts = f.sep ? f.name.split(f.sep) : [f.name];
  if (parts.length>1 && (parts.length!==2 || !["inbox","[gmail]","[google mail]"].includes(parts[0]?.toLowerCase() ?? ""))) return "";
  const leaf = parts.at(-1)?.trim().toLowerCase() ?? "";
  if (["deleted messages","deleted","удалённые","удаленные","papierkorb","bin"].includes(leaf)) return "trash";
  return conventional[leaf] || "";
}

export function folderCount(folder:Folder) {
  const type=role(folder);
  return type==="drafts" || type==="flagged" ? folder.total : folder.unseen;
}

export function sidebarCounts(accounts:AccountInfo[]) {
  const counts:Record<string,number>={};
  for (const account of accounts) {
    if (account.removing) continue;
    for (const folder of account.folders) {
      if (folder.name==="INBOX") {
        counts.inbox=(counts.inbox ?? 0)+(folder.unseen ?? 0);
        counts.unread=counts.inbox;
        counts.flagged=(counts.flagged ?? 0)+(folder.flagged ?? 0);
      } else {
        const type=role(folder);
        if (type && type!=="flagged") counts[type]=(counts[type] ?? 0)+(folderCount(folder) ?? 0);
      }
    }
  }
  return counts;
}

export function createMail({api,viewport,notify,autoRead}:{
  api:Api<"page"|"change"|"changeMany"|"markFolderRead"|"read"|"refresh"|"attachment"|"link">;
  viewport:Viewport;notify:(text:string)=>void;autoRead:()=>boolean|undefined;
}) {
  const storageFailed=signal(false);
  const accounts = signal<AccountInfo[]>([]);
  const scope = signal<Scope>({type:"inbox",title:"Входящие"});

  const model = new MessageList();
  const globalSearch:Scope={type:"search",title:"Результаты"};
  const activeScope = computed(()=>model.searchingAll ? globalSearch : scope.value);
  const context = {model,getAccounts:()=>accounts.value,getScope:()=>activeScope.value};
  const reader=createReader({...context,api,viewport,notify,role,autoRead,refresh:()=>pages.reset(true)});
  const pages=createLoader({...context,api,viewport,reader,sources});
  const {reset}=pages;

  function sources():Cursor[] {
    const current=scope.value;
    if (model.searchingAll) return searchSources(accounts.value);
    return sourcesFor(current,accounts.value,role,!!names[current.type] && current.type!=="flagged");
  }

  function choose(next:Scope) {
    batch(()=>{
      scope.value=next;
      model.searchText.value="";
      void reset(false);
    });
  }

  function setSearchArea(all:boolean) {
    if (all===model.allAccounts.value) return;
    batch(()=>{
      model.allAccounts.value=all;
      if (model.query) void reset(false);
    });
  }
  function inputSearch(text:string) {
    const previous=model.query;
    batch(()=>{
      model.searchText.value=text;
      if (previous!==model.query) void reset(false);
    });
  }
  function select(message:Message,mode:"single"|"range"|"toggle"="single") {
    if (mode==="single") return reader.openMessage(message);
    if (mode==="range") model.range(message);
    else model.toggle(message);
    return showSelection();
  }

  function selectAll() {
    if (!model.messages.length) return;
    model.selectMany(model.messages,model.selected);
    return showSelection();
  }

  function moveSelection(direction:-1|1,extend:boolean) {
    const rows=model.messages;
    const index=rows.findIndex(m=>key(m)===model.selection);
    const next=index<0?0:index+direction;
    const message=rows[next];
    if (!message) return;
    const row=model.start+next;
    const capacity=Math.max(1,viewport.capacity);
    if (row<viewport.top) viewport.top=row;
    else if (row+1>viewport.top+capacity) viewport.top=row+1-capacity;
    return select(message,extend?"range":"single");
  }

  function showSelection() {
    const selected=model.selected;
    if (selected && model.chosen.length===1) return reader.openMessage(selected);
    reader.reconcile();
  }

  function accountsFailed() {
    storageFailed.value=true;
    reader.showStatus(errors.local);
  }

  function update(data:Update) {
    storageFailed.value=false;
    const {missing,reload,keep,inbox} = accountUpdate(scope.value,model.query,accounts.value,data);
    accounts.value=data.accounts;
    if (missing) return choose({type:"inbox",title:"Входящие"});
    if (reload) reset(keep,inbox);
  }

  async function refresh() {
    await api.refresh();
    await pages.refreshWindow(!model.query && (scope.value.type==="inbox" || scope.value.folder==="INBOX"));
  }

  return {accounts,storageFailed,scope,activeScope,model,reader,context,pages,
    choose,setSearchArea,inputSearch,select,selectAll,moveSelection,update,accountsFailed,refresh};
}
