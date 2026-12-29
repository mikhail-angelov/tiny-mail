import test from "node:test";
import assert from "node:assert/strict";
import { decodeResponse } from "../src/backend/protocol.ts";
import { header } from "./fixtures.ts";

test("reject malformed Go pages, non-boolean flags and invalid generations",()=>{
  const page = {serial:1,validity:7,messages:[header]};
  assert.deepEqual(decodeResponse("page",page),{validity:7,messages:[header]});
  for (const bad of [{validity:0},{messages:[{...header,unread:1}]},{next:-2},{messages:null}]) {
    assert.equal(decodeResponse("page",{...page,...bad}).error,"offline");
  }
});

test("missing or contradictory acknowledgements are never confirmations",()=>{
  assert.equal(decodeResponse("move",{serial:3}).error,"offline");
  assert.equal(decodeResponse("move",{error:"write",outcome:"confirmed"}).error,"offline");
  assert.equal(decodeResponse("submit",{serial:1,unexpected:true}).error,"offline");
  assert.deepEqual(decodeResponse("submit",{serial:1}),{serial:1});
  assert.equal(decodeResponse("seen",{serial:2,outcome:"confirmed"}).outcome,"confirmed");
});

test("nullable attributes and links in Go JSON remain usable",()=>{
  assert.ok(!decodeResponse("login",{folders:[{name:"INBOX",attrs:null,sep:""}]}).error);
  assert.ok(!decodeResponse("read",{text:"",attachments:[],links:null}).error);
});
