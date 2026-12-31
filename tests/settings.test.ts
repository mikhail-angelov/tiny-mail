import "tsx/esm";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import type { Events, Handlers, Preferences } from "../src/shared/contract.ts";
import { errors } from "../src/frontend/services/messages.ts";
import { element } from "./dom.ts";
import { address } from "./fixtures.ts";

const loadSettings = () => import("../src/frontend/settings.tsx");

test("Tiny Mail settings window",async t=>{
  const dom = new JSDOM(readFileSync("src/frontend/settings.html","utf8"));
  const {window} = dom;
  const {document} = window;
  t.after(()=>window.close());
  const dialogs = window.HTMLDialogElement.prototype;
  dialogs.showModal = function(){ this.open=true; };
  dialogs.close = function(){ this.open=false;this.dispatchEvent(new window.Event("close")); };
  const button = (selector:string)=>element(selector).click();
  const dispatch = (selector:string,type:string)=>element(selector).dispatchEvent(new window.Event(type,{bubbles:true,cancelable:true}));
  const events = new window.EventTarget();
  function emit<K extends keyof Events>(name:K,data:Events[K]) {
    events.dispatchEvent(new window.CustomEvent(name,{detail:data}));
  }
  const links:string[]=[];
  let connecting:Promise<object>|undefined;
  const removed:string[]=[];
  let prefs:Preferences={theme:"system",autoRead:true,notifications:true};
  let resets=0;
  let setup:string|null=null;
  const handlers:Pick<Handlers,"mcpInfo"|"takeSetup"|"status"|"connect"|"startMicrosoft"|"finishMicrosoft"|"disconnect"|"preferences"|"savePreferences"|"notifications"|"resetWidths"|"link">={
    mcpInfo:()=>({enabled:false,helper:"/Applications/Tiny Mail.app/Contents/Helpers/tiny-mail-mcp"}),
    takeSetup:()=>{const address=setup;setup=null;return address;},
    status:()=>[{address,folders:[]}],
    startMicrosoft:({address,clientId})=>address==="test@hotmail.com" && clientId==="test-app"?{id:"flow",code:"EXAMPLE"}:{error:"clientId"},
    finishMicrosoft:({id})=>id==="flow"?{pending:true}:{error:"microsoft"},
    connect:()=>connecting ?? {error:"login"},
    disconnect:({address})=>{removed.push(address);return {};},
    preferences:()=>prefs,
    savePreferences:value=>{prefs=value;return true;},
    notifications:({enable})=>enable?"granted":"undetermined",
    resetWidths:()=>{resets++;return true;},
    link:({url})=>{links.push(url);return true;}
  };
  Object.assign(globalThis,{
    document,window,HTMLElement:window.HTMLElement,Option:window.Option,confirm:()=>true,
    tiny:{api:{
      async call<K extends keyof typeof handlers>(name:K,input:Parameters<typeof handlers[K]>[0]) {
        return handlers[name](input);
      },
      on(name:string,fn:(detail:unknown)=>void) {
        const handler=(event:Event)=>{if(event instanceof window.CustomEvent) fn(event.detail);};
        events.addEventListener(name,handler);
        return ()=>events.removeEventListener(name,handler);
      }
    }}
  });
  await loadSettings();
  await setImmediate();
  t.mock.timers.enable({apis:["setTimeout"]});

  await t.test("general preferences apply immediately and request permission explicitly",async()=>{
    for (const [language,title] of [["en","Accounts"],["ru","Учётные записи"]] as const) {
      element("#language","select").value=language;
      dispatch("#language","change");
      await setImmediate();
      assert.equal(prefs.language,language);
      assert.equal(document.documentElement.lang,language);
      assert.equal(element("#accounts-tab").textContent,title);
    }
    element("#theme","select").value="dark";
    dispatch("#theme","change");
    await setImmediate();
    assert.equal(document.documentElement.style.colorScheme,"dark");
    button("#auto-read");
    await setImmediate();
    assert.equal(prefs.autoRead,false);
    button("#notify");
    await setImmediate();
    assert.ok(element("#notify","input").checked);
    button("#reset-widths");
    await setImmediate();
    assert.equal(resets,1);
  });

  await t.test("MCP guide shows the live menu state and copies only the chosen client command",async()=>{
    const helper="/Applications/Tiny Mail.app/Contents/Helpers/tiny-mail-mcp";
    let copied="";
    Object.defineProperty(window.navigator,"clipboard",{value:{writeText:async (text:string)=>{copied=text;}}});
    button("#mcp-tab");
    await setImmediate();
    assert.equal(element("#mcp-pane").hidden,false);
    assert.equal(element("#mcp-status").textContent,"Выключен");
    button("#mcp-pane .mcp-copy button");
    await setImmediate();
    assert.equal(copied,"codex mcp add tiny-mail -- '"+helper+"'");
    assert.match(element("#mcp-pane").textContent,/Contents\/Resources\/AGENT\.md.*prepare_account/);
    emit("mcpInfo",{enabled:true,helper});
    await setImmediate();
    assert.equal(element("#mcp-status").textContent,"Включён до выхода");
    assert.match(element("#mcp-pane").textContent,/Пароль для MCP не нужен/);
    for (const [client,text] of [
      ["claude","claude mcp add --transport stdio --scope local tiny-mail -- '"+helper+"'"],
      ["pi","pi mcp add tiny-mail -- '"+helper+"'"],
      ["opencode",JSON.stringify({mcp:{"tiny-mail":{type:"local",command:[helper],timeout:120000}}},null,2)],
      ["stdio",helper]
    ] as const) {
      element("#mcp-client","select").value=client;
      dispatch("#mcp-client","change");
      await setImmediate();
      assert.equal(element("#mcp-pane code").textContent,text);
      button("#mcp-pane .mcp-copy button");
      await setImmediate();
      assert.equal(copied,text);
      if (client==="opencode") {
        assert.match(element("#mcp-pane").textContent,/opencode\.json/);
        assert.equal(element("#mcp-pane details code").textContent,"opencode mcp add tiny-mail -- '"+helper+"'");
      }
    }
    emit("mcpInfo",{enabled:false,helper});
    await setImmediate();
    assert.equal(element("#mcp-status").textContent,"Выключен");
  });

  await t.test("manual login and subsequent agent forms keep separate credentials",async()=>{
    button("#accounts-tab");
    button("#add");
    await setImmediate();
    element("#email","input").value="manual@gmail.com";
    element("#password","input").value="synthetic";
    setup="test@hotmail.com";
    emit("accountSetup",true);
    await setImmediate();
    assert.equal(element("#email","input").value,"manual@gmail.com");
    button("#cancel");
    await setImmediate();
    assert.equal(element("#email","input").value,"test@hotmail.com");
    element("#client-id","input").value="test-app";
    dispatch("form","submit");
    await setImmediate();
    assert.equal(element(".device code").textContent,"EXAMPLE");
    setup="next@gmail.com";
    emit("accountSetup",true);
    await setImmediate();
    assert.equal(element("#email","input").value,"test@hotmail.com");
    button("#cancel");
    await setImmediate();
    assert.equal(element("#email","input").value,"next@gmail.com");
    assert.equal(element("#password","input").value,"");
    assert.equal(document.querySelector(".device"),null);
    assert.equal(element("button[type=submit]").textContent,"Подключить");
    button("#cancel");
    await setImmediate();
  });

  await t.test("agent prepares the address without providing credentials",async()=>{
    setup="new@gmail.com";
    emit("accountSetup",true);
    await setImmediate();
    assert.ok(!element("#accounts-pane").hidden);
    assert.equal(element("#email","input").value,"new@gmail.com");
    assert.equal(element("#password","input").value,"");
    button("#cancel");
    await setImmediate();
  });

  await t.test("update password for the selected mailbox and remove only that account",async()=>{
    button("#accounts-tab");
    await setImmediate();
    assert.ok(!element("#accounts-pane").hidden);
    button("#replace");
    await setImmediate();
    assert.equal(element("#email","input").value,address);
    assert.ok(element("#email","input").readOnly);
    button("#cancel");
    await setImmediate();
    button("#remove");
    await setImmediate();
    assert.deepEqual(removed,[address]);
  });

  await t.test("a late successful login cannot close a new account dialog",async()=>{
    const slow = Promise.withResolvers<object>();
    connecting=slow.promise;
    button("#add");
    await setImmediate();
    dispatch("form","submit");
    button("#cancel");
    await setImmediate();
    button("#add");
    await setImmediate();
    element("#email","input").value="other@example.invalid";
    slow.resolve({});
    connecting=undefined;
    await setImmediate();
    assert.ok(element("dialog","dialog").open && !element("button[type=submit]","button").disabled);
    assert.equal(element("#email","input").value,"other@example.invalid");
    button("#cancel");
    await setImmediate();
  });

  await t.test("login rejection clears the password",async()=>{
    button("#add");
    await setImmediate();
    element("#password","input").value="fake";
    dispatch("form","submit");
    await setImmediate();
    assert.equal(element("#password","input").value,"");
    assert.equal(element("#error").textContent,errors.login);
    button("#cancel");
    await setImmediate();
  });

  await t.test("provider help follows the email and Microsoft never receives the password field",async()=>{
    button("#add");
    await setImmediate();
    assert.equal(document.querySelectorAll(".guides > details").length,4);
    for (const [domain,name] of [["ya.ru","Яндекс Почта"],["mail.ru","Mail.ru"],["gmail.com","Gmail"],["hotmail.com","Microsoft (Bing)"]] as const) {
      element("#email","input").value="test@"+domain;
      dispatch("#email","input");
      await setImmediate();
      assert.equal(element(".guides summary").textContent,name);
      assert.equal(document.querySelectorAll(".guides > details").length,1);
      if (domain==="gmail.com") {
        element("#password","input").value="temporary";
        button(".guides button");
        await setImmediate();
        assert.equal(links.at(-1),"https://myaccount.google.com/apppasswords");
      }
    }
    assert.equal(document.querySelector("#password"),null);
    assert.equal(element("#client-id","input").value,"");
    element("#client-id","input").value="test-app";
    dispatch("form","submit");
    await setImmediate();
    assert.equal(element(".device code").textContent,"EXAMPLE");
    button(".device button");
    await setImmediate();
    assert.equal(links.at(-1),"https://microsoft.com/devicelogin");
    dispatch("form","submit");
    await setImmediate();
    assert.match(element("#error").textContent,/браузере/);
    button("#cancel");
    await setImmediate();
  });

  await t.test("server rules open the chosen provider only",async()=>{
    const providers=[
      ["gmail.com","https://mail.google.com/mail/u/0/#settings/filters"],
      ["ya.ru","https://mail.yandex.ru/#setup/filters"],
      ["bk.ru","https://e.mail.ru/settings/filters"],
      ["outlook.com","https://outlook.live.com/mail/0/options/mail/rules"]
    ] as const;
    const boxes=providers.map(([host])=>({address:"test@"+host,folders:[{name:"INBOX"}]}));
    emit("accounts",{accounts:boxes});
    await setImmediate();
    button("#rules-tab");
    for (const [host,url] of providers) {
      element("#rule-account","select").value="test@"+host;
      dispatch("#rule-account","change");
      await setImmediate();
      assert.ok(element("#rule-hint").textContent.includes("test@"+host));
      button("#rules-open");
      await setImmediate();
      assert.equal(links.at(-1),url);
      assert.ok(!element("#rules-pane").hidden);
    }
    emit("accounts",{accounts:[]});
    await setImmediate();
    assert.ok(element("#rules-open","button").disabled);
  });
});
