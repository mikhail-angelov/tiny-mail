import { t } from "./i18n.ts";
import { provider } from "../../shared/providers.ts";

export function ruleSettings(address:string) {
  switch (provider(address)) {
    case "microsoft":
      return {name:"Outlook",url:"https://outlook.live.com/mail/0/options/mail/rules"};
    case "gmail":
      return {name:"Gmail",url:"https://mail.google.com/mail/u/0/#settings/filters"};
    case "mail":
      return {name:"Mail.ru",url:"https://e.mail.ru/settings/filters"};
    case "yandex":
      return {name:t("Яндексе"),url:"https://mail.yandex.ru/#setup/filters"};
  }
}
