import type { Api, Credentials, PermissionStatus, Preferences } from "../../shared/contract.ts";

export function createSettings(api:Api<"notifications"|"preferences"|"savePreferences"|"connect"|"startMicrosoft"|"finishMicrosoft"|"disconnect"|"link"|"resetWidths">) {
  async function permission(enable=false):Promise<PermissionStatus> {
    try { return await api.notifications({enable}); }
    catch { return "unsupported"; }
  }

  async function load() {
    const [prefs,status]=await Promise.all([api.preferences(),permission()]);
    return {prefs,status};
  }

  async function save(prefs:Preferences,change:Partial<Preferences>) {
    const next={...prefs,...change};
    const status=change.notifications?await permission(true):undefined;
    if (status) next.notifications=status==="granted";
    const saved=await api.savePreferences(next).catch(()=>false);
    return {prefs:saved?next:null,status};
  }

  async function connect(input:Credentials) {
    const address=input.address.trim().toLowerCase();
    const result=await api.connect({...input,address}).catch(()=>({error:"local" as const}));
    return {address,result};
  }

  async function startMicrosoft(address:string,clientId:string,replace:boolean) {
    return api.startMicrosoft({address:address.trim().toLowerCase(),clientId:clientId.trim(),replace})
      .catch(()=>({error:"local" as const}));
  }

  async function finishMicrosoft(id:string) {
    return api.finishMicrosoft({id}).catch(()=>({error:"local" as const}));
  }

  function disconnect(address:string) {
    return api.disconnect({address}).catch(()=>({error:"local" as const}));
  }

  return {load,permission,save,connect,startMicrosoft,finishMicrosoft,disconnect,link:api.link,resetWidths:api.resetWidths};
}

export type SettingsService=ReturnType<typeof createSettings>;
