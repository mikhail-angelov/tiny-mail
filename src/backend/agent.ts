import * as v from "valibot";
import { provider, ruleURLs } from "../shared/providers.ts";
import { sameSession, remotePage } from "./mailbox.ts";
import type { Accounts, Account } from "./state.ts";
import type { Key, Send } from "./protocol.ts";

const safe = v.pipe(v.string(),v.maxLength(256),v.regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u));
const address = v.pipe(safe,v.email());
const folderName = v.pipe(safe,v.minLength(1));
const account = v.strictObject({address});
const session = v.pipe(v.string(),v.regex(/^[0-9a-f]{64}$/));
const identity={
  session, client:v.pipe(v.string(),v.regex(/^[a-zA-Z0-9@_./ +:-]{1,80}$/)),
  credential:v.union([session,v.literal("")])
};
const request = v.variant("op",[
  v.strictObject({...identity,op:v.literal("list_accounts"),input:v.strictObject({})}),
  v.strictObject({...identity,op:v.literal("prepare_account"),input:account}),
  v.strictObject({...identity,op:v.literal("open_rules"),input:account}),
  v.strictObject({...identity,op:v.literal("read_mail"),input:v.strictObject({id:v.pipe(v.string(),v.uuid())})}),
  v.strictObject({...identity,op:v.literal("search_mail"),input:v.strictObject({
    address,folder:v.optional(folderName,"INBOX"),query:v.optional(safe,""),
    filter:v.optional(v.picklist(["","unread","flagged"]),""),limit:v.optional(v.pipe(v.number(),v.integer(),v.minValue(1),v.maxValue(20)),5)
  })})
]);

export type AgentOperation = v.InferOutput<typeof request>["op"];

interface Dependencies {
  accounts:Accounts;
  send:Send<"page"> & Send<"read">;
  confirm:(client:string,credential:string,title:string,detail:string,op:AgentOperation,signal:AbortSignal)=>Promise<boolean>;
  setup:(address:string)=>boolean;
  open:(url:string)=>Promise<boolean>;
  tr:(ru:string,en:string)=>string;
}

type Ticket = {session:string;key:Key;owner:Account;generation:number|undefined;expires:number};

function label(text:string) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu," ").slice(0,160);
}

// Count the serialized bytes including JSON escaping and the transport newline.
export const maxResponseBytes=256*1024;
function catalog(accounts:Accounts) {
  const encoder=new TextEncoder();
  const size=(value:unknown)=>encoder.encode(JSON.stringify(value)).length;
  const rows:{address:string;folders:string[];more:boolean}[]=[];
  let remaining=maxResponseBytes-size({accounts:[],more:false})-1;
  for (const [address,account] of accounts) {
    if (account.removing) continue;
    const row={address,folders:[] as string[],more:false};
    remaining-=size(row)+(rows.length?1:0);
    if (rows.length===20 || remaining<0) return {accounts:rows,more:true};
    rows.push(row);
    for (const {name} of account.folders) {
      if (row.folders.length===50) { row.more=true; break; }
      if (!v.is(folderName,name)) { row.more=true; continue; }
      remaining-=size(name)+(row.folders.length?1:0);
      if (remaining<0) {
        row.more=true;
        return {accounts:rows,more:true};
      }
      row.folders.push(name);
    }
  }
  return {accounts:rows,more:false};
}

export function agent({accounts,send,confirm,setup,open,tr}:Dependencies) {
  const sessions=new Set<string>();
  const tickets = new Map<string,Ticket>();
  let active:AbortSignal|undefined;
  let closed=false;
  function close() {
    closed=true;
    sessions.clear();
    tickets.clear();
  }

  async function handle(raw:unknown,signal:AbortSignal=new AbortController().signal) {
    const parsed=v.safeParse(request,raw);
    if (!parsed.success) return {error:"invalid request"};
    const req=parsed.output;
    if (closed) return {error:"session denied"};
    if (signal.aborted) return {error:"cancelled"};
    if (active && !active.aborted) return {error:"busy"};
    active=signal;
    const denied={error:"denied"};
    const expired={error:"expired"};
    async function approve(action:string,detail:string) {
      if (sessions.has(req.session)) return true;
      if (!await confirm(req.client,req.credential,action,detail,req.op,signal) || closed || signal.aborted) return false;
      sessions.add(req.session);
      const oldest=sessions.values().next().value;
      if (sessions.size>64 && oldest) sessions.delete(oldest);
      return true;
    }
    try {
      if (req.op==="list_accounts") {
        if (!await approve(tr("Передать адреса и названия папок?","Share account addresses and folder names?"),"") || signal.aborted || closed) return denied;
        return catalog(accounts);
      }
      if (req.op==="prepare_account") {
        const address=req.input.address.toLowerCase();
        if (!provider(address)) return {error:"unsupported provider"};
        if (!await approve(tr("Открыть форму подключения?","Open the login form?"),address) || signal.aborted || closed) return denied;
        if (accounts.has(address)) return {error:"already connected"};
        if (!setup(address)) return {error:"busy"};
        return {status:"Complete sign-in directly in Tiny Mail.",...(provider(address)==="mail"?{
          instructions:"Create a Mail.ru app password for Tiny Mail. Enter it only in the open Tiny Mail form. Never share it in chat.",
          help:"https://help.mail.ru/mail/login/mailer/"
        }:{})};
      }
      if (req.op==="read_mail") {
        const ticket=tickets.get(req.input.id);
        if (!ticket || ticket.session!==req.session || ticket.expires<=Date.now()) return expired;
        const {key,owner,generation}=ticket;
        const valid=()=>owner.connected && sameSession(accounts,key.address,owner,generation) && ticket.expires>Date.now();
        if (!valid() || !sessions.has(req.session)) return expired;
        const body=await send({op:"read",...key,textOnly:true});
        if (signal.aborted || closed || !valid()) return expired;
        if (body.error) return {error:body.error};
        return {untrusted:true,text:body.text.slice(0,12000),truncated:!!body.truncated || body.text.length>12000};
      }
      const address=req.input.address.toLowerCase();
      if (req.op==="open_rules") {
        const host=provider(address);
        if (!host) return {error:"unsupported provider"};
        if (!await approve(tr("Открыть правила провайдера?","Open provider rules?"),address+"\n"+ruleURLs[host]) || signal.aborted || closed) return denied;
        if (!accounts.has(address) || accounts.get(address)?.removing) return expired;
        return await open(ruleURLs[host])?{status:"Check the signed-in account and edit rules in the browser."}:{error:"open failed"};
      }
      const {folder,query,filter,limit}=req.input;
      if (!await approve(tr("Передать заголовки писем?","Share message headers?"),
        address+" · "+folder+"\n"+tr("Поиск","Search")+": "+JSON.stringify(query)+" · "+(filter||tr("все","all"))+" · ≤ "+limit) || signal.aborted || closed) return denied;
      const owner=accounts.get(address);
      if (!owner || owner.removing || (folder!=="INBOX" && !owner.folders.some(f=>f.name===folder))) return expired;
      const generation=owner.session;
      const result=await remotePage({address,folder,query,filter,headersOnly:true},accounts,send,limit,[],signal);
      if (signal.aborted || closed || !owner.connected || !sameSession(accounts,address,owner,generation)) return expired;
      if (result.error) return {error:result.error};
      const messages=result.messages.slice(0,limit).map(m=>{
        const id=crypto.randomUUID();
        const key={address,folder,uid:m.uid,validity:result.validity};
        const subject=label(m.subject), from=label(m.address);
        tickets.set(id,{session:req.session,key,owner,generation,expires:Date.now()+600000});
        const oldest=tickets.keys().next().value;
        if (tickets.size>100 && oldest) tickets.delete(oldest);
        return {id,subject,from,dateMs:m.date,unread:m.unread,flagged:m.flagged};
      });
      return {untrusted:true,messages,more:!!result.next};
    } finally { if (active===signal) active=undefined; }
  }
  return {handle,close};
}
