import { label, language, t } from "../services/i18n.ts";
import type { ComponentChildren, RefObject } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Message } from "../../shared/contract.ts";
import { linkLimit } from "../services/reader.ts";
import { rawDocument } from "../../shared/contract.ts";
import { key } from "../services/list.ts";
import { fullDate } from "../services/messages.ts";
import { useMail } from "./MailContext.ts";

function messageHTML(html:string,showImages:boolean) {
  // Put the policy before sender markup, even when remote images are enabled.
  const sources = showImages ? "data: https: http:" : "data:";
  return `<!doctype html>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src ${sources}; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'">
    <meta name="referrer" content="no-referrer">
    <meta http-equiv="x-dns-prefetch-control" content="off">
    <style>
      :root { color-scheme: light; background: white; color: #202124; font: 15px/1.5 system-ui }
      body { margin: 16px; overflow-wrap: anywhere }
      img { max-width: 100%; height: auto }
      table { max-width: 100% }
      pre { white-space: pre-wrap }
      a { color: #1767b8 }
    </style>` + html;
}

function plainText(text:string,openLink:(url:string)=>void) {
  const parts:ComponentChildren[]=[];
  let end = 0, count = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    if (++count>linkLimit) break;
    const url=match[0].replace(/[.,;!?)\]]+$/, "");
    parts.push(text.slice(end,match.index),<button key={match.index} class="text-link" onClick={()=>openLink(url)}>{url}</button>);
    end=match.index+url.length;
  }
  parts.push(text.slice(end));
  return {parts,limited:count>linkLimit};
}

function AttachmentButton({message,index,preview}:{message:Message;index:number;preview:boolean}) {
  const mail=useMail();
  const [busy,setBusy]=useState(false);
  async function download() {
    setBusy(true);
    try { await mail.reader.download(message,index,preview); }
    finally { setBusy(false); }
  }
  return <button disabled={busy} onClick={download}>{busy?t("Загрузка…"):preview?t("Просмотр"):t("Сохранить…")}</button>;
}

export function MessagePane({main}:{main:RefObject<HTMLElement>}) {
  const mail=useMail();
  const {model,reader}=mail;
  const {status,error}=reader;
  const previewRef=useRef<HTMLDivElement>(null);
  const m=model.selected;
  const count=model.chosen.length;
  const {address,folder}=mail.scope.value;
  const {markFolderRead,folderBusy}=reader.actions;
  const body=reader.body;
  const version=reader.version.value;
  const [imagesFor,setImagesFor]=useState(-1);
  const [textFor,setTextFor]=useState(-1);
  const html=textFor!==version && body?.html;
  useLayoutEffect(()=>{
    if (main.current) main.current.scrollTop=0;
    if (previewRef.current) previewRef.current.scrollTop=0;
  },[main,version]);
  const links=body?.links ?? [];
  const files=body?.attachments ?? [];
  const preview=m && !rawDocument.test(m.preview)?m.preview:"";
  // Flag updates refresh headers without reprocessing the same message body.
  const remoteAllowed=imagesFor===version;
  const documentHTML=useMemo(()=>html?messageHTML(html,remoteAllowed):undefined,[html,remoteAllowed]);
  const plain=useMemo(()=>!html && body?plainText(body.text || t("Нет текстовой части"),reader.openLink):null,[html,body,reader,language.value]);
  const limited=body?.linksLimited || links.length>linkLimit || plain?.limited;
  const warning=!body?error.value || t("Загрузка письма…"):body.truncated?t("Показаны первые 4 МиБ письма"):
    html && body.remote && !remoteAllowed?t("Внешние изображения заблокированы"):"";
  return <>
    <div id="status" role="status" hidden={!status.value}>{label(status.value)}</div>
    <article hidden={!!status.value} class={count>1?"multiple":""}>
      <div id="selection-count" role="status" hidden={count<=1}><span>{t("Выбрано писем:")} {count}</span>
        {address && folder && !model.query && count>1 && count===model.messages.length &&
          <button id="mark-folder-read" disabled={folderBusy.value} onClick={()=>markFolderRead(address,folder)}>
            {t("Отметить всю папку прочитанной…")}
          </button>}
      </div>
      <header>
        <div class="line"><time>{m && fullDate.format(m.date)}</time><span id="account">{m?.account}</span></div>
        <div class="line">
          <div id="avatar">{m?.sender.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join("")}</div>
          <div><strong id="sender">{m && (m.sender || t("Без отправителя"))}</strong><div id="address">{m?.address}</div></div>
        </div>
        <h1 id="subject">{m && (m.subject || t("Без темы"))}</h1>
      </header>
      <div id="attachments" hidden={!files.length}>
        {m && files.map((file,index)=><div key={key(m)+index}>
          <span title={file.name}>{file.name}</span>
          <AttachmentButton message={m} index={index} preview/>
          <AttachmentButton message={m} index={index} preview={false}/>
        </div>)}
      </div>
      <div id="reader-tools" hidden={!body?.html && !links.length}>
        <button id="load-images" title={t("Отправитель сможет узнать об открытии этого письма")}
          hidden={!html || !body?.remote || remoteAllowed} onClick={()=>{setImagesFor(version);}}>{t("Загрузить изображения")}</button>
        <select id="links" aria-label={t("Ссылки в письме")} hidden={!links.length}
          onChange={event=>{
            if (event.currentTarget.value) reader.follow(Number(event.currentTarget.value));
            event.currentTarget.selectedIndex=0;
          }}>
          <option value="">{t("Ссылки в письме")}</option>
          {links.slice(0,linkLimit).map((url,i)=><option key={i} value={String(i)}>{url}</option>)}
        </select>
        <button id="toggle-format" hidden={!body?.html} onClick={()=>{setTextFor(html?version:-1);}}>{html?t("Текст"):"HTML"}</button>
      </div>
      <iframe id="email-html" title={t("HTML письма")} sandbox="allow-top-navigation-to-custom-protocols" referrerPolicy="no-referrer" hidden={!html}
        srcDoc={documentHTML}/>
      <div ref={previewRef} id="preview" hidden={!!html}>{plain?.parts ?? (html?"":preview)}</div>
      <footer>{[warning,limited ? t("Активны только первые ")+linkLimit+t(" ссылок") : ""].filter(Boolean).join(" · ")}</footer>
    </article>
  </>;
}
