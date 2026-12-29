import { language, t } from "../../services/i18n.ts";
import { useState } from "preact/hooks";
import { provider } from "../../../shared/providers.ts";
import { Login } from "./Login.tsx";
import type { AccountInfo } from "../../../shared/contract.ts";
import type { SettingsService } from "../../services/settings.ts";
import { errors } from "../../services/messages.ts";
import { ruleSettings } from "../../services/rules.ts";
import { notify } from "../notice.tsx";

interface AccountProps {
  settings:SettingsService;
  accounts:AccountInfo[];
  selected:string;
  select:(address:string)=>void;
}

export function Accounts({settings,accounts,selected,select}:AccountProps) {
  const account=accounts.find(a=>a.address===selected);
  const [editing,setEditing]=useState<string|null>(null);
  async function remove() {
    if (!selected || !confirm(t("Отключить ")+selected+t(" и удалить его локальные черновики, кеш и данные входа из Tiny Mail? Письма на сервере останутся."))) return;
    const result=await settings.disconnect(selected);
    if (result.error) notify(errors[result.error]);
  }
  return <>
    <div class="heading"><h2>{t("Почтовые ящики")}</h2><button id="add" class="primary" onClick={()=>setEditing("")}>{t("＋ Подключить ящик")}</button></div>
    <div class="group" id="account-list" data-empty={t("Нет подключённых ящиков")}>
      {accounts.map(a=><button key={a.address} value={a.address} aria-pressed={a.address===selected} onClick={()=>select(a.address)}>
        {a.address}<small>{a.removing?errors.removal:a.error?errors[a.error]:a.busy?t("Синхронизация…"):
          a.updated?t("Обновлено в ")+new Date(a.updated).toLocaleTimeString(language.value):t("Подключение…")}</small>
      </button>)}
    </div>
    <div id="account-tools" class="line" hidden={!account}>
      <button id="remove" class="danger" disabled={!account || account.busy} onClick={remove}>
        {account?.removing?t("Повторить отключение"):t("Отключить…")}
      </button>
      <button id="replace" disabled={!account || account.busy || account.removing} onClick={()=>setEditing(selected)}>{provider(selected)==="microsoft"?t("Войти заново…"):t("Обновить пароль…")}</button>
    </div>
    <p>{t("Gmail, Яндекс Почта, Mail.ru и Microsoft (Bing). Данные входа хранятся в Связке ключей macOS.")}</p>
    {editing!==null && <Login settings={settings} address={editing} close={address=>{
      setEditing(null);
      if (address) select(address);
    }}/>}
  </>;
}

export function Rules({settings,accounts,selected,select}:AccountProps) {
  const active=accounts.filter(a=>!a.removing);
  const address=active.find(a=>a.address===selected)?.address ?? active[0]?.address ?? "";
  const site=ruleSettings(address);
  const hint=site?t("В браузере проверьте, что выбран ящик ")+address+".":
    address?t("Страница правил для этого ящика неизвестна."):t("Сначала подключите почтовый ящик.");
  function open() {
    if (site) settings.link({url:site.url}).catch(()=>notify(t("Не удалось открыть правила")));
  }
  return <>
    <h2>{t("Правила для входящих")}</h2>
    <div class="group">
      <label class="row">{t("Ящик")}
        <select id="rule-account" value={address} disabled={!active.length} onChange={event=>select(event.currentTarget.value)}>
          {active.map(a=><option key={a.address} value={a.address}>{a.address}</option>)}
        </select>
      </label>
      <div class="row"><span id="rule-hint">{hint}</span>
        <button id="rules-open" class="primary" disabled={!site} onClick={open}>{site?t("Открыть в ")+site.name:t("Открыть фильтры")}</button>
      </div>
    </div>
    <p>{t("Создавайте, изменяйте и удаляйте правила в настройках провайдера. Они работают на сервере, даже когда Tiny Mail закрыт.")}</p>
  </>;
}
