export function provider(address:string) {
  const parts=address.trim().toLowerCase().split("@");
  if (parts.length!==2) return;
  switch (parts[1]) {
    case "gmail.com": case "googlemail.com": return "gmail";
    case "mail.ru": case "bk.ru": case "list.ru": case "inbox.ru": case "internet.ru": return "mail";
    case "yandex.ru": case "ya.ru": case "yandex.com": case "yandex.kz": case "yandex.by": case "yandex.ua": return "yandex";
    case "outlook.com": case "hotmail.com": case "live.com": case "msn.com": return "microsoft";
  }
}
