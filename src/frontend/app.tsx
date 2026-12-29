import { language, t } from "./services/i18n.ts";
import { createRef, render } from "preact";
import { watchAccounts } from "./services/accounts.ts";
import { createAppearance } from "./services/appearance.ts";
import { createBridge } from "./services/bridge.ts";
import { createDrafts } from "./services/drafts.ts";
import { createMail } from "./services/mail.ts";
import { MailContext } from "./ui/MailContext.ts";
import { MailWindow } from "./ui/MailWindow.tsx";
import { rowHeight } from "./ui/MessageList.tsx";
import { notify } from "./ui/notice.tsx";

const bridge=createBridge(tiny.api);
const {api,on}=bridge;
let autoRead:boolean|undefined;
const listRef=createRef<HTMLDivElement>();
const viewport={
  get top(){return (listRef.current?.scrollTop ?? 0)/rowHeight;},
  set top(value:number){if (listRef.current) listRef.current.scrollTop=value*rowHeight;},
  get capacity(){return (listRef.current?.clientHeight ?? 0)/rowHeight;}
};
const appearance=createAppearance(api,window.innerWidth,notify);
const mail=createMail({api,viewport,notify,autoRead:()=>autoRead && document.visibilityState==="hidden" ? undefined : autoRead});
const {reader,choose,update}=mail;
const drafts=createDrafts({...mail.context,reader,api,notify,
  confirmDiscard:()=>confirm(t("Удалить этот черновик с Mac?")),
  confirmRetry:()=>confirm(t("Письмо могло быть доставлено. Проверьте «Отправленные». Отправить ещё раз с риском дубликата?"))
});
function openSettings() {
  api.openSettings().catch(()=>notify(t("Не удалось открыть настройки")));
}

render(
  <MailContext.Provider value={mail}>
    <MailWindow drafts={drafts} appearance={appearance} listRef={listRef} openSettings={openSettings}/>
  </MailContext.Provider>,
  document.body
);

on("resetWidths",appearance.resetAll);
on("preferences",prefs=>{
  language.value=prefs.language ?? "ru";
  document.documentElement.lang=language.value;
  autoRead=prefs.autoRead;
  reader.resumeRead();
  appearance.theme.value=prefs.theme;
});
api.preferences().then(prefs=>{
  if (autoRead===undefined) language.value=prefs.language ?? "ru";
  document.documentElement.lang=language.value;
  autoRead??=prefs.autoRead;
  reader.resumeRead();
}).catch(()=>notify(t("Настройки чтения недоступны")));
document.addEventListener("visibilitychange",reader.resumeRead);

on("link",reader.follow);
watchAccounts(bridge,data=>{
  update(data);
  drafts.accountsChanged();
},mail.accountsFailed);
on("showInbox", address => choose({address,folder:"INBOX",type:JSON.stringify([address,"INBOX"]), title:"Входящие"}));
