import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { createMail } from "../services/mail.ts";

export const MailContext=createContext<ReturnType<typeof createMail>|null>(null);

export function useMail() {
  const mail=useContext(MailContext);
  if (!mail) throw new Error("Missing MailContext.Provider");
  return mail;
}
