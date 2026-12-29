import { t } from "../services/i18n.ts";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { Panel, createAppearance } from "../services/appearance.ts";

type Props={panel:Panel;appearance:ReturnType<typeof createAppearance>};

export function Splitter({panel,appearance}:Props) {
  const drag=useRef<{id:number;x:number;start:number}|null>(null);
  const sidebar=panel==="sidebar";
  const {min,max,value}=appearance.panels.value[panel];
  useLayoutEffect(()=>()=>{ if (drag.current) document.body.classList.remove("resizing"); },[]);

  return <div id={"split-"+panel} class="splitter" role="separator" tabIndex={0}
    aria-label={sidebar?t("Ширина панели ящиков"):t("Ширина списка писем")}
    aria-controls={sidebar?"sidebar":"message-list"} aria-orientation="vertical"
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    title={t("Перетащите границу или используйте стрелки. Двойной щелчок вернёт исходную ширину.")}
    onPointerDown={event=>{
      if (drag.current || event.button!==0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current={id:event.pointerId,x:event.clientX,start:appearance.panels.value[panel].value};
      document.body.classList.add("resizing");
    }}
    onPointerMove={event=>{
      const active=drag.current;
      if (active && active.id===event.pointerId) appearance.resize(panel,active.start+event.clientX-active.x);
    }}
    onLostPointerCapture={event=>{
      if (drag.current?.id!==event.pointerId) return;
      drag.current=null;
      document.body.classList.remove("resizing");
      void appearance.save();
    }}
    onDblClick={()=>appearance.reset(panel)}
    onKeyDown={event=>{
      if (event.key!=="ArrowLeft" && event.key!=="ArrowRight") return;
      event.preventDefault();
      appearance.resize(panel,appearance.panels.value[panel].value+(event.key==="ArrowLeft"?-10:10));
      void appearance.save();
    }}/>;
}
