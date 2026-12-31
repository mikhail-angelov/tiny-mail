import { t } from "./i18n.ts";
import { computed, signal } from "@preact/signals-core";
import type { Api, DraftTitle, SavedDraft } from "../../shared/contract.ts";
import type { Draft, DraftFields } from "./operations.ts";
import type { Context, Reader } from "./context.ts";
import { composeFields, type Mode } from "./composer.ts";
import { errors, source } from "./messages.ts";
import { key } from "./list.ts";

export function createDrafts({model,reader,getAccounts,getScope,api,notify,confirmDiscard,confirmRetry}:Context & {
  reader:Pick<Reader,"body"|"openMessage">;
  api:Api<"beginDraft"|"saveDraft"|"countDrafts"|"listDrafts"|"resumeDraft"|"discardDraft"|"endDraft"|"pickFiles"|"clearFiles"|"submit">;
  notify:(text:string)=>void;confirmDiscard:()=>boolean;confirmRetry:()=>boolean;
}) {
  const operation=signal<"idle"|"files"|"sending"|"closing">("idle");
  const locked=computed(()=>operation.value==="sending" || operation.value==="closing");
  const picking=computed(()=>operation.value==="files");
  const pickerOpen=signal(false);
  let request=0;
  const view=signal<{data:SavedDraft;title:string}|null>(null);
  const senders=signal<string[]>([]);
  const sender=signal("");
  const detached=computed(()=>!!view.value && !sender.value);
  const uncertain=signal(false);
  const status=signal("");
  const failed=signal(false);
  const error=signal("");
  const files=signal("");
  const saved=signal<DraftTitle[]>([]);
  const count=signal(0);
  let countRequest=0;
  async function refreshCount() {
    const id=++countRequest;
    try {
      const total=await api.countDrafts();
      if (id===countRequest) count.value=total;
    } catch { if (id===countRequest) count.value=0; }
  }
  const pickerStatus=signal("");
  let draft:Draft|undefined, opening=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let saving=Promise.resolve(true);
  let revision=0;

  function snapshot(active:Draft):SavedDraft {
    return {...active.fields,draft:active.id,uncertain:uncertain.value,replyID:active.replyID,forwardSource:active.forwardSource,
      attachments:active.missing.length ? active.missing : active.files.map(f=>f.name)};
  }
  function empty(data:SavedDraft) {
    return !data.to && !data.subject && !data.body && !data.attachments.length && !data.includeOriginal;
  }
  function flush(active:Draft) {
    clearTimeout(timer);
    timer=undefined;
    if (detached.value) return Promise.resolve(false);
    const data=snapshot(active);
    const version=++revision;
    if (empty(data) && !active.persisted) {
      status.value="";
      return saving;
    }
    const firstSave=!active.persisted;
    active.persisted=true;
    saving=saving.then(async()=>{
      if (draft!==active || data.address!==active.fields.address) return false;
      const ok=await api.saveDraft(data).then(()=>true,()=>false);
      if (ok && firstSave) void refreshCount();
      if (draft===active && revision===version) {
        status.value=ok?t("Сохранено на этом Mac"):t("Не удалось сохранить черновик. Оставьте письмо открытым.");
        failed.value=!ok;
      }
      return ok && draft===active && active.fields.address===data.address;
    });
    return saving;
  }
  function changed() {
    const active=draft;
    if (!active || locked.value || detached.value) return;
    revision++;
    status.value=t("Сохранение…");
    // Bound the unsaved interval even when typing continuously.
    if (timer===undefined) timer=setTimeout(()=>flush(active),400);
  }
  function saveBeforeLeaving() {
    if (draft && operation.value==="idle") void flush(draft);
  }
  function edit(fields:DraftFields) {
    if (!draft || locked.value) return;
    if (senders.value.includes(fields.address)) sender.value=fields.address;
    draft.fields={...fields,address:sender.value};
    changed();
  }
  function accountsChanged() {
    const next=getAccounts().filter(a=>!a.removing).map(a=>a.address);
    if (next.length!==senders.value.length || next.some((address,i)=>address!==senders.value[i])) void refreshCount();
    senders.value=next;
    if (!draft || !sender.value || next.includes(sender.value)) return;
    clearTimeout(timer);
    timer=undefined;
    revision++;
    sender.value="";
    draft.fields.address="";
    status.value="";
    failed.value=false;
  }
  function updateFileStatus() {
    files.value=draft?.missing.length?t("Нужно повторно прикрепить или убрать ")+draft.missing.join(", "):
      draft?.files.map(f=>f.name).join(", ") ?? "";
  }
  async function compose(mode:Mode) {
    if (opening || draft || pickerOpen.value) return;
    opening = true;
    try { await open(mode); }
    catch { notify(errors.local); }
    finally { opening = false; }
  }
  async function open(mode:Mode) {
    const m=model.selected;
    if (mode!=="new" && (!m || !reader.body)) {
      if (!m) return;
      await reader.openMessage(m);
      if (model.selection!==key(m) || !reader.body) return;
    }
    const currentBody = reader.body;
    const accounts = getAccounts().filter(a => !a.removing);
    if (!accounts.length) return;
    const scope = getScope();
    const {reply,forward,from,to,subject,text,replyID:replyTo} = composeFields(mode,m,currentBody,scope,accounts);
    const id = await api.beginDraft();
    if (getScope()!==scope || (mode!=="new" && reader.body!==currentBody)) {
      await api.endDraft({draft:id});
      return;
    }
    const forwardSource=forward && m && currentBody?.attachments?.length ? source(m) : null;
    show({draft:id,address:from ?? "",to,subject,body:text,replyID:replyTo,forwardSource,includeOriginal:false,attachments:[]},
      reply?t("Ответить"):forward?t("Переслать"):t("Новое письмо"),false);
    error.value=mode!=="new" && currentBody?.truncated ? t("Вставлен только доступный фрагмент исходного письма.") : "";
    if (mode!=="new") changed();
  }
  function show(data:SavedDraft,title:string,persisted:boolean) {
    const {forwardSource,address,to,subject,body,includeOriginal}=data;
    draft = {id:data.draft,fields:{address,to,subject,body,includeOriginal},files:[],missing:data.attachments,persisted,replyID:data.replyID,forwardSource};
    status.value=persisted?t("Сохранено на этом Mac"):"";
    failed.value=false;
    error.value="";
    updateFileStatus();
    uncertain.value=!!data.uncertain;
    sender.value=address;
    accountsChanged();
    view.value={title,data};
  }

  async function showDrafts() {
    if (draft || opening || pickerOpen.value) return;
    saved.value=[];
    pickerStatus.value=t("Загрузка…");
    pickerOpen.value=true;
    const token=++request;
    try {
      const entries=await api.listDrafts();
      if (token!==request) return;
      saved.value=entries;
      pickerStatus.value=entries.length?"":t("Здесь пока нет черновиков");
    } catch { if (token===request) pickerStatus.value=t("Хранилище черновиков недоступно"); }
  }

  async function resume(entry:DraftTitle) {
    if (opening || draft) return;
    opening=true;
    try {
      const data=await api.resumeDraft({draft:entry.draft});
      if (!pickerOpen.value || !getAccounts().some(a=>a.address===data.address && !a.removing)) {
        await api.endDraft({draft:entry.draft});
        return;
      }
      pickerOpen.value=false;
      show(data,t("Черновик"),true);
    } catch { pickerStatus.value=t("Не удалось открыть черновик"); }
    finally { opening=false; }
  }

  async function updateFiles(method:"pickFiles"|"clearFiles") {
    const active = draft;
    if (!active || operation.value!=="idle") return;
    operation.value="files";
    try {
      const selected=await api[method]({draft:active.id});
      if (draft!==active || !picking.value) return;
      active.files=selected;
      if (method==="clearFiles" || selected.length) {
        active.missing=[];
        changed();
      }
      updateFileStatus();
    } catch { if (draft===active && picking.value) error.value=errors.file; }
    finally {
      // Closing can take over while the native file chooser is still open.
      if (draft===active && picking.value) operation.value="idle";
    }
  }
  async function close(discard:boolean) {
    const active=draft;
    if (!active || locked.value) return;
    if (!discard && detached.value) return;
    if (discard && (active.persisted || !empty(snapshot(active))) && !confirmDiscard()) return;
    operation.value="closing";
    clearTimeout(timer);
    try {
      if (discard && active.persisted) {
        await saving;
        await api.discardDraft({draft:active.id});
      } else if (!discard && !await flush(active)) return;
      closed();
    } catch { error.value=t("Не удалось удалить черновик"); }
    finally {operation.value="idle";}
  }
  function closed() {
    view.value=null;
    clearTimeout(timer);
    timer=undefined;
    revision++;
    saving=Promise.resolve(true);
    if (draft) api.endDraft({draft:draft.id}).catch(() => {});
    draft = undefined;
    void refreshCount();
    updateFileStatus();
  }
  async function submit() {
    if (!draft || detached.value || operation.value!=="idle") return;
    const active = draft;
    if (active.missing.length) {
      error.value=t("Выберите вложения заново или нажмите «Убрать».");
      return;
    }
    const {id,forwardSource,replyID} = active;
    const fileIDs = active.files.map(f=>f.id);
    const {address,subject,body,includeOriginal}=active.fields;
    const to=active.fields.to.trim();
    const forward=includeOriginal ? forwardSource : null;
    if (!to || (!body.trim() && !draft.files.length && !forward)) {
      error.value=t("Укажите получателя и добавьте текст или файл.");
      return;
    }
    const retry=uncertain.value;
    if (retry && !confirmRetry()) return;
    operation.value="sending";
    error.value=t("Отправка…");
    try {
      if (!await flush(active)) {
        error.value=t("Письмо не отправлено. Не удалось сохранить черновик.");
        return;
      }
      const result=await api.submit({draft:id,fileIDs,address,to,subject,body,replyID,forward,retry});
      if (result.error) {
        if (result.error==="submission") uncertain.value=true;
        error.value=errors[result.error];
        return;
      }
      closed();
      notify(result.cleanupFailed?t("Письмо отправлено. Локальный черновик не удалён."):t("Письмо отправлено"));
    } catch {uncertain.value=true;error.value=errors.submission;}
    finally {operation.value="idle";}
  }

  return {compose,accountsChanged,senders,sender,detached,uncertain,showDrafts,resume,updateFiles,close,submit,edit,saveBeforeLeaving,
    view,status,failed,error,files,picking,saved,count,pickerStatus,locked,pickerOpen};
}
