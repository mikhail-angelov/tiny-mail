import test from "node:test";
import assert from "node:assert/strict";
import { composeFields } from "../src/frontend/services/composer.ts";
import { address, message } from "./fixtures.ts";

const scope = {type:"inbox",title:"Inbox"};

test("reply fields use reply-to and original thread without changing a new draft",()=>{
  const m = {...message,date:1,subject:"Topic",sender:"Local",address:"original"};
  const body = {replyTo:"reply",messageID:"old",text:"first\nsecond"};
  const reply = composeFields("reply",m,body,scope,[]);
  assert.equal(reply.to,"reply");
  assert.equal(reply.replyID,"old");
  assert.match(reply.text,/> second/);
  assert.equal(composeFields("new",undefined,null,scope,[{address,folders:[]}]).replyID,"");
});
