import test from "node:test";
import assert from "node:assert/strict";
import { microsoftAuth } from "../src/backend/microsoft.ts";
import { accountManager, startup } from "../src/backend/accounts.ts";
import { synchronizer } from "../src/backend/sync.ts";
import type { Accounts } from "../src/backend/state.ts";
import { confirmedStore } from "../src/backend/store.ts";
import { address, fail } from "./fixtures.ts";

test("startup rejects waiting and subsequent calls on cache or store failure",async () => {
  for (const step of ["cache","store"]) {
    const gate = startup();
    const waiting = gate.wait();
    await gate.start(async () => {
      if (step==="cache") fail();
      await Promise.reject(new Error("store"));
    });
    await assert.rejects(waiting,/local/);
    await assert.rejects(gate.wait(),/local/);
  }
});

for (const stage of ["journal","worker","cache","secrets","finish"]) {
  test("interrupted account removal at "+stage, async () => {
    let disk:Record<string,unknown> = {accounts:[address]};
    let data = structuredClone(disk);
    let failed = false;
    const stop = (name:string) => name === stage && !failed && (failed=true);
    let secret = true, cached = true;
    const store = {
      get:async (key:string) => data[key],
      async set(key:string,value:unknown) {
        data[key] = value;
        if (stop(value && typeof value==="object" && "pendingRemoval" in value && value.pendingRemoval ? "journal" : "finish")) return false;
        disk = structuredClone(data);
        return true;
      }
    };
    const cache = {folders:()=>[],forget() { if (stop("cache")) fail(); cached=false; }};
    const secrets = {get:fail,set:fail,async delete() { if (stop("secrets")) fail(); secret=false; return true; }};
    const send = async () => { if (stop("worker")) fail(); return {folders:[]}; };
    async function boot() {
      data = structuredClone(disk);
      const accounts:Accounts = new Map();
      const manager = accountManager({store,accounts,cache,secrets,send,publish:()=>{},sync:fail});
      await manager.restore();
      return {accounts,...manager};
    }
    const first = await boot();
    assert.ok((await first.disconnect({address})).error);
    if (stage==="journal") {
      assert.ok(secret && cached && !first.accounts.get(address)?.removing);
      await first.disconnect({address});
    } else {
      assert.equal(first.accounts.get(address)?.removing,true);
      assert.equal((await synchronizer({accounts:first.accounts,cache:{folders:fail},secrets:{get:fail},send:fail,fetchPage:fail,publish:fail,notifyIncoming:fail}).sync(address)).error,"offline");
    }
    assert.equal((await boot()).accounts.size,0);
    assert.deepEqual(disk.mailRegistry,{accounts:[],pendingRemoval:null});
    assert.ok(!cached && !secret);
  });
}

test("failed Keychain write disconnects without registering an account",async()=>{
  const accounts:Accounts = new Map();
  const calls:string[] = [];
  const manager = accountManager({
    accounts,store:{get:fail,set:async()=>true},secrets:{get:fail,set:async()=>false,delete:async()=>true},
    cache:{folders:fail,forget:fail},publish(){},sync:fail,
    send:async cmd=>{calls.push(cmd.op);return {folders:[]};}
  });
  assert.equal((await manager.connect({address,password:"fake"})).error,"local");
  assert.deepEqual(calls,["login","disconnect"]);
  assert.equal(accounts.size,0);
});

test("failed removal must not be persisted by adding a different account",async()=>{
  let disk:Record<string,unknown> = {accounts:[address]};
  let memory = structuredClone(disk);
  let failNext = false;
  const removed:string[] = [];
  const store = {
    get:async (key:string)=>memory[key],
    async set(key:string,value:unknown) {
      memory[key] = value;
      if (failNext) { failNext = false; return false; }
      disk = structuredClone(memory);
      return true;
    }
  };
  async function restart() {
    memory = structuredClone(disk);
    const accounts:Accounts = new Map();
    const manager = accountManager({
      accounts,store,cache:{folders:()=>[],forget:key=>removed.push(key)},
      secrets:{get:fail,set:async()=>true,delete:async key=>{removed.push(key);return true;}},
      send:async()=>({folders:[]}),publish(){},sync:async()=>({})
    });
    await manager.restore();
    return {accounts,...manager};
  }
  const first = await restart();
  failNext = true;
  assert.equal((await first.disconnect({address})).error,"local");
  const second = "second@example.invalid";
  assert.ok(!(await first.connect({address:second,password:"fake"})).error);
  const reopened = await restart();
  assert.deepEqual(removed,[]);
  assert.deepEqual([...reopened.accounts.keys()],[address,second]);
  failNext=true;
  const third = "third@example.invalid";
  assert.equal((await reopened.connect({address:third,password:"fake"})).error,"local");
  await store.set("other",true);
  assert.deepEqual([...(await restart()).accounts.keys()],[address,second]);
  assert.deepEqual(removed,[]);
});

test("a new secret is recoverable before registration, even after failed compensation",async()=>{
  let stored:unknown, secret=false, blocked=true, interrupted:unknown;
  const store = {
    get:async (key:string)=>key==="mailRegistry"?stored:null,
    async set(_key:string,value:unknown) {
      if (blocked && secret && value && typeof value==="object" && "accounts" in value &&
          Array.isArray(value.accounts) && value.accounts.includes(address)) return false;
      stored=structuredClone(value);
      return true;
    }
  };
  async function boot() {
    const accounts:Accounts=new Map();
    const manager=accountManager({accounts,store,cache:{folders:()=>[],forget(){}},
      secrets:{get:fail,async set(){ interrupted=structuredClone(stored); secret=true; return true; },
        async delete(){ if (blocked) return false; secret=false; return true; }},
      send:async()=>({folders:[]}),publish(){},sync:async()=>({})});
    await manager.restore();
    return {accounts,...manager};
  }
  const first=await boot();
  assert.ok((await first.connect({address,password:"fake"})).error);
  assert.ok(secret);
  blocked=false;
  const failed=stored;
  for (const [snapshot,present] of [[failed,true],[interrupted,true],[interrupted,false]] as const) {
    stored=snapshot;
    secret=present;
    assert.equal((await boot()).accounts.size,0);
    assert.equal(secret,false);
  }
  assert.ok(!(await (await boot()).connect({address,password:"fake"})).error);
  assert.ok((await boot()).accounts.has(address) && secret);
});

test("unknown disconnect leaves the removal recoverable until confirmed",async()=>{
  const accounts:Accounts=new Map();
  let confirmed=false, removed=false;
  const manager=accountManager({accounts,store:{get:async k=>k==="accounts"?[address]:null,set:async()=>true},
    cache:{folders:()=>[],forget(){removed=true;}},secrets:{get:fail,set:fail,delete:async()=>true},
    send:async()=>confirmed?{folders:[]}:{error:"offline" as const,outcome:"unknown" as const},publish(){},sync:fail});
  await manager.restore();
  assert.equal((await manager.disconnect({address})).error,"removal");
  assert.ok(!removed && accounts.get(address)?.removing);
  confirmed=true;
  assert.ok(!(await manager.disconnect({address})).error);
  assert.ok(removed && !accounts.has(address));
});

test("a failed replacement restores the previous password",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let value:string|null="old";
  const accounts:Accounts=new Map();
  const manager=accountManager({accounts,store:{get:async k=>k==="accounts"?[address]:null,set:fail},
    cache:{folders:()=>[],forget:fail},secrets:{get:async()=>value,delete:fail,
      async set(_key,password){value=password==="old"?password:null;return !!value;}},
    send:async()=>({folders:[]}),publish(){},sync:fail});
  await manager.restore();
  assert.equal((await manager.connect({address,password:"new"})).error,"alreadyConnected");
  assert.equal(value,"old");
  assert.equal((await manager.connect({address,password:"new",replace:true})).error,"local");
  assert.equal(value,"old");
  assert.ok(accounts.has(address));
});

test("a corrupt folder listing does not block the next account",async()=>{
  const accounts:Accounts=new Map();
  const second="other@example.invalid";
  const manager=accountManager({accounts,store:{get:async k=>k==="accounts"?[address,second]:null,set:fail},
    cache:{folders:key=>key===address?fail():[{name:"Work"}],forget:fail},
    secrets:{get:fail,set:fail,delete:fail},send:fail,publish:fail,sync:fail});
  await manager.restore();
  assert.deepEqual(accounts.get(address)?.folders,[]);
  assert.equal(accounts.get(second)?.folders[0]?.name,"Work");
});

test("a pending preferences flush cannot persist rejected widths on restart",async()=>{
  let disk:Record<string,unknown>={appearance:{theme:"dark",list:320}};
  let memory=structuredClone(disk);
  const store=confirmedStore({
    get:async key=>memory[key],
    async set(key,value) {
      memory[key]=value;
      if (key==="appearance") return false;
      disk=structuredClone(memory);
      return true;
    }
  });
  const result=await Promise.all([store.set("appearance",{theme:"dark"}),store.set("preferences",{theme:"light"})]);
  assert.deepEqual(result,[false,true]);
  memory=structuredClone(disk);
  assert.deepEqual(await store.get("appearance"),{theme:"dark",list:320});
});

const outlook={address:"test@outlook.com",clientId:"b56fe288-647e-4786-bb58-5aaaf02f58a6"};
const device={device_code:"private",user_code:"EXAMPLE",expires_in:900,interval:5};

test("late Microsoft code for an old form cannot replace a newer login",async()=>{
  const early=Promise.withResolvers<Response>();
  const next=Promise.withResolvers<Response>();
  const requests=[early.promise,next.promise,Promise.resolve(Response.json({access_token:"access",refresh_token:"rt",expires_in:3600}))];
  let now=0;
  let connected="";
  const auth=microsoftAuth({get:fail,set:fail},async credentials=>{
    assert.equal(credentials.replace,true);
    connected=credentials.address;
    return {};
  },async()=>requests.shift() ?? fail(),()=>now);
  const old=auth.start(outlook);
  const newer=auth.start({...outlook,address:"b@hotmail.com",replace:true});
  next.resolve(Response.json(device));
  const flow=await newer;
  if (flow.error) return assert.fail(flow.error);
  early.resolve(Response.json({...device,device_code:"old"}));
  assert.equal((await old).error,"microsoft");
  now=6000;
  assert.ok(!(await auth.finish({id:flow.id})).error);
  assert.equal(connected,"b@hotmail.com");
});

test("device sign-in keeps the original addition or replacement intent",async()=>{
  for (const replace of [false,true]) {
    const results=[device,{access_token:"access",refresh_token:"refresh",expires_in:3600}];
    let now=0;
    let intent:boolean|undefined;
    const auth=microsoftAuth({get:fail,set:fail},async credentials=>{
      intent=credentials.replace;
      return {};
    },async()=>Response.json(results.shift()),()=>now);
    const start=await auth.start({...outlook,replace});
    if (start.error) return assert.fail(start.error);
    now=6000;
    await auth.finish({id:start.id});
    assert.equal(intent,replace);
  }
});

test("Microsoft exchanges a single-use device code, persists only the refresh credential and rotates it on demand",async()=>{
  let now=0;
  let saved:string|null=null;
  const secrets={get:async()=>saved,set:async(key:string,value:string)=>{
    assert.equal(key,outlook.address);
    saved=value;
    return true;
  },delete:fail};
  const manager=accountManager({
    accounts:new Map(),store:{get:fail,set:async()=>true},secrets,
    cache:{folders:fail,forget:fail},publish(){},sync:async()=>({}),
    send:async command=>{
      assert.deepEqual(command,{op:"login",address:outlook.address,password:"access"});
      return {folders:[]};
    }
  });
  const calls:URLSearchParams[]=[];
  const responses=[device,{error:"authorization_pending"},{error:"slow_down"},
    {access_token:"access",refresh_token:"first",expires_in:3600},
    {access_token:"renewed",refresh_token:"second",expires_in:3600},
    {error:"invalid_grant"}];
  const auth=microsoftAuth(secrets,manager.connect,async(url,init)=>{
    assert.equal(url,"https://login.microsoftonline.com/consumers/oauth2/v2.0/"+(calls.length?"token":"devicecode"));
    assert.equal(init?.method,"POST");
    const params=new URLSearchParams(String(init?.body));
    assert.equal(params.get("client_id"),outlook.clientId);
    calls.push(params);
    const data=responses.shift();
    assert.ok(data);
    return Response.json(data,{status:"error" in data?400:200});
  },()=>now);
  const started=await auth.start(outlook);
  if (started.error) return assert.fail(started.error);
  const {id}=started;
  assert.deepEqual(started,{id,code:"EXAMPLE"});
  assert.match(calls[0]?.get("scope") ?? "",/offline_access .*IMAP\.AccessAsUser\.All .*SMTP\.Send/);
  assert.equal((await auth.finish({id:"unrelated"})).error,"microsoft");
  for (const time of [0,5000,10000,15000]) {
    now=time;
    assert.deepEqual(await auth.finish({id}),{pending:true});
  }
  assert.equal(calls.length,3);
  assert.equal(calls[1]?.get("device_code"),"private");
  assert.equal(saved,null);
  now=20000;
  assert.equal((await auth.finish({id})).error,undefined);
  assert.equal((await auth.finish({id})).error,"microsoft");
  assert.deepEqual(JSON.parse(await secrets.get() ?? "null"),{clientId:outlook.clientId,refreshToken:"first"});
  assert.equal(await auth.get(outlook.address),"access");
  now+=3600000;
  assert.deepEqual(await Promise.all([auth.get(outlook.address),auth.get(outlook.address)]),["renewed","renewed"]);
  assert.equal(calls.length,5);
  assert.equal(calls[4]?.get("refresh_token"),"first");
  assert.deepEqual(JSON.parse(await secrets.get() ?? "null"),{clientId:outlook.clientId,refreshToken:"second"});
  auth.forget(outlook.address);
  assert.equal(await auth.get(outlook.address),null);
  assert.equal(calls[5]?.get("refresh_token"),"second");
});

test("Microsoft rejects expired codes, missing refresh tokens, invalid domains and client IDs",async()=>{
  let now=0;
  const secrets={get:async()=>"app-password",set:fail};
  const auth=microsoftAuth(secrets,fail,async url=>Response.json(String(url).endsWith("devicecode")?
    device:{access_token:"incomplete",expires_in:3600}),()=>now);
  assert.equal(await auth.get("test@ya.ru"),"app-password");
  assert.equal((await auth.start({...outlook,address:"test@bing.com"})).error,"provider");
  assert.equal((await auth.start({...outlook,clientId:""})).error,"clientId");
  const expired=await auth.start(outlook);
  if (expired.error) return assert.fail(expired.error);
  now=900000;
  assert.equal((await auth.finish(expired)).error,"microsoft");
  const missing=await auth.start(outlook);
  if (missing.error) return assert.fail(missing.error);
  now+=5000;
  assert.equal((await auth.finish(missing)).error,"microsoft");
  const offline=microsoftAuth(secrets,fail,async()=>{throw new Error("offline");});
  assert.equal((await offline.start(outlook)).error,"network");
});
