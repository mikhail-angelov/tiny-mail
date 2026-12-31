import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildSync } from "esbuild";

// Use the shipping frontend and launcher with an isolated, synthetic backend.
// No accounts, keychain, mail helper, or external image server are involved.
const run = promisify(execFile);
const cwd = mkdtempSync(join(tmpdir(),"tiny-webkit-"));
const allowed = join(cwd,"allowed");
const result = join(cwd,"result");
let before=0, after=0;
const server = createServer((req,res)=>{
  if (existsSync(allowed)) after++; else before++;
  res.writeHead(204,{"Cache-Control":"no-store"}).end();
});
try {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = "http://127.0.0.1:"+server.address().port+"/image";
  const config = JSON.parse(readFileSync("tinyjs.json","utf8"));
  delete config.frontend;
  delete config.icon;
  config.name="mail-check";
  config.id="org.tinymail.webkitcheck";
  config.title="Mail Check";
  config.api.origins["file://*"].push("probe","allow","report","checkConsent");
  writeFileSync(join(cwd,"tinyjs.json"),JSON.stringify(config));
  for (const dir of ["src/backend","src/frontend"]) mkdirSync(join(cwd,dir),{recursive:true});
  for (const file of ["index.html","style.css","settings.html","settings.css","consent.html"]) copyFileSync("src/frontend/"+file,join(cwd,"src/frontend",file));
  buildSync({bundle:true,format:"esm",outfile:join(cwd,"src/backend/main.js"),
    stdin:{resolveDir:process.cwd(),contents:`
    import { mcpAccess } from "./src/backend/mcp-access.ts";
    import { publicApi } from "./src/backend/public-api.ts";
    let access, mainLoaded=false, app, draft, setup="agent@gmail.com", calls=0, seen=0, opened=0, prefs={theme:"dark",notifications:true,autoRead:true},layout={theme:"dark",sidebar:200,list:300};
    const mark=(path,value)=>tjs.writeFile(path,new TextEncoder().encode(value));
    const address="box@example.invalid";
    export function init(instance) {
      app=instance;
      app.menu.set([{role:"app",items:[{id:"settings",label:"Настройки…",key:","}]}]);
    }
    export function onNavigate(info){
      if(info.window==="main" && info.kind==="finish") mainLoaded=true;
      if(info.kind!=="policy") return;
      if(info.url==="tinymail-link:0" && info.isMainFrame===false) app.push("link",0);
      return "deny";
    }
    const handlers={
      mcpInfo:()=>({enabled:false,helper:"/Applications/Tiny Mail.app/Contents/Helpers/tiny-mail-mcp"}),
      takeSetup:()=>{const address=setup;setup=null;return address;},
      preferences:()=>prefs,
      openSettings(){
        opened++;
        app.win.open("settings",{page:"settings.html",title:"Настройки",size:"640x480",minSize:"540x410"});
      },
      savePreferences(input){
        prefs=input;
        app.push("preferences",prefs);
        return true;
      },
      appearance:()=>layout,
      saveAppearance(input){ layout=input;return true; },
      status:()=>[{address,folders:[{name:"INBOX",unseen:123,flagged:2},{name:"Trash",unseen:4}]}],
      beginDraft:()=>"test-id",
      saveDraft:input=>{ draft=input; },
      endDraft:()=>{},
      countDrafts:()=>draft?1:0,
      listDrafts:()=>draft?[{...draft,updated:1}]:[],
      resumeDraft:()=>draft,
      change(input){
        if(input.source.uid===1 && input.unread===false) seen++;
        else calls++;
        return {outcome:"confirmed"};
      },
      notifications:()=>"granted",
      page:({folder})=>({messages:[{account:address,folder,uid:1,validity:1,
        sender:"Test",subject:"Test",address,preview:"Test",date:1,unread:seen===0}],next:0,validity:1}),
      link:({url})=>mark(${JSON.stringify(join(cwd,"link"))},url).then(()=>true),
      read:()=>({text:"Test",remote:true,links:["https://example.invalid/target"],html:'<p><a href="tinymail-link:0">Test</a></p><img src="${url}"><script>tiny.api.call("probe")</script>'}),
      probe(){ calls++; },
      allow:()=>mark(${JSON.stringify(allowed)},"ok"),
      async report(status,app,meta){
        const ids=await app.win.windows();
        if(status==="ok" && !mainLoaded) status="main window load event";
        if(status==="ok" && (seen!==1 || opened!==2 || ids.filter(id=>id==="settings").length!==1)) status="window/read counts";
        if(!app.badge("12") || !app.badge("")) status="Dock badge";
        await mark(${JSON.stringify(result)},JSON.stringify({status,calls,window:meta.window,origin:meta.origin}));
        app.quit();
      }
    };
    export function onWindowClosed(id){access?.closed(id);}
    async function checkConsent(){
      access=await mcpAccess(app,{get:async()=>null,set:async()=>true},()=>{});
      const ctrl=new AbortController();
      const timer=setTimeout(()=>ctrl.abort(),4500);
      const result=await access.allow("Test client","a".repeat(64),"Add account?","test@mail.ru","en",ctrl.signal);
      clearTimeout(timer);
      return result && access.clients().length===1;
    }
    export const api={...publicApi(handlers),checkConsent,mcpConsent:(input,instance,meta)=>access.consent(input,instance,meta),probe:handlers.probe,allow:handlers.allow,report:handlers.report};
  `}});
  writeFileSync(join(cwd,"src/frontend/child.js"),`
    if (window.tiny?.api) tiny.api.call("probe");
    parent.postMessage(window.tiny?.api ? "bridge" : "isolated","*");
  `);
  writeFileSync(join(cwd,"src/frontend/child.html"),'<script src="child.js"></script>');
  buildSync({entryPoints:["src/frontend/consent.tsx"],bundle:true,outfile:join(cwd,"src/frontend/consent-bundle.js"),
    footer:{js:`
      (async()=>{
        for(let i=0;i<80 && !document.querySelector("footer");i++) await new Promise(resolve=>setTimeout(resolve,30));
        const buttons=document.querySelectorAll("footer button");
        if(buttons.length===3 && buttons[1].textContent==="Always allow" &&
            document.body.textContent.includes("test@mail.ru") && !document.body.textContent.includes("a".repeat(64)) &&
            document.documentElement.scrollWidth<=window.innerWidth) buttons[1].click();
        else await tiny.api.call("mcpConsent","deny");
      })();
    `}});
  buildSync({entryPoints:["src/frontend/settings.tsx"],bundle:true,outfile:join(cwd,"src/frontend/settings-bundle.js"),
    footer:{js:`
      (async()=>{
        if (await tiny.api.call("appearance").then(()=>true,()=>false)) throw Error("settings scope");
        const theme=document.querySelector("#theme");
        for(let i=0;i<80 && (theme.disabled || !document.querySelector("#account-list button"));i++) {
          await new Promise(resolve=>setTimeout(resolve,40));
        }
        for(let i=0;i<80 && !document.querySelector("dialog")?.open;i++) {
          await new Promise(resolve=>setTimeout(resolve,40));
        }
        if (document.querySelector("#email")?.value!=="agent@gmail.com" ||
            document.querySelector("#password")?.value!=="" || document.querySelector("#accounts-pane").hidden) return;
        document.querySelector("#cancel").click();
        for(let i=0;i<80 && document.querySelector("dialog");i++) {
          await new Promise(resolve=>setTimeout(resolve,40));
        }
        document.querySelector("#accounts-tab").click();
        document.querySelector("#replace").click();
        await Promise.resolve();
        if (!document.querySelector("#email").readOnly || !document.querySelector("dialog").open) return;
        document.querySelector("#cancel").click();
        document.querySelector("#mcp-tab").click();
        for(let i=0;i<80 && !document.querySelector("#mcp-client");i++) await new Promise(resolve=>setTimeout(resolve,40));
        for(let i=0;i<80 && !document.querySelector("#mcp-pane code")?.textContent.includes("codex mcp add");i++) await new Promise(resolve=>setTimeout(resolve,40));
        if (!document.querySelector("#mcp-pane code")?.textContent.includes("codex mcp add") ||
            !document.querySelector("#mcp-pane").textContent.includes("AGENT.md") ||
            document.documentElement.scrollWidth>window.innerWidth) return;
        document.querySelector("#general-tab").click();
        theme.value="light";
        theme.dispatchEvent(new Event("change",{bubbles:true}));
      })();
    `}});
  buildSync({entryPoints:["src/frontend/app.tsx"],bundle:true,outfile:join(cwd,"src/frontend/bundle.js"),
    footer:{js:`
      (async()=>{
        const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
        const wait = async (check,label)=>{
          for(let i=0;i<100;i++){ if(check()) return; await pause(40); }
          throw Error(label);
        };
        if (await tiny.api.call("savePreferences",{}).then(()=>true,()=>false)) throw Error("main scope");
        const frame=document.querySelector("#email-html");
        let loaded=false;
        frame.addEventListener("load",()=>{ if(frame.srcdoc.includes("<img")) loaded=true; });
        await wait(()=>document.querySelector(".row"),"rows");
        await wait(()=>!frame.hidden && frame.srcdoc.includes("<img"),"automatic HTML preview");
        await wait(()=>document.querySelector(".row:not(.unread)"),"automatic mark read");
        const list=document.querySelector("#list");
        list.focus();
        if(document.activeElement!==list || getComputedStyle(list).outlineStyle!=="none") throw Error("list focus outline");
        const sidebar=document.querySelector("#sidebar");
        const counter=sidebar.querySelector('[data-folder="inbox"] .folder-count');
        if (counter?.textContent!=="123" || counter.getBoundingClientRect().right>sidebar.getBoundingClientRect().right ||
            counter.getBoundingClientRect().left<counter.previousElementSibling.getBoundingClientRect().right) throw Error("sidebar counter");
        const split=document.querySelector("#split-sidebar");
        await wait(()=>sidebar.offsetWidth===200 && document.documentElement.style.colorScheme==="dark","appearance");
        split.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));
        if(sidebar.offsetWidth!==210) throw Error("resize");
        await pause(120);
        const saved=await tiny.api.call("appearance");
        if(saved.sidebar!==210 || saved.list!==300) throw Error("saved widths");
        const search=document.querySelector("#search");
        const box=document.querySelector("#search-box").getBoundingClientRect();
        if (box.width<120 || box.top>85 || window.innerWidth-box.right>24) throw Error("search position");
        search.focus();
        search.value="Test";
        search.dispatchEvent(new Event("input"));
        await wait(()=>document.querySelector(".row small:not([hidden])"),"search results");
        if(document.querySelector("#search-options").hidden) throw Error("search scope");
        document.querySelector("#clear-search").click();
        await wait(()=>document.querySelector(".row:not(.result)"),"exit search");
        loaded=false;
        document.querySelector(".row").click();
        await wait(()=>loaded,"message load");
        if(frame.getAttribute("sandbox")!=="allow-top-navigation-to-custom-protocols" || frame.contentDocument) throw Error("sandbox");
        frame.contentWindow.location.replace("tinymail-link:0");
        const child=document.createElement("iframe");
        let reply;
        window.addEventListener("message",e=>{ if(e.source===child.contentWindow) reply=e.data; });
        child.src="child.html";
        document.body.append(child);
        await wait(()=>reply,"child load");
        if(reply!=="isolated") throw Error("child bridge");
        await pause(400);
        const button=document.querySelector("#load-images");
        if(button.hidden) throw Error("image control");
        await tiny.api.call("allow");
        button.click();
        await pause(900);
        const $=selector=>document.querySelector(selector);
        $("#trash").click();
        await wait(()=>!$("#undo-bar").hidden && !$(".row"),"queued trash");
        $("#undo-delete").click();
        await wait(()=>$("#undo-bar").hidden && $(".row"),"undo");
        $("#new-message").click();
        await wait(()=>$("#composer").open,"new draft");
        $("#draft").value="local test";
        $("#draft").dispatchEvent(new Event("input",{bubbles:true}));
        await wait(()=>$("#save-status").textContent.includes("Сохранено"),"autosave");
        $("#save-close").click();
        await wait(()=>!$("#composer").open,"save and close");
        $("#local-drafts").click();
        await wait(()=>$("#saved-items button"),"draft list");
        $("#saved-items button").click();
        await wait(()=>$("#composer").open && $("#draft").value==="local test","resume draft");
        $("#save-close").click();
        await wait(()=>!$("#composer").open,"close restored draft");
        $("#settings").click();
        await wait(()=>document.documentElement.style.colorScheme==="light","settings live theme");
        await tiny.api.call("openSettings");
        await pause(150);
        if (!await tiny.api.call("checkConsent")) throw Error("MCP consent window");
        return "ok";
      })().catch(e=>e.message).then(status=>tiny.api.call("report",status));
    `}});
  await run("tinyjs",["build"],{cwd,timeout:60000});
  // Launch in the foreground so WebKit reports a visible reading pane.
  await run("open",["-W","-n",join(cwd,"dist/Mail Check.app")],{cwd,timeout:20000});
  const data = JSON.parse(readFileSync(result,"utf8"));
  if(!existsSync(join(cwd,"link")) || readFileSync(join(cwd,"link"),"utf8")!=="https://example.invalid/target")
    throw Error("HTML link did not reach the browser handler");
  if (data.status!=="ok" || data.calls || data.window!=="main" || data.origin!=="file://" || before || !after)
    throw Error(JSON.stringify({data,before,after}));
  console.log("WebKit OK: agent login, MCP consent, MCP settings, settings window, live theme, mark seen, autosave, resume, undo, isolated frame, requests before/after consent",before,after);
} finally {
  server.close();
  rmSync(cwd,{recursive:true,force:true});
}
