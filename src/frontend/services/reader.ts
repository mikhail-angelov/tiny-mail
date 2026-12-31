import { t } from "./i18n.ts";
import { signal } from "@preact/signals-core";
import type { Api, Folder, Message } from "../../shared/contract.ts";
import type { Context, Viewport } from "./context.ts";
import { createActions } from "./actions.ts";
import { Reading } from "./operations.ts";
import { errors, source } from "./messages.ts";
import { key } from "./list.ts";

export const linkLimit=100;

export function createReader({api,viewport,notify,model,getAccounts,getScope,role,refresh,autoRead}:Context & {
  api:Api<"read"|"change"|"changeMany"|"markFolderRead"|"attachment"|"link">;viewport:Viewport;notify:(text:string)=>void;
  autoRead:()=>boolean|undefined;role:(f:Folder)=>string;refresh:()=>Promise<void>
}) {
  const reading=new Reading();
  const status=signal("Загрузка писем…");
  const error=signal("");
  const version=signal(0);
  const actions=createActions({api,viewport,notify,model,getAccounts,getScope,role,refresh,reconcile,openMessage});

  // An automatic selection may finish loading before preferences arrive or
  // while the window is hidden. Only the current opening may mark it read.
  let pendingRead:Message|undefined;
  function resumeRead() {
    const message=pendingRead;
    if (!message) return;
    const enabled=autoRead();
    if (enabled===undefined) return;
    pendingRead=undefined;
    if (enabled && model.selected?.unread) void actions.markRead(message);
  }

  function clearBody() {
    pendingRead=undefined;
    reading.clear();
    error.value="";
  }
  function showStatus(text:string) {
    clearBody();
    status.value=text;
  }
  async function openMessage(m:Message) {
    clearBody();
    const markOnLoad=m.unread && autoRead()!==false;
    const accept=reading.begin(key(m));
    model.select(m);
    status.value="";
    version.value++;
    const data=await api.read(source(m)).catch(()=>({error:"network" as const}));
    if (!accept(model.selection,data.error?null:data)) return;
    if (data.error) {
      reading.clear();
      error.value=errors[data.error];
      return;
    }
    if (markOnLoad && model.selected?.unread) {
      pendingRead=m;
      resumeRead();
    }
  }
  function reconcile() {
    const m=model.selected;
    if (!m) return showStatus("Выберите письмо");
    if (model.chosen.length>1) {
      clearBody();
      status.value="";
    } else if (!reading.activeFor(key(m))) void openMessage(m);
  }

  function openLink(url?:string|null) {
    if (url) api.link({url}).catch(()=>notify(t("Ссылка недоступна")));
  }
  function follow(index:number) {
    if (index>=0 && index<linkLimit) openLink(reading.body(model.selection)?.links?.[index]);
  }

  async function download(message:Message,index:number,preview:boolean) {
    try {
      const result=await api.attachment({source:source(message),index,preview});
      if (result.error) notify(errors[result.error]);
      else if (!result.cancelled && !preview) notify(t("Файл сохранён"));
    } catch { notify(errors.file); }
  }

  return {showStatus,openMessage,resumeRead,reconcile,download,openLink,follow,actions,status,error,version,
    get body(){return reading.body(model.selection);}};
}
