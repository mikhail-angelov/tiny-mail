import { Database } from "tjs:sqlite";
import { listenAgent } from "../src/backend/agent-socket.ts";
import { publicApi } from "../src/backend/public-api.ts";
import { diagnostics, failure } from "../src/backend/diagnostics.ts";
import { credentialVault } from "../src/backend/credential-vault.ts";
import { createBackend } from "../src/backend/backend.ts";
import { createCache } from "../src/backend/cache.ts";
import { transport } from "../src/backend/worker.ts";
import type { Update } from "../src/shared/contract.ts";
import type { MailApp } from "../src/backend/state.ts";
import { address, header } from "./fixtures.ts";

function check(value:unknown,reason:string):asserts value {
  if (!value) throw new Error(reason);
}

const dir = await tjs.makeTempDir("/tmp/mail-api-XXXXXX");
const store = new Map<string,unknown>();
let rejectLayout=false;
const secrets = new Map<string,string>();
const events:{name:string;data:unknown}[] = [];
const notifications:string[] = [];
const links:string[] = [];
let confirmed = false;
let savePath:string|null = null;
const badges:string[]=[];
let settingsKey:string|undefined;
const windows:string[]=[];
const app:MailApp = {
  menu:{set:menus=>{settingsKey=menus.find(m=>m.role==="app")?.items?.[0]?.key;}},
  win:{close(){},open:(id,opts)=>{if (opts?.page==="settings.html") windows.push(id);}},
  badge(label){badges.push(label);return true;},
  info:async()=>({version:"test"}),
  paths:async()=>({cache:dir+"/Library/Caches/com.mikhailangelov.tinymail",data:dir+"/data",logs:dir,executables:null}),
  setHideOnClose(){}, setTitle(){}, show(){},
  push(name,data){ events.push({name,data}); },
  store:{
    get:async key=>store.get(key),
    async set(key,value){ store.set(key,value);return !(rejectLayout && key==="appearance"); }
  },
  secrets:{
    get:async key=>secrets.get(key) ?? null,
    async set(key,value){ secrets.set(key,value);return true; },
    delete:async key=>secrets.delete(key)
  },
  dialog:{
    openFiles:async()=>[dir+"/test.txt"], saveFile:async()=>savePath,
    confirm:async()=>confirmed
  },
  shell:{async open(url){links.push(url);return true;}},
  permissions:{check:async()=>"undetermined",request:async()=>"granted"},
  async notify(_title,_body,options){notifications.push(options?.id ?? "");return true;}
};

const folder = "INBOX";
const source = {account:address,folder,uid:7,validity:5};
const query = {address,folder,query:"",filter:"",local:true} as const;
let newest = 7;
const markedFolders:string[]=[];
let reads = 0;
const submitted:string[][] = [];
const limits:number[]=[];
const file = {name:"original.txt",size:5,kind:"text/plain"};
const folders = [{name:folder,attrs:null,sep:"/"},{name:"Work",attrs:[],sep:"/"}];

const cache = createCache(new Database(":memory:"));
try {
  const createWorker:Parameters<typeof createBackend>[0]["createWorker"] = (_app,emit)=>transport(async (_session,receive)=>async cmd=>{
      const reply = (data:object={})=>receive({serial:cmd.serial,...data});
      switch (cmd.op) {
        case "login":
          if (cmd.password!=="fake") return reply({error:"login"});
          return reply({folders,idle:true});
        case "folders":return reply({folders,idle:true});
        case "page":
          if (cmd.query==="bounds") limits.push(cmd.limit);
          if (cmd.folder==="INBOX") receive({event:"counts",account:cmd.address,folders:[{name:"INBOX",unseen:cmd.address===address?87:12,flagged:3}]});
          return reply({validity:5,idle:true,messages:newest===7?[header]:[{...header,uid:newest},header]});
        case "read":
          reads++;
          return reply({text:"body",attachments:cmd.uid===7?[file,file]:[{...file,name:"../outside"}]});
        case "attachment":
          for (const path of "forward" in cmd?cmd.forward:[cmd.file]) {
            await tjs.writeFile(path,new TextEncoder().encode("hello"));
          }
          return reply();
        case "submit":submitted.push(cmd.files);return reply();
        case "markFolderRead":
          markedFolders.push(cmd.folder);
          receive({event:"counts",account:cmd.address,folders:[{name:cmd.folder,unseen:0}]});
          return reply({outcome:"confirmed",validity:5,through:newest});
        case "seen":
          receive({event:"counts",account:cmd.address,folders:[{name:"INBOX",unseen:86}]});
          return reply({outcome:"confirmed"});
        case "move":return reply({outcome:"confirmed"});
        case "disconnect":return reply();
      }
    },emit);
  const log = diagnostics(dir,"test");
  const path = dir+"/events.log";
  await tjs.writeFile(path,new Uint8Array(512*1024));
  await Promise.all([log("sync","offline",15),log("sync","recovered",32)]);
  const lines = new TextDecoder().decode(await tjs.readFile(path)).trim().split("\n");
  check(lines.length===2 && lines[0]?.includes('"offline"') && lines[1]?.includes('"recovered"'),"log order");
  check((await tjs.stat(path+".1")).size===512*1024 && ((await tjs.stat(path)).mode & 0o777)===0o600,"private rotated log");
  check(failure([{error:address}])==="unknown" && failure({error:"login"})==="login","allowlisted errors");
  await diagnostics(dir+"/missing","test")("startup","ready");
  const {init,commands:api,onNavigate,onNotificationClick,onMenu,mcpConsent} = createBackend({openCache:async()=>cache,createWorker});
  const waiting = api.status();
  await init(app);
  check(!(await waiting).length,"unexpected account");
  onMenu("settings");
  await api.openSettings();
  check(settingsKey==="," && windows.join(",")==="settings,settings","settings shortcut and window");
  const external=publicApi(api);
  const settings={window:"settings",origin:"file://"};
  const main={window:"main",origin:"file://"};
  const instance=app as TinyApp;
  const denied=(request:Promise<unknown>)=>request.then(()=>false,e=>e.message==="forbidden");
  check(await denied(external.status()),"no launcher metadata");
  check(await denied(external.status(undefined,instance)),"missing metadata");
  check(await denied(external.status(undefined,undefined,main)),"missing launcher");
  check(await denied(external.status(undefined,instance,{window:"main"})),"no origin");
  check(await denied(external.status(undefined,instance,{...main,origin:"https://example.invalid"})),"wrong origin");
  check(await denied(external.mcpInfo(undefined,instance,main)),"MCP settings are private to Settings");
  check(!(await external.mcpInfo(undefined,instance,settings)).enabled,"MCP starts disabled");
  check(await denied(external.read(source,instance,settings)),"settings cannot read mail");
  check(await denied(external.startMicrosoft({address,clientId:""},instance,main)),"main cannot start Microsoft sign-in");
  check(await denied(external.finishMicrosoft({id:""},instance,main)),"main cannot finish Microsoft sign-in");
  check((await api.connect({address:"test@outlook.com",password:"invalid"})).error==="provider","Microsoft cannot use password login");
  check(await denied(external.disconnect({address},instance,main)),"main cannot disconnect accounts");
  check(await denied(external.submit({draft:"",fileIDs:[],address,to:"",subject:"",body:"",replyID:"",forward:null},instance,settings)),"settings cannot send");
  check(await denied(external.status(undefined,instance,{window:"other",origin:"file://"})),"unknown window blocked");
  check((await external.preferences(undefined,instance,settings)).autoRead,"read on open by default");
  check(await external.savePreferences({theme:"dark",language:"en",autoRead:false,notifications:true},instance,settings),"save preferences");
  check((await api.preferences()).language==="en","save English preference");
  // @ts-expect-error Validate untrusted language values from the bridge.
  check(!await api.savePreferences({...await api.preferences(),language:"xx"}),"reject unknown language");
  check(!(await api.preferences()).autoRead,"disable auto-read");
  check(await api.saveAppearance({theme:"dark",sidebar:213,list:332}),"persist appearance");
  check(!await api.saveAppearance({theme:"light",sidebar:-1}),"validate widths");
  const layout=await api.appearance();
  check(layout.theme==="dark" && layout.sidebar===213 && layout.list===332,"read appearance");
  rejectLayout=true;
  check(!await api.resetWidths(),"failed reset");
  check(!await api.saveAppearance({...layout,list:400}),"failed resize");
  rejectLayout=false;
  check(await api.savePreferences(await api.preferences()),"save a different key");
  check((await api.appearance()).list===332,"failed widths rolled back");
  check(await api.resetWidths() && (await api.appearance()).sidebar===undefined,"reset widths");
  check((await api.connect({address,password:"wrong"})).error==="login","login rejection");
  check(!(await api.connect({address,password:"fake"})).error,"connect");
  check((await api.status())[0]?.folders.length===2,"folder discovery");
  check(await api.notifications({enable:true})==="granted","permission");
  await api.refresh();
  check(!notifications.length,"old mail should not notify");
  newest++;
  await api.refresh();
  await api.refresh();
  const id = notifications[0];
  check(id && notifications.length===1,"duplicate or missing notification");
  onNotificationClick(id);
  check(events.at(-1)?.name==="showInbox" && events.at(-1)?.data===address,"notification target");
  const previousEvents=events.length;
  onNavigate({window:"main",kind:"policy",url:"tinymail-link:2",isMainFrame:true});
  onNavigate({window:"settings",kind:"policy",url:"tinymail-link:2",isMainFrame:false});
  check(events.length===previousEvents,"only reader subframes dispatch internal links");
  check(onNavigate({window:"main",kind:"policy",url:"tinymail-link:2",isMainFrame:false})==="deny","navigation policy");
  check(events.at(-1)?.name==="link" && events.at(-1)?.data===2,"link target");
  for (const url of ["file:///tmp","bad","https://user@example.invalid","https://example.invalid/"]) {
    check(!await api.link({url}),"unapproved link");
  }
  confirmed=true;
  check(await api.link({url:"https://example.invalid/"}) && links.length===1,"confirmed link");
  const inbox = await api.page(query);
  check(!inbox.error && inbox.messages[0]?.uid===newest,"local inbox");
  check(!inbox.error && inbox.verified?.uids.includes(newest),"verified sync range survives local read");
  check((await api.page({...query,folder:"missing"})).error==="invalid","unknown folder");
  check(!(await api.page({...query,folder:"Work",local:false})).error,"online page");
  check((await api.read({...source,uid:0})).error==="expired","invalid UID");
  const body = await api.read(source);
  check(!body.error && body.text==="body","server read");
  await api.read(source);
  check(reads===1,"cached body should avoid a second fetch");
  check((await api.change({source,unread:false})).outcome==="confirmed","change flag");
  check(badges.at(-1)==="86","badge after seen");
  const inboxCount=(await api.status())[0]?.folders.find(f=>f.name==="INBOX");
  check(inboxCount?.unseen===86 && inboxCount.flagged===3,"reading preserves the flagged counter");
  const updated = await api.page(query);
  check(!updated.error && updated.messages.find(m=>m.uid===7)?.unread===false,"local flag");
  check((await api.markFolderRead({address,folder:"missing"}))?.error==="invalid","reject unknown folder");
  confirmed=false;
  check(await api.markFolderRead({address,folder})===null && !markedFolders.length,"cancel before sending");
  confirmed=true;
  const marked=await api.markFolderRead({address,folder});
  check(marked && !marked.error && !marked.cacheError && markedFolders.join()==="INBOX","one folder write");
  const after=await api.page(query);
  check(!after.error && after.messages.length===2 && after.messages.every(m=>!m.unread) && badges.at(-1)==="","inbox and badge");
  const otherFolder=await api.page({...query,folder:"Work"});
  check(!otherFolder.error && otherFolder.messages[0]?.unread,"other folders untouched");
  const download = {source,index:0,preview:false};
  const cancelled = await api.attachment(download);
  check(!cancelled.error && cancelled.cancelled,"cancel save");
  check((await api.attachment({...download,index:9})).error==="expired","invalid index");
  savePath=dir+"/saved.txt";
  check(!(await api.attachment(download)).error,"save attachment");
  check(new TextDecoder().decode(await tjs.readFile(savePath))==="hello","saved content");
  check((await api.attachment({...download,source:{...source,uid:8}})).error==="file","unsafe path");
  const draft=await api.beginDraft();
  const savedLetter={draft,address,to:address,subject:"saved",body:"draft text",replyID:"",forwardSource:null,includeOriginal:false,attachments:[]};
  await api.saveDraft(savedLetter);
  await api.endDraft({draft});
  check((await api.listDrafts())[0]?.subject==="saved","saved title");
  check((await api.resumeDraft({draft})).body==="draft text","resume local draft");
  const files=await api.pickFiles({draft});
  const letter={draft,address,to:address,subject:"test",body:"test",replyID:"",forward:source,fileIDs:files.map(f=>f.id)};
  await api.saveDraft({...savedLetter,subject:letter.subject,body:letter.body,forwardSource:source,includeOriginal:true});
  check((await api.submit({...letter,forward:{...source,uid:8}})).error==="file","unsafe forward path");
  check((await api.listDrafts()).length===1,"failed send preserves draft");
  check(!(await api.submit(letter)).error,"submit");
  check(!(await api.listDrafts()).length,"confirmed send clears draft");
  check(await api.saveDraft(savedLetter).then(()=>false,()=>true),"stale save rejected");
  const paths=submitted[0];
  check(submitted.length===1 && paths?.length===3 && paths[1]!==paths[2],"duplicate filenames");
  for (const path of paths.slice(1)) {
    check(!await tjs.stat(path).then(()=>true,()=>false),"forward copy leaked");
  }
  await api.refresh();
  check(badges.at(-1)==="87","server count beyond the local page");
  // The SDK client runs the packaged stdio adapter against this fake account.
  await onMenu("agent");
  check((await external.mcpInfo(undefined,instance,settings)).enabled,"menu enables MCP in Settings");
  const pathMCP=dir+"/Library/Caches/com.mikhailangelov.tinymail/agent/mail.sock";
  const waitingForConsent=Promise.withResolvers<void>();
  let consentWindow="";
  const originalOpen=app.win.open;
  app.win.open=(id,opts)=>{
    if (opts?.page!=="consent.html") return originalOpen(id,opts);
    consentWindow=id;
    waitingForConsent.resolve();
  };
  function refusesConsent(meta:TinyApiMeta) {
    try { mcpConsent("always",instance,meta); return false; }
    catch { return true; }
  }
  const lost=await tjs.connect("pipe",pathMCP);
  const writer=(await lost.opened).writable.getWriter();
  const prepare={op:"prepare_account",client:"test",credential:"",session:"a".repeat(64),input:{address:"abandoned@gmail.com"}};
  await writer.write(new TextEncoder().encode(JSON.stringify(prepare)+"\n"));
  await waitingForConsent.promise;
  const dialog={window:consentWindow,origin:"file://"};
  check(refusesConsent(main) && refusesConsent(settings) && refusesConsent({...dialog,origin:"https://example.invalid"}),"restricted approval API");
  check(refusesConsent(dialog),"cannot persist an unbound client");
  lost.close();
  await new Promise(resolve=>setTimeout(resolve,30));
  check(refusesConsent(dialog),"cancelled dialog cannot grant access");
  check(!(await api.connect({address:"rules@gmail.com",password:"fake"})).error,"rules fixture");
  app.shell.open=async()=>{throw new Error("browser unavailable");};
  const approvals=["deny","session"];
  let count=0;
  app.win.open=(id,opts)=>{
    if (opts?.page!=="consent.html") return originalOpen(id,opts);
    const meta={window:id,origin:"file://"};
    const prompt=mcpConsent("prompt",instance,meta);
    check(prompt!==true && prompt.client==="tiny-mail-test" && !JSON.stringify(prompt).includes("credential"),"prompt only shows client and access");
    count++;
    mcpConsent(approvals.shift() ?? "deny",instance,meta);
  };
  const child=tjs.spawn(["./.build/bridge-test","-test.run=^TestAgentBridge$","-test.timeout=20s"],{
    env:{...tjs.env,HOME:dir,TINY_MAIL_TEST_MCP:"1"}
  });
  const result=await child.wait();
  check(result.exit_status===0 && !result.term_signal && count===2 && !approvals.length,"deny then allow whole MCP session");
  check(new TextDecoder().decode(await tjs.readFile(path)).includes('"status":"cancelled"'),"cancelled approval log");
  check(!(await api.disconnect({address:"rules@gmail.com"})).error,"remove rules fixture");
  check(limits.join(",")==="5,20,1","MCP limits reach the worker");
  check(events.filter(e=>e.name==="accountSetup").length===1,"cancelled login ignored");
  check(await denied(external.takeSetup(undefined,instance,main)),"setup restricted to settings");
  check(!(await api.connect({address:"new@gmail.com",password:"fake"})).error,"manual login wins");
  check(await api.takeSetup()===null,"skip duplicate queued login");
  check((await api.connect({address:"new@gmail.com",password:"stale"})).error==="alreadyConnected" &&
    await credentialVault(app.secrets,app.store).get("new@gmail.com")==="fake","add cannot overwrite a secret");
  check(!(await api.disconnect({address:"new@gmail.com"})).error,"disconnect temporary login");
  await onMenu("forgetAgents");
  const peer=await tjs.connect("pipe",pathMCP).catch(()=>null);
  check(!peer && JSON.stringify(store.get("mcpGrants"))==="[]","MCP revoked");
  check(!(await api.mcpInfo()).enabled,"MCP status after revocation");
  check(events.filter(e=>e.name==="mcpInfo").map(e=>(e.data as {enabled:boolean}).enabled).join(",")==="true,false,false","MCP status events");

  const started=Promise.withResolvers<void>();
  const stop=await listenAgent(dir,async input=>{
    started.resolve();
    return input===1?"x".repeat(250000):"ok";
  },()=>{throw new Error("unexpected socket failure");},150);
  const unread=await tjs.connect("pipe",dir+"/agent/mail.sock");
  await (await unread.opened).writable.getWriter().write(new TextEncoder().encode("1\n"));
  await started.promise;
  await new Promise(resolve=>setTimeout(resolve,300));
  const next=await tjs.connect("pipe",dir+"/agent/mail.sock");
  const stream=await next.opened;
  await stream.writable.getWriter().write(new TextEncoder().encode("2\n"));
  const reply=await stream.readable.getReader().read();
  check(new TextDecoder().decode(reply.value).trim()==='"ok"',"slow reader releases socket");
  next.close();
  unread.close();
  stop();
  const other="second@example.invalid";
  check(!(await api.connect({address:other,password:"fake"})).error && badges.at(-1)==="99","sum inboxes");
  check(!(await api.disconnect({address:other})).error && badges.at(-1)==="87","remove one inbox");
  check(!(await api.disconnect({address})).error,"disconnect");
  check(badges.at(-1)==="","clear badge");
  check(secrets.size===1 && !secrets.has(address) && JSON.stringify(store.get("mailVault"))==="{}" &&
    !(await api.status()).length,"only the vault key remains after removal");
  check((await api.read(source)).error==="expired","removed account still reachable");
  const boot=createBackend({openCache:async()=>cache,createWorker});
  const bootReads:string[]=[];
  const owners=[address,other,"third@example.invalid"];
  const seed=credentialVault(app.secrets,app.store);
  for (const owner of owners) await seed.set(owner,"fake");
  let deny=true;
  const stopped=Promise.withResolvers<void>();
  await boot.init({...app,
    store:{...app.store,get:async key=>key==="mailRegistry"?{accounts:owners,pendingRemoval:null}:store.get(key)},
    secrets:{...app.secrets,get:async key=>{
      bootReads.push(key);
      if (deny) throw new Error("denied");
      return secrets.get(key) ?? null;
    }},
    push(name,data) {
      if (name!=="accounts") return;
      const {accounts}=data as Update;
      if (accounts.length===3 && accounts.every(a=>a.error==="keychain" && !a.busy)) stopped.resolve();
    }
  });
  boot.onNavigate({window:"settings",kind:"finish",url:""});
  boot.onNavigate({window:"main",kind:"commit",url:""});
  await Promise.resolve();
  check(!bootReads.length,"Keychain accessed before main window finished loading");
  boot.onNavigate({window:"main",kind:"finish",url:""});
  boot.onNavigate({window:"main",kind:"finish",url:""});
  await stopped.promise;
  check(bootReads.length===1 && !owners.includes(bootReads[0] ?? ""),"one denied vault unlock for three accounts");
  deny=false;
  await boot.commands.refresh();
  const restored=await boot.commands.status();
  check(restored.length===3 && restored.every(a=>!a.error && a.updated),"three accounts after manual retry");
  check(bootReads.slice().length===2,"one shared unlock on retry");
  for (const owner of owners) await seed.delete(owner);

  const online=createBackend({openCache:async()=>{throw new Error("broken");},createWorker});
  await online.init(app);
  const history = new TextDecoder().decode(await tjs.readFile(path));
  check(history.includes('"operation":"cache","status":"local"') &&
    history.includes('"operation":"startup","status":"ready"'),"cache fallback recorded");
  check(!history.includes(address) && !history.includes("fake") && !history.includes(header.subject),"no mail or secrets in log");
  check(!(await online.commands.connect({address,password:"fake"})).error,"online connection without SQLite");
  const live=await online.commands.page(query);
  check(!live.error && live.messages[0]?.uid===newest,"live inbox without SQLite");
  check((await online.commands.disconnect({address})).error==="removal","purge cannot be confirmed");
  check((await online.commands.status())[0]?.removing,"cleanup must remain recoverable");
  console.log("Tiny.js backend API, notifications, attachments and SQLite OK");
} finally {
  cache.close();
  await tjs.remove(dir);
}
