import { object, parse, record, string } from "valibot";
import type { MailApp } from "./state.ts";

const keyName="Tiny Mail vault";
const vaultName="mailVault";
const schema=record(string(),object({data:string()}));
const encoder=new TextEncoder();
const decoder=new TextDecoder("utf-8",{fatal:true});

function decode(text:string) {
  return Uint8Array.from(atob(text),c=>c.charCodeAt(0));
}

async function encrypt(key:CryptoKey,address:string,value:string) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const algorithm={name:"AES-GCM",iv,additionalData:encoder.encode(address)};
  const bytes=new Uint8Array(await crypto.subtle.encrypt(algorithm,key,encoder.encode(value)));
  return btoa(String.fromCharCode(...iv,...bytes));
}

async function decrypt(key:CryptoKey,address:string,data:string) {
  const bytes=decode(data);
  const algorithm={name:"AES-GCM",iv:bytes.slice(0,12),additionalData:encoder.encode(address)};
  return decoder.decode(await crypto.subtle.decrypt(algorithm,key,bytes.slice(12)));
}

export function credentialVault(keychain:Pick<TinySecrets,"get"|"set">,store:MailApp["store"]) {
  let key:CryptoKey|undefined;
  let blocked=false;
  let pending=Promise.resolve();

  // Serialize the first unlock and all read-modify-write operations, including token rotation.
  function run<T>(address:string,task:()=>Promise<T>) {
    const result=pending.then(()=>{
      if (!address.includes("@")) throw new Error("invalid");
      return task();
    });
    pending=result.then(()=>{},()=>{});
    return result;
  }

  async function readKey() {
    if (blocked) throw new Error("keychain");
    try { return await keychain.get(keyName); }
    catch (error) { blocked=true; throw error; }
  }

  async function load() {
    return parse(schema,await store.get(vaultName) ?? {});
  }

  async function save(records:Awaited<ReturnType<typeof load>>) {
    if (!await store.set(vaultName,records)) throw new Error("local");
  }

  async function unlock(empty:boolean) {
    if (key) return key;
    let raw=await readKey();
    if (raw===null) {
      // Never replace a missing key while any encrypted credentials still exist.
      if (!empty) throw new Error("keychain");
      raw=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      if (!await keychain.set(keyName,raw) || await readKey()!==raw) throw new Error("keychain");
    }
    const bytes=decode(raw);
    if (bytes.length!==32) throw new Error("keychain");
    try {
      key=await crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
      return key;
    } finally { bytes.fill(0); }
  }

  return {
    retry() { blocked=false; },
    get(address:string) {
      return run(address,async()=>{
        const entry=(await load())[address];
        return entry ? decrypt(await unlock(false),address,entry.data) : null;
      });
    },
    set(address:string,value:string) {
      return run(address,async()=>{
        const records=await load();
        const master=await unlock(!Object.keys(records).length);
        records[address]={data:await encrypt(master,address,value)};
        await save(records);
        return true;
      });
    },
    delete(address:string) {
      return run(address,async()=>{
        const records=await load();
        if (!records[address]) return true;
        delete records[address];
        await save(records);
        return true;
      });
    }
  };
}
