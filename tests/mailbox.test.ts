import test from "node:test";
import assert from "node:assert/strict";
import type { Body } from "../src/shared/contract.ts";
import { change, changeMany, fetchPage, getBody, localPage, mergePage, pageRequest, sourceOf, validUID } from "../src/backend/mailbox.ts";
import { address, check, connected, fail, header, message, q, source } from "./fixtures.ts";

const key = {address,folder:q.folder,validity:5,uid:7};

test("reject invalid UID, generation, filter, cursor", () => {
  assert.ok(!validUID("3") && !validUID(null));
  for (const uid of [0,-1,1.1,2**32]) {
    assert.equal(sourceOf({...source,uid},check),null);
    assert.equal(pageRequest({...q,before:uid,local:true},check),null);
  }
  assert.equal(pageRequest({...q,before:1,validity:undefined,local:false},check),null);
  // @ts-expect-error Deliberately malformed request from an untyped caller.
  assert.equal(pageRequest({...q,filter:"bad",local:true},check),null);
  assert.deepEqual(sourceOf(source,check),key);
});

test("a confirmed move survives a failed local commit, unknown and rejected moves never repeat",async () => {
  for (const outcome of ["confirmed","unknown","rejected"] as const) {
    const calls:(string|boolean)[] = [];
    const result = await change({source,destination:"Archive",createArchive:true},{
      accounts:connected(),check,cache:{changed:fail},
      send:async cmd => { calls.push(cmd.op); return outcome==="confirmed" ? {outcome} : {outcome,error:"write"}; },
      sync:async (_,opt) => { calls.push(!!opt?.relist); return {}; },
      fetchPage:async req => { calls.push(req.folder); return {messages:[],next:0}; }
    });
    assert.equal(result.outcome,outcome);
    assert.equal(result.needsRefresh,outcome!=="rejected");
    assert.deepEqual(calls,outcome==="rejected"?["move",true]:["move",true,"Work"]);
  }
});

test("page merge is independent of persistence and UID reuse",async () => {
  const data = {validity:5,messages:[header]};
  const known = [{...message,validity:4,preview:"old"}];
  assert.equal(mergePage(q,data,known).messages[0]?.preview,"new");
  const result = await fetchPage(q,{accounts:connected(),
    cache:{cached:()=>({messages:known,next:0}),savePage:fail},send:async()=>data});
  assert.ok(!result.error);
  assert.equal(result.cacheError,true);
  assert.equal(result.messages[0]?.account,address);
  assert.ok(!("account" in header));
});

test("fallback page follows flag writes, body eviction and write errors refetch metadata",async () => {
  const accounts = connected();
  const inbox = {...q,folder:"INBOX"};
  const cache = {cached:()=>({messages:[],next:0}),changed(){},savePage:fail,body:fail};
  const page = {validity:5,messages:[header]};
  await fetchPage(inbox,{accounts,cache,send:async()=>page});
  await change({source:{...source,folder:"INBOX"},unread:false},{
    accounts,check,cache,send:async()=>({outcome:"confirmed"}),fetchPage:fail,sync:fail
  });
  const local = localPage(inbox,{accounts,cache});
  assert.ok(!local.error);
  assert.equal(local.messages[0]?.unread,false);
  let reads = 0;
  const send = async()=>{reads++; return {text:"body",attachments:[{name:"file",kind:"text/plain",size:5}]};};
  const first = await getBody(key,{accounts,cache,send});
  const second = await getBody(key,{accounts,cache,send});
  assert.ok(!first.error && !second.error);
  assert.equal(first.text,"body");
  assert.equal(second.attachments?.[0]?.name,"file");
  assert.equal(reads,2);
});

test("batch moves reconcile once, preserving partial outcomes and never repeating a UID",async()=>{
  const writes:number[]=[],changed:number[]=[];
  let refresh=0;
  const results=await changeMany([7,6,6,5].map(uid=>({source:{...source,uid},destination:"Bin"})),{
    accounts:connected(),check,
    cache:{changed:q=>changed.push(q.uid)},
    send:async cmd=>{
      writes.push(cmd.uid);
      if (cmd.uid===5) return {error:"offline",outcome:"unknown"};
      if (cmd.uid===6) return {error:"write",outcome:"rejected"};
      return {outcome:"confirmed"};
    },
    fetchPage:async()=>({messages:[],next:0}),
    sync:async()=>{refresh++;return {};}
  });
  assert.deepEqual(writes,[7,6,5]);
  assert.deepEqual(changed,[7]);
  assert.deepEqual(results.map(r=>r.outcome),["confirmed","rejected","rejected","unknown"]);
  assert.equal(refresh,1);
});

test("refetch cached raw HTML once and reuse the sanitized body",async()=>{
  const accounts=connected();
  const raw={text:"<HTML lang='ru'><body>Привет</body></HTML>",attachments:[]};
  const clean={text:"Привет",html:"<html><body>Привет</body></html>",attachments:[]};
  let saved:Body=raw;
  const cache={body:(_key:typeof key,value?:Body)=>{
    if (value) saved=value;
    return saved;
  }};
  let calls=0;
  const send=async()=>{calls++;return clean;};
  assert.deepEqual(await getBody(key,{accounts,cache,send}),clean);
  assert.deepEqual(await getBody(key,{accounts,cache,send}),clean);
  assert.equal(calls,1);
});

test("an already removed UID triggers inbox reconciliation without repeating the move",async()=>{
  let writes=0, syncs=0;
  const result=await change({source:{...source,folder:"INBOX"},destination:"Trash"},{
    accounts:connected(),check,cache:{changed:fail},
    send:async()=>{writes++;return {error:"expired"};},
    sync:async()=>{syncs++;return {};},
    fetchPage:async()=>({messages:[],next:0})
  });
  assert.equal(writes,1);
  assert.equal(result.outcome,"rejected");
  assert.equal(result.needsRefresh,true);
  assert.equal(syncs,1);
});
