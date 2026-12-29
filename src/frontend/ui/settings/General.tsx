import { language, t } from "../../services/i18n.ts";
import { useLayoutEffect, useState } from "preact/hooks";
import type { PermissionStatus, Preferences } from "../../../shared/contract.ts";
import type { SettingsService } from "../../services/settings.ts";
import { errors } from "../../services/messages.ts";
import { notify } from "../notice.tsx";

export function General({settings}:{settings:SettingsService}) {
  const [prefs,setPrefs]=useState<Preferences>();
  const [permission,setPermission]=useState<PermissionStatus>();
  const [saving,setSaving]=useState(false);
  useLayoutEffect(()=>{
    settings.load().then(({prefs,status})=>{
      setPrefs(prefs);
      setPermission(status);
    }).catch(()=>notify(errors.local));
  },[]);
  useLayoutEffect(()=>{
    if (prefs) {
      language.value=prefs.language ?? "ru";
      document.documentElement.lang=language.value;
      document.title=t("Настройки")+" · Tiny Mail";
    }
    document.documentElement.style.colorScheme=prefs && prefs.theme!=="system"?prefs.theme:"light dark";
  },[prefs?.theme,prefs?.language]);
  useLayoutEffect(()=>{
    if (!prefs || saving) return;
    let active=true;
    async function refresh() {
      const status=await settings.permission();
      if (active) setPermission(status);
    }
    window.addEventListener("focus",refresh);
    return ()=>{ active=false; window.removeEventListener("focus",refresh); };
  },[prefs,saving]);

  async function save(change:Partial<Preferences>) {
    if (!prefs || saving) return;
    setSaving(true);
    const result=await settings.save(prefs,change);
    if (result.status) setPermission(result.status);
    if (result.prefs) setPrefs(result.prefs);
    else notify(t("Не удалось сохранить настройки"));
    setSaving(false);
  }
  async function reset() {
    const ok=await settings.resetWidths().catch(()=>false);
    notify(ok?t("Исходная ширина панелей восстановлена"):t("Не удалось сбросить ширину панелей"));
  }
  const disabled=!prefs || saving;
  const hint=permission==="denied"?t("Разрешите в Системных настройках → Уведомления → Tiny Mail."):
    permission==="unsupported"?t("Уведомления недоступны на этом устройстве."):
    permission==="undetermined"?t("При включении macOS запросит разрешение."):
    permission==="granted"?t("При поступлении новых писем во «Входящие»."):t("Проверяем разрешение macOS…");

  return <>
    <h2>{t("Оформление")}</h2>
    <div class="group">
      <label class="row">{t("Язык")}
        <select id="language" disabled={disabled} value={prefs?.language ?? "ru"} onChange={event=>{
          const language=event.currentTarget.value;
          if (language==="ru" || language==="en") void save({language});
        }}>
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select>
      </label>
      <label class="row">{t("Тема оформления")}
        <select id="theme" disabled={disabled} value={prefs?.theme ?? "system"} onChange={event=>{
          const theme=event.currentTarget.value;
          if (theme==="system" || theme==="light" || theme==="dark") void save({theme});
        }}>
          <option value="system">{t("Как в macOS")}</option>
          <option value="light">{t("Светлая")}</option>
          <option value="dark">{t("Тёмная")}</option>
        </select>
      </label>
      <div class="row"><span>{t("Ширина панелей")}<small>{t("Размеры сохраняются при перетаскивании границ.")}</small></span>
        <button id="reset-widths" onClick={reset}>{t("Сбросить")}</button>
      </div>
    </div>
    <h2>{t("Почта")}</h2>
    <div class="group">
      <label class="row"><span>{t("Отмечать письма прочитанными")}<small>{t("При открытии письма, после загрузки его содержимого.")}</small></span>
        <input id="auto-read" role="switch" type="checkbox" disabled={disabled} checked={!!prefs?.autoRead}
          onChange={event=>save({autoRead:event.currentTarget.checked})}/>
      </label>
      <label class="row"><span>{t("Уведомления о новой почте")}<small id="permission">{hint}</small></span>
        <input id="notify" role="switch" type="checkbox" disabled={disabled || permission==="denied" || permission==="unsupported"}
          checked={!!prefs?.notifications && permission==="granted"} onChange={event=>save({notifications:event.currentTarget.checked})}/>
      </label>
    </div>
  </>;
}
