import type { RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { effect, useSignal } from "@preact/signals";
import type { createAppearance } from "../services/appearance.ts";
import type { createDrafts } from "../services/drafts.ts";
import { useMail } from "./MailContext.ts";
import { MessageActions, UndoBar } from "./actions.tsx";
import { Composer } from "./draft-editor.tsx";
import { ListPanel, SearchBox } from "./MessageList.tsx";
import { Notice } from "./notice.tsx";
import { MessagePane } from "./reader.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Splitter } from "./Splitter.tsx";

interface Props {
  drafts:ReturnType<typeof createDrafts>;
  appearance:ReturnType<typeof createAppearance>;
  listRef:RefObject<HTMLDivElement>;
  openSettings:()=>void;
}

export function MailWindow({drafts,appearance,listRef,openSettings}:Props) {
  const mail=useMail();
  const {accounts,model,reader}=mail;
  const {compose}=drafts;
  const main=useRef<HTMLElement>(null);
  const searchRef=useRef<HTMLInputElement>(null);
  const searchFocused=useSignal(false);

  function clearSearch() {
    searchRef.current?.blur();
    mail.inputSearch("");
  }

  function keydown(event:KeyboardEvent) {
    if (document.querySelector("#folder-menu[open]")) return;
    if (event.metaKey && (event.code==="Comma" || event.key===",")) {
      event.preventDefault();
      openSettings();
      return;
    }
    if (event.isComposing || drafts.view.value || drafts.pickerOpen.value || event.target instanceof HTMLSelectElement) return;
    const search=searchRef.current;
    if (!search) return;
    const editing=event.target instanceof HTMLElement &&
      (event.target.isContentEditable || event.target.closest("input,textarea,select"));
    if (!editing && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      if (event.key.toLowerCase()==="a" && model.messages.length) {
        event.preventDefault();
        void mail.selectAll();
        return;
      }
      if (event.key.toLowerCase()==="z" && reader.actions.undoLabel.value) {
        event.preventDefault();
        reader.actions.undo();
        return;
      }
    }
    if (event.key==="Escape" && (event.target===search || (model.query && !editing && model.chosen.length<=1))) {
      event.preventDefault();
      clearSearch();
      return;
    }
    if (!editing && event.key==="Escape" && model.selected && model.chosen.length>1) {
      return mail.select(model.selected);
    }
    if (event.key==="Delete" || event.key==="Backspace") {
      if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.isComposing ||
          (event.target instanceof HTMLElement && (event.target.isContentEditable ||
            event.target.closest("input,textarea,select,nav,[role=separator]")))) return;
      if (!model.selected) return;
      event.preventDefault();
      if (event.repeat) return;
      reader.actions.change("trash");
      return;
    }
    if (event.metaKey && event.key.toLowerCase()==="n" && accounts.value.length) {
      event.preventDefault();
      compose("new");
      return;
    }
    if (event.metaKey && event.key.toLowerCase()==="f") {
      event.preventDefault();
      search.focus();
      search.select();
      return;
    }
    if (event.target===search) {
      const first = model.messages[0];
      if (event.key==="Enter" && first) {
        search.blur();
        void mail.select(first);
      }
      return;
    }
    if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    void mail.moveSelection(event.key==="ArrowDown"?1:-1,event.shiftKey);
  }

  useLayoutEffect(()=>{
    const stopLayout=effect(()=>{
      const {sidebar,list}=appearance.panels.value;
      document.body.style.setProperty("--sidebar",sidebar.value+"px");
      document.body.style.setProperty("--list",list.value+"px");
    });
    const stopTheme=effect(()=>{
      const theme=appearance.theme.value;
      document.documentElement.style.colorScheme=theme && theme!=="system"?theme:"light dark";
    });
    const stopSearch=effect(()=>{
      if (!model.searchText.value && searchRef.current) searchRef.current.value="";
    });
    function resize() {
      appearance.windowWidth.value=window.innerWidth;
      mail.pages.resize();
    }
    window.addEventListener("resize",resize);
    document.addEventListener("keydown",keydown);
    return ()=>{
      stopLayout();
      stopTheme();
      stopSearch();
      window.removeEventListener("resize",resize);
      document.removeEventListener("keydown",keydown);
    };
  },[mail,drafts,appearance,openSettings]);
  return <>
    <Sidebar drafts={drafts} openSettings={openSettings}/>
    <Splitter panel="sidebar" appearance={appearance}/>
    <ListPanel listRef={listRef} searchRef={searchRef} searchFocused={searchFocused}/>
    <Splitter panel="list" appearance={appearance}/>
    <main ref={main}>
      <header id="mail-toolbar">
        <MessageActions actions={reader.actions} compose={compose}/>
        <SearchBox searchRef={searchRef} searchFocused={searchFocused} clearSearch={clearSearch}/>
      </header>
      <MessagePane main={main}/>
    </main>
    <Composer drafts={drafts}/>
    <UndoBar actions={reader.actions}/>
    <Notice/>
  </>;
}
