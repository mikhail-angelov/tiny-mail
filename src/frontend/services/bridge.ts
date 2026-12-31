import type { Api, Events, Methods } from "../../shared/contract.ts";

interface Transport {
  call<K extends keyof Methods>(name:K,input:Methods[K]["input"]):Promise<Methods[K]["output"]>;
  on<K extends keyof Events>(name:K,handler:(data:Events[K])=>void):()=>void;
}

export function createBridge(transport:Transport) {
  function method<K extends keyof Methods>(name:K) {
    return (input:Methods[K]["input"])=>transport.call(name,input);
  }

  const api={
    mcpInfo:method("mcpInfo"),
    takeSetup:method("takeSetup"),
    status:method("status"),
    openSettings:method("openSettings"),
    link:method("link"),
    appearance:method("appearance"),
    saveAppearance:method("saveAppearance"),
    resetWidths:method("resetWidths"),
    page:method("page"),
    read:method("read"),
    change:method("change"),
    changeMany:method("changeMany"),
    markFolderRead:method("markFolderRead"),
    refresh:method("refresh"),
    attachment:method("attachment"),
    beginDraft:method("beginDraft"),
    saveDraft:method("saveDraft"),
    countDrafts:method("countDrafts"), listDrafts:method("listDrafts"),
    resumeDraft:method("resumeDraft"),
    discardDraft:method("discardDraft"),
    endDraft:method("endDraft"),
    pickFiles:method("pickFiles"),
    clearFiles:method("clearFiles"),
    submit:method("submit"),
    preferences:method("preferences"),
    savePreferences:method("savePreferences"),
    notifications:method("notifications"),
    startMicrosoft:method("startMicrosoft"), finishMicrosoft:method("finishMicrosoft"),
    connect:method("connect"),
    disconnect:method("disconnect"),
  } satisfies Api<keyof Methods>;
  return {api,on:transport.on.bind(transport)};
}
