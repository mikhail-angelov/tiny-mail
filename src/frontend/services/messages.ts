import { dateFormat, t } from "./i18n.ts";
import type { MailError, Source } from "../../shared/contract.ts";

export const fullDate = dateFormat({ dateStyle: "long", timeStyle: "short" });
export const errors = {
  get alreadyConnected(){return t("Этот ящик уже подключён.");},
  get removal(){return t("Очистка не завершена. Выберите ящик и повторите отключение.");},
  get invalid(){return t("Неверные параметры запроса.");},
  get uncertain(){return t("Сервер не подтвердил операцию. Проверьте состояние папки перед повтором.");},
  get cache(){return t("Изменение принято сервером. Не удалось обновить кеш.");},
  get recipient(){return t("Проверьте адреса получателей.");},
  get format(){return t("Письмо не удалось подготовить.");},
  get smtpLogin(){return t("SMTP отклонил вход. Проверьте доступ к отправке и войдите заново.");},
  get submission(){return t("Нет подтверждения отправки. Проверьте папку «Отправленные» перед повтором.");},
  get file(){return t("Не удалось прочитать или сохранить файл.");},
  get size(){return t("Слишком большой файл или письмо. Уменьшите размер вложений.");},
  get destination(){return t("Папка назначения недоступна.");},
  get write(){return t("Сервер не подтвердил изменение. Обновите папку.");},
  get readonly(){return t("В этой папке нельзя изменять письма.");},
  get unsupportedMove(){return t("Сервер не поддерживает безопасное перемещение одного письма.");},
  get login(){return t("Проверьте пароль приложения или повторите вход в Microsoft.");},
  get microsoft(){return t("Не удалось войти. Проверьте адрес, доступ по IMAP и повторите вход в Microsoft.");},
  get clientId(){return t("Проверьте Application (client) ID, поддержку личных аккаунтов и разрешение public client flows в Entra.");},
  get network(){return t("Сервер не ответил. Проверьте соединение.");},
  get keychain(){return t("Не удалось открыть хранилище паролей. Нажмите «Обновить», чтобы повторить.");},
  get local(){return t("Проверьте доступ Tiny Mail к Связке ключей и кешу.");},
  get provider(){return t("Поддерживаются Gmail, Mail.ru, Яндекс и личные ящики Microsoft.");},
  get inbox(){return t("Не удалось открыть папку.");},
  get folders(){return t("Папки недоступны.");},
  get busy(){return t("Уже идёт синхронизация.");},
  get offline(){return t("Нет подключения. Показаны сохранённые письма.");},
  get expired(){return t("Письмо перемещено или папка изменилась. Обновите список.");},
  get search(){return t("Сервер не выполнил поиск. Показаны локальные результаты.");}
} satisfies Record<MailError|"cache"|"uncertain",string>;

export function source(m:Source):Source {
  return {account:m.account,folder:m.folder,validity:m.validity,uid:m.uid};
}
