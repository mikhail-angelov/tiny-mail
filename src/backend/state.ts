import type { createCache } from "./cache.ts";
import type { AccountInfo, Page, Query, Result } from "../shared/contract.ts";
import type { Listing } from "./protocol.ts";

export interface Account extends Omit<AccountInfo,"address"> {
  attempt:number;
  unseen?:number;
  connected?:boolean;
  session?:number;
  sending?:boolean;
  pending?:{relist:boolean}|undefined;
  timer?:ReturnType<typeof setTimeout>;
  validity?:number|undefined;
  highest?:number;
  inbox?:Page|undefined;
}
export type Accounts = Map<string,Account>;
export type Sync = (address:string, options?:{relist?:boolean; login?:Listing}) => Promise<Result>;
export type Publish = (changed?:string) => void;
export type FetchPage = (q:Query) => Promise<Result<Page>>;
export type Cache = ReturnType<typeof createCache>;

export interface MailApp extends Pick<TinyApp,
  "badge"|"push"|"setTitle"|"setHideOnClose"|"show"|"notify"|"secrets"> {
  system?:Pick<TinyApp["system"],"locale">;
  menu:Pick<TinyApp["menu"],"set">;
  win:Pick<TinyApp["win"],"open">;
  info:()=>Promise<{version:string}>;
  paths:()=>Promise<{executables:string|null;cache:string;data:string;logs:string}>;
  dialog:Pick<TinyApp["dialog"],"saveFile"|"openFiles"|"confirm">;
  store:Pick<TinyApp["store"],"get"|"set">;
  permissions:Pick<TinyApp["permissions"],"check"|"request">;
  shell:Pick<TinyApp["shell"],"open">;
}
