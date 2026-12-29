import type { Api, Update } from "../../shared/contract.ts";

interface AccountSource {
  api:Api<"status">;
  on:(event:"accounts",handler:(data:Update)=>void)=>()=>void;
}

export function watchAccounts(source:AccountSource,update:(data:Update)=>void,failed:()=>void) {
  let active=true;
  let initial=true;
  function receive(data:Update) {
    if (!active) return;
    const first=initial;
    initial=false;
    update(first?{...data,initial:true}:data);
  }

  // Subscribe first. The initial snapshot is useful only until the first live update.
  const stop=source.on("accounts",receive);
  source.api.status().then(
    accounts=>{ if (initial) receive({accounts}); },
    ()=>{ if (active && initial) failed(); }
  );
  return ()=>{
    active=false;
    stop();
  };
}
