import "tsx/esm";
import test from "node:test";
import assert from "node:assert/strict";
import { agent } from "../src/backend/agent.ts";
import type { RemotePage } from "../src/backend/protocol.ts";
import type { Header } from "../src/shared/contract.ts";
import { address, connected, header } from "./fixtures.ts";

const first="1".repeat(64), second="2".repeat(64);

function fixture(messages:Header[]=[header]) {
  const accounts=connected();
  const details:string[]=[];
  const effects:string[]=[];
  const deps:Parameters<typeof agent>[0]={
    accounts,tr:(_,en)=>en,
    confirm:async(_client,_credential,_action,detail)=>{details.push(detail);return true;},
    open:async url=>{effects.push(url);return true;},
    setup:value=>{effects.push(value);return true;},
    send:async()=>({validity:1,messages,text:"body"})
  };
  return {accounts,details,effects,deps};
}

type Session=ReturnType<typeof agent>;
const request=(a:Session,op:string,input:object={},session=first,signal?:AbortSignal)=>
  a.handle({op,input,session,client:'Pi',credential:first},signal);

async function search(a:Session) {
  const result=await request(a,"search_mail",{address,limit:20});
  assert.ok("messages" in result && result.messages);
  return result.messages;
}

test("session approval covers later calls but message ids belong to one process",async()=>{
  const {details,deps}=fixture();
  const a=agent(deps);
  const [item]=await search(a);
  assert.ok(item);
  assert.deepEqual(await request(a,"read_mail",{id:item.id},second),{error:"expired"});
  assert.ok("text" in await request(a,"read_mail",{id:item.id}));
  assert.ok("accounts" in await request(a,"list_accounts"));
  assert.equal(details.length,1);
  assert.ok("accounts" in await request(a,"list_accounts",{},second));
  assert.equal(details.length,2);
  assert.deepEqual(await request(a,"read_mail",{id:item.id},second),{error:"expired"});
});

test("Mail.ru onboarding opens the login form and returns safe instructions",async()=>{
  const {deps,effects}=fixture();
  const a=agent(deps);
  const result=await request(a,"prepare_account",{address:"New@Mail.ru"});
  assert.ok("help" in result && result.help==="https://help.mail.ru/mail/login/mailer/");
  assert.deepEqual(effects,["new@mail.ru"]);
  assert.deepEqual(await request(a,"prepare_account",{address:"a@mail.ru",password:"x"}),{error:"invalid request"});
});

test("cancelled approval releases the slot without pairing or opening a form",async()=>{
  const {deps,effects}=fixture();
  const late=Promise.withResolvers<boolean>();
  let prompts=0;
  deps.confirm=async()=>++prompts===1?late.promise:true;
  const a=agent(deps);
  const client=new AbortController();
  const pending=request(a,"prepare_account",{address:"new@gmail.com"},first,client.signal);
  assert.deepEqual(await request(a,"list_accounts"),{error:"busy"});
  client.abort();
  assert.ok("accounts" in await request(a,"list_accounts",{},second));
  late.resolve(true);
  await pending;
  assert.deepEqual(effects,[]);
  assert.ok("accounts" in await request(a,"list_accounts"));
  assert.equal(prompts,3);
});

test("revoking a session during confirmation or an IMAP operation prevents disclosure",async()=>{
  const {deps,effects}=fixture();
  const late=Promise.withResolvers<boolean>();
  const a=agent({...deps,confirm:()=>late.promise});
  const pending=request(a,"prepare_account",{address:"new@gmail.com"});
  a.close();
  late.resolve(true);
  assert.ok("error" in await pending);
  assert.deepEqual(effects,[]);
  const started=Promise.withResolvers<void>();
  const response=Promise.withResolvers<RemotePage & {text:string}>();
  const b=agent({...deps,send:()=>{started.resolve();return response.promise;}});
  const mail=request(b,"search_mail",{address});
  await started.promise;
  b.close();
  response.resolve({messages:[header],validity:1,text:"body"});
  assert.ok("error" in await mail);
});

test("tickets expire, are evicted and cannot cross account replacement",async t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  const {accounts,deps}=fixture(Array.from({length:20},(_,i)=>({...header,uid:i+1})));
  const a=agent(deps);
  const items=await search(a);
  for (let i=0;i<4;i++) await search(a);
  const read=(id?:string)=>request(a,"read_mail",{id});
  await request(a,"search_mail",{address,limit:1});
  assert.deepEqual(await read(items[0]?.id),{error:"expired"});
  assert.ok("text" in await read(items[1]?.id));
  t.mock.timers.tick(600000);
  assert.deepEqual(await read(items[1]?.id),{error:"expired"});
  const [fresh]=await search(a);
  accounts.set(address,{attempt:0,folders:[]});
  assert.deepEqual(await read(fresh?.id),{error:"expired"});
});

test("catalog keeps exact searchable names and reports account and byte limits",async()=>{
  const {accounts,deps}=fixture();
  const folders=Array.from({length:50},(_,i)=>({name:"收".repeat(230)+i}));
  for (let i=0;i<21;i++) accounts.set("u"+i+"@gmail.com",{attempt:0,folders:[]});
  const a=agent(deps);
  const many=await request(a,"list_accounts");
  assert.ok("accounts" in many && many.accounts && many.more && many.accounts.length===20);
  for (const value of accounts.values()) value.folders=folders;
  const result=await request(a,"list_accounts");
  assert.ok("accounts" in result && result.accounts);
  assert.ok(Buffer.byteLength(JSON.stringify(result)+"\n")<=256*1024);
  assert.equal(result.accounts[0]?.folders[0],folders[0]?.name);
  assert.ok(result.more && result.accounts.length<20);
  for (const account of result.accounts) {
    assert.deepEqual(account.folders,folders.slice(0,account.folders.length).map(f=>f.name));
  }
});

test("reconnecting the same account expires reads, searches and prior tickets",async()=>{
  for (const phase of ["before","read","page"]) {
    const {accounts,deps}=fixture();
    const owner=accounts.get(address);
    assert.ok(owner);
    const send=deps.send;
    let stale=false;
    const a=agent({...deps,send:async cmd=>{
      if (stale) owner.session=2;
      if (cmd.op==="page") return {...await send(cmd),text:""};
      return {...await send(cmd),messages:[],validity:1};
    }});
    const [item]=await search(a);
    if (phase==="before") owner.session=1;
    stale=true;
    const result=phase==="page"?await request(a,"search_mail",{address}):await request(a,"read_mail",{id:item?.id});
    assert.ok("error" in result && result.error);
  }
});

test("sparse pages preserve validity and the limit, reject stale or stalled cursors",async()=>{
  for (const mode of ["visible","stale","stalled"]) {
    const {deps}=fixture();
    let calls=0;
    const a=agent({...deps,send:async cmd=>{
      assert.equal(cmd.op,"page");
      assert.equal(cmd.limit,1);
      assert.equal(cmd.validity,calls?7:0);
      assert.equal(cmd.before,[undefined,12,10][calls]);
      calls++;
      assert.ok(calls<=3);
      return {validity:mode==="stale" && calls===2?8:7,
        messages:calls===3?[header]:[],next:calls===1 || mode==="stalled"?12:10,text:""};
    }});
    const result=await request(a,"search_mail",{address,limit:1});
    if (mode==="visible") assert.ok("messages" in result && result.messages?.length===1 && calls===3);
    else assert.ok("error" in result && calls===2);
  }
});
