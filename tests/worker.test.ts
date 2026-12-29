import test from "node:test";
import assert from "node:assert/strict";
import { transport } from "../src/backend/worker.ts";
import { address, fail } from "./fixtures.ts";

test("transport bounds startup, ignores late replies and settles lost writes",async () => {
  const never = () => new Promise<never>(()=>{});
  const hung = transport(never,()=>{},{startupMs:10});
  assert.equal((await hung({op:"folders",address})).error,"offline");
  let previous:(value:unknown)=>void = fail, sessionNumber = 0;
  const send = transport(async (_,receive,stop) => {
    sessionNumber++;
    return async cmd => {
      if (sessionNumber===1) { previous=receive; stop(); return; }
      previous({serial:cmd.serial,error:"stale"});
      if (cmd.address==="other") receive({serial:cmd.serial,folders:[]});
    };
  },()=>{},{requestMs:25});
  assert.equal((await send({op:"submit",address,to:address,subject:"",body:"test",replyID:"",password:"unused",files:[]})).error,"offline");
  const pending = send({op:"folders",address});
  assert.ok(!(await send({op:"folders",address:"other"})).error);
  assert.equal((await pending).error,"offline");
});

test("a slow read never aborts concurrent SMTP and a real disconnect settles both accounts",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let reply:(data:unknown)=>void = fail;
  let disconnect:()=>void = fail;
  let stops = 0;
  const send = transport(async (_,receive,stop)=>{
    reply=receive;
    disconnect=stop;
    return async()=>{};
  },()=>{stops++;},{requestMs:100});
  const read = {op:"read",address,uid:7,validity:5,folder:"INBOX"} as const;
  const submit = {op:"submit" as const,address:"other",to:address,subject:"",body:"test",replyID:"",password:"unused",files:[]};
  const slow = send(read);
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(60);
  const delivery = send(submit);
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(50);
  assert.equal((await slow).error,"offline");
  assert.equal(stops,0);
  reply({serial:1,text:"late",attachments:[]});
  reply({serial:2});
  assert.ok(!(await delivery).error);
  const closing = send({op:"disconnect",address});
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(60);
  const parallel = send(submit);
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(50);
  assert.deepEqual(await closing,{error:"offline",outcome:"unknown"});
  reply({serial:3});
  reply({serial:4});
  assert.ok(!(await parallel).error);
  const reads = [send(read),send(submit)];
  await new Promise(resolve=>setImmediate(resolve));
  disconnect();
  assert.deepEqual((await Promise.all(reads)).map(r=>r.error),["offline","offline"]);
  assert.equal(stops,1);
  assert.ok(!(await send({op:"disconnect",address})).error);
});
