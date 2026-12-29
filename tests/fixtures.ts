import type { Header, Message, Query, Source } from "../src/shared/contract.ts";
import type { Accounts } from "../src/backend/state.ts";

export const address = "local@example.invalid";
export const q = {address,folder:"Work",validity:5,query:"",filter:""} satisfies Query;
export const source:Source = {account:address,folder:q.folder,validity:5,uid:7};
export const header:Header = {address:"sender@example.invalid",sender:"Sender",subject:"Topic",
  preview:"new",date:1,uid:7,unread:true,flagged:false};
export const message:Message = {...header,...source};
export const check = () => true;
export function fail():never { throw new Error("local"); }
export function connected():Accounts {
  return new Map([[address,{connected:true,attempt:0,folders:[]}]]);
}
