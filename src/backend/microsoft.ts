import * as v from "valibot";
import type { Api, Credentials, Methods } from "../shared/contract.ts";
import { provider } from "../shared/providers.ts";

const endpoint="https://login.microsoftonline.com/consumers/oauth2/v2.0/";
const scope="offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send";
const client=v.pipe(v.string(),v.uuid());
const text=v.pipe(v.string(),v.nonEmpty());
const seconds=v.pipe(v.number(),v.integer(),v.minValue(1));
const device=v.object({device_code:text,user_code:text,expires_in:seconds,interval:v.optional(seconds,5)});
const tokens=v.object({access_token:text,refresh_token:v.optional(text),expires_in:seconds});
const stored=v.object({clientId:client,refreshToken:text});
type Connect=(input:Credentials,secret:string)=>Promise<Methods["connect"]["output"]>;
type Flow={id:string;replace:boolean;address:string;clientId:string;deviceCode:string;expires:number;interval:number;next:number};

async function post(http:typeof fetch,path:"devicecode"|"token",fields:Record<string,string>) {
  try {
    const response=await http(endpoint+path,{
      method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams(fields).toString(),redirect:"error",signal:AbortSignal.timeout(15000)
    });
    if (response.status>=500 || response.status===429) return {error:"network"};
    const result:unknown=await response.json();
    if (response.ok) return result;
    return v.parse(v.object({error:text}),result);
  } catch { return {error:"network"}; }
}

function readError(raw:unknown) {
  const result=v.safeParse(v.object({error:text}),raw);
  return result.success?result.output.error:undefined;
}

function readTokens(raw:unknown) {
  const result=v.safeParse(tokens,raw);
  return result.success?result.output:undefined;
}

function failure(raw:unknown) {
  const error=readError(raw);
  if (error==="network") return {error:"network"} as const;
  if (error==="invalid_client" || error==="unauthorized_client") return {error:"clientId"} as const;
  return {error:"microsoft"} as const;
}

// Only the user code and an opaque handle leave the backend. A single settings
// window can authorize one mailbox at a time. No polling after it closes.
export function microsoftAuth(secrets:Pick<TinySecrets,"get"|"set">,connect:Connect,http=fetch,now=Date.now) {
  let flow:Flow|undefined;
  let attempt=0;
  const access=new Map<string,{token:string;until:number}>();
  const refreshing=new Map<string,Promise<string|null>>();

  const start:Api<"startMicrosoft">["startMicrosoft"]=async ({address,clientId,replace})=>{
    if (typeof address!=="string" || !v.is(v.pipe(v.string(),v.email()),address) || provider(address)!=="microsoft") return {error:"provider"};
    if (!v.is(client,clientId)) return {error:"clientId"};
    const current=++attempt;
    flow=undefined;
    const raw=await post(http,"devicecode",{client_id:clientId,scope});
    if (attempt!==current) return {error:"microsoft"};
    const result=v.safeParse(device,raw);
    if (!result.success) return failure(raw);
    const {device_code,user_code,expires_in,interval}=result.output;
    const id=crypto.randomUUID();
    flow={id,replace:replace===true,address:address.trim().toLowerCase(),clientId,deviceCode:device_code,
      expires:now()+expires_in*1000,interval:interval*1000,next:now()+interval*1000};
    return {id,code:user_code};
  };

  function remember(address:string,data:v.InferOutput<typeof tokens>) {
    access.set(address,{token:data.access_token,until:now()+(data.expires_in-120)*1000});
  }

  const finish:Api<"finishMicrosoft">["finishMicrosoft"]=async ({id})=>{
    const current=flow;
    if (!current || current.id!==id || now()>=current.expires) return {error:"microsoft"};
    if (now()<current.next) return {pending:true};
    current.next=Infinity;
    const {address,clientId,deviceCode}=current;
    const raw=await post(http,"token",{client_id:clientId,device_code:deviceCode,
      grant_type:"urn:ietf:params:oauth:grant-type:device_code"});
    if (flow!==current) return {error:"microsoft"};
    const error=readError(raw);
    if (error==="authorization_pending" || error==="slow_down") {
      if (error==="slow_down") current.interval+=5000;
      current.next=now()+current.interval;
      return {pending:true};
    }
    flow=undefined;
    const data=readTokens(raw);
    if (!data?.refresh_token) return failure(raw);
    const secret=JSON.stringify({clientId,refreshToken:data.refresh_token});
    const result=await connect({address,password:data.access_token,replace:current.replace},secret);
    if (result.error==="login") return {error:"microsoft"};
    if (!result.error) remember(address,data);
    return result;
  };

  async function refresh(address:string) {
    const previous=await secrets.get(address);
    if (!previous) return null;
    const {clientId,refreshToken}=v.parse(stored,JSON.parse(previous));
    const raw=await post(http,"token",{client_id:clientId,grant_type:"refresh_token",refresh_token:refreshToken,scope});
    const data=readTokens(raw);
    if (!data) {
      if (failure(raw).error==="network") throw new Error("network");
      return null;
    }
    if (data.refresh_token && data.refresh_token!==refreshToken) {
      try {
        if (!await secrets.set(address,JSON.stringify({clientId,refreshToken:data.refresh_token}))) throw new Error("keychain");
      } catch {
        await secrets.set(address,previous);
        throw new Error("keychain");
      }
    }
    remember(address,data);
    return data.access_token;
  }

  async function get(address:string) {
    if (provider(address)!=="microsoft") return secrets.get(address);
    const cached=access.get(address);
    if (cached && cached.until>now()) return cached.token;
    let pending=refreshing.get(address);
    if (!pending) {
      pending=refresh(address).finally(()=>refreshing.delete(address));
      refreshing.set(address,pending);
    }
    return pending;
  }
  return {start,finish,get,forget:(address:string)=>access.delete(address)};
}
