import { array, nullable, object, parse, string } from "valibot";

type Store = Pick<TinyApp["store"],"get"|"set">;
const schema = object({accounts:array(string()),pendingRemoval:nullable(string())});
const key = "mailRegistry";

export function registry(store:Store) {
  let committed:{accounts:string[];pendingRemoval:string|null} = {accounts:[],pendingRemoval:null};

  async function load() {
    // Migrate the existing on-disk account list on the first successful write.
    const snapshot:unknown = await store.get(key) ?? {
      accounts:await store.get("accounts") ?? [],
      pendingRemoval:await store.get("pendingRemoval") ?? null
    };
    committed = parse(schema,snapshot);
    return committed;
  }

  async function save(accounts:string[],pendingRemoval:string|null) {
    const next = {accounts,pendingRemoval};
    try {
      if (!await store.set(key,next)) throw new Error("store");
    } catch (error) {
      // Tiny.js updates its memory even on a failed flush. Restore the entire
      // confirmed snapshot before another key can persist a stale deletion.
      await store.set(key,committed);
      throw error;
    }
    committed = next;
  }

  return {load,save,registered:(address:string)=>committed.accounts.includes(address),get pending(){return committed.pendingRemoval;}};
}
