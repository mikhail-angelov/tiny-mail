import type { MailApp } from "./state.ts";
import type { Attachment, Result } from "../shared/contract.ts";
import type { Key, Send } from "./protocol.ts";

function validName(name:string) {
  return !!name && !name.startsWith(".") && !/[/:\\]/.test(name) && !Array.from(name).some(c => c.charCodeAt(0)<32);
}

// Keep duplicate original file names separate. Delete temporary copies after SMTP returns.
export async function forwardFiles(send:Send<"attachment">, source:Key, attachments:Attachment[]|undefined, dir:string, files:string[]):Promise<Result> {
  if (!attachments?.length) return { error: "expired" };
  const forward = [];
  for (const [index, attachment] of attachments.entries()) {
    if (!validName(attachment.name)) return { error: "file" };
    const folder = dir + "/" + index;
    await tjs.makeDir(folder, {mode:0o700});
    forward.push(folder + "/" + attachment.name);
  }
  const result = await send({ ...source, op: "attachment", forward, files });
  if (!result.error) files.push(...forward);
  return result;
}

export async function download(app:MailApp, send:Send<"attachment">, source:Key, attachments:Attachment[]|undefined, index:number, preview:boolean):Promise<Result<{cancelled?:boolean}>> {
  const record = attachments?.[index];
  if (!Number.isInteger(index) || !record) return { error: "expired" };
  const name = record.name;
  if (!validName(name)) return {error:"file"};
  const dir = preview ? await tjs.makeTempDir(tjs.tmpDir + "/tm-preview-XXXXXX") : null;
  let viewer;
  try {
    const file = preview ? dir + "/" + name : await app.dialog.saveFile({ name });
    if (!file) return { cancelled: true };
    const result = await send({ ...source, op: "attachment", attachment: index, file });
    if (result.error) return result;
    if (dir) {
      // Quick Look previews the file without launching its associated application.
      viewer = tjs.spawn(["/usr/bin/qlmanage", "-p", file], {stdout:"ignore",stderr:"ignore"});
      viewer.wait().finally(() => tjs.remove(dir).catch(() => {}));
    }
    return {};
  } finally {
    if (dir && !viewer) await tjs.remove(dir).catch(() => {});
  }
}
