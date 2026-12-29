import * as v from "valibot";
import { errorCodes } from "../shared/contract.ts";
import type { Body, Credentials, Folder, Header, Letter, Query, Result, Source } from "../shared/contract.ts";

export type Key = Omit<Source,"account"> & {address:string};
type Commands = {
  login:Credentials;
  folders:{address:string};
  disconnect:{address:string};
  page:Query & {limit:number; known:number[]; validity:number};
  read:Key;
  seen:Key & {unread:boolean};
  move:Key & {destination:string; createArchive:boolean};
  attachment:Key & ({file:string;attachment:number}|{forward:string[];files:string[]});
  submit:Letter & {password:string; files:string[]};
};
export type Op = keyof Commands;
export type Command<O extends Op = Op> = {[K in O]:{op:K} & Commands[K]}[O];
export type WorkerEvent = {event:"stopped"} | v.InferOutput<typeof eventSchema>;
export type Listing = {error?:never;folders:Folder[];idle?:boolean};
export type RemotePage = {validity:number;messages:Header[];next?:number;idle?:boolean};
interface Responses {
  login:Listing; folders:Listing; disconnect:object; attachment:object; submit:object;
  page:RemotePage; read:Body; seen:{outcome:"confirmed"}; move:{outcome:"confirmed"};
}
export type Response<O extends Op> = Result<Responses[O]>;
export type Send<O extends Op> = (command:Command<O>) => Promise<Response<O>>;

const uid = v.pipe(v.number(),v.integer(),v.minValue(1),v.maxValue(0xffffffff));
const text = v.string();
const flag = v.boolean();
const listing = v.object({
  folders:v.array(v.object({name:text,sep:text,attrs:v.nullable(v.array(text))})),
  idle:v.exactOptional(flag)
});
const page = v.object({
  validity:uid,next:v.exactOptional(uid),idle:v.exactOptional(flag),
  messages:v.array(v.object({uid,subject:text,sender:text,address:text,date:v.number(),
    unread:flag,flagged:flag,preview:text}))
});
const body = v.object({
  text,html:v.exactOptional(text),linksLimited:v.exactOptional(flag),truncated:v.exactOptional(flag),remote:v.exactOptional(flag),
  replyTo:v.exactOptional(text),messageID:v.exactOptional(text),links:v.exactOptional(v.nullable(v.array(text))),
  attachments:v.array(v.object({name:text,kind:text,size:v.number()}))
});
const confirmed = v.object({outcome:v.literal("confirmed")});
const empty = v.strictObject({serial:v.number(),idle:v.exactOptional(flag)});
const success = {login:listing,folders:listing,page,read:body,move:confirmed,seen:confirmed,
  disconnect:empty,attachment:empty,submit:empty} satisfies {[K in Op]:v.GenericSchema<unknown,Responses[K]>};
const failure = v.object({error:v.picklist(errorCodes),outcome:v.exactOptional(v.picklist(["unknown","rejected"]))});
export const eventSchema = v.union([
  v.object({event:v.picklist(["change","offline"]),account:text}),
  v.object({event:v.literal("unseen"),account:text,count:v.pipe(v.number(),v.integer(),v.minValue(0),v.maxValue(0xffffffff))})
]);

// Invalid acknowledgements must never become successful writes.
export function decodeResponse<O extends Op>(op:O, data:unknown):Response<O> {
  const hasError = typeof data==="object" && data!==null && "error" in data;
  const parsed = v.safeParse(hasError ? failure : success[op],data);
  if (!parsed.success) return {error:"offline"};
  return parsed.output as Response<O>;
}
