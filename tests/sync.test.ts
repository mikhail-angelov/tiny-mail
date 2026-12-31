import test from "node:test";
import assert from "node:assert/strict";
import { synchronizer } from "../src/backend/sync.ts";
import type { Page } from "../src/shared/contract.ts";
import { address, fail } from "./fixtures.ts";

test("coalesce pushes and preserve pending LIST",async () => {
  const a = {connected:true,attempt:0,folders:[]};
  const page = Promise.withResolvers<Page>();
  const done = Promise.withResolvers<void>();
  const calls:string[] = [];
  const {sync} = synchronizer({accounts:new Map([[address,a]]),cache:{folders:fail},secrets:{get:fail},
    send:async cmd=>{calls.push(cmd.op);return {folders:[]};},
    fetchPage:()=>{calls.push("page");return page.promise;},publish(changed){if (changed && calls.length>1) done.resolve();},notifyIncoming(){}});
  const first = sync(address);
  await sync(address,{relist:true});
  await sync(address);
  page.resolve({messages:[],next:0,validity:5});
  await first;
  await done.promise;
  assert.deepEqual(calls,["page","folders","page"]);
});

for (const error of ["login","keychain"]) test(error+" stops automatic credential retries",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let gets=0;
  const accounts = new Map([[address,{attempt:0,folders:[]}]]);
  const {sync,event} = synchronizer({
    accounts,cache:{folders:()=>[]},secrets:{get:async()=>{gets++;if (error==="keychain") throw new Error("denied");return null;}},
    send:fail,fetchPage:async()=>({messages:[],next:0,validity:1}),publish(){},notifyIncoming:fail
  });
  assert.equal((await sync(address)).error,error);
  event({event:"stopped"});
  t.mock.timers.tick(600000);
  assert.equal(gets,1);
  assert.ok(!(await sync(address,{login:{folders:[],idle:true}})).error);
});

test("offline invalidates a delayed inbox and coalesces recovery before removal",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const a={connected:true,idle:true,attempt:0,folders:[],removing:false};
  const page=Promise.withResolvers<Page>();
  let logins=0;
  const {sync,event}=synchronizer({
    accounts:new Map([[address,a]]),secrets:{get:async()=>"fake"},cache:{folders:()=>[]},
    send:async()=>{logins++;return {folders:[],idle:true};},
    fetchPage:()=>page.promise,publish(){},notifyIncoming:fail
  });
  const first=sync(address);
  event({event:"offline",account:address});
  page.resolve({messages:[],next:0,validity:1,idle:true});
  assert.equal((await first).error,"offline");
  assert.ok(!a.connected && !a.idle);
  event({event:"change",account:address});
  t.mock.timers.tick(350);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(logins,1);
  assert.ok(a.connected && a.idle);
  a.removing=true;
  event({event:"stopped"});
  t.mock.timers.tick(10000);
  assert.equal(logins,1);
});
