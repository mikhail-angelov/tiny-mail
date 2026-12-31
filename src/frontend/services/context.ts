import { label } from "./i18n.ts";
import type { AccountInfo, Body, Cursor, Folder, Message, Update } from "../../shared/contract.ts";
import type { MessageList } from "./list.ts";

export interface Scope {type:string; title:string; address?:string; folder?:string; custom?:boolean}
export function scopeTitle(scope:Scope) { return scope.custom?scope.title:label(scope.title); }
// Position and capacity are measured in rows, independent of pixel sizes.
export interface Viewport { top:number; readonly capacity:number }
export interface Context {
  model:MessageList;
  getAccounts:()=>AccountInfo[];
  getScope:()=>Scope;
}
export interface Reader {
  showStatus:(message:string)=>void;
  openMessage:(m:Message)=>Promise<void>;
  reconcile:()=>void;
  readonly body:Body|null;
}

// A provider's All Mail folder already covers the labelled copies. Search
// trash and junk separately, and fall back to individual selectable folders.
export function searchSources(accounts:AccountInfo[]):Cursor[] {
  return accounts.flatMap(({address,folders,removing})=>{
    if (removing) return [];
    const has=(f:Folder,attr:string)=>f.attrs?.some(a=>a.toLowerCase()==="\\"+attr);
    const readable=folders.filter(f=>!has(f,"noselect") && !has(f,"nonexistent"));
    const all=readable.find(f=>has(f,"all"));
    const names=all ? [all.name,...readable.filter(f=>has(f,"junk") || has(f,"trash")).map(f=>f.name)]
      : ["INBOX",...readable.map(f=>f.name)];
    return [...new Set(names)].map(folder=>({address,folder}));
  });
}

export function sourcesFor(scope:Scope,accounts:AccountInfo[],role:(f:Folder)=>string,grouped:boolean):Cursor[] {
  if (scope.address && scope.folder) return [{ address:scope.address, folder:scope.folder }];
  if (grouped) {
    return accounts.flatMap(a => a.folders.filter(f => role(f) === scope.type)
      .map(f => ({ address:a.address, folder:f.name })));
  }
  return accounts.map(a => ({ address:a.address, folder:"INBOX" }));
}

export function accountUpdate(scope:Scope,query:string,old:AccountInfo[],data:Update) {
  const {accounts} = data;
  // A badge change must not reload the list or move the selection.
  const folders = (list:AccountInfo[]) => JSON.stringify(list.map(a=>[
    a.address,a.folders.map(f=>[f.name,f.sep,f.attrs]),a.removing
  ]));
  const changed = folders(old)!==folders(accounts);
  const inbox = !query && (scope.type==="inbox" || scope.folder==="INBOX");
  const missing = !!scope.address && !accounts.some(a=>a.address===scope.address);
  const keep = !data.initial && !!old.length && old.every(a=>accounts.some(b=>b.address===a.address && !b.removing));
  const errorsChanged=accounts.some(a=>a.error!==old.find(prev=>prev.address===a.address)?.error);
  const reload = data.initial || changed || (inbox && (data.changed || errorsChanged));
  return {changed,missing,reload,keep,inbox};
}
