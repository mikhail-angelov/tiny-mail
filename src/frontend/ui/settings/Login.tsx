import { t } from "../../services/i18n.ts";
import type { TargetedSubmitEvent } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { provider } from "../../../shared/providers.ts";
import type { Methods } from "../../../shared/contract.ts";
import type { SettingsService } from "../../services/settings.ts";
import { errors } from "../../services/messages.ts";
import { notify } from "../notice.tsx";

function Guide({settings,host}:{settings:SettingsService;host:ReturnType<typeof provider>}) {
  const guides={
    gmail:{
      name:"Gmail",
      steps:t("Включите двухэтапную аутентификацию в аккаунте Google. Создайте пароль приложения Tiny Mail и вставьте все 16 символов."),
      links:[[t("Создать пароль"),"https://myaccount.google.com/apppasswords"],[t("Если раздел недоступен"),"https://support.google.com/accounts/answer/185833?hl=ru"]]
    },
    yandex:{
      name:t("Яндекс Почта"),
      steps:t("В «Почтовых программах» включите IMAP и «Пароли приложений и OAuth-токены». В Яндекс ID создайте пароль типа «Почта» с именем Tiny Mail."),
      links:[[t("Яндекс ID"),"https://id.yandex.ru/security/app-passwords"],[t("Настройка IMAP"),"https://yandex.ru/support/yandex-360/customers/mail/ru/mail-clients/others"]]
    },
    mail:{
      name:"Mail.ru",
      steps:t("Привяжите телефон. Откройте «Все настройки» → «Безопасность» → «Пароли для внешних приложений». Для Tiny Mail выберите «Полный доступ к Почте»."),
      links:[[t("Инструкция Mail.ru"),"https://help.mail.ru/mail/login/mailer/"]]
    },
    microsoft:{
      name:"Microsoft (Bing)",
      steps:t("Для личной почты Outlook.com, Hotmail.com, Live.com или MSN.com включите IMAP в Outlook → «Почта» → «Пересылка и IMAP»."),
      links:[[t("Включить IMAP"),"https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com"],
        [t("Открыть Entra"),"https://entra.microsoft.com/"],[t("Регистрация"),"https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app"],
        [t("Настроить вход"),"https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration"]]
    }
  } as const;

  const guide=host && guides[host];
  function open(url:string) {
    settings.link({url}).catch(()=>notify(t("Не удалось открыть ссылку")));
  }
  return <section class="guides" aria-label={t("Инструкции по подключению")}>
    {Object.values(guides).map(item=>guide && guide!==item?null:
      <details key={item.name} open={!!guide}>
        <summary>{item.name}</summary>
        <p>{item.steps}</p>
        {item===guides.microsoft && <details class="registration">
          <summary>{t("Как получить Client ID")}</summary>
          <ol>
            <li>{t("Если у вас есть права на регистрацию в Microsoft Entra, откройте App registrations → New registration. Назовите приложение Tiny Mail и выберите Personal Microsoft accounts only.")}</li>
            <li>{t("В Authentication включите Allow public client flows и сохраните.")}</li>
            <li>{t("Скопируйте Application (client) ID из Overview. Client Secret не нужен.")}</li>
          </ol>
        </details>}
        {item.links.map(([label,url])=><button key={url} type="button" onClick={()=>open(url)}>{label}</button>)}
      </details>)}
  </section>;
}

export function Login({settings,address,adding,close}:{settings:SettingsService;address:string;adding:boolean;close:(connected?:string)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const email=useRef<HTMLInputElement>(null);
  const credential=useRef<HTMLInputElement>(null);
  const [host,setHost]=useState<ReturnType<typeof provider>>(provider(address));
  const microsoft=host==="microsoft";
  const [device,setDevice]=useState<{id:string;code:string}>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useLayoutEffect(()=>{
    dialog.current?.showModal();
    (address?credential:email).current?.focus();
  },[]);

  async function submit(event:TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !email.current) return;
    const value=email.current.value.trim().toLowerCase();
    if (host!==provider(value)) { setHost(provider(value)); return; }
    setBusy(true);
    setError("");
    try {
      let result:Methods["finishMicrosoft"]["output"];
      if (device) {
        result=await settings.finishMicrosoft(device.id);
        if (!result.error && result.pending) {
          setError(t("Вход ещё не подтверждён. Завершите его в браузере и повторите проверку через несколько секунд."));
          return;
        }
        setDevice(undefined);
      } else if (microsoft) {
        const start=await settings.startMicrosoft(value,credential.current?.value ?? "",!adding);
        if (start.error) setError(errors[start.error]);
        else setDevice(start);
        return;
      } else {
        if (!credential.current) return;
        const password=credential.current.value;
        credential.current.value="";
        result=(await settings.connect({address:value,password,replace:!adding})).result;
      }
      if (!dialog.current?.open) return;
      if (result.error) { setError(errors[result.error]); return; }
      close(value);
      if (result.syncError) notify(t("Ящик сохранён. ")+errors[result.syncError]);
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} onClose={()=>close()} aria-labelledby="login-title">
    <form onSubmit={submit}>
      <h1 id="login-title">{adding?t("Подключить почту"):microsoft?t("Повторный вход в Microsoft"):t("Обновить пароль")}</h1>
      <label>{t("Адрес")}<input ref={email} id="email" type="email" autoComplete="username" required defaultValue={address}
        onInput={e=>{setHost(provider(e.currentTarget.value));setError("");}} readOnly={!!address || busy || !!device}/></label>
      {!device && <Guide settings={settings} host={host}/>}
      {microsoft ? <label hidden={!!device}>Application (client) ID
        <input key="client" ref={credential} id="client-id" autoComplete="off" required readOnly={busy}/>
      </label> : <label>{t("Пароль приложения")}
        <input key="password" ref={credential} id="password" type="password" autoComplete="off" required readOnly={busy}/>
      </label>}
      {device ? <div class="device">
        <p>{t("Откройте страницу Microsoft, введите этот код и разрешите Tiny Mail читать и отправлять почту. Затем вернитесь сюда.")}</p>
        <code>{device.code}</code>
        <button type="button" onClick={()=>settings.link({url:"https://microsoft.com/devicelogin"}).catch(()=>setError(t("Не удалось открыть Microsoft")))}>{t("Войти в Microsoft")}</button>
      </div> : <p>{microsoft?t("Токен Microsoft"):t("Пароль приложения")} {t("сохранится в Связке ключей macOS.")}</p>}
      <p id="error" role="alert">{busy?t("Проверка подключения…"):error}</p>
      <div class="line"><button type="button" id="cancel" onClick={()=>dialog.current?.close()}>{t("Отмена")}</button>
        <button type="submit" disabled={busy}>{device?t("Проверить вход"):microsoft?t("Получить код"):adding?t("Подключить"):t("Обновить")}</button>
      </div>
    </form>
  </dialog>;
}
