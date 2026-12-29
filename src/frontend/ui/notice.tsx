import { signal } from "@preact/signals";

const message=signal("");
let timer:ReturnType<typeof setTimeout>;

export function notify(text:string) {
  clearTimeout(timer);
  message.value=text;
  timer=setTimeout(()=>{ message.value=""; },5000);
}

export function Notice() {
  return <div id="notice" role="status" hidden={!message.value}>{message.value}</div>;
}
