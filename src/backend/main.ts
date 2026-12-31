import { createBackend } from "./backend.ts";
import { openCache } from "./cache.ts";
import { publicApi } from "./public-api.ts";
import { worker } from "./worker.ts";

const {init,commands,onMenu,onNotificationClick,onNavigate,onWindowClosed,mcpConsent}=createBackend({openCache,createWorker:worker});
export const api={...publicApi(commands),mcpConsent};
export { init, onMenu, onNotificationClick, onNavigate, onWindowClosed };
