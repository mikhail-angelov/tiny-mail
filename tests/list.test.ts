import test from "node:test";
import assert from "node:assert/strict";
import { accountUpdate } from "../src/frontend/services/context.ts";
import { MessageList, mergeChunks } from "../src/frontend/services/list.ts";
import { address, message, q, source } from "./fixtures.ts";

test("range and command selection stay scoped to the current loaded messages",()=>{
  const model=new MessageList();
  const messages=[9,8,7,6].map(uid=>({...message,uid}));
  const page={cursors:[q],sources:[q],next:[],messages};
  model.install(page);
  model.select({...source,uid:8});
  model.range({...source,uid:6});
  assert.deepEqual(model.chosen.map(m=>m.uid),[8,7,6]);
  model.toggle(source);
  assert.deepEqual(model.chosen.map(m=>m.uid),[8,6]);
  model.install({...page,messages:messages.slice(0,2)});
  assert.deepEqual(model.chosen.map(m=>m.uid),[8]);
  model.begin(false);
  assert.equal(model.chosen.length,0);
});

test("selection follows flags, mailbox generations and page eviction", () => {
  const list = new MessageList();
  const page = (uid:number,unread:boolean,validity=5) => ({cursors:[q],next:[],sources:[{...q,validity}],messages:[{...message,uid,unread,validity}]});
  list.install(page(7,true));
  list.select(source);
  list.install(page(7,false),true);
  assert.equal(list.selected?.unread,false);
  list.install(page(7,true,6),true);
  assert.equal(list.selection,null);
  const first = list.messages[0];
  assert.ok(first);
  list.select(first);
  for (let i=6;i>=4;i--) list.extend(page(i,true,6),false);
  assert.equal(list.selection,null);
  assert.equal(list.start,1);
  const old = list.begin(true);
  assert.notEqual(list.begin(false),old);
  assert.deepEqual(list.messages,[]);
});

test("merged cursor does not skip unconsumed source or drop offline retry", () => {
  const offline = {...q,address:"offline"};
  const cursors = [q,offline];
  const page = mergeChunks(cursors,[
    {cursor:q,messages:Array.from({length:51},(_,i)=>({...message,uid:100-i})),data:{validity:5}},
    {cursor:offline,data:{},messages:[],retry:true}
  ]);
  assert.equal(page.next[0]?.before,51);
  assert.equal(page.next[1],cursors[1]);
});

test("backscroll discards an incompatible older window on shifted UID boundaries",()=>{
  for (const [uid,validity] of [[11,5],[9,5],[10,6]] as const) {
    const list = new MessageList();
    const page = (uid:number,validity=5) => ({messages:[{...message,uid,validity}],
      sources:[{address,folder:q.folder,validity}],cursors:[{address,folder:q.folder}],next:[{address,folder:q.folder,before:uid,validity}]});
    for (let i=10;i>6;i--) list.extend(page(i),false);
    list.extend(page(uid,validity),true);
    assert.deepEqual(list.messages.map(m=>m.uid),[uid]);
    list.extend(page(uid-1,validity),false);
    assert.deepEqual(list.messages.map(m=>m.uid),[uid,uid-1]);
  }
});

test("deep refresh removes only verified missing UIDs and preserves the adjacent page",()=>{
  const list = new MessageList();
  const items = Array.from({length:100},(_,i)=>({...message,uid:100-i}));
  const first = {cursors:[q],sources:[q],next:[{...q,before:51}],messages:items.slice(0,50)};
  list.install(first);
  list.extend({...first,next:[],messages:items.slice(50)},false);
  list.select({...message,uid:60});
  list.install({...first,messages:items.slice(0,10)},true);
  assert.equal(list.messages.length,100);
  const messages = items.slice(0,51).filter(m=>m.uid!==61);
  list.install({...first,messages,next:[{...q,before:50}],
    ranges:[{...q,next:50,uids:messages.map(m=>m.uid)}]},true);
  assert.equal(list.selected?.uid,60);
  assert.deepEqual(list.messages,items.filter(m=>m.uid!==61));
  list.install({...first,messages:[],next:[],ranges:[{...q,next:0,uids:[]}]},true);
  assert.equal(list.selection,null);
  assert.deepEqual(list.messages,[]);
});

test("removing the scoped mailbox clears selection and returns to inbox",()=>{
  const scope={type:"folder",title:"Work",address,folder:"Work"};
  const result=accountUpdate(scope,"",[{address,folders:[]}],{accounts:[]});
  assert.ok(result.missing && result.reload && !result.keep);
});
