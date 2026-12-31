import { createBackend } from "../src/backend/backend.ts";
import { drafts as draftSessions } from "../src/backend/drafts.ts";
import { submissions } from "../src/backend/submit.ts";
import { draftStore, openDraftStore } from "../src/backend/draft-store.ts";
import { Database } from "tjs:sqlite";
import { createCache, openCache } from "../src/backend/cache.ts";
import { address, connected, fail, header } from "./fixtures.ts";
import { worker } from "../src/backend/worker.ts";

function assert(ok:unknown):asserts ok {
  if (!ok) throw new Error("assertion failed");
}

async function storage(dir:string) {
  const db = new Database(dir+"/mail.sqlite");
  db.exec(`CREATE TABLE bodies(account TEXT, folder TEXT, uid INTEGER, validity INTEGER,
    used INTEGER, content TEXT, size INTEGER, PRIMARY KEY(account,folder,uid));
    INSERT INTO bodies VALUES('local','INBOX',42,7,0,'legacy',6);`);
  db.close();
  const first = await openCache(dir);
  const old = {address:"local",folder:"INBOX",uid:42,validity:7};
  try {
    assert(first.body(old)?.legacy===1);
    first.folders("local",[{name:"INBOX"}]);
  } finally { first.close(); }
  const reopened = await openCache(dir);
  try {
    const body = reopened.body(old);
    assert(body?.legacy===1 && body.text==="legacy");
    assert(reopened.folders("local")[0]?.name==="INBOX");
  } finally { reopened.close(); }
}

function isolatedCaches() {
  const db = new Database(":memory:");
  const cache = createCache(db);
  const other = createCache(new Database(":memory:"));
  try {
    const q = {address:"local",folder:"INBOX",uid:42,validity:7,query:"",filter:""} as const;
    cache.body(q,{text:"first"});
    other.body(q,{text:"second"});
    assert(cache.body(q)?.text==="first" && other.body(q)?.text==="second");
    cache.folders("local",[{name:"INBOX"}]);
    cache.savePage(q,{validity:7,next:0,messages:[{...header,folder:q.folder,uid:q.uid,validity:q.validity,account:q.address}]});
    assert(!other.folders(q.address).length);
    const empty = other.cached(q);
    assert(!empty.error && !empty.messages.length);
    cache.changed(q,false);
    function cached() {
      const result = cache.cached(q);
      assert(!result.error);
      return result.messages;
    }
    assert(cached()[0]?.unread===false);
    assert(cache.cached({...q,validity:8}).error==="expired");
    db.exec("CREATE TRIGGER blocked BEFORE DELETE ON bodies BEGIN SELECT RAISE(ABORT,'blocked'); END;");
    for (const remove of [()=>cache.forget("local"),()=>cache.changed(q)]) {
      let failed = false;
      try { remove(); } catch { failed = true; }
      assert(failed && cache.folders("local").length && cached().length && cache.body(q));
    }
    db.exec("DROP TRIGGER blocked");
    cache.savePage({...q,query:"other"},{validity:7,next:0,messages:[]});
    cache.savePage(q,{validity:7,next:43,messages:[]});
    assert(cache.body(q)?.text==="first");
    cache.savePage(q,{validity:7,next:41,messages:[]});
    assert(!cache.body(q) && !cached().length);
    cache.body(q,{text:"reused"});
    cache.savePage(q,{validity:8,next:0,messages:[]});
    assert(!cache.body(q) && !cached().length);
    cache.forget("local");
    assert(!cache.folders("local").length);
    assert(other.body(q)?.text==="second");
  } finally {
    cache.close();
    other.close();
  }
}

async function localBridge(dir:string) {
  const exe=dir+"/mail-sync";
  const script='#!/bin/sh\nexec "$PWD/.build/bridge-test" -test.run=^TestLocalBridge$ "$1"\n';
  await tjs.writeFile(exe,new TextEncoder().encode(script));
  await tjs.chmod(exe,0o700);
  const totals:number[]=[];
  const request=worker({paths:async()=>({executables:dir})},event=>{
    if (event.event==="counts") {
      const inbox=event.folders.find(f=>f.name==="INBOX");
      if (inbox?.unseen!==undefined) totals.push(inbox.unseen);
    }
  });
  const address="test", folder="INBOX";
  const listing=await request({op:"login",address,password:"local"});
  assert(!listing.error && listing.folders.some(f=>f.name===folder));
  const page=await request({op:"page",address,folder,filter:"",query:"",limit:50,validity:0,known:[]});
  assert(!page.error && page.messages[0]?.subject==="Bridge");
  const search=(query:string)=>request({op:"page",address,folder,filter:"",query,limit:50,validity:0,known:[]});
  const match=await search("hello");
  assert(!match.error && match.messages[0]?.subject==="Bridge" && !match.messages[0].preview);
  const miss=await search("absent-text");
  assert(!miss.error && miss.messages.length===0);
  const body=await request({op:"read",address,folder,uid:page.messages[0].uid,validity:page.validity});
  assert(!body.error && body.text.trim()==="hello");
  assert(totals.at(-1)===1);
  const seen=await request({op:"seen",address,folder,uid:page.messages[0].uid,validity:page.validity,unread:false});
  assert(!seen.error && totals.at(-1)===0);
  assert(!(await request({op:"disconnect",address})).error);
}

async function brokenSocket(dir:string) {
  // A real pipe peer exits after receiving a command, without acknowledging it.
  const exe = dir+"/mail-sync";
  const script = `#!${tjs.exePath} run
const peer = await tjs.connect("pipe",tjs.args.at(-1));
await (await peer.opened).readable.getReader().read();
await tjs.writeFile(${JSON.stringify(dir+"/received")},new Uint8Array([1]));
tjs.exit(0);
`;
  await tjs.writeFile(exe,new TextEncoder().encode(script));
  await tjs.chmod(exe,0o700);
  let stops = 0;
  const request = worker({paths:async()=>({executables:dir})},event=>{
    if (event.event==="stopped") stops++;
  });
  const result = await request({op:"folders",address:"test@invalid"});
  assert(result.error==="offline" && stops===1);
  assert((await tjs.readFile(dir+"/received")).length===1);
}

async function failedDeliveryRecord(dir:string) {
  const db=new Database(dir+"/drafts.sqlite");
  const store=draftStore(db);
  const draftFiles=draftSessions(fail);
  const draft=draftFiles.beginDraft();
  const letter={draft,address,to:address,subject:"receipt",body:"test",replyID:""};
  const input={...letter,fileIDs:[],forward:null};
  store.save({...letter,attachments:[],includeOriginal:false,forwardSource:null});
  db.exec(`CREATE TRIGGER fail_confirmation BEFORE UPDATE OF delivery ON drafts
    WHEN NEW.delivery='sent' BEGIN SELECT RAISE(ABORT,'write failure'); END`);
  let attempts=0;
  const dependencies={
    accounts:connected(),draftFiles,secrets:{get:async()=>"fake"},
    manager:{beginSubmit:()=>true,endSubmit(){}},
    send:async()=>{attempts++;return {};}
  };
  const sent=await submissions({...dependencies,store})(input,fail);
  assert(!sent.error && sent.cleanupFailed && attempts===1);
  store.close();

  const reopened=await openDraftStore(dir);
  const restored=draftSessions(fail);
  assert(reopened.read(draft).uncertain);
  restored.resume(draft);
  const retry=submissions({...dependencies,draftFiles:restored,store:reopened});
  assert((await retry(input,fail)).error==="submission" && attempts===1);
  reopened.close();
}

async function socket() {
  const app = {paths:async()=>({executables:tjs.cwd+"/executables"})};
  const request = worker(app,()=>{});
  const address = "test@invalid";
  const bad = await request({op:"read",address,uid:-1,folder:"INBOX",validity:1});
  assert(bad.error==="invalid");
  assert((await request({op:"login",address,password:"unused"})).error==="provider");
  assert(!(await request({op:"disconnect",address})).error);
}

const dir = await tjs.makeTempDir(tjs.tmpDir+"/mail-test-XXXXXX");
try {
  isolatedCaches();
  await storage(dir);
  const legacy=new Database(dir+"/drafts.sqlite");
  legacy.exec("CREATE TABLE drafts(draft TEXT PRIMARY KEY, address TEXT NOT NULL, updated INTEGER NOT NULL, content TEXT NOT NULL)");
  legacy.close();
  const drafts=await openDraftStore(dir);
  const item={draft:"first",address:"one",to:"recipient",subject:"a",body:"x",replyID:"",forwardSource:null,includeOriginal:false,attachments:["notes.txt"]};
  drafts.save(item);
  drafts.save({...item,body:"edited"});
  drafts.save({...item,draft:"second",address:"two"});
  drafts.close();
  const restored=await openDraftStore(dir);
  assert(restored.read("first").body==="edited" && restored.list().length===2);
  restored.forget("one");
  assert(restored.count(()=>true)===1 && restored.count(()=>false)===0);
  assert(restored.list().length===1 && restored.read("second").attachments[0]==="notes.txt");
  const attempt={...item,draft:"second",address:"two",forward:null,fileIDs:[]};
  assert(restored.beginAttempt(attempt)==="started");
  restored.close();
  const afterLoss=await openDraftStore(dir);
  assert(afterLoss.list()[0]?.uncertain && afterLoss.read("second").uncertain);
  afterLoss.save({...attempt,uncertain:false});
  assert(afterLoss.beginAttempt(attempt)==="blocked");
  assert(afterLoss.beginAttempt({...attempt,retry:true})==="retry");
  afterLoss.finishAttempt("second","sent");
  assert(!afterLoss.list().length);
  afterLoss.close();
  const afterCleanupFailure=await openDraftStore(dir);
  assert(!afterCleanupFailure.list().length);
  afterCleanupFailure.save(item);
  assert(afterCleanupFailure.beginAttempt({...item,forward:null,fileIDs:[]})==="started");
  afterCleanupFailure.finishAttempt("first","rejected");
  assert(!afterCleanupFailure.read("first").uncertain);
  afterCleanupFailure.remove("first");
  assert(!afterCleanupFailure.list().length);
  afterCleanupFailure.close();
  await failedDeliveryRecord(dir);
  await socket();
  await brokenSocket(dir);
  await localBridge(dir);
  const {init,commands:api}=createBackend({openCache,createWorker:worker});
  const pending = Promise.allSettled([api.status(),api.notifications({enable:false})]);
  await init({
    info:async()=>({version:"test"}),
    paths:async()=>({data:dir+"/data",cache:dir+"/startup",logs:dir,executables:null}),
    menu:{set(){}},win:{open(){},close(){}},badge:()=>true,setHideOnClose(){},
    store:{get:fail,set:fail},
    secrets:{get:fail,set:fail,delete:fail},
    dialog:{openFiles:fail,saveFile:fail,confirm:fail},
    permissions:{check:fail,request:fail},shell:{open:fail},
    push:fail,setTitle:fail,show:fail,notify:fail
  });
  const result = await pending;
  const startupLog=new TextDecoder().decode(await tjs.readFile(dir+"/events.log"));
  assert(startupLog.includes('"operation":"startup","status":"exception"'));
  assert(result.every(r=>r.status==="rejected" && r.reason.message==="local"));
  console.log("Isolated in-memory SQLite, file migration, reopen, rollback, helper socket and loopback IMAP OK");
} finally {
  await tjs.remove(dir);
}
