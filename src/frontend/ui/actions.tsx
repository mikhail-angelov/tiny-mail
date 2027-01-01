import { t } from "../services/i18n.ts";
import type { createActions } from "../services/actions.ts";

type Actions=ReturnType<typeof createActions>;

export function MessageActions({actions,compose}:{actions:Actions;compose:(mode:"reply"|"forward")=>void}) {
  const {toolbar,change}=actions;
  const {selected,many,busy,savingReadFlag,unread,sameAccount,targets,archiveDisabled,missing,inTrash}=toolbar.value;
  return <div id="actions" hidden={!selected} role="toolbar" aria-label={t("Действия с письмом")}
    ref={element=>{if(element)element.inert=busy;}}>
    <button id="reply" title={t("Ответить")} hidden={many} onClick={()=>compose("reply")}><svg viewBox="0 0 24 24"><path d="M10 5 3 12l7 7v-4c6 0 9 1 11 5 0-8-4-11-11-11z"/></svg>{t("Ответить")}</button>
    <button id="forward" title={t("Переслать")} hidden={many} onClick={()=>compose("forward")}><svg viewBox="0 0 24 24"><path d="M14 5l7 7-7 7v-4c-6 0-9 1-11 5 0-8 4-11 11-11z"/></svg>{t("Переслать")}</button>
    <button id="seen" disabled={savingReadFlag} title={unread?t("Отметить прочитанным"):t("Отметить непрочитанным")}
      onClick={()=>change("seen")}>{unread?t("Прочитано"):t("Не прочитано")}</button>
    <select id="move" aria-label={t("Переместить письмо")} disabled={savingReadFlag || !targets.length}
      title={sameAccount?t("Переместить в папку"):t("Выберите письма одного ящика")} onChange={event=>{
        const dest=event.currentTarget.value;
        event.currentTarget.selectedIndex=0;
        if(dest) change("move",dest);
      }}>
      <option value="">{t("Переместить")}</option>
      {targets.map(f=><option key={f.name} value={f.name}>{f.name}</option>)}
    </select>
    <button id="archive" title={t("В архив")} aria-label={t("В архив")} disabled={savingReadFlag || archiveDisabled}
      onClick={()=>change("archive")}><svg viewBox="0 0 24 24"><path d="M2 4h20v4H2zm2 4v12h16V8m-11 4h6"/></svg></button>
    <button id="trash" aria-keyshortcuts="Backspace Delete" aria-label={t("В корзину")}
      title={missing?t("Не найдена корзина ящика"):inTrash?t("Письмо уже в корзине"):t("В корзину (⌫ или Delete)")}
      disabled={missing || inTrash} onClick={()=>change("trash")}><svg viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7"/></svg></button>
  </div>;
}

export function UndoBar({actions}:{actions:Actions}) {
  const {undoLabel,undo,commit}=actions;
  return <div id="undo-bar" hidden={!undoLabel.value}>
    <span id="undo-label" role="status">{undoLabel.value}</span>
    <button id="undo-delete" aria-keyshortcuts="Meta+z" onClick={undo}>{t("Отменить ⌘Z")}</button>
    <button id="commit-delete" title={t("Переместить в корзину сейчас")} onClick={commit}>{t("Сейчас")}</button>
  </div>;
}
