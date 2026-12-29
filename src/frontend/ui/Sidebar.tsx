import { label, language, t } from "../services/i18n.ts";
import type { AccountInfo } from "../../shared/contract.ts";
import { scopeTitle, type Scope } from "../services/context.ts";
import type { createDrafts } from "../services/drafts.ts";
import { names, role } from "../services/mail.ts";
import { errors } from "../services/messages.ts";
import { useMail } from "./MailContext.ts";

const favorites=[
  {type:"inbox",title:"Входящие",icon:<svg viewBox="0 0 24 24"><path d="M2 14 6 5h12l4 9v5H2zm0 0h6l2 3h4l2-3h6"/></svg>},
  {type:"unread",title:"Непрочитанные",icon:<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4" fill="currentColor"/></svg>},
  {type:"flagged",title:"С флажком",icon:<svg viewBox="0 0 24 24"><path d="M5 22V4c5-5 9 4 15-1v11c-6 5-10-4-15 1"/></svg>},
];

function FolderButton({folder,depth=0,disabled=false}:{folder:Scope;depth?:number;disabled?:boolean}) {
  const mail=useMail();
  const {scope,choose,storageFailed}=mail;
  return <button data-folder={folder.type} title={scopeTitle(folder)} disabled={disabled || storageFailed.value}
    style={folder.address?{paddingLeft:12+13*Math.min(6,depth)}:undefined}
    aria-pressed={scope.value.type===folder.type} onClick={()=>choose(folder)}>{scopeTitle(folder)}</button>;
}

function Mailbox({account}:{account:AccountInfo}) {
  const {address}=account;
  const folders=[...account.folders].sort((a,b)=>Number(b.name==="INBOX")-Number(a.name==="INBOX") || a.name.localeCompare(b.name));
  if (!folders.some(f=>f.name==="INBOX")) folders.unshift({name:"INBOX"});
  return <details data-address={address} open>
    <summary title={address}>{address}</summary>
    {folders.map(f=>{
      const parts=f.sep?f.name.split(f.sep):[f.name];
      const title=f.name==="INBOX"?"Входящие":names[role(f)] || parts.at(-1) || f.name;
      const folder={type:JSON.stringify([address,f.name]),address,folder:f.name,title,custom:f.name!=="INBOX" && !role(f)};
      const disabled=f.attrs?.some(x=>["\\noselect","\\nonexistent"].includes(x.toLowerCase())) ?? false;
      return <FolderButton key={f.name} folder={folder} depth={parts.length-1} disabled={disabled}/>;
    })}
  </details>;
}

export function Sidebar({drafts,openSettings}:{drafts:ReturnType<typeof createDrafts>;openSettings:()=>void}) {
  const mail=useMail();
  const {accounts,scope,choose,storageFailed}=mail;
  const {compose,showDrafts}=drafts;
  const boxes=accounts.value;
  const failed=boxes.find(a=>a.error);
  const updated=Math.max(0,...boxes.map(a=>a.updated || 0));
  const status=storageFailed.value?t("Не удалось открыть хранилище"):failed?.error?errors[failed.error]:
    boxes.some(a=>a.busy)?t("Синхронизация…"):updated?t("Обновлено в ")+new Date(updated).toLocaleTimeString(language.value)+" · "+
    (boxes.every(a=>a.idle)?"IMAP IDLE":"IMAP"):"IMAP";
  return <nav id="sidebar" aria-label={t("Ящики")}>
    <button id="new-message" disabled={!boxes.some(a=>!a.removing)} onClick={()=>compose("new")}>
      <svg viewBox="0 0 24 24"><path d="M13 5H4v15h15v-9M9 15l1-4L19 2l3 3-9 9z"/></svg>{t("Написать")}
    </button>
    <h2>{t("Избранное")}</h2>
    {favorites.map(({type,title,icon})=><button key={type} data-folder={type} aria-label={label(title)} disabled={storageFailed.value}
      aria-pressed={scope.value.type===type} onClick={()=>choose({type,title})}>{icon}{label(title)} <span/></button>)}
    <button id="local-drafts" title={t("Черновики, сохранённые только на этом Mac")} disabled={storageFailed.value}
      onClick={showDrafts}><svg viewBox="0 0 24 24"><path d="M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4"/></svg>{t("Мои черновики")}</button>
    <div id="special">{["sent","drafts","archive","trash"].map(type=>
      boxes.some(a=>a.folders.some(f=>role(f)===type)) &&
        <FolderButton key={type} folder={{type,title:names[type] || type}}/>)}</div>
    <div id="accounts">{boxes.map(account=><Mailbox key={account.address} account={account}/>)}</div>
    <button id="setup-mail" hidden={!!boxes.length || storageFailed.value} onClick={openSettings}>{t("＋ Подключить ящик")}</button>
    <button id="settings" title={t("Настройки (⌘,)")} aria-keyshortcuts="Meta+," onClick={openSettings}>
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M10 2h4l.7 2.5 2 .9L19 4.2l2.8 3-1.3 2.2.7 2.2 2 1v3l-2.6.6-1.2 2 1 2-3 2-2-1.5-2.4.4-1 2H9l-.7-2.6-2-1-2 .8-2.3-3 1.4-2-.5-2.2L1 12V9l2.5-.7 1-2-.8-2 3-2 2 1.3z" transform="translate(1 1) scale(.9)"/></svg>{t("Настройки…")}
    </button>
    <footer id="sync" role="status">{status}</footer>
  </nav>;
}
