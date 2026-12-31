import { t } from "../../services/i18n.ts";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AccountInfo, McpInfo, Update } from "../../../shared/contract.ts";
import type { SettingsService } from "../../services/settings.ts";
import { Notice } from "../notice.tsx";
import { Accounts, Rules } from "./Accounts.tsx";
import { Login } from "./Login.tsx";
import { Mcp } from "./Mcp.tsx";
import { General } from "./General.tsx";

interface Props {
  settings:SettingsService;
  watchMcp:(update:(value:McpInfo|null)=>void)=>()=>void;
  watchSetup:(show:(address:string)=>void)=>()=>void;
  watchAccounts:(update:(data:Update)=>void)=>()=>void;
}

export function SettingsWindow({settings,watchAccounts,watchSetup,watchMcp}:Props) {
  const tabs=[
    {id:"general",label:t("Основные"),icon:<svg viewBox="0 0 24 24"><path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="18" r="2"/></svg>},
    {id:"accounts",label:t("Учётные записи"),icon:<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="9" r="3.5"/><path d="M5 19c2-7 12-7 14 0"/></svg>},
    {id:"rules",label:t("Правила"),icon:<svg viewBox="0 0 24 24"><path d="M3 4h18l-7 8v7l-4 2v-9z"/></svg>},
    {id:"mcp",label:"MCP",icon:<svg viewBox="0 0 24 24"><path d="M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4"/></svg>}
  ];

  const [tab,setTab]=useState("general");
  const serial=useRef(0);
  const [forms,setForms]=useState<{id:number;address:string;adding:boolean}[]>([]);
  const form=forms[0];
  function login(address:string,adding:boolean) {
    const next={id:++serial.current,address,adding};
    setTab("accounts");
    // A takeSetup call can finish just after a manual login starts.
    setForms(current=>[...current,next]);
  }
  useLayoutEffect(()=>{
    if (!form) return watchSetup(address=>login(address,true));
  },[watchSetup,form]);
  const [accounts,setAccounts]=useState<AccountInfo[]>([]);
  const [selected,setSelected]=useState("");
  const [ruleAccount,setRuleAccount]=useState("");
  useLayoutEffect(()=>{
    return watchAccounts(({accounts:list,initial})=>{
      if (initial && !list.length) setTab("accounts");
      setAccounts(list);
      setSelected(old=>list.some(a=>a.address===old)?old:list[0]?.address ?? "");
      setRuleAccount(old=>list.some(a=>!a.removing && a.address===old)?old:list.find(a=>!a.removing)?.address ?? "");
    });
  },[watchAccounts]);
  function select(address:string) {
    setSelected(address);
    if (!accounts.some(a=>a.address===address && a.removing)) setRuleAccount(address);
  }
  return <>
    <div class="toolbar" role="tablist" aria-label={t("Настройки")}>
      {tabs.map(({id,label,icon},index)=>
        <button key={id} role="tab" id={id+"-tab"} aria-controls={id+"-pane"} aria-selected={tab===id}
          tabIndex={tab===id?0:-1} onClick={()=>setTab(id)} onKeyDown={event=>{
            if (event.key!=="ArrowLeft" && event.key!=="ArrowRight") return;
            event.preventDefault();
            const next=tabs[(index+tabs.length+(event.key==="ArrowLeft"?-1:1))%tabs.length];
            if (next) { setTab(next.id); document.getElementById(next.id+"-tab")?.focus(); }
          }}>{icon}{label}</button>)}
    </div>
    <main>
      <section id="general-pane" role="tabpanel" aria-labelledby="general-tab" hidden={tab!=="general"}>
        <General settings={settings}/>
      </section>
      <section id="accounts-pane" role="tabpanel" aria-labelledby="accounts-tab" hidden={tab!=="accounts"}>
        <Accounts login={address=>login(address,!address)} settings={settings} accounts={accounts} selected={selected} select={select}/>
      </section>
      <section id="rules-pane" role="tabpanel" aria-labelledby="rules-tab" hidden={tab!=="rules"}>
        <Rules settings={settings} accounts={accounts} selected={ruleAccount} select={setRuleAccount}/>
      </section>
      <section id="mcp-pane" role="tabpanel" aria-labelledby="mcp-tab" hidden={tab!=="mcp"}>
        {tab==="mcp" && <Mcp watchMcp={watchMcp}/>}
      </section>
      {form && <Login key={form.id} settings={settings} address={form.address} adding={form.adding} close={address=>{
        setForms(current=>current.filter(item=>item.id!==form.id));
        if (address) select(address);
      }}/>}
      <Notice/>
    </main>
  </>;
}
