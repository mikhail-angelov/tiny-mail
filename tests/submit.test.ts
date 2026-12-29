import test from "node:test";
import assert from "node:assert/strict";
import { drafts } from "../src/backend/drafts.ts";
import { submissions } from "../src/backend/submit.ts";
import type { Response, Send } from "../src/backend/protocol.ts";
import type { Submission } from "../src/shared/contract.ts";
import { address, connected, fail, source } from "./fixtures.ts";

type Store=NonNullable<Parameters<typeof submissions>[0]["store"]>;
async function setup(send:Send<"submit">,store:Store={
  beginAttempt:()=>"started",finishAttempt(){},remove(){}
}) {
  const draftFiles = drafts(async()=>["/example/test.txt"]);
  const draft = draftFiles.beginDraft();
  const files = await draftFiles.pickFiles({draft});
  const input:Submission = {draft,fileIDs:files.map(f=>f.id),address,to:address,subject:"",
    body:"text",replyID:"",forward:null};
  const accounts = connected();
  const manager = {
    beginSubmit(owner:{sending?:boolean}) { owner.sending=true;return true; },
    endSubmit(owner:{sending?:boolean}) { owner.sending=false; }
  };
  const submit = submissions({store,draftFiles,accounts,manager,secrets:{get:async()=>"fake"},send});
  return {submit,input,draftFiles,accounts};
}

test("SMTP connection loss after send preserves attachments and never retries",async()=>{
  let attempts = 0;
  const {submit,input,draftFiles,accounts} = await setup(async cmd=>{
    attempts++;
    assert.deepEqual(cmd.files,["/example/test.txt"]);
    return {error:"offline"};
  });
  assert.equal((await submit(input,fail)).error,"submission");
  assert.equal(attempts,1);
  assert.deepEqual(draftFiles.selectedFiles(input.draft,input.fileIDs),["/example/test.txt"]);
  assert.equal(accounts.get(address)?.sending,false);
});

test("invisible attachments and a failed forward never reach SMTP",async()=>{
  const {submit,input} = await setup(fail);
  assert.equal((await submit({...input,fileIDs:[]},fail)).error,"file");
  assert.equal((await submit({...input,forward:source},async()=>({error:"expired"}))).error,"expired");
});

test("double submit is suppressed and only a confirmed send closes the draft",async()=>{
  const response = Promise.withResolvers<Response<"submit">>();
  const {submit,input,draftFiles} = await setup(async()=>response.promise);
  const sending = submit(input,fail);
  assert.equal((await submit(input,fail)).error,"busy");
  response.resolve({});
  assert.deepEqual(await sending,{});
  assert.throws(()=>draftFiles.selectedFiles(input.draft,input.fileIDs));
});

test("SMTP waits for durable state and never retries an uncertain draft implicitly",async()=>{
  let sends=0;
  let state:"failed"|"fresh"|"unknown"="failed";
  const {submit,input}=await setup(async()=>{sends++;return {error:"offline"};},{
    beginAttempt(data) {
      if (state==="failed") throw new Error("disk");
      if (state==="unknown") return data.retry?"retry":"blocked";
      state="unknown";
      return "started";
    },finishAttempt:fail,remove:fail
  });
  assert.equal((await submit(input,fail)).error,"local");
  assert.equal(sends,0);
  state="fresh";
  await submit(input,fail);
  assert.equal((await submit(input,fail)).error,"submission");
  assert.equal(sends,1);
  await submit({...input,retry:true},fail);
  assert.equal(sends,2);
});

test("confirmed SMTP is recorded before cleanup and never reported as failed on a delete error",async()=>{
  const steps:string[]=[];
  const {submit,input}=await setup(async()=>{steps.push("smtp");return {};},{
    beginAttempt(){steps.push("begin");return "started";},
    finishAttempt(_,outcome){steps.push(outcome);},
    remove(){steps.push("delete");fail();}
  });
  assert.deepEqual(await submit(input,fail),{cleanupFailed:true});
  assert.deepEqual(steps,["begin","smtp","sent","delete"]);
});
