import { t } from "./i18n.ts";
import { signal } from "@preact/signals-core";
import type { Api, Cursor } from "../../shared/contract.ts";
import type { Context, Reader, Viewport } from "./context.ts";
import type { ListPage } from "./list.ts";
import { loadPage } from "./pages.ts";
import { key } from "./list.ts";
import { errors } from "./messages.ts";

export function createLoader({model,reader,sources,getScope,getAccounts,viewport,api}:Context & {
  reader:Reader;sources:()=>Cursor[];viewport:Viewport;api:Api<"page">
}) {
  const progress=signal("");
  const progressTitle=signal("");
  const backToTop=signal(false);
  const hasOlder=signal(false);
  let queryTimer:ReturnType<typeof setTimeout>, loading = false;

  function finish() {
    loading=false;
    hasOlder.value=!!model.pages.at(-1)?.next.length && model.messages.length<=viewport.capacity;
  }

  function getPage(cursors:Cursor[], local:boolean, preview=false) {
    return loadPage({
      cursors, local, scope:getScope(), query:model.query,
      generation:model.generation, current:() => model.generation,
      errors:new Map(getAccounts().map(a => [a.address,a.error])),
      request:api.page,
      progress(done,total,first) {
        if (preview && first && !model.messages.length) install(first,false);
        progress.value=t("Поиск на сервере · ")+done+t(" из ")+total+t(" папок");
      }
    });
  }

  function report(page:ListPage) {
    if (page.failed?.length && page.error) {
      const accounts=[...new Set(page.failed.map(c=>c.address))];
      progress.value=model.query?t("Неполный поиск · ")+accounts.join(", ")+t(". Показаны доступные данные."):
        accounts.join(", ")+" · "+errors[page.error];
      progressTitle.value=page.failed.map(c=>c.address+" · "+c.folder).join("\n");
    } else {
      progress.value=page.error ? errors[page.error] : "";
      progressTitle.value="";
    }
  }

  function install(page:ListPage, keep:boolean, autoSelect=true) {
    const top = Math.floor(viewport.top);
    const anchor = model.messages[top-model.start];
    // A single page can be replaced as a whole even near its end. Keeping
    // the old cursors here would exclude newly connected inboxes.
    const deep = model.install(page,keep && top>30 && model.pages.length>1 && !model.query);
    if (deep) {
      if (anchor) {
        const pos = model.messages.findIndex(m => key(m)===key(anchor));
        if (pos>=0) viewport.top += (model.start+pos-top);
      }
      progress.value = t("Новые данные · Вернуться к началу");
      backToTop.value=true;
    } else if (!keep) viewport.top = 0;
    else if (anchor && top>0) {
      const pos = page.messages.findIndex(m => key(m) === key(anchor));
      viewport.top = pos<0 ? 0 : viewport.top + (pos-top);
    }
    if (model.selected) reader.reconcile();
    else if (!model.messages.length) reader.showStatus(!getAccounts().length ? "Подключите почтовый ящик" :
      model.query ? (page.error ? "Поиск выполнен не во всех папках" : "Ничего не найдено") : page.error ? errors[page.error] : "Нет писем");
    else if (autoSelect && !model.query && !deep && model.messages[0]) reader.openMessage(model.messages[0]);
    else reader.showStatus("Выберите письмо");
  }

  async function reset(keep:boolean, cacheOnly = false) {
    const id = model.begin(keep);
    clearTimeout(queryTimer);
    hasOlder.value=false;
    loading = true;
    if (!keep) {
      reader.showStatus(model.query?"Поиск писем…":"Выберите письмо");
      viewport.top=0;
    }
    backToTop.value=false;
    progressTitle.value="";
    progress.value = model.query ? t("Поиск на сервере…") : t("Загрузка…");
    const cursors = sources();
    if ((!keep && !model.query) || cacheOnly || !cursors.length) {
      const local = await getPage(cursors,true);
      if (!local || id!==model.generation) return;
      // Show cached rows immediately. If a server page is on its way,
      // auto-open its first row only after it replaces the cached snapshot.
      install(local,keep,cacheOnly);
      if (cacheOnly || !cursors.length) {
        if (!backToTop.value) report(local);
        finish();
        return;
      }
    }
    async function online() {
      if (id!==model.generation) return;
      progress.value = model.query ? t("Идёт поиск на сервере…") : t("Обновление…");
      const page = await getPage(cursors,false,!keep);
      if (!page || id!==model.generation) return;
      if (model.query || !page.error || page.messages.length) install(page,keep);
      if (!backToTop.value) report(page);
      finish();
    }
    if (model.query) queryTimer = setTimeout(online,400);
    else await online();
  }

  // A manual refresh must also reconcile deletions below the first 50 rows.
  // Follow fresh cursors only within the loaded window (at most three pages).
  async function refreshWindow(inbox:boolean) {
    const first=model.pages[0];
    if (model.query || !first || (!model.start && model.pages.length===1)) return reset(true,inbox);
    const generation=model.begin(true);
    loading=true;
    progress.value=t("Обновление…");
    const pages:ListPage[]=[];
    let cursors=model.start ? first.cursors : sources();
    while (cursors.length && pages.length<model.pages.length) {
      const page=await getPage(cursors,inbox && !model.start && !pages.length);
      if (!page || generation!==model.generation) return;
      if (page.expired) return reset(false);
      if (page.error && !page.messages.length) {
        report(page);
        finish();
        return;
      }
      pages.push(page);
      cursors=page.next;
    }
    const top=Math.floor(viewport.top);
    const anchor=model.messages[top-model.start];
    model.replaceWindow(pages);
    if (anchor) {
      const pos=model.messages.findIndex(m=>key(m)===key(anchor));
      if (pos>=0) viewport.top+=model.start+pos-top;
    }
    reader.reconcile();
    backToTop.value=false;
    report(pages.find(page=>page.error) ?? pages[0] ?? first);
    finish();
  }

  async function extend() {
    const {pages,history,start,generation} = model;
    if (loading || !pages.length) return;
    const top = Math.floor(viewport.top);
    const prev = history.at(-1);
    const up = !!prev && top < start+10;
    const down = top + Math.ceil(viewport.capacity)+15 >= start+model.messages.length;
    const next = pages.at(-1)?.next;
    if (!next || (!up && (!down || !next.length))) return;
    hasOlder.value=false;
    loading = true;
    const cursors = up ? prev.cursors : next;
    progress.value = t("Загрузка…");
    const page = await getPage(cursors,false);
    if (!page || generation!==model.generation) return;
    if (page.expired) return reset(false);
    if (up && page.error) {
      progress.value = errors[page.error];
      finish();
      return;
    }
    report(page);
    if (!page.error || page.messages.length) {
      model.extend(page,up);
      reader.reconcile();
    }
    finish();
    if (up && top<model.start && !page.error) extend();
  }

  function resize() { if (!loading) finish(); }
  return {reset,refreshWindow,extend,resize,progress,progressTitle,backToTop,hasOlder};
}
