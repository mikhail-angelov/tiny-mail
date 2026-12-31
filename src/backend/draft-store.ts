import { Database } from "tjs:sqlite";
import { array, boolean, nullable, number, object, parse, string } from "valibot";
import type { DraftTitle, SavedDraft, Submission } from "../shared/contract.ts";

const source = object({account:string(),folder:string(),validity:number(),uid:number()});
const schema = object({
  draft:string(),address:string(),to:string(),subject:string(),body:string(),replyID:string(),
  forwardSource:nullable(source),includeOriginal:boolean(),attachments:array(string())
});

// Unsent work lives in application data, outside the evictable mail cache.
// File names are reminders only. A saved draft never grants access to a path.
export async function openDraftStore(dir:string) {
  await tjs.makeDir(dir,{recursive:true,mode:0o700});
  const path = dir+"/drafts.sqlite";
  const db = new Database(path);
  try {
    await tjs.chmod(path,0o600);
    return draftStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

export function draftStore(db:Database) {
  db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS drafts(
      draft TEXT PRIMARY KEY, address TEXT NOT NULL, updated INTEGER NOT NULL, content TEXT NOT NULL
    )`);
  function sql<T>(query:string,...params:(string|number)[]):T[] {
    const statement=db.prepare(query);
    try { return statement.all(...params); }
    finally { statement.finalize(); }
  }
  if (!sql<{name:string}>("PRAGMA table_info(drafts)").some(column=>column.name==="delivery")) {
    db.exec("ALTER TABLE drafts ADD COLUMN delivery TEXT NOT NULL DEFAULT 'draft'");
  }
  // Confirmed messages are never resumable, even if cleanup failed.
  db.exec("DELETE FROM drafts WHERE delivery='sent'");
  function save(input:SavedDraft) {
    const data=parse(schema,input);
    // Autosave may preserve a warning across account changes but can never clear it.
    const rows=sql(`INSERT INTO drafts(draft,address,updated,content,delivery) VALUES(?,?,?,?,?)
      ON CONFLICT(draft) DO UPDATE SET address=excluded.address,updated=excluded.updated,content=excluded.content,
      delivery=CASE WHEN excluded.delivery='uncertain' THEN 'uncertain' ELSE drafts.delivery END
      WHERE drafts.delivery!='sent' RETURNING draft`,data.draft,data.address,Date.now(),JSON.stringify(data),input.uncertain===true?"uncertain":"draft");
    if (!rows.length) throw new Error("expired");
  }
  function list():DraftTitle[] {
    return sql<Omit<DraftTitle,"uncertain"> & {delivery:string}>(`SELECT draft,address,updated,delivery,
      json_extract(content,'$.subject') AS subject,json_extract(content,'$.to') AS "to"
      FROM drafts WHERE delivery!='sent' ORDER BY updated DESC`)
      .map(({delivery,...title})=>({...title,uncertain:delivery==="uncertain"}));
  }
  function read(id:string):SavedDraft {
    const row=sql<{content:string;delivery:string}>("SELECT content,delivery FROM drafts WHERE draft=? AND delivery!='sent'",id)[0];
    if (!row) throw new Error("expired");
    const data=parse(schema,JSON.parse(row.content));
    if (data.draft!==id) throw new Error("invalid");
    return {...data,uncertain:row.delivery==="uncertain"};
  }
  function beginAttempt(input:Submission) {
    const data=read(input.draft);
    if (data.address!==input.address || data.to.trim()!==input.to || data.subject!==input.subject ||
        data.body!==input.body || data.replyID!==input.replyID) throw new Error("stale draft");
    if (data.uncertain) return input.retry===true?"retry":"blocked";
    const rows=sql("UPDATE drafts SET delivery='uncertain' WHERE draft=? AND delivery='draft' RETURNING draft",input.draft);
    if (!rows.length) throw new Error("stale draft");
    return "started";
  }
  function finishAttempt(id:string,outcome:"sent"|"rejected") {
    const rows=sql("UPDATE drafts SET delivery=? WHERE draft=? AND delivery='uncertain' RETURNING draft",
      outcome==="sent"?"sent":"draft",id);
    if (!rows.length) throw new Error("expired");
  }
  function count(include:(address:string)=>boolean) {
    return sql<{address:string;n:number}>("SELECT address,COUNT(*) AS n FROM drafts WHERE delivery!='sent' GROUP BY address")
      .reduce((sum,row)=>include(row.address)?sum+row.n:sum,0);
  }
  return {save,list,count,read,beginAttempt,finishAttempt,
    remove(id:string) {sql("DELETE FROM drafts WHERE draft=?",id);},
    forget(address:string) {sql("DELETE FROM drafts WHERE address=?",address);},
    close:()=>db.close()
  };
}
