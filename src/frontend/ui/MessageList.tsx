import { scopeTitle } from "../services/context.ts";
import { dateFormat, t } from "../services/i18n.ts";
import type { RefObject } from "preact";
import { useLayoutEffect } from "preact/hooks";
import { batch, useSignal, type Signal } from "@preact/signals";
import type { Message } from "../../shared/contract.ts";
import { key } from "../services/list.ts";
import { useMail } from "./MailContext.ts";

const shortTime = dateFormat({ hour: "2-digit", minute: "2-digit" });
const shortDate = dateFormat({ day: "numeric", month: "short" });
export const rowHeight=94;

interface SearchProps {
  searchRef:RefObject<HTMLInputElement>;
  searchFocused:Signal<boolean>;
}

export function SearchBox({searchRef,searchFocused,clearSearch}:SearchProps & {clearSearch:()=>void}) {
  const mail=useMail();
  const {scope,model,storageFailed}=mail;
  const title=scopeTitle(scope.value);
  return <div id="search-box" role="search">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6.8"/><path d="m15 15 6 6"/></svg>
    <input ref={searchRef} id="search" type="search" placeholder={t("Поиск")} disabled={storageFailed.value}
      aria-label={model.allAccounts.value?t("Поиск по всем ящикам"):t("Поиск в «")+title+"»"}
      aria-keyshortcuts="Meta+f" autocomplete="off" spellcheck={false}
      onFocus={()=>{searchFocused.value=true;}} onBlur={()=>{searchFocused.value=false;}}
      onInput={event=>{if (!("isComposing" in event && event.isComposing)) mail.inputSearch(event.currentTarget.value);}}
      onCompositionEnd={event=>mail.inputSearch(event.currentTarget.value)}/>
    <button id="clear-search" aria-label={t("Очистить поиск")} title={t("Очистить поиск (Esc)")}
      hidden={!model.searchText.value} onClick={clearSearch}><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7"/><path d="m5.5 5.5 5 5m0-5-5 5"/></svg></button>
  </div>;
}

function MessageRow({message:m,index}:{message:Message;index:number}) {
  const mail=useMail();
  const {model}=mail;
  const date=new Date(m.date);
  const format=date.toDateString()===new Date().toDateString()?shortTime:shortDate;
  const location=model.query?m.account+" · "+(m.folder==="INBOX"?t("Входящие"):m.folder):"";
  const classes=["row",m.unread && "unread",m.flagged && "flagged",location && "result"].filter(Boolean).join(" ");
  return <button class={classes} style={{top:index*rowHeight,height:rowHeight}} aria-current={key(m)===model.selection}
    aria-pressed={model.includes(m)} onClick={event=>{
      const mode=event.shiftKey?"range":event.metaKey || event.ctrlKey?"toggle":"single";
      void mail.select(m,mode);
    }}>
    <time>{format.format(date)}</time><strong>{m.sender || t("Без отправителя")}</strong><div>{m.subject || t("Без темы")}</div><p>{m.preview}</p>
    <small hidden={!location} title={location}>{location}</small>
  </button>;
}

function VirtualList({listRef}:{listRef:RefObject<HTMLDivElement>}) {
  const mail=useMail();
  const {model,pages:{extend}}=mail;
  const first=useSignal(0);
  const count=useSignal(0);
  useLayoutEffect(()=>{
    const element=listRef.current;
    if (!element) return;
    function measure() {
      if (!element) return;
      batch(()=>{
        first.value=Math.floor(element.scrollTop/rowHeight);
        count.value=Math.ceil(element.clientHeight/rowHeight);
      });
    }
    const observer=typeof ResizeObserver==="undefined"?null:new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener("resize",measure);
    measure();
    return ()=>{ observer?.disconnect(); window.removeEventListener("resize",measure); };
  },[listRef]);
  const messages=model.messages;
  useLayoutEffect(()=>{
    // A folder change or a server refresh can adjust scrollTop before the scroll event.
    if (listRef.current) first.value=Math.floor(listRef.current.scrollTop/rowHeight);
  },[messages,listRef]);
  const top=first.value-model.start;
  const from=Math.max(0,top-5);
  const end=Math.max(from,top+count.value+6);
  return <div id="list" ref={listRef} tabIndex={0} aria-label={t("Письма")}
    aria-description={t("⌘ и щелчок — выбрать несколько, Shift — диапазон, ⌘A — все загруженные")}
    onScroll={event=>{ first.value=Math.floor(event.currentTarget.scrollTop/rowHeight); void extend(); }}>
    <div id="rows" style={{height:(model.start+messages.length)*rowHeight}}>
      {messages.slice(from,end).map((message,i)=>
        <MessageRow key={key(message)} message={message} index={model.start+from+i}/>)}
    </div>
  </div>;
}

export function ListPanel({listRef,searchRef,searchFocused}:SearchProps & {listRef:RefObject<HTMLDivElement>}) {
  const mail=useMail();
  const {model,scope,activeScope,accounts,refresh}=mail;
  const {reset,extend,progress,progressTitle,backToTop,hasOlder}=mail.pages;
  function setSearchArea(all:boolean) {
    searchRef.current?.focus();
    mail.setSearchArea(all);
  }
  const title=scopeTitle(activeScope.value);
  const all=model.allAccounts.value;
  return <section id="message-list" aria-label={t("Список писем")}>
    <header>
      <div class="line"><h1 id="folder" title={title}>{title}</h1>
        <button id="reload" title={t("Проверить почту")} aria-label={t("Обновить")} onClick={refresh}
          disabled={!accounts.value.length || accounts.value.some(a=>a.busy)}>↻</button>
      </div>
      <div id="search-options" role="group" aria-label={t("Область поиска")} hidden={!model.query && !searchFocused.value}
        onMouseDown={event=>event.preventDefault()}>
        <button id="search-all" aria-pressed={all} onClick={()=>setSearchArea(true)}>{t("Все ящики")}</button>
        <button id="search-here" aria-pressed={!all} title={t("Искать только в «")+scopeTitle(scope.value)+"»"}
          onClick={()=>setSearchArea(false)}>{scopeTitle(scope.value)}</button>
      </div>
    </header>
    <VirtualList listRef={listRef}/>
    <button id="older" hidden={!hasOlder.value} onClick={()=>extend()}>{t("Загрузить ещё")}</button>
    <div id="progress" role="status" title={progressTitle.value}
      onClick={backToTop.value?()=>reset(false):undefined}>{progress.value}</div>
  </section>;
}
