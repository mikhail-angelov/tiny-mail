import { t } from "./i18n.ts";
import { provider, ruleURLs } from "../../shared/providers.ts";

export function ruleSettings(address:string) {
  switch (provider(address)) {
    case "microsoft":
      return {name:"Outlook",url:ruleURLs.microsoft};
    case "gmail":
      return {name:"Gmail",url:ruleURLs.gmail};
    case "mail":
      return {name:"Mail.ru",url:ruleURLs.mail};
    case "yandex":
      return {name:t("Яндексе"),url:ruleURLs.yandex};
  }
}
