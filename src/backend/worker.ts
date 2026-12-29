import { safeParse } from "valibot";
import { decodeResponse, eventSchema } from "./protocol.ts";
import type { Command, Response, WorkerEvent } from "./protocol.ts";

type Write = (data:Command & {serial:number})=>Promise<void>;
type Receive = (data:unknown)=>void;
type Emit = (event:WorkerEvent)=>void;
type Paths = {paths:()=>Promise<{executables:string|null}>};
type Start = (session:Session,receive:Receive,stop:()=>void)=>Promise<Write|undefined>;
interface Session {
  pending:Map<number,{address:string;done:Receive}>;
  serial:number;
  closed?:boolean;
  close?:()=>void;
  timer?:ReturnType<typeof setTimeout>;
  ready?:Promise<Write|undefined>;
  stop:()=>void;
}

// The private socket keeps credentials out of argv and log files. A transport
// owns exactly one helper and only settles requests from that helper.
export function transport(start:Start, emit:Emit, {startupMs=10000, requestMs=120000} = {}) {
  let active:Session|undefined;
  function launch() {
    const session:Session = {pending:new Map(), serial:0, stop};
    active = session;
    function stop() {
      if (active !== session) return;
      active = undefined;
      clearTimeout(session.timer);
      session.closed = true;
      session.close?.();
      for (const {done} of session.pending.values()) done({error:"offline"});
      emit({event:"stopped"});
    }
    function receive(data:unknown) {
      if (active !== session) return;
      if (!data || typeof data!=="object") return stop();
      if ("event" in data) {
        const event = safeParse(eventSchema,data);
        if (event.success) emit(event.output);
      } else if ("serial" in data && typeof data.serial==="number") {
        session.pending.get(data.serial)?.done(data);
      } else stop();
    }
    session.ready = new Promise<Write|undefined>(resolve => {
      session.timer = setTimeout(() => { stop(); resolve(undefined); },startupMs);
      start(session, receive, stop).then(write => {
        clearTimeout(session.timer);
        resolve(write);
      }, () => { stop(); resolve(undefined); });
    });
    return session;
  }
  return async function request<C extends Command>(command:C):Promise<Response<C["op"]>> {
    // With no process there is no connection to close (e.g. at restore).
    if (!active && command.op==="disconnect") return {} as Response<C["op"]>;
    const session = active || launch();
    const write = await session.ready;
    if (session !== active || !write) return {error:"offline"};
    const serial = ++session.serial;
    const queued = [...session.pending.values()].filter(done => done.address===command.address).length;
    return new Promise<Response<C["op"]>>(resolve => {
      // The Go side starts its per-operation timeout when dequeued.
      // Expire only this serial. A late reply cannot resolve another command.
      const timeout = setTimeout(()=>done({error:"offline",outcome:"unknown"}),requestMs * (queued+1));
      const done:Receive = response => {
        clearTimeout(timeout);
        session.pending.delete(serial);
        resolve(decodeResponse<C["op"]>(command.op,response));
      };
      session.pending.set(serial,{address:command.address,done});
      write({...command,serial}).catch(session.stop);
    });
  };
}

async function start(app:Paths,session:Session,receive:Receive,stop:()=>void):Promise<Write|undefined> {
  const dir = await tjs.makeTempDir(tjs.tmpDir + "/tm-XXXXXX");
  const path = dir + "/imap";
  let server:PipeServerSocket|undefined;
  let child:tjs.Process|undefined;
  let cancelled = false;
  session.close = () => {
    cancelled = true;
    try { child?.kill(); } catch { /* already stopped */ }
    try { server?.close(); } catch { /* already closed */ }
  };
  try {
    server = await tjs.listen("pipe", path);
    const accept = (await server.opened).readable.getReader();
    const executables = (await app.paths()).executables;
    if (!executables) throw new Error("Missing helper directory");
    const exe = executables + "/mail-sync";
    if (cancelled || session.closed) return;
    child = tjs.spawn([exe, path], { stdout:"ignore",stderr:"ignore" });
    const incoming = await Promise.race([accept.read(), child.wait()]);
    if (!("value" in incoming) || !incoming.value) throw new Error("IMAP helper unavailable");
    const {readable,writable} = await incoming.value.opened;
    const writer = writable.getWriter();
    readLines(readable.getReader(),receive).then(stop,stop);
    return data => writer.write(new TextEncoder().encode(JSON.stringify(data)+"\n"));
  } finally {
    if (!cancelled) await server?.close();
    server = undefined;
    await tjs.remove(dir).catch(() => {});
  }
}

async function readLines(reader:ReadableStreamDefaultReader<Uint8Array>,receive:Receive) {
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const {done,value} = await reader.read();
    if (done) return;
    buffer += decoder.decode(value,{stream:true});
    let end;
    while ((end=buffer.indexOf("\n"))!==-1) {
      receive(JSON.parse(buffer.slice(0,end)));
      buffer = buffer.slice(end+1);
    }
  }
}

export function worker(app:Paths,emit:Emit) {
  return transport((...args) => start(app,...args),emit);
}
