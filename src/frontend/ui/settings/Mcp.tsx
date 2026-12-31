import { useLayoutEffect, useState } from "preact/hooks";
import type { McpInfo } from "../../../shared/contract.ts";
import { t } from "../../services/i18n.ts";
import { mcpCommands } from "../../services/mcp.ts";
import { notify } from "../notice.tsx";

function CopyText({text}:{text:string}) {
  async function copy() {
    try {
      await window.navigator.clipboard.writeText(text);
      notify(t("Скопировано"));
    } catch { notify(t("Выделите текст и нажмите ⌘C.")); }
  }
  return <div class="mcp-copy">
    <code>{text}</code>
    <button onClick={copy}>{t("Копировать")}</button>
  </div>;
}

interface Props {
  watchMcp:(update:(value:McpInfo|null)=>void)=>()=>void;
}

export function Mcp({watchMcp}:Props) {
  const [info,setInfo]=useState<McpInfo|null>();
  const [client,setClient]=useState("codex");
  useLayoutEffect(()=>watchMcp(setInfo),[watchMcp]);
  const commands=info?.helper?mcpCommands(info.helper):null;
  const clients=[
    {id:"codex",label:"Codex CLI",hint:t("Один раз выполните команду в терминале. Откройте новую сессию Codex.")},
    {id:"claude",label:"Claude Code",hint:t("Один раз выполните команду в терминале из папки проекта. Откройте новую сессию Claude Code.")},
    {id:"pi",label:"Pi",hint:t("Один раз выполните команду в терминале. Проверьте подключение через pi mcp list и начните новую сессию Pi.")},
    {id:"opencode",label:"OpenCode",hint:t("Для OpenCode 1.2 добавьте tiny-mail в раздел mcp файла ~/.config/opencode/opencode.json. Если файла нет, создайте его с этим содержимым. Сохраните остальные настройки.")},
    {id:"stdio",label:t("Другой клиент (stdio)"),hint:t("Создайте локальный сервер tiny-mail с транспортом stdio. Вставьте этот путь в поле команды без аргументов.")}
  ] as const;
  const selected=clients.find(item=>item.id===client) ?? clients[0];
  const prompt=(commands?.guide?t("Прочитай инструкцию в файле «")+commands.guide+"». ":"")+
    t("Используй tiny-mail для моих задач с почтой. Для нового ящика спроси только адрес, вызови prepare_account и подскажи, как завершить вход в Tiny Mail. Не запрашивай пароли и коды.");
  return <>
    <div class="group">
      <div class="row">
        <div><strong>{t("Доступ к почте через MCP")}</strong>
          <small>{info?.enabled?t("Чтобы приостановить доступ, выберите Tiny Mail → Отключить MCP."):
            t("В меню macOS выберите Tiny Mail → Включить MCP до выхода.")}</small>
        </div>
        <span id="mcp-status" role="status">{info===undefined?"…":info===null?t("Статус неизвестен"):
          info.enabled?t("Включён до выхода"):t("Выключен")}</span>
      </div>
      {!!info?.trusted?.length && <div class="row">
        <strong>{t("Постоянный доступ")}</strong><bdi>{info.trusted.join(", ")}</bdi>
      </div>}
      <div class="row"><div><strong>{t("Пароль для MCP не нужен.")}</strong>
        <small>{t("Первый запрос открывает окно доступа ко всем ящикам. Выберите «На сессию», «Разрешить всегда» или «Отказать». Сессия длится до завершения процесса MCP и может включать несколько чатов.")}</small>
        <small>{t("После обновления приложения macOS может отдельно запросить доступ к Связке ключей. Новый ящик подключайте в Tiny Mail или у провайдера. Никогда не передавайте пароль агенту.")}</small>
      </div></div>
    </div>
    <div class="heading">
      <h2><label for="mcp-client">{t("1. Подключите клиент")}</label></h2>
      <select id="mcp-client" value={client} onChange={event=>setClient(event.currentTarget.value)}>
        {clients.map(({id,label})=><option key={id} value={id}>{label}</option>)}
      </select>
    </div>
    {commands?<div class="group">
      <p>{selected.hint}</p>
      <CopyText text={commands[selected.id]}/>
      {selected.id==="opencode" && <>
        <details>
          <summary>{t("Другие версии OpenCode")}</summary>
          <p>{t("Если opencode mcp add --help поддерживает команду после --, выполните её в терминале вместо настройки JSON.")}</p>
          <CopyText text={commands.opencodeCli}/>
        </details>
        <small>{t("Проверьте подключение через opencode mcp list и начните новую сессию.")}</small>
      </>}
    </div>:<p>{info===undefined?"…":t("Не удалось определить путь к серверу MCP.")}</p>}
    <h2>{t("2. Отправьте агенту")}</h2>
    <div class="group">
      <CopyText text={prompt}/>
      <small>{t("Для сброса выберите Tiny Mail → Отозвать все разрешения MCP. Отключение MCP приостанавливает постоянный доступ.")}</small>
    </div>
    <h2>{t("3. Дайте задание")}</h2>
    <p>{t("Например, «Помоги подключить мой ящик Mail.ru». Агент откроет форму с адресом и подскажет, как создать пароль приложения. Введите его только в Tiny Mail.")}</p>
    <p>{t("Агент может читать письма, но не отправлять и не удалять их. Одобренные данные могут попасть в облако клиента.")}</p>
  </>;
}
