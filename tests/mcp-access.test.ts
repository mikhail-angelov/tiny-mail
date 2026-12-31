import test from "node:test";
import assert from "node:assert/strict";
import { mcpAccess } from "../src/backend/mcp-access.ts";
import type { MailApp } from "../src/backend/state.ts";

test("permanent access requires a matching private credential and is revocable",async()=>{
  const disk=new Map<string,unknown>();
  const store={get:async (name:string)=>disk.get(name),set:async (name:string,value:unknown)=>{disk.set(name,value);return true;}};
  const dialogs:string[]=[];
  const app={show(){},win:{open(id:string){dialogs.push(id);},close(){}}} as MailApp;
  const secret="a".repeat(64);
  let access=await mcpAccess(app,store,()=>{});
  function ask(key=secret,client="Pi") {
    return access.allow(client,key,"List accounts","", "en",new AbortController().signal);
  }
  async function dialog() {
    for(let i=0;i<50 && !dialogs.length;i++) await new Promise(resolve=>setTimeout(resolve,2));
    const window=dialogs.shift();
    assert.ok(window);
    return {window,origin:"file://"};
  }
  const first=ask();
  const firstWindow=await dialog();
  access.consent("always",app as TinyApp,firstWindow);
  assert.ok(await first);
  assert.ok(!JSON.stringify([...disk]).includes(secret));
  access=await mcpAccess(app,store,()=>{});
  assert.ok(await ask());
  assert.deepEqual(dialogs,[]);
  const other=ask("b".repeat(64));
  access.closed((await dialog()).window);
  assert.equal(await other,false);
  const renamed=ask(secret,"Other");
  access.consent("session",app as TinyApp,await dialog());
  assert.ok(await renamed);
  assert.deepEqual(access.clients(),["Pi"]);
  assert.ok(await access.forget());
  access=await mcpAccess(app,store,()=>{});
  const after=ask();
  const current=await dialog();
  assert.throws(()=>access.consent("always",app as TinyApp,firstWindow));
  access.consent("deny",app as TinyApp,current);
  assert.equal(await after,false);
});
