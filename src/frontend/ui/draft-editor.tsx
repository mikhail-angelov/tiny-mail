import { t } from "../services/i18n.ts";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { createDrafts } from "../services/drafts.ts";
import { fullDate } from "../services/messages.ts";

export function Composer({drafts}:{drafts:ReturnType<typeof createDrafts>}) {
  const {view,status,failed,error,files,picking,saved,pickerStatus,locked,pickerOpen,resume,updateFiles}=drafts;
  const {senders,sender,detached,uncertain}=drafts;
  const dialog=useRef<HTMLDialogElement>(null);
  const picker=useRef<HTMLDialogElement>(null);
  const form=useRef<HTMLFormElement>(null);
  const from=useRef<HTMLSelectElement>(null);
  const to=useRef<HTMLInputElement>(null);
  const subject=useRef<HTMLInputElement>(null);
  const body=useRef<HTMLTextAreaElement>(null);
  const includeOriginal=useRef<HTMLInputElement>(null);
  const active=view.value;
  const showPicker=pickerOpen.value;
  const busy=locked.value;

  function changed() {
    if (!from.current || !to.current || !subject.current || !body.current || !includeOriginal.current) return;
    drafts.edit({address:from.current.value,to:to.current.value,subject:subject.current.value,
      body:body.current.value,includeOriginal:includeOriginal.current.checked});
  }
  function close(discard:boolean) {
    changed();
    return drafts.close(discard);
  }
  function submit(e:SubmitEvent) {
    e.preventDefault();
    changed();
    return drafts.submit();
  }
  useLayoutEffect(()=>{
    function visibilityChanged() { if (document.hidden) drafts.saveBeforeLeaving(); }
    window.addEventListener("pagehide",drafts.saveBeforeLeaving);
    document.addEventListener("visibilitychange",visibilityChanged);
    return ()=>{
      window.removeEventListener("pagehide",drafts.saveBeforeLeaving);
      document.removeEventListener("visibilitychange",visibilityChanged);
    };
  },[drafts]);
  useLayoutEffect(()=>{
    const element=picker.current;
    if (!element || element.open===showPicker) return;
    if (showPicker) element.showModal();
    else element.close();
  },[showPicker]);
  useLayoutEffect(()=>{ if (form.current) form.current.inert=busy; },[busy]);
  // Initialize once per draft, preserving native undo and the caret during sync.
  useLayoutEffect(()=>{
    if (!active) {
      if (dialog.current?.open) dialog.current.close();
      form.current?.reset();
      return;
    }
    if (!dialog.current || !from.current || !to.current || !subject.current || !body.current || !includeOriginal.current) return;
    const {data}=active;
    to.current.value=data.to;
    subject.current.value=data.subject;
    body.current.value=data.body;
    includeOriginal.current.checked=data.includeOriginal;
    dialog.current.showModal();
    (data.to?body.current:to.current).focus();
    body.current.setSelectionRange(0,0);
    body.current.scrollTop=0;
  },[active]);
  return <>
    <dialog id="composer" ref={dialog} aria-labelledby="composer-title"
      onCancel={event=>{event.preventDefault();void close(false);}}>
      <form id="compose-form" ref={form} onInput={changed} onChange={changed} onSubmit={submit}>
        <h1 id="composer-title">{active?.title}</h1>
        <label>{t("От кого")}<select id="from" ref={from} value={sender.value} required>
          {detached.value && <option value="" disabled>{t("Выберите ящик")}</option>}
          {senders.value.map(address=><option key={address} value={address}>{address}</option>)}
        </select></label>
        <label>{t("Кому")}<input id="to" ref={to} placeholder={t("Адреса через запятую")} required autocomplete="off"/></label>
        <label>{t("Тема")}<input id="subject-input" ref={subject} autocomplete="off"/></label>
        <textarea id="draft" ref={body} aria-label={t("Текст письма")} placeholder={t("Текст письма")}/>
        <div id="forward-files" hidden={!active?.data.forwardSource}>
          <label><input id="include-original" ref={includeOriginal} type="checkbox"/><span>{t("Включить вложения исходного письма")}</span></label>
        </div>
        <div class="line">
          <button type="button" id="attach" disabled={picking.value} onClick={()=>updateFiles("pickFiles")}>{t("Прикрепить файлы…")}</button>
          <span id="files">{files.value}</span>
          <button type="button" id="clear-files" disabled={picking.value} hidden={!files.value}
            onClick={()=>updateFiles("clearFiles")}>{t("Убрать")}</button>
        </div>
        <span id="save-status" role="status" data-failed={failed.value || detached.value?"":undefined}>
          {detached.value?t("Ящик отключён. Текст остался в окне. Выберите другой ящик или скопируйте текст перед удалением."):status.value}
        </span>
        <p id="compose-error" role="alert">{error.value || (uncertain.value?t("Письмо могло быть доставлено. Проверьте «Отправленные» перед повтором."):"")}</p>
        <div class="line">
          <button type="button" id="discard" onClick={()=>close(true)}>{t("Удалить черновик")}</button>
          <button type="button" id="save-close" disabled={detached.value} onClick={()=>close(false)}>{t("Закрыть")}</button>
          <button type="submit" id="send" disabled={detached.value}>{uncertain.value?t("Отправить повторно…"):t("Отправить")}</button>
        </div>
      </form>
    </dialog>
    <dialog id="saved-drafts" ref={picker} aria-labelledby="saved-title" onCancel={()=>{pickerOpen.value=false;}}>
      <h1 id="saved-title">{t("Мои черновики")}</h1>
      <p>{t("Сохранены только на этом Mac")}</p>
      <div id="saved-items">
        {pickerStatus.value || saved.value.map(entry=>
          <button key={entry.draft} onClick={()=>resume(entry)}>
            <strong>{entry.uncertain?t("Отправка не подтверждена · "):""}{entry.subject || t("Без темы")}</strong>
            <small>{entry.address+" → "+(entry.to || t("Без получателя"))+" · "+fullDate.format(entry.updated)}</small>
          </button>)}
      </div>
      <div class="line"><button id="saved-close" onClick={()=>{pickerOpen.value=false;}}>{t("Закрыть")}</button></div>
    </dialog>
  </>;
}
