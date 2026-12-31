import type { Api, McpInfo } from "../../shared/contract.ts";

interface McpSource {
  api:Api<"mcpInfo">;
  on:(event:"mcpInfo",handler:(data:McpInfo)=>void)=>()=>void;
}

export function watchMcp(source:McpSource,update:(value:McpInfo|null)=>void) {
  let initial=true;
  const stop=source.on("mcpInfo",value=>{ initial=false; update(value); });
  source.api.mcpInfo().then(
    value=>{ if (initial) update(value); },
    ()=>{ if (initial) update(null); }
  );
  return ()=>{ initial=false; stop(); };
}

export function mcpCommands(helper:string) {
  const quoted="'"+helper.replaceAll("'","'\\''")+"'";
  const suffix="/Contents/Helpers/tiny-mail-mcp";
  return {
    codex:"codex mcp add tiny-mail -- "+quoted,
    claude:"claude mcp add --transport stdio --scope local tiny-mail -- "+quoted,
    pi:"pi mcp add tiny-mail -- "+quoted,
    opencode:JSON.stringify({mcp:{"tiny-mail":{type:"local",command:[helper],timeout:120000}}},null,2),
    opencodeCli:"opencode mcp add tiny-mail -- "+quoted,
    stdio:helper,
    guide:helper.endsWith(suffix)?helper.slice(0,-suffix.length)+"/Contents/Resources/AGENT.md":null
  };
}
