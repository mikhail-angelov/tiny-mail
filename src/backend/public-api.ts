import type { Api, Methods } from "../shared/contract.ts";

const settingsApi = new Set<keyof Methods>(["mcpInfo","takeSetup","status","preferences","savePreferences","resetWidths",
  "notifications","connect","startMicrosoft","finishMicrosoft","disconnect","link"]);
const settingsOnly = new Set<keyof Methods>(["mcpInfo","takeSetup","savePreferences","resetWidths","notifications","connect","startMicrosoft","finishMicrosoft","disconnect"]);

export function publicApi(commands:Api<keyof Methods>) {
  function expose<K extends keyof Methods>(key:K) {
    return async (input:Methods[K]["input"],instance?:TinyApp,meta?:TinyApiMeta)=>{
      if (!instance || meta?.origin!=="file://") throw new Error("forbidden");
      const allowed=meta.window==="main" ? !settingsOnly.has(key) :
        meta.window==="settings" && settingsApi.has(key);
      if (!allowed) throw new Error("forbidden");
      return commands[key](input);
    };
  }
  return {
    mcpInfo:expose("mcpInfo"),
    takeSetup:expose("takeSetup"),
    openSettings:expose("openSettings"), preferences:expose("preferences"),
    savePreferences:expose("savePreferences"), resetWidths:expose("resetWidths"),
    appearance:expose("appearance"), saveAppearance:expose("saveAppearance"),
    status:expose("status"), page:expose("page"), read:expose("read"),
    startMicrosoft:expose("startMicrosoft"), finishMicrosoft:expose("finishMicrosoft"),
    refresh:expose("refresh"), connect:expose("connect"), disconnect:expose("disconnect"),
    change:expose("change"), changeMany:expose("changeMany"), markFolderRead:expose("markFolderRead"), link:expose("link"), attachment:expose("attachment"),
    saveDraft:expose("saveDraft"), countDrafts:expose("countDrafts"), listDrafts:expose("listDrafts"),
    resumeDraft:expose("resumeDraft"), discardDraft:expose("discardDraft"),
    beginDraft:expose("beginDraft"), endDraft:expose("endDraft"),
    pickFiles:expose("pickFiles"), clearFiles:expose("clearFiles"),
    submit:expose("submit"), notifications:expose("notifications")
  };
}
