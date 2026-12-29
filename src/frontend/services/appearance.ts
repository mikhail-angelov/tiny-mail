import { t } from "./i18n.ts";
import { batch, computed, signal } from "@preact/signals-core";
import type { Api, Appearance } from "../../shared/contract.ts";

export type Panel="sidebar"|"list";
const minimum={sidebar:160,list:230};
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,Math.round(value)));

function layout(settings:Pick<Appearance,Panel>,width:number) {
  // Reserve two one-pixel dividers and at least 270 pixels for the reader.
  const available=Math.max(minimum.sidebar+minimum.list,width-272);
  const sidebar=clamp(settings.sidebar ?? (width<=880?170:220),minimum.sidebar,available-minimum.list);
  const list=clamp(settings.list ?? (width<=880?245:clamp(width*.28,270,350)),minimum.list,available-sidebar);
  return {
    sidebar:{value:sidebar,min:minimum.sidebar,max:Math.min(4096,available-list)},
    list:{value:list,min:minimum.list,max:Math.min(4096,available-sidebar)}
  };
}

export function createAppearance(api:Api<"appearance"|"saveAppearance">,width:number,notify:(message:string)=>void) {
  const windowWidth=signal(width);
  const theme=signal<Appearance["theme"]>();
  const sizes=signal<Pick<Appearance,Panel>>({});
  const panels=computed(()=>layout(sizes.value,windowWidth.value));
  const edited=new Set<Panel>();
  let revision=0;

  // A delayed startup response must not overwrite edits or a newer theme.
  let pending=api.appearance().then(stored=>{
    const next={...sizes.value};
    for (const panel of ["sidebar","list"] as const) {
      if (!edited.has(panel) && stored[panel]!==undefined) next[panel]=stored[panel];
    }
    batch(()=>{
      theme.value??=stored.theme;
      sizes.value=next;
    });
  }).catch(()=>notify(t("Не удалось загрузить оформление")));

  function resize(panel:Panel,value:number) {
    const {min,max}=panels.value[panel];
    edited.add(panel);
    sizes.value={...sizes.value,[panel]:clamp(value,min,max)};
  }

  function save() {
    const version=++revision;
    pending=pending.then(async()=>{
      if (version!==revision) return;
      const ok=await api.saveAppearance({...sizes.value,theme:theme.value ?? "system"});
      if (!ok) notify(t("Не удалось сохранить оформление"));
    }).catch(()=>notify(t("Не удалось сохранить оформление")));
    return pending;
  }

  function reset(panel:Panel) {
    edited.add(panel);
    const next={...sizes.value};
    delete next[panel];
    sizes.value=next;
    return save();
  }

  // The settings window has already persisted this reset.
  function resetAll() {
    revision++;
    edited.add("sidebar");
    edited.add("list");
    sizes.value={};
  }

  return {windowWidth,theme,panels,resize,save,reset,resetAll};
}
