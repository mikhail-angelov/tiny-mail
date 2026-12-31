import { render } from "preact";
import { useState } from "preact/hooks";
import type { McpDecision, McpPrompt } from "../shared/contract.ts";

function Consent({prompt}:{prompt:McpPrompt}) {
  const [busy,setBusy]=useState(false);
  const tr=(ru:string,en:string)=>prompt.language==="en"?en:ru;
  function answer(decision:McpDecision) {
    if (busy) return;
    setBusy(true);
    tiny.api.call("mcpConsent",decision).catch(()=>setBusy(false));
  }
  return <main class="consent" aria-labelledby="question">
    <h1 id="question">{tr("Разрешить доступ к почте?","Allow access to mail?")}</h1>
    <div class="group">
      <div class="row"><strong>{tr("Клиент MCP","MCP client")}</strong><bdi>{prompt.client}</bdi></div>
      <div class="row"><div>{prompt.action}{prompt.detail && <small><bdi>{prompt.detail}</bdi></small>}</div></div>
    </div>
    <p>{tr("Клиент сможет просматривать все ящики, искать и читать письма, открывать формы входа и правила. Данные могут попасть в облако. Отправка и удаление писем недоступны.",
      "The client can list all accounts, search and read messages, open sign-in forms and provider rules. Data may reach the cloud. It cannot send or delete mail.")}</p>
    <p>{tr("Сессия длится до завершения процесса MCP. Разрешайте доступ только по своему запросу.",
      "A session lasts until the MCP process exits. Only approve requests you initiated.")}</p>
    <footer>
      <button disabled={busy} onClick={()=>answer("deny")}>{tr("Отказать","Deny")}</button>
      {prompt.remember && <button disabled={busy} onClick={()=>answer("always")}>{tr("Разрешить всегда","Always allow")}</button>}
      <button class="primary" disabled={busy} onClick={()=>answer("session")}>{tr("На сессию","Allow for session")}</button>
    </footer>
  </main>;
}

tiny.api.call("mcpConsent","prompt").then((prompt:McpPrompt)=>{
  document.documentElement.lang=prompt.language;
  document.addEventListener("keydown",event=>{
    if (event.key==="Escape") void tiny.api.call("mcpConsent","deny");
  });
  render(<Consent prompt={prompt}/>,document.body);
});
