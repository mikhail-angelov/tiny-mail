import type { MailApp } from "./state.ts";

// Tiny.js mutates its in-memory map before flushing the whole file. No other
// key may flush an unconfirmed value between the failed write and rollback.
export function confirmedStore(store:MailApp["store"]):MailApp["store"] {
  let pending=Promise.resolve();
  return {
    get:key=>pending.then(()=>store.get(key)),
    set(key,value) {
      const write=pending.then(async()=>{
        const previous=await store.get(key);
        try {
          if (await store.set(key,value)) return true;
        } catch {
          // Restore memory on a transport error as well as a failed flush.
        }
        await store.set(key,previous ?? null);
        return false;
      });
      pending=write.then(()=>{},()=>{});
      return write;
    }
  };
}
