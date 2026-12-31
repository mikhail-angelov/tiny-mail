import { maxResponseBytes } from "./agent.ts";

// One newline-delimited request per connection. Only listen while the owner
// has enabled the feature in the native application menu.
type Handle=(input:unknown,signal:AbortSignal)=>Promise<unknown>;

export async function listenAgent(cache:string,handle:Handle,onFailure:()=>void,requestMs=115000) {
  const dir=cache+"/agent";
  await tjs.makeDir(dir,{recursive:true,mode:0o700});
  const stat=await tjs.lstat(dir);
  if (!stat.isDirectory || (stat.mode & 0o077)) throw new Error("private directory required");
  const path=dir+"/mail.sock";
  const old=await tjs.lstat(path).catch(()=>undefined);
  if (old) {
    if (!old.isSocket) throw new Error("invalid path");
    const peer=await tjs.connect("pipe",path).catch(()=>undefined);
    if (peer) { peer.close(); throw new Error("already running"); }
    await tjs.remove(path);
  }
  const server=await tjs.listen("pipe",path);
  const reader=(await server.opened).readable.getReader();
  let active:PipeSocket|undefined;
  let stopped=false;
  async function accept() {
    while (!stopped) {
      const {value,done}=await reader.read();
      if (done || !value) return;
      if (stopped || active) {value.close();continue;}
      active=value;
      void serve(value,handle,requestMs).catch(()=>{}).finally(()=>{
        value.close();
        active=undefined;
      });
    }
  }
  function stop() {
    if (stopped) return;
    stopped=true;
    active?.close();
    server.close();
  }
  function failed() {
    if (!stopped) {
      stop();
      onFailure();
    }
  }
  void accept().then(failed,failed);
  return stop;
}

async function serve(socket:PipeSocket,handle:Handle,requestMs:number) {
  const {readable,writable}=await socket.opened;
  const reader=readable.getReader();
  const timer=setTimeout(()=>socket.close(),3000);
  let line="";
  try {
    const decoder=new TextDecoder("utf-8",{fatal:true});
    while (!line.includes("\n")) {
      const chunk=await reader.read();
      if (chunk.done) return;
      line+=decoder.decode(chunk.value,{stream:true});
      if (line.length>8192) return;
    }
  } finally { clearTimeout(timer); }
  const request=JSON.parse(line);
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  // Go keeps the write side open until it has received the response.
  // EOF, an extra frame or a failed read invalidates this operation only.
  void reader.read().then(cancel,cancel);
  const deadline=setTimeout(cancel,requestMs);
  const aborted=new Promise<void>(resolve=>{
    controller.signal.addEventListener("abort",()=>resolve(),{once:true});
  });
  async function respond() {
    const result=await handle(request,controller.signal);
    if (controller.signal.aborted) return;
    const bytes=new TextEncoder().encode(JSON.stringify(result)+"\n");
    const writer=writable.getWriter();
    await writer.write(bytes.length<=maxResponseBytes?bytes:new TextEncoder().encode('{"error":"response too large"}\n'));
    await writer.close();
  }
  // Release the socket even if the client stopped reading its reply.
  try { await Promise.race([respond(),aborted]); }
  finally { clearTimeout(deadline); }
}
