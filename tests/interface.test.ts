import "tsx/esm";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import type { Appearance, SavedDraft, Body, Change, ChangeResult, DraftFile, Events, Handlers, PageRequest, Submission } from "../src/shared/contract.ts";
import { errors } from "../src/frontend/services/messages.ts";
import { element } from "./dom.ts";
import { address, message, source } from "./fixtures.ts";

const loadInterface = () => import("../src/frontend/app.tsx");

test("mail interface with simulated native bridge",async t=>{
  const dom = new JSDOM(readFileSync("src/frontend/index.html","utf8"));
  const {window} = dom;
  const {document} = window;
  t.after(()=>window.close());
  // jsdom provides the dialog element but not its modal lifecycle.
  const dialogs = window.HTMLDialogElement.prototype;
  dialogs.showModal = function(){ this.open=true; };
  dialogs.close = function(){ this.open=false;this.dispatchEvent(new window.Event("close")); };
  const button = (selector:string)=>element(selector).click();
  const press = (key:string,metaKey=false)=>document.dispatchEvent(new window.KeyboardEvent("keydown",{key,metaKey}));
  const dispatch = (selector:string,type:string)=>element(selector).dispatchEvent(new window.Event(type,{bubbles:true,cancelable:true}));
  const events = new window.EventTarget();
  function emit<K extends keyof Events>(name:K,data:Events[K]) {
    events.dispatchEvent(new window.CustomEvent(name,{detail:data}));
  }
  const accounts = [{address,folders:[
    {name:"INBOX"},{name:"Work"},{name:"Bin",attrs:["\\Trash"]},{name:"Sent",attrs:["\\Sent"]}
  ]}];
  const body:Body = {html:"<p>Formatted</p>",text:"Plain https://example.invalid/a.",remote:true,
    replyTo:"reply@example.invalid",messageID:"old",links:["https://example.invalid/a"],
    attachments:[{name:"report.txt",kind:"text/plain",size:5}]};
  const inbox = {...source,folder:"INBOX"};
  const requests:PageRequest[] = [];
  const changes:Change[] = [];
  const markedFolders:{address:string;folder:string}[]=[];
  const sent:Submission[] = [];
  const links:string[] = [];
  let layout:Appearance={theme:"dark",sidebar:210,list:310};
  let unread=true, draft=0, confirmSend=false, saved=false;
  let settingsOpened=0;
  let delay:Promise<Body>|undefined;
  let writing:Promise<ChangeResult>|undefined;
  let picking:Promise<DraftFile[]>|undefined;
  const drafts=new Map<string,SavedDraft>();
  const prefs={theme:"dark" as const,notifications:true,autoRead:false};
  const handlers:Handlers = {
    mcpInfo:()=>({enabled:false,helper:null}),
    takeSetup:()=>null,
    preferences:()=>prefs,savePreferences:()=>true,resetWidths:()=>true,openSettings:()=>{settingsOpened++;},
    saveDraft:data=>{drafts.set(data.draft,structuredClone(data));},
    countDrafts:()=>drafts.size,
    listDrafts:()=>Array.from(drafts.values(),d=>({...d,updated:1})),
    resumeDraft:({draft})=>{const data=drafts.get(draft);assert.ok(data);return data;},
    discardDraft:({draft})=>{drafts.delete(draft);},
    appearance:()=>structuredClone(layout),saveAppearance:input=>{layout=input;return true;},
    status:()=>accounts,
    page(input) {
      requests.push(input);
      const {folder,before,query,filter} = input;
      if (query==="missing") return {messages:[],next:0};
      const items = [7,6,5].map(uid=>({...message,account:input.address,uid,folder,unread,subject:folder+" "+uid}));
      const messages = before ? items.slice(2) : items.slice(0,2);
      return {messages:filter==="unread" ? messages.filter(m=>m.unread) : messages,validity:5,next:before?0:6};
    },
    read:()=>delay ?? body,
    markFolderRead(input) {
      markedFolders.push(input);
      return {validity:5,through:7,cacheError:false};
    },
    changeMany:inputs=>Promise.all(inputs.map(input=>handlers.change(input))),
    change(input) {
      changes.push(input);
      if (writing) return writing;
      if (input.unread!==undefined) unread=input.unread;
      return {outcome:"confirmed",needsRefresh:false};
    },
    link({url}) {links.push(url);return true;},
    attachment(input) {saved=!input.preview && input.index===0;return {};},
    notifications:({enable})=>enable?"granted":"undetermined",
    beginDraft:()=>"draft-"+ ++draft,
    pickFiles:()=>picking ?? [{id:"selected",name:"notes.txt"}],
    clearFiles:()=>[], endDraft:()=>{},
    submit(input) {
      sent.push(input);
      if (confirmSend) drafts.delete(input.draft);
      return confirmSend?{}:{error:"submission"};
    },
    startMicrosoft:()=>({error:"login"}),finishMicrosoft:()=>({error:"login"}),
    connect:()=>({error:"login"}),disconnect:()=>({}),refresh:()=>{}
  };
  Object.assign(globalThis,{
    document,window,HTMLElement:window.HTMLElement,HTMLSelectElement:window.HTMLSelectElement,
    Option:window.Option,confirm:()=>true,
    tiny:{api:{
      async call<K extends keyof Handlers>(name:K,input:Parameters<Handlers[K]>[0]) {
        return handlers[name](input);
      },
      on(name:string,fn:(detail:unknown)=>void) {
        events.addEventListener(name,event=>{if(event instanceof window.CustomEvent) fn(event.detail);});
      }
    }}
  });
  await loadInterface();
  await setImmediate();
  t.mock.timers.enable({apis:["setTimeout"]});

  await t.test("restore appearance, resize, reset and save the two widths independently",async()=>{
    assert.equal(document.documentElement.style.colorScheme,"dark");
    assert.equal(document.body.style.getPropertyValue("--sidebar"),"210px");
    emit("preferences",{...prefs,theme:"light"});
    element("#split-sidebar").dispatchEvent(new window.KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));
    element("#split-list").dispatchEvent(new window.KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}));
    await setImmediate();
    assert.deepEqual(layout,{theme:"light",sidebar:220,list:300});
    dispatch("#split-sidebar","dblclick");
    emit("preferences",{...prefs,theme:"system"});
    element("#split-list").dispatchEvent(new window.KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));
    await setImmediate();
    assert.deepEqual(layout,{theme:"system",list:310});
    emit("resetWidths",true);
    assert.equal(document.body.style.getPropertyValue("--sidebar"),"220px");
  });

  await t.test("drag previews panel width and saves only when capture ends",async()=>{
    const split=element("#split-sidebar");
    const previous=layout;
    split.setPointerCapture=id=>assert.equal(id,7);
    function pointer(type:string,clientX:number,pointerId=7) {
      split.dispatchEvent(new window.PointerEvent(type,{bubbles:true,pointerId,clientX}));
    }
    pointer("pointerdown",220);
    assert.ok(document.body.classList.contains("resizing"));
    pointer("pointermove",250);
    pointer("pointermove",300,8);
    await setImmediate();
    assert.equal(document.body.style.getPropertyValue("--sidebar"),"250px");
    assert.equal(split.getAttribute("aria-valuenow"),"250");
    assert.equal(layout,previous);
    pointer("lostpointercapture",250);
    await setImmediate();
    assert.equal(layout.sidebar,250);
    assert.ok(!document.body.classList.contains("resizing"));
    emit("resetWidths",true);
  });

  await t.test("server counts update without resetting the list or selection",async()=>{
    const initial=requests.length;
    const boxes=[{address,folders:[
      {name:"INBOX",unseen:87,flagged:6},{name:"Work",unseen:4},
      {name:"Bin",attrs:["\\Trash"],unseen:0},{name:"Sent",attrs:["\\Sent"],unseen:2}
    ]}];
    const subject=element("#subject").textContent;
    emit("accounts",{accounts:boxes});
    await setImmediate();
    assert.equal(element('[data-folder="inbox"] .folder-count').textContent,"87");
    assert.equal(element('[data-folder="unread"] .folder-count').textContent,"87");
    assert.equal(element('[data-folder="flagged"] .folder-count').textContent,"6");
    assert.equal(element('#accounts button[title="Work"] .folder-count').textContent,"4");
    assert.equal(element('[data-folder="sent"] .folder-count').textContent,"2");
    assert.equal(document.querySelector('[data-folder="trash"] .folder-count'),null);
    emit("accounts",{accounts});
    await setImmediate();
    assert.equal(document.querySelector("#accounts .folder-count"),null);
    assert.equal(element("#subject").textContent,subject);
    assert.equal(requests.length,initial);
  });

  await t.test("cache first, then scroll using the last consumed UID",async()=>{
    assert.equal(requests[0]?.local,true);
    assert.equal(element("#email-html","iframe").hidden,false,"automatically selected mail should render HTML");
    assert.match(element("#email-html","iframe").srcdoc,/Formatted/);
    assert.equal(changes.length,0);
    assert.equal(document.querySelectorAll(".row").length,2);
    emit("preferences",{...prefs,language:"en"});
    await setImmediate();
    assert.equal(element("#folder").textContent,"Inbox");
    assert.equal(element("#search","input").placeholder,"Search");
    assert.equal(element("#subject").textContent,"INBOX 7");
    emit("preferences",{...prefs,language:"ru"});
    await setImmediate();
    assert.equal(element("#folder").textContent,"Входящие");
    assert.equal(element("#subject").textContent,"INBOX 7");
    assert.equal(document.querySelector("#notify"),null);
    const height=parseFloat(element(".row").style.height);
    assert.ok(height>0);
    Object.defineProperty(element("#list"),"clientHeight",{value:4*height,configurable:true});
    window.dispatchEvent(new window.Event("resize"));
    await setImmediate();
    assert.ok(!element("#older").hidden);
    button("#older");
    await setImmediate();
    assert.equal(requests.at(-1)?.before,6);
    assert.equal(requests.at(-1)?.local,false);
    assert.equal(element("#rows").style.height,3*height+"px");
    assert.equal(document.querySelectorAll(".row").length,3);
  });

  await t.test("reader isolates remote HTML, text links and attachments",async()=>{
    button(".row");
    await setImmediate();
    const frame = element("#email-html","iframe");
    assert.equal(frame.getAttribute("sandbox"),"allow-top-navigation-to-custom-protocols");
    assert.match(document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "",/frame-src 'self' about: tinymail-link:;/);
    assert.match(frame.srcdoc,/img-src data:;/);
    button("#load-images");
    await setImmediate();
    assert.match(frame.srcdoc,/img-src data: https: http:/);
    element("#links","select").value="0";
    dispatch("#links","change");
    emit("link",0);
    button("#toggle-format");
    await setImmediate();
    assert.ok(frame.hidden);
    assert.equal(element("#preview .text-link").textContent,"https://example.invalid/a");
    button("#preview .text-link");
    assert.deepEqual(links,Array(3).fill("https://example.invalid/a"));
    button("#attachments button:last-child");
    await setImmediate();
    assert.ok(saved);
    assert.equal(element("#notice").textContent,"Файл сохранён");
  });

  await t.test("large link lists retain the text without creating an unbounded DOM",async()=>{
    const links=Array.from({length:1000},(_,i)=>"https://example.invalid/"+i);
    delay=Promise.resolve({text:links.join(" "),links});
    button(".row");
    await setImmediate();
    assert.equal(element("#links","select").options.length,101);
    assert.equal(document.querySelectorAll(".text-link").length,100);
    assert.ok(element("#preview").textContent.endsWith("/999"));
    assert.match(element("article footer").textContent,/100/);
    delay=undefined;
    button(".row");
    await setImmediate();
  });

  await t.test("external flag update changes the next command as well as the row",async()=>{
    unread=false;
    emit("accounts",{accounts,changed:address});
    await setImmediate();
    assert.equal(element("#seen").textContent,"Не прочитано");
    assert.equal(document.querySelectorAll(".row.unread").length,0);
    button("#seen");
    await setImmediate();
    assert.deepEqual(changes.at(-1),{source:inbox,unread:true});
    assert.equal(element("#seen").textContent,"Прочитано");
  });

  await t.test("reply, attachment IDs and preservation after lost confirmation",async()=>{
    button("#reply");
    await setImmediate();
    assert.equal(element("#to","input").value,body.replyTo);
    assert.match(element("#draft","textarea").value,/> Plain/);
    button("#attach");
    await setImmediate();
    assert.equal(element("#files").textContent,"notes.txt");
    dispatch("#compose-form","submit");
    await setImmediate();
    assert.equal(element("#compose-error").textContent,errors.submission);
    assert.ok(element("#composer","dialog").open);
    assert.deepEqual(sent[0]?.fileIDs,["selected"]);
    assert.equal(sent[0]?.replyID,"old");
    button("#clear-files");
    await setImmediate();
    assert.equal(element("#files").textContent,"");
    button("#discard");
    await setImmediate();
    assert.ok(!element("#composer","dialog").open);
    button("#forward");
    await setImmediate();
    assert.equal(element("#include-original","input").checked,false);
    element("#include-original","input").checked=true;
    element("#to","input").value=address;
    confirmSend=true;
    dispatch("#compose-form","submit");
    await setImmediate();
    assert.deepEqual(sent[1]?.forward,inbox);
    assert.deepEqual(sent[1]?.fileIDs,[]);
    assert.ok(!element("#composer","dialog").open);
  });

  await t.test("only one draft opens and a late picker cannot change its successor",async()=>{
    const slow = Promise.withResolvers<DraftFile[]>();
    picking = slow.promise;
    const before = draft;
    button("#new-message");
    button("#new-message");
    await setImmediate();
    assert.equal(draft,before+1);
    button("#attach");
    button("#discard");
    await setImmediate();
    button("#new-message");
    await setImmediate();
    slow.resolve([{id:"late",name:"late.txt"}]);
    picking = undefined;
    await setImmediate();
    assert.equal(draft,before+2);
    assert.equal(element("#files").textContent,"");
    assert.ok(!element("#attach","button").disabled);
    button("#discard");
    await setImmediate();
  });

  await t.test("autosave, flush on close, reopen and explicitly discard an attachment reminder",async()=>{
    assert.equal(drafts.size,0);
    button("#new-message");
    await setImmediate();
    element("#to","input").value=address;
    element("#subject-input","input").value="A local draft";
    const editor=element("#draft","textarea");
    editor.value="initial";
    editor.setSelectionRange(2,5);
    dispatch("#draft","input");
    emit("accounts",{accounts,changed:address});
    await setImmediate();
    assert.equal(element("#draft","textarea"),editor);
    assert.equal(editor.value,"initial");
    assert.deepEqual([editor.selectionStart,editor.selectionEnd],[2,5]);
    t.mock.timers.tick(410);
    await setImmediate();
    assert.equal([...drafts.values()][0]?.body,"initial");
    assert.equal(element("#local-drafts .folder-count").textContent,"1");
    button("#attach");
    await setImmediate();
    element("#draft","textarea").value="last edit";
    dispatch("#draft","input");
    button("#save-close");
    await setImmediate();
    assert.ok(!element("#composer","dialog").open);
    assert.equal([...drafts.values()][0]?.body,"last edit");
    button("#local-drafts");
    await setImmediate();
    button("#saved-items button");
    await setImmediate();
    assert.equal(element("#to","input").value,address);
    assert.equal(element("#draft","textarea").value,"last edit");
    assert.equal(element("#subject-input","input").value,"A local draft");
    assert.ok(element("#files").textContent.includes("notes.txt"));
    const attempts=sent.length;
    dispatch("#compose-form","submit");
    await setImmediate();
    assert.equal(sent.length,attempts);
    button("#discard");
    await setImmediate();
    t.mock.timers.tick(600);
    assert.equal(drafts.size,0);
  });

  await t.test("a delayed body cannot replace the selected folder",async()=>{
    const slow = Promise.withResolvers<Body>();
    const pending = Promise.withResolvers<ChangeResult>();
    writing=pending.promise;
    button("#seen");
    await setImmediate();
    assert.ok(element("#actions").inert);
    delay=slow.promise;
    button(".row");
    delay=undefined;
    button('#accounts button[title="Work"]');
    await setImmediate();
    assert.equal(element("#actions").inert,false);
    pending.resolve({outcome:"confirmed",needsRefresh:false});
    writing=undefined;
    slow.resolve({text:"late reply"});
    await setImmediate();
    assert.equal(element("#subject").textContent,"Work 7");
    assert.doesNotMatch(element("#preview").textContent,/late reply/);
    assert.equal(element("#email-html","iframe").hidden,false);
    assert.match(element("#email-html","iframe").srcdoc,/Formatted/);
    press("ArrowDown");
    await setImmediate();
    assert.equal(element("#subject").textContent,"Work 6");
    button("#trash");
    button("#commit-delete");
    await setImmediate();
    assert.equal(changes.at(-1)?.destination,"Bin");
    assert.equal(changes.at(-1)?.source.uid,6);
  });

  await t.test("mark whole folder targets one account from the sidebar or after select all",async()=>{
    button('[data-folder="inbox"]');
    await setImmediate();
    press("a",true);
    await setImmediate();
    assert.equal(document.querySelector("#mark-folder-read"),null);
    const work=element('#accounts button[title="Work"]');
    work.dispatchEvent(new window.MouseEvent("contextmenu",{bubbles:true}));
    assert.ok(element("#folder-menu","dialog").open);
    assert.equal(markedFolders.length,0);
    button("#folder-menu button");
    await setImmediate();
    assert.deepEqual(markedFolders,[{address,folder:"Work"}]);
    button('#accounts button[title="Work"]');
    await setImmediate();
    press("a",true);
    await setImmediate();
    button("#mark-folder-read");
    await setImmediate();
    assert.deepEqual(markedFolders.at(1),{address,folder:"Work"});
  });

  await t.test("search, keyboard shortcuts, filtered folders and settings shortcut",async()=>{
    press("f",true);
    assert.equal(document.activeElement,element("#search","input"));
    element("#search","input").value="missing";
    dispatch("#search","input");
    await setImmediate();
    t.mock.timers.tick(410);
    await setImmediate();
    assert.equal(requests.at(-1)?.query,"missing");
    assert.equal(requests.at(-1)?.local,false);
    assert.equal(element("#status").textContent,"Ничего не найдено");
    button('[data-folder="unread"]');
    await setImmediate();
    assert.equal(requests.at(-1)?.filter,"unread");
    emit("showInbox",address);
    await setImmediate();
    assert.equal(element("#folder").textContent,"Входящие");
    press("n",true);
    await setImmediate();
    assert.ok(element("#composer","dialog").open);
    button("#discard");
  });

  await t.test("multi-select, undo during sync, then commit a range only after the grace period",async()=>{
    emit("showInbox",address);
    await setImmediate();
    const count=changes.length;
    const first=element(".row");
    const second=element(".row:nth-child(2)");
    button(".row");
    const add=(mode:"metaKey"|"shiftKey")=>element(".row:nth-child(2)").dispatchEvent(
      new window.MouseEvent("click",{[mode]:true,bubbles:true}));
    add("metaKey");
    await setImmediate();
    assert.equal(element(".row"),first);
    assert.equal(element(".row:nth-child(2)"),second);
    assert.equal(first.getAttribute("aria-current"),"false");
    assert.equal(second.getAttribute("aria-current"),"true");
    assert.equal(document.querySelectorAll('.row[aria-pressed="true"]').length,2);
    assert.ok(!element("#selection-count").hidden && element("#reply").hidden);
    press("Delete");
    await setImmediate();
    assert.ok(!element("#undo-bar").hidden);
    emit("accounts",{accounts,changed:address});
    await setImmediate();
    assert.equal(document.querySelectorAll(".row").length,0);
    t.mock.timers.tick(7900);
    press("z",true);
    t.mock.timers.tick(200);
    await setImmediate();
    assert.equal(changes.length,count);
    assert.equal(document.querySelectorAll('.row[aria-pressed="true"]').length,2);
    press("Escape");
    await setImmediate();
    assert.equal(document.querySelectorAll('.row[aria-pressed="true"]').length,1);
    press("a",true);
    await setImmediate();
    assert.equal(document.querySelectorAll('.row[aria-pressed="true"]').length,2);
    button(".row");
    add("shiftKey");
    button("#trash");
    t.mock.timers.tick(7999);
    assert.equal(changes.length,count);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.deepEqual(changes.slice(count).map(c=>[c.source.uid,c.destination]),[[7,"Bin"],[6,"Bin"]]);
    assert.ok(element("#undo-bar").hidden);
    button(".row");
    button("#trash");
    button("#undo-delete");
    t.mock.timers.tick(8200);
    await setImmediate();
    assert.equal(changes.length,count+2);
  });

  await t.test("Delete and Mac Backspace use the same safe move and ignore typing and key repeats",async()=>{
    const count=changes.length;
    button(".row");
    await setImmediate();
    for (const key of ["Delete","Backspace"]) {
      element("#search","input").dispatchEvent(new window.KeyboardEvent("keydown",{key,bubbles:true}));
      document.dispatchEvent(new window.KeyboardEvent("keydown",{key,repeat:true}));
      press(key,true);
    }
    button("#new-message");
    await setImmediate();
    press("Delete");
    button("#discard");
    await setImmediate();
    assert.equal(changes.length,count);
    for (const key of ["Delete","Backspace"]) {
      button(".row");
      await setImmediate();
      press(key);
      t.mock.timers.tick(8100);
      await setImmediate();
      assert.equal(changes.at(-1)?.destination,"Bin");
    }
    assert.equal(changes.length,count+2);
    button('#accounts button[title="Корзина"]');
    await setImmediate();
    press("Delete");
    assert.equal(changes.length,count+2);
  });

  await t.test("settings shortcut and sidebar entry target the settings window",async()=>{
    button("#settings");
    press(",",true);
    await setImmediate();
    assert.equal(settingsOpened,2);
  });

  await t.test("the trash button moves the automatic first row while its HTML is still loading",async()=>{
    const slow=Promise.withResolvers<Body>();
    delay=slow.promise;
    emit("showInbox",address);
    await setImmediate();
    delay=undefined;
    assert.equal(element("#subject").textContent,"INBOX 7");
    button("#trash");
    await setImmediate();
    assert.equal(element("#subject").textContent,"INBOX 6");
    assert.ok(!element("#undo-bar").hidden);
    slow.resolve({text:"Late reply",html:"<p>Late reply</p>"});
    await setImmediate();
    assert.match(element("#email-html","iframe").srcdoc,/Formatted/);
    button("#commit-delete");
    await setImmediate();
    assert.deepEqual(changes.at(-1),{source:inbox,destination:"Bin"});
  });

  await t.test("Delete still works while the automatic read flag is being saved",async()=>{
    const start=changes.length;
    const pending=Promise.withResolvers<ChangeResult>();
    unread=true;
    writing=pending.promise;
    emit("preferences",{...prefs,autoRead:true});
    emit("showInbox",address);
    await setImmediate();
    writing=undefined;
    assert.deepEqual(changes.slice(start),[{source:inbox,unread:false}]);
    assert.equal(element("#actions").inert,false);
    assert.equal(element("#trash","button").disabled,false);
    press("Delete");
    await setImmediate();
    assert.equal(element("#subject").textContent,"INBOX 6");
    pending.resolve({outcome:"confirmed",needsRefresh:false});
    await setImmediate();
    assert.equal(document.querySelectorAll(".row").length,1);
    button("#commit-delete");
    await setImmediate();
    assert.deepEqual(changes.at(-1),{source:inbox,destination:"Bin"});
    emit("preferences",prefs);
  });

  await t.test("automatic first row honors auto-read and ignores a late reply from another folder",async()=>{
    const start=changes.length;
    emit("preferences",{...prefs,autoRead:true});
    unread=true;
    const slow=Promise.withResolvers<Body>();
    delay=slow.promise;
    emit("showInbox",address);
    await setImmediate();
    assert.equal(changes.length,start);
    delay=undefined;
    button('#accounts button[title="Work"]');
    await setImmediate();
    assert.equal(element("#email-html","iframe").hidden,false);
    assert.deepEqual(changes.slice(start),[{source,unread:false}]);
    assert.ok(!element(".row").classList.contains("unread"));
    slow.resolve(body);
    await setImmediate();
    button(".row");
    await setImmediate();
    assert.equal(changes.length,start+1);
    emit("preferences",prefs);
    unread=true;
    emit("showInbox",address);
    await setImmediate();
    button(".row");
    await setImmediate();
    assert.equal(changes.length,start+1);
  });

  await t.test("toolbar search spans all mailboxes from a folder, narrows and restores the folder",async()=>{
    const other="second@example.invalid";
    emit("accounts",{accounts:[...accounts,{address:other,folders:[
      {name:"INBOX"},{name:"All",attrs:["\\All"]},{name:"Spam",attrs:["\\Junk"]},{name:"Label"}
    ]}]});
    button('#accounts button[title="Work"]');
    await setImmediate();
    const start=requests.length;
    press("f",true);
    await setImmediate();
    assert.equal(element("#search-options").hidden,false);
    for(const text of ["old","  отчёт  "]) {
      element("#search","input").value=text;
      dispatch("#search","input");
    }
    t.mock.timers.tick(410);
    await setImmediate();
    const calls=requests.slice(start);
    assert.ok(calls.every(r=>!r.local && r.query==="отчёт" && !r.filter));
    assert.deepEqual(calls.filter(r=>r.address===address).map(r=>r.folder),["INBOX","Work","Bin","Sent"]);
    assert.deepEqual(calls.filter(r=>r.address===other).map(r=>r.folder),["All","Spam"]);
    assert.equal(element("#folder").textContent,"Результаты");
    assert.equal(element(".row small").textContent,address+" · Входящие");
    button("#search-here");
    t.mock.timers.tick(410);
    await setImmediate();
    assert.equal(requests.length,start+calls.length+1);
    assert.equal(requests.at(-1)?.folder,"Work");
    assert.equal(element(".row small").textContent,address+" · Work");
    button("#search-all");
    button("#clear-search");
    t.mock.timers.tick(410);
    await setImmediate();
    assert.equal(element("#search","input").value,"");
    assert.equal(element("#folder").textContent,"Work");
    assert.equal(requests.at(-1)?.query,"");
    assert.equal(element("#search-options").hidden,true);
  });

  await t.test("a sync keeps the virtual window, selection, reader and collapsed mailbox",async()=>{
    const page=handlers.page;
    let newest=50;
    handlers.page=({folder})=>({
      messages:Array.from({length:50},(_,i)=>({...message,folder,uid:newest-i,subject:"Mail "+(newest-i)})),
      validity:5,next:0
    });
    try {
      emit("accounts",{accounts});
      emit("showInbox",address);
      await setImmediate();
      const list=element("#list");
      const height=parseFloat(element(".row").style.height);
      list.scrollTop=15*height+8;
      dispatch("#list","scroll");
      await setImmediate();
      const visible=document.querySelectorAll(".row");
      assert.ok(visible.length>5 && visible.length<50);
      button(".row:nth-child(6)");
      await setImmediate();
      const row=element('.row[aria-current="true"]');
      const frame=element("#email-html","iframe");
      assert.equal(element("#subject").textContent,"Mail 35");
      assert.ok(!frame.hidden);
      const group=element("#accounts details");
      group.removeAttribute("open");
      newest++;
      emit("accounts",{accounts,changed:address});
      await setImmediate();
      assert.equal(list.scrollTop,16*height+8);
      assert.equal(element('.row[aria-current="true"]'),row);
      assert.equal(element("#subject").textContent,"Mail 35");
      assert.equal(element("#email-html","iframe"),frame);
      assert.ok(!element("#accounts details").hasAttribute("open"));
      assert.equal(element("#accounts details"),group);
    } finally {handlers.page=page;}
  });
  await t.test("disconnecting the sender never silently changes identity or resets typed text",async()=>{
    const second={address:"second@example.invalid",folders:[{name:"INBOX"}]};
    emit("accounts",{accounts:[...accounts,second]});
    await setImmediate();
    button("#new-message");
    await setImmediate();
    const from=element("#from","select");
    const editor=element("#draft","textarea");
    from.value=address;
    editor.value="still here";
    dispatch("#draft","input");
    emit("accounts",{accounts:[second]});
    await setImmediate();
    assert.equal(editor.value,"still here");
    assert.equal(from.value,"");
    assert.match(element("#save-status").textContent,/отключён/);
    assert.ok(element("#send","button").disabled);
    assert.ok(element("#save-close","button").disabled);
    from.value=second.address;
    dispatch("#from","change");
    await setImmediate();
    button("#save-close");
    await setImmediate();
    assert.equal(element("#composer","dialog").open,false);
    assert.ok([...drafts.values()].some(d=>d.address===second.address && d.body==="still here"));
  });

});
