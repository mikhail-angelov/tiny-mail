import { t } from "./i18n.ts";
import type { AccountInfo, Body, Message } from "../../shared/contract.ts";
import type { Scope } from "./context.ts";
import { fullDate } from "./messages.ts";

export type Mode = "new"|"forward"|"reply";

export function composeFields(mode:Mode,m:Message|undefined,currentBody:Body|null,scope:Scope,accounts:AccountInfo[]) {
  if (mode==="new") return {
    reply:false,forward:false,from:scope.address || m?.account || accounts[0]?.address,
    to:"",replyID:"",subject:"",text:""
  };
  if (!m || !currentBody) throw new Error("Missing original message");
  const reply=mode==="reply";
  const forward=mode==="forward";
  const from=m.account;
  const to = reply ? currentBody.replyTo || m.address : "";
  const replyID = reply ? currentBody.messageID || "" : "";
  let subject="",text="";
  if (reply || forward) {
    const prefix=reply?"Re":"Fwd";
    subject=m.subject.toLowerCase().startsWith(prefix.toLowerCase()+":")?m.subject:prefix+": "+m.subject;
    const original=currentBody.text || m.preview;
    const sender=m.sender+" <"+m.address+">";
    const date=fullDate.format(m.date);
    text=reply?"\n\n"+date+", "+sender+"\n> "+original.replaceAll("\n","\n> "):
      t("\n\n—— Пересланное письмо ——\nОт: ")+sender+t("\nДата: ")+date+t("\nТема: ")+m.subject+"\n\n"+original;
  }
  return {reply,forward,from,to,subject,text,replyID};
}
