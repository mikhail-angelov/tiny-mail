import test from "node:test";
import assert from "node:assert/strict";
import { searchSources } from "../src/frontend/services/context.ts";
import { loadPage } from "../src/frontend/services/pages.ts";
import { fetchPage, localPage } from "../src/backend/mailbox.ts";
import type { Query } from "../src/shared/contract.ts";
import { address, connected, header, message, q } from "./fixtures.ts";

test("late replies cannot cross folders, deleted ranges advance, offline does not spin",async()=>{
  let generation = 1;
  const input = {scope:{type:"inbox"},query:"",errors:new Map<string,never>(),local:false,cursors:[{address,folder:q.folder}],generation,current:()=>generation};
  let calls = 0;
  const send = async ({before}:Query) => {
    calls++;
    return before ? {messages:[header],validity:5} : {messages:[],next:8,validity:5};
  };
  const accounts = connected();
  const cache = {cached:()=>({messages:[],next:0}),savePage(){}};
  const request = (q:Query) => fetchPage(q,{send,accounts,cache});
  assert.equal((await loadPage({...input,request}))?.messages[0]?.uid,7);
  assert.equal(calls,2);
  const offline = await loadPage({...input,request:async()=>{calls++;return {error:"offline"};}});
  assert.equal(offline?.error,"offline");
  assert.equal(calls,4);
  const pending = loadPage({...input,request});
  generation++;
  assert.equal(await pending,null);
});

test("a single visible UID among 50 retains its server cursor on cold and sparse caches",async()=>{
  const accounts=connected();
  const inbox={...q,folder:"INBOX"};
  const row={...header,uid:100,account:address,folder:"INBOX",validity:5};
  for (const messages of [[row],[row,{...row,uid:5}]]) {
    const cache={cached:()=>({messages,next:0,validity:5}),savePage(){}};
    await fetchPage(inbox,{accounts,cache,send:async()=>({messages:[row],next:51,validity:5})});
    const page=localPage(inbox,{accounts,cache});
    assert.ok(!page.error);
    assert.equal(page.next,51);
    assert.deepEqual(page.messages.map(m=>m.uid),[100]);
  }
});

test("global search skips unavailable folders, deduplicates labels and supports a pending listing",()=>{
  const cursors=searchSources([
    {address,folders:[{name:"INBOX"},{name:"Work"},{name:"Root",attrs:["\\NoSelect"]},{name:"Gone",attrs:["\\NonExistent"]}]},
    {address:"second",folders:[{name:"Starred"},{name:"All",attrs:["\\All"]},{name:"Bin",attrs:["\\Trash"]}]},
    {address:"third",folders:[]},{address:"removed",folders:[],removing:true}
  ]);
  assert.deepEqual(cursors.map(c=>[c.address,c.folder]),[
    [address,"INBOX"],[address,"Work"],["second","All"],["second","Bin"],["third","INBOX"]
  ]);
});

test("global search keeps available hits, reports offline folders and cancels superseded scans",async()=>{
  let generation=1;
  const cursors=[{address,folder:"Work"},{address,folder:"Sent"},{address:"second",folder:"INBOX"}];
  const input={cursors,scope:{type:"search"},query:"text",local:false,generation,current:()=>generation,errors:new Map<string,never>()};
  const calls:string[]=[];
  const page=await loadPage({...input,request:async r=>{
    calls.push(r.folder);
    if (r.address==="second") return r.local ? {messages:[],next:0} : {error:"offline"};
    return {messages:[{...message,folder:r.folder}],next:0};
  }});
  assert.deepEqual(calls,["Work","INBOX","Sent","INBOX"]);
  assert.deepEqual(page?.messages.map(m=>m.folder),["Work","Sent"]);
  assert.deepEqual(page?.failed,[cursors[2]]);
  assert.deepEqual(page?.next,[]);
  calls.length=0;
  const pending=loadPage({...input,request:async r=>{calls.push(r.folder);return {messages:[],next:0};}});
  generation++;
  assert.equal(await pending,null);
  assert.deepEqual(calls,["Work","INBOX"]);
});
