import { render } from "preact";
import type { Update } from "../shared/contract.ts";
import { watchAccounts } from "./services/accounts.ts";
import { createBridge } from "./services/bridge.ts";
import { watchMcp } from "./services/mcp.ts";
import { errors } from "./services/messages.ts";
import { createSettings } from "./services/settings.ts";
import { notify } from "./ui/notice.tsx";
import { SettingsWindow } from "./ui/settings/SettingsWindow.tsx";

const bridge=createBridge(tiny.api);
const settings=createSettings(bridge.api);

function subscribe(update:(data:Update)=>void) {
  return watchAccounts(bridge,update,()=>notify(errors.local));
}

function watchSetup(show:(address:string)=>void) {
  function receive() {
    bridge.api.takeSetup().then(address=>{ if (address) show(address); }).catch(()=>notify(errors.local));
  }
  const stop=bridge.on("accountSetup",receive);
  receive();
  return stop;
}

render(<SettingsWindow settings={settings} watchAccounts={subscribe} watchSetup={watchSetup} watchMcp={update=>watchMcp(bridge,update)}/>,document.body);
