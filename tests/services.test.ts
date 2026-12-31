import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { AccountInfo, Appearance, Body, Change, DraftFile, Preferences, SavedDraft, Update } from "../src/shared/contract.ts";
import { watchAccounts } from "../src/frontend/services/accounts.ts";
import { createAppearance } from "../src/frontend/services/appearance.ts";
import { createMail, folderCount, sidebarCounts } from "../src/frontend/services/mail.ts";
import { createDrafts } from "../src/frontend/services/drafts.ts";
import { createSettings } from "../src/frontend/services/settings.ts";
import { address, message, q, source, fail } from "./fixtures.ts";

test("sidebar totals follow the actual mail sources, ignoring duplicate labels and removed accounts",()=>{
  const counts=sidebarCounts([
    {address,folders:[{name:"INBOX",unseen:87,flagged:3},{name:"Drafts",total:4,unseen:0},
      {name:"All",attrs:["\\All"],unseen:99},{name:"Starred",attrs:["\\Flagged"],total:10}]},
    {address:"second@example.invalid",folders:[{name:"INBOX",unseen:12,flagged:4},{name:"Черновики",total:1}]},
    {address:"removed@example.invalid",removing:true,folders:[{name:"INBOX",unseen:9,flagged:1}]}
  ]);
  assert.equal(counts.inbox,99);
  assert.equal(counts.unread,99);
  assert.equal(counts.flagged,7);
  assert.equal(counts.drafts,5);
  assert.equal(folderCount({name:"Starred",attrs:["\\Flagged"],total:10,unseen:1}),10);
});

function mailbox(autoRead:()=>boolean|undefined=()=>true) {
  const writes:Change[]=[];
  const viewport={top:0,capacity:10};
  const api:Parameters<typeof createMail>[0]["api"]={
    read:async()=>({text:"body"}),
    change:async change=>{
      writes.push(change);
      return {outcome:"confirmed",needsRefresh:false};
    },
    page:async()=>({messages:[],next:0}),
    changeMany:fail,markFolderRead:fail,refresh:fail,attachment:fail,link:fail
  };
  const mail=createMail({api,viewport,autoRead,notify:()=>{}});
  mail.accounts.value=[{address,folders:[{name:q.folder},{name:"Trash"}]}];
  mail.model.install({cursors:[q],sources:[q],next:[],messages:[message]});
  return {...mail,api,writes,viewport};
}

test("only the current successfully opened message is marked read",async()=>{
  const {model,reader,api,writes}=mailbox();
  const next={...message,uid:8};
  model.install({cursors:[q],sources:[q],next:[],messages:[message,next]});
  const late=Promise.withResolvers<Body>();
  api.read=async m=>m.uid===message.uid?late.promise:{text:"latest"};
  const first=reader.openMessage(message);
  await reader.openMessage(next);
  late.resolve({text:"obsolete"});
  await first;
  assert.equal(reader.body?.text,"latest");
  assert.deepEqual(writes,[{source:{...source,uid:8},unread:false}]);
  assert.equal(model.selected?.unread,false);
  api.read=async()=>({error:"offline"});
  await reader.openMessage(message);
  assert.equal(writes.length,1);
});

test("trash opens the next unread message and marks only its loaded body before the undo timer",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {model,reader,api,writes}=mailbox();
  const next={...message,uid:6};
  model.install({cursors:[q],sources:[q],next:[],messages:[message,next]});
  model.select(message);
  const pending=Promise.withResolvers<Body>();
  api.read=()=>pending.promise;
  reader.actions.change("trash");
  assert.equal(model.selected?.uid,6);
  assert.deepEqual(writes,[]);
  pending.resolve({text:"next"});
  await setImmediate();
  assert.equal(reader.body?.text,"next");
  assert.deepEqual(writes,[{source:{...source,uid:6},unread:false}]);
  assert.equal(model.selected?.unread,false);
  reader.reconcile();
  assert.equal(writes.length,1);
});

test("leaving the automatic selection before the body arrives never marks it read",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {model,reader,api,writes}=mailbox();
  const next={...message,uid:6};
  const last={...message,uid:5,unread:false};
  model.install({cursors:[q],sources:[q],next:[],messages:[message,next,last]});
  model.select(message);
  const pending=Promise.withResolvers<Body>();
  api.read=async m=>m.uid===6?pending.promise:{text:"last"};
  reader.actions.change("trash");
  await reader.openMessage(last);
  pending.resolve({text:"obsolete"});
  await setImmediate();
  assert.equal(reader.body?.text,"last");
  assert.deepEqual(writes,[]);
});

test("a hidden preview waits until visible, and cannot undo a later manual unread",async()=>{
  let enabled:boolean|undefined=undefined;
  const {reader,writes,model}=mailbox(()=>enabled);
  await reader.openMessage(message);
  assert.equal(writes.length,0);
  enabled=true;
  reader.resumeRead();
  await setImmediate();
  assert.equal(model.selected?.unread,false);
  reader.actions.change("seen");
  await setImmediate();
  reader.resumeRead();
  assert.equal(model.selected?.unread,true);
  assert.deepEqual(writes.map(c=>c.unread),[false,true]);
});

test("undo cancels the deferred server move, expiry commits it once",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {model,reader,writes,viewport}=mailbox();
  viewport.top=40;
  model.install({cursors:[q],sources:[q],next:[],messages:[{...message,unread:false}]});
  model.select(message);
  const {change,undo}=reader.actions;
  change("trash");
  assert.equal(model.messages.length,0);
  t.mock.timers.tick(7999);
  undo();
  t.mock.timers.tick(1);
  assert.deepEqual(writes,[]);
  assert.equal(model.selected?.uid,message.uid);
  change("trash");
  t.mock.timers.tick(8000);
  await setImmediate();
  undo();
  assert.deepEqual(writes,[{source,destination:"Trash"}]);
  assert.equal(model.messages.length,0);
});

test("unified inbox keeps the same screen row across two deletes, sync and new mail",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {api,accounts,model,pages,reader,viewport,update}=mailbox(()=>false);
  const other="second@example.invalid";
  const folders=[{name:"INBOX"},{name:"Trash"}];
  accounts.value=[{address,folders},{address:other,folders}];
  const rows=Array.from({length:40},(_,i)=>({...message,folder:"INBOX",account:i%2?other:address,uid:100-i,date:100-i}));
  api.page=async q=>({messages:rows.filter(m=>m.account===q.address),validity:5,next:0});
  api.change=async ({source})=>{
    rows.splice(rows.findIndex(m=>m.uid===source.uid),1);
    update({accounts:accounts.value,changed:source.account});
    return {outcome:"confirmed",needsRefresh:false};
  };
  await pages.reset(false,true);
  viewport.top=5.25;
  assert.ok(rows[5]);
  await reader.openMessage(rows[5]);
  reader.actions.change("trash");
  reader.actions.change("trash");
  await setImmediate();
  const stable=()=>{
    assert.equal(model.selected?.uid,93);
    assert.ok(model.selected);
    assert.equal(model.messages.indexOf(model.selected)-viewport.top,-0.25);
  };
  stable();
  for (let i=0;i<2;i++) {
    update({accounts:accounts.value,changed:address});
    await setImmediate();
    stable();
    reader.actions.commit();
    await setImmediate();
    stable();
  }
  assert.ok(rows[0]);
  rows.unshift({...rows[0],uid:101,date:101});
  update({accounts:accounts.value,changed:other});
  await setImmediate();
  stable();
});

test("inbox sync preserves a visible cursor when rows above change or the cursor itself disappears",async()=>{
  const {api,model,pages,reader,viewport}=mailbox(()=>false);
  const rows=Array.from({length:40},(_,i)=>({...message,folder:"INBOX",uid:100-i,date:100-i}));
  api.page=async()=>({messages:rows,validity:5,next:0});
  await pages.reset(false,true);
  viewport.top=4.5;
  assert.ok(rows[9]);
  await reader.openMessage(rows[9]);
  rows.splice(7,1);
  await pages.reset(true,true);
  assert.equal(model.selected?.uid,91);
  assert.equal(viewport.top,3.5);
  rows.splice(8,1);
  await pages.reset(true,true);
  assert.equal(model.selected?.uid,90);
  assert.equal(viewport.top,3.5);
});

test("a move needing reconciliation never clears the list or reopens the first message",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {api,model,pages,reader,viewport}=mailbox(()=>false);
  const rows=Array.from({length:30},(_,i)=>({...message,folder:"INBOX",uid:100-i,date:100-i}));
  const opened:number[]=[];
  api.read=async m=>{opened.push(m.uid);return {text:String(m.uid)};};
  api.page=async()=>({messages:rows,validity:5,next:0});
  api.change=async()=>{
    rows.splice(10,1);
    return {outcome:"confirmed",needsRefresh:true};
  };
  await pages.reset(false,true);
  viewport.top=6.5;
  assert.ok(rows[10]);
  await reader.openMessage(rows[10]);
  opened.length=0;
  reader.actions.change("trash");
  reader.actions.commit();
  await setImmediate();
  assert.deepEqual(opened,[89]);
  assert.equal(model.selected?.uid,89);
  assert.equal(viewport.top,6.5);
});

test("new mail pushing the cursor past the page boundary keeps the current message",async()=>{
  const {api,model,pages,reader,viewport}=mailbox(()=>false);
  let newest=50;
  api.page=async()=>({messages:Array.from({length:50},(_,i)=>({...message,folder:"INBOX",uid:newest-i,date:newest-i})),
    validity:5,next:newest>50?newest-49:0});
  await pages.reset(false,true);
  viewport.top=40;
  const last=model.messages.at(-1);
  assert.ok(last);
  await reader.openMessage(last);
  newest++;
  await pages.reset(true,true);
  assert.ok(model.selected);
  assert.equal(model.selected.uid,1);
  assert.equal(model.messages.indexOf(model.selected)-viewport.top,9);
});

test("refresh preserves an anchor partway through a row",async()=>{
  const {api,model,pages,viewport}=mailbox();
  const messages=Array.from({length:15},(_,i)=>({...message,uid:20-i,date:20-i,folder:"INBOX"}));
  api.page=async()=>({messages:[...messages],next:0,validity:5});
  await pages.reset(false,true);
  viewport.top=4.25;
  const anchor=model.messages[4];
  assert.ok(anchor);
  messages.unshift({...anchor,uid:21,date:21});
  await pages.reset(true,true);
  assert.equal(viewport.top,5.25);
  assert.equal(model.messages[5]?.uid,anchor.uid);
});

test("autosave takes the latest edit and a failed close keeps the draft for retry",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {context,reader}=mailbox();
  const saved:SavedDraft[]=[];
  let offline=false;
  const drafts=createDrafts({...context,reader,notify:fail,confirmDiscard:fail,confirmRetry:fail,
    api:{
      beginDraft:async()=>"draft-1",endDraft:async()=>{},
      saveDraft:async data=>{ if (offline) throw new Error("offline"); saved.push(data); },
      countDrafts:async()=>0,listDrafts:fail,resumeDraft:fail,discardDraft:fail,pickFiles:fail,clearFiles:fail,submit:fail
    }});
  await drafts.compose("new");
  const fields={address,to:"test@example.invalid",subject:"test",body:"first",includeOriginal:false};
  drafts.edit(fields);
  t.mock.timers.tick(399);
  drafts.edit({...fields,body:"latest"});
  assert.equal(saved.length,0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(saved[0]?.body,"latest");
  offline=true;
  drafts.edit({...fields,body:"last"});
  await drafts.close(false);
  assert.ok(drafts.view.value);
  assert.ok(drafts.failed.value);
  assert.equal(drafts.locked.value,false);
  offline=false;
  await drafts.close(false);
  assert.equal(saved[1]?.body,"last");
  assert.equal(drafts.view.value,null);
});

test("denied permission cannot enable notifications in saved settings",async()=>{
  const prefs:Preferences={theme:"system",autoRead:true,notifications:false};
  const saved:Preferences[]=[];
  const settings=createSettings({
    preferences:async()=>prefs,notifications:async()=>"denied",
    savePreferences:async data=>{saved.push(data);return true;},connect:fail,startMicrosoft:fail,finishMicrosoft:fail,disconnect:fail,link:fail,resetWidths:fail
  });
  const result=await settings.save(prefs,{notifications:true,theme:"dark"});
  assert.equal(result.status,"denied");
  assert.deepEqual(saved,[{...prefs,theme:"dark"}]);
});

test("late appearance data restores only untouched panels and keeps the new theme",async()=>{
  const initial=Promise.withResolvers<Appearance>();
  const writes:Appearance[]=[];
  const view=createAppearance({
    appearance:()=>initial.promise,saveAppearance:async data=>{writes.push(data);return true;}
  },1200,fail);
  view.resize("sidebar",245);
  const saved=view.save();
  view.theme.value="light";
  initial.resolve({theme:"dark",sidebar:190,list:315});
  await saved;
  assert.deepEqual(writes,[{theme:"light",sidebar:245,list:315}]);
  view.windowWidth.value=650;
  assert.equal(view.panels.value.sidebar.value,160);
  assert.equal(view.panels.value.list.value,230);
  view.windowWidth.value=1200;
  assert.equal(view.panels.value.sidebar.value,245);
  assert.equal(view.panels.value.list.value,315);
  view.resize("list",9999);
  assert.equal(view.panels.value.list.value,1200-272-245);
});

test("reset cancels queued writes and a failed save does not block later changes",async()=>{
  const notices:string[]=[];
  const writes:Appearance[]=[];
  const view=createAppearance({
    appearance:async()=>({theme:"dark",sidebar:210,list:300}),
    saveAppearance:async data=>{writes.push(data);return writes.length>1;}
  },1000,message=>notices.push(message));
  view.resize("list",350);
  const stale=view.save();
  view.resetAll();
  await stale;
  assert.equal(writes.length,0);
  assert.equal(view.panels.value.sidebar.value,220);
  view.resize("list",310);
  await view.save();
  assert.equal(notices.length,1);
  await view.reset("list");
  assert.deepEqual(writes,[{theme:"dark",list:310},{theme:"dark"}]);
});

test("mouse and arrow selection share the range anchor, focus and visible rows",async()=>{
  const mail=mailbox();
  const {model,reader,viewport}=mail;
  const rows=[9,8,7,6].map(uid=>({...message,uid,unread:false}));
  model.install({cursors:[q],sources:[q],next:[],messages:rows});
  const [first,second]=rows;
  assert.ok(first && second);
  viewport.capacity=2.5;
  await mail.moveSelection(1,false);
  assert.equal(model.selected?.uid,9);
  await mail.select(second,"range");
  await mail.moveSelection(1,true);
  assert.deepEqual(model.chosen.map(m=>m.uid),[9,8,7]);
  assert.equal(viewport.top,0.5);
  assert.equal(reader.body,null);
  await mail.moveSelection(-1,true);
  assert.deepEqual(model.chosen.map(m=>m.uid),[9,8]);
  await mail.select(first,"toggle");
  assert.deepEqual(model.chosen.map(m=>m.uid),[8]);
  assert.deepEqual(reader.body,{text:"body"});
  await mail.selectAll();
  assert.equal(model.selected?.uid,8);
  assert.equal(model.chosen.length,4);
  await mail.moveSelection(-1,false);
  assert.equal(viewport.top,0);
  assert.deepEqual(model.chosen.map(m=>m.uid),[9]);
  await mail.moveSelection(-1,false);
  assert.equal(model.selected?.uid,9);
});

function accountEvents() {
  const snapshot=Promise.withResolvers<AccountInfo[]>();
  let emit:(data:Update)=>void=fail;
  const source={
    api:{status:()=>snapshot.promise},
    on:(event:"accounts",callback:(data:Update)=>void)=>{
      assert.equal(event,"accounts");
      emit=callback;
      return ()=>{emit=()=>{};};
    }
  };
  return {source,snapshot,push:(data:Update)=>emit(data)};
}

test("a live account list wins over both stale data and a late startup failure",async()=>{
  for (const failed of [false,true]) {
    const {source,snapshot,push}=accountEvents();
    const seen:Update[]=[];
    let errors=0;
    const stop=watchAccounts(source,data=>seen.push(data),()=>errors++);
    push({accounts:[]});
    const next={accounts:[{address,folders:[]}],changed:address};
    push(next);
    if (failed) snapshot.reject(new Error("late"));
    else snapshot.resolve([{address:"old@example.invalid",folders:[]}]);
    await setImmediate();
    assert.deepEqual(seen,[{accounts:[],initial:true},next]);
    assert.equal(errors,0);
    stop();
  }
});

test("unsubscribe ignores pending status and later account events",async()=>{
  const {source,snapshot,push}=accountEvents();
  const seen:Update[]=[];
  const stop=watchAccounts(source,data=>seen.push(data),fail);
  stop();
  snapshot.resolve([]);
  push({accounts:[]});
  await setImmediate();
  assert.equal(seen.length,0);
});

test("a live update recovers the mail window after the initial status failed",async()=>{
  const {source,snapshot,push}=accountEvents();
  const mail=mailbox();
  const stop=watchAccounts(source,mail.update,mail.accountsFailed);
  snapshot.reject(new Error("offline"));
  await setImmediate();
  assert.equal(mail.storageFailed.value,true);
  push({accounts:[]});
  await setImmediate();
  assert.equal(mail.storageFailed.value,false);
  assert.deepEqual(mail.accounts.value,[]);
  assert.equal(mail.model.messages.length,0);
  stop();
});

test("a late file picker cannot unlock a draft while closing or change its attachments",async()=>{
  const {context,reader}=mailbox();
  const picker=Promise.withResolvers<DraftFile[]>();
  const save=Promise.withResolvers<void>();
  const drafts=createDrafts({...context,reader,notify:fail,confirmDiscard:fail,confirmRetry:fail,
    api:{
      beginDraft:async()=>"draft-2",endDraft:async()=>{},
      saveDraft:()=>save.promise,pickFiles:()=>picker.promise,
      countDrafts:async()=>0,listDrafts:fail,resumeDraft:fail,discardDraft:fail,clearFiles:fail,submit:fail
    }});
  await drafts.compose("new");
  drafts.edit({address,to:address,subject:"",body:"edit",includeOriginal:false});
  const picking=drafts.updateFiles("pickFiles");
  assert.equal(drafts.picking.value,true);
  assert.equal(drafts.locked.value,false);
  const closing=drafts.close(false);
  assert.equal(drafts.picking.value,false);
  assert.equal(drafts.locked.value,true);
  picker.resolve([{id:"late",name:"late.txt"}]);
  await picking;
  assert.equal(drafts.locked.value,true);
  assert.equal(drafts.files.value,"");
  save.resolve();
  await closing;
  assert.equal(drafts.locked.value,false);
  assert.equal(drafts.view.value,null);
});

test("losing a sender during autosave invalidates the result and requires an explicit replacement",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const mail=mailbox();
  const next="second@example.invalid";
  const waiting=Promise.withResolvers<void>();
  const writes:SavedDraft[]=[];
  const drafts=createDrafts({...mail.context,reader:mail.reader,notify:fail,confirmDiscard:fail,confirmRetry:fail,
    api:{
      beginDraft:async()=>"sender",endDraft:async()=>{},
      saveDraft:async data=>{writes.push(data);if (writes.length===1) await waiting.promise;},
      countDrafts:async()=>0,listDrafts:fail,resumeDraft:fail,discardDraft:fail,pickFiles:fail,clearFiles:fail,submit:fail
    }});
  await drafts.compose("new");
  const fields={address,to:address,subject:"",body:"keep me",includeOriginal:false};
  drafts.edit(fields);
  t.mock.timers.tick(400);
  await setImmediate();
  assert.equal(writes.length,1);
  mail.accounts.value=[{address,folders:[],removing:true}];
  drafts.accountsChanged();
  waiting.resolve();
  await setImmediate();
  assert.equal(drafts.detached.value,true);
  assert.equal(drafts.status.value,"");
  await drafts.close(false);
  assert.ok(drafts.view.value);
  mail.accounts.value=[{address:next,folders:[]}];
  drafts.accountsChanged();
  assert.deepEqual(drafts.senders.value,[next]);
  assert.equal(drafts.sender.value,"");
  await drafts.submit();
  assert.equal(writes.length,1);
  drafts.edit({...fields,address:next});
  await drafts.close(false);
  assert.equal(writes[1]?.address,next);
  assert.equal(writes[1]?.body,"keep me");
  assert.equal(drafts.view.value,null);
});

test("reopening an uncertain draft needs confirmation and a successful save before any retry",async()=>{
  const {context,reader}=mailbox();
  const data={draft:"retry",address,to:address,subject:"test",body:"text",includeOriginal:false,
    replyID:"",forwardSource:null,attachments:[],uncertain:true};
  let allow=false, available=false;
  const attempts:boolean[]=[];
  const drafts=createDrafts({...context,reader,notify:()=>{},confirmDiscard:fail,confirmRetry:()=>allow,
    api:{
      beginDraft:fail,endDraft:async()=>{},saveDraft:async()=>{if (!available) fail();},
      countDrafts:async()=>0,listDrafts:async()=>[{...data,updated:1}],resumeDraft:async()=>data,discardDraft:fail,
      pickFiles:fail,clearFiles:fail,submit:async input=>{attempts.push(input.retry===true);return {};}
    }});
  await drafts.showDrafts();
  await drafts.resume({...data,updated:1});
  assert.equal(drafts.uncertain.value,true);
  await drafts.submit();
  assert.equal(drafts.failed.value,false);
  allow=true;
  await drafts.submit();
  assert.equal(drafts.failed.value,true);
  assert.deepEqual(attempts,[]);
  available=true;
  await drafts.submit();
  assert.deepEqual(attempts,[true]);
  assert.equal(drafts.view.value,null);
});

test("the first inbox window includes a second account when its first sync finishes while scrolling",async()=>{
  const {api,model,pages,viewport,accounts,update}=mailbox();
  const second="other@mail.ru";
  const first={address,folders:[{name:"INBOX"}]};
  const added={address:second,folders:first.folders};
  const rows=Array.from({length:50},(_,i)=>({...message,uid:100-i,date:100-i,folder:"INBOX"}));
  const recent={...message,account:second,folder:"INBOX",date:101};
  accounts.value=[first,added];
  let ready=false;
  api.page=async q=>({messages:q.address===second?(ready?[recent]:[]):rows.filter(row=>!q.before || row.uid<q.before),next:0,validity:5});
  await pages.reset(false,true);
  viewport.top=32;
  ready=true;
  update({accounts:[first,added],changed:second});
  await setImmediate();
  assert.equal(model.messages[0]?.account,second);
  assert.equal(model.messages[viewport.top]?.uid,68);
  viewport.top=40;
  await pages.extend();
  assert.equal(model.messages.length,51);
  assert.equal(new Set(model.messages.map(m=>m.account+"/"+m.uid)).size,51);
});

test("inbox sync failure is reported for the affected account even without cached headers",async()=>{
  const {api,accounts,update,pages}=mailbox();
  const first={address,folders:[{name:"INBOX"}]};
  const second={address:"second@mail.ru",folders:first.folders};
  accounts.value=[first,second];
  api.page=async()=>({messages:[],next:0});
  await pages.reset(false,true);
  update({accounts:[first,{...second,error:"network"}]});
  await setImmediate();
  assert.ok(pages.progress.value.includes(second.address));
});

test("manual refresh stops showing mail deleted in another client beyond the first page",async()=>{
  const {api,model,pages,viewport,refresh}=mailbox();
  const items=Array.from({length:100},(_,i)=>({...message,uid:100-i,date:100-i,folder:"INBOX"}));
  api.page=async ({before})=>{
    const rows=items.filter(m=>!before || m.uid<before);
    return {messages:rows.slice(0,50),next:rows.length>50?rows[49]?.uid ?? 0:0,validity:5};
  };
  api.refresh=async()=>{};
  await pages.reset(false,true);
  viewport.top=40;
  await pages.extend();
  viewport.top=61;
  assert.equal(model.messages[61]?.uid,39);
  items.splice(60,1);
  await refresh();
  assert.ok(!model.messages.some(m=>m.uid===40));
  assert.equal(model.messages[viewport.top-model.start]?.uid,39);
});
