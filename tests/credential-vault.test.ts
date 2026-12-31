import test from "node:test";
import assert from "node:assert/strict";
import { credentialVault } from "../src/backend/credential-vault.ts";
import { confirmedStore } from "../src/backend/store.ts";

const addresses=["one@gmail.com","two@yandex.ru","three@outlook.com"] as const;
const values=["test-only-один","test-only-two",JSON.stringify({refreshToken:"test-only-token"})];

function fixture() {
  const keys=new Map<string,string>();
  const disk=new Map<string,unknown>();
  const reads:string[]=[];
  const faults={deny:false,save:false};
  const store=confirmedStore({
    get:async name=>structuredClone(disk.get(name)),
    async set(name,value) {
      if (faults.save) return false;
      disk.set(name,structuredClone(value));
      return true;
    }
  });
  const keychain={
    async get(name:string) {
      reads.push(name);
      if (faults.deny) throw new Error("denied");
      return keys.get(name) ?? null;
    },
    async set(name:string,value:string) { keys.set(name,value); return true; }
  };
  return {keys,disk,reads,faults,open:()=>credentialVault(keychain,store)};
}

test("three accounts share one Keychain read across sync, send and token refresh",async()=>{
  const {keys,disk,reads,open}=fixture();
  const first=open();
  await Promise.all(addresses.map((address,i)=>first.set(address,values[i] ?? assert.fail())));
  assert.deepEqual(await Promise.all(addresses.map(first.get)),values);
  assert.equal(keys.size,1);
  assert.equal(Array.from(keys.keys()).some(name=>addresses.some(address=>address===name)),false);
  assert.ok(!JSON.stringify([...disk]).includes("test-only"));
  reads.length=0;
  const next=open();
  assert.deepEqual(await Promise.all(addresses.map(next.get)),values);
  await Promise.all([next.set(addresses[2],"new-token"),next.set(addresses[1],"new-password")]);
  assert.equal(await next.get(addresses[1]),"new-password");
  assert.equal(reads.length,1);
  await next.delete(addresses[0]);
  const reopened=open();
  assert.equal(await reopened.get(addresses[2]),"new-token");
  assert.equal(await reopened.get(addresses[1]),"new-password");
  assert.equal(await reopened.get(addresses[0]),null);
});

test("denial stays latched across accounts until explicit retry",async()=>{
  const {reads,open,faults}=fixture();
  const first=open();
  await Promise.all(addresses.map((address,i)=>first.set(address,values[i] ?? assert.fail())));
  const next=open();
  reads.length=0;
  faults.deny=true;
  const attempts=await Promise.allSettled(addresses.map(next.get));
  assert.ok(attempts.every(r=>r.status==="rejected"));
  assert.equal(reads.length,1);
  faults.deny=false;
  await assert.rejects(next.get(addresses[0]));
  next.retry();
  assert.deepEqual(await Promise.all(addresses.map(next.get)),values);
  assert.equal(reads.length,2);
});

test("missing and removed accounts never query Keychain by address",async()=>{
  const {keys,open,reads}=fixture();
  const address=addresses[0];
  keys.set(address,"unrelated");
  const vault=open();
  assert.equal(await vault.get(address),null);
  assert.equal(await vault.delete(address),true);
  assert.deepEqual(reads,[]);
  assert.equal(keys.get(address),"unrelated");
});

test("a failed vault update keeps the saved password",async()=>{
  const {open,faults}=fixture();
  const vault=open();
  const address=addresses[0];
  await vault.set(address,"original");
  faults.save=true;
  await assert.rejects(vault.set(address,"replacement"));
  faults.save=false;
  assert.equal(await open().get(address),"original");
});

test("a missing master key or swapped ciphertext cannot silently replace saved credentials",async()=>{
  const {keys,disk,open}=fixture();
  const first=open();
  const [a,b]=["a@gmail.com","b@gmail.com"] as const;
  await first.set(a,"first");
  await first.set(b,"second");
  const entries=disk.get("mailVault") as Record<string,unknown>;
  [entries[a],entries[b]]=[entries[b],entries[a]];
  await assert.rejects(open().get(a));
  keys.clear();
  await assert.rejects(open().get(b));
  await assert.rejects(open().set(b,"replacement"));
  assert.equal(keys.size,0);
});
