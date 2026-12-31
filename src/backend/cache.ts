import type { Body, Folder, Message, Page, Query, Result } from "../shared/contract.ts";
import type { Key } from "./protocol.ts";
import { Database } from "tjs:sqlite";
import { PAGE_SIZE } from "../shared/contract.ts";

export async function openCache(directory:string) {
  await tjs.makeDir(directory, { recursive: true, mode: 0o700 });
  const path = directory + "/mail.sqlite";
  const db = new Database(path);
  try {
    await tjs.chmod(path, 0o600);
    return createCache(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

// Schema, transactions and statements share only the injected connection.
export function createCache(db:Database) {
  db.exec(`
    PRAGMA auto_vacuum=FULL;
    PRAGMA cache_size=-2048;
    PRAGMA temp_store=MEMORY;
    CREATE TABLE IF NOT EXISTS folders(account TEXT PRIMARY KEY, listing TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS headers(
      account TEXT, folder TEXT, uid INTEGER, validity INTEGER,
      stamp INTEGER, used INTEGER, content TEXT, size INTEGER,
      PRIMARY KEY(account,folder,uid)
    );
    CREATE TABLE IF NOT EXISTS bodies(
      account TEXT, folder TEXT, uid INTEGER, validity INTEGER,
      used INTEGER, content TEXT, size INTEGER,
      PRIMARY KEY(account,folder,uid)
    );
    CREATE INDEX IF NOT EXISTS newest ON headers(account,folder,stamp DESC);
    CREATE INDEX IF NOT EXISTS headers_lru ON headers(used);
    CREATE INDEX IF NOT EXISTS bodies_lru ON bodies(used);
  `);
  if (sql<{user_version:number}>("PRAGMA user_version")[0]?.user_version === 0) {
    // Older entries hold only a text projection. Upgrade them on the next read.
    db.exec(`BEGIN;
      UPDATE bodies SET content=json_object('text',content,'legacy',1);
      PRAGMA user_version=1;
      COMMIT;`);
  }

  function sql<Row = never>(query:string, ...params:(string|number)[]):Row[] {
    const statement = db.prepare(query);
    try { return statement.all(...params); }
    finally { statement.finalize(); }
  }

  // Budget the UTF-8 payload separately from SQLite's indexes and page overhead.
  function trim(table:"headers"|"bodies", megabytes:number) {
    const limit = megabytes * 1024 * 1024;
    const bytes = sql<{bytes:number|null}>("SELECT sum(size) AS bytes FROM " + table)[0]?.bytes ?? 0;
    if (bytes > limit) {
      sql(`DELETE FROM ${table} WHERE rowid IN
        (SELECT rowid FROM (SELECT rowid, sum(size) OVER (ORDER BY used DESC, rowid DESC) AS total
         FROM ${table}) WHERE total > ?)`, limit);
    }
  }

  function folders(account:string, listing?:Folder[]):Folder[] {
    if (listing) {
      sql("INSERT OR REPLACE INTO folders VALUES(?,?)", account, JSON.stringify(listing));
      return listing;
    }
    return JSON.parse(sql<{listing:string}>("SELECT listing FROM folders WHERE account=?", account)[0]?.listing || "[]");
  }

  function transaction(write:()=>void) {
    db.exec("BEGIN");
    try { write(); db.exec("COMMIT"); }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  function forget(account:string) {
    transaction(() => {
      for (const table of ["folders", "headers", "bodies"]) sql("DELETE FROM " + table + " WHERE account=?", account);
    });
  }

  function cached({ address, folder, before, validity, query, filter }:Query):Result<Page> {
    const current = sql<{validity:number}>("SELECT validity FROM headers WHERE account=? AND folder=? LIMIT 1",address,folder)[0]?.validity;
    if (validity && current && current !== validity) return {error:"expired"};
    const result:Message[] = [];
    const rows = sql<{content:string}>(`SELECT content FROM headers WHERE account=? AND folder=? AND uid<?
      AND (?='' OR instr(lower(json_extract(content,'$.search')),?)>0)
      AND (?='' OR json_extract(content,'$.'||?)=1)
      ORDER BY uid DESC LIMIT ?`, address, folder, before || 4294967296,
      query, query.toLowerCase(), filter, filter || "unread", PAGE_SIZE);
    for (const row of rows) {
      const m:Message & {search?:string} = JSON.parse(row.content);
      delete m.search;
      result.push(m);
    }
    const last = result.at(-1);
    return {messages:result, validity:current, next:result.length === PAGE_SIZE && last && last.uid > 1 ? last.uid : 0};
  }

  function savePage(q:Query, data:Page & {validity:number}) {
    const { address, folder } = q;
    const now = Date.now();
    transaction(() => {
      for (const table of ["headers","bodies"]) {
        sql("DELETE FROM " + table + " WHERE account=? AND folder=? AND validity<>?", address, folder, data.validity);
      }
      if (!q.filter && !q.query) {
        sql("DELETE FROM headers WHERE account=? AND folder=? AND uid>=? AND uid<?",
          address, folder, data.next || 0, q.before || 4294967296);
      }
      for (const m of data.messages) {
        const search = [m.subject, m.sender, m.address, m.preview].join(" ").toLowerCase();
        const json = JSON.stringify({ ...m, search });
        sql("INSERT OR REPLACE INTO headers VALUES(?,?,?,?,?,?,?,?)", address, folder, m.uid, m.validity,
          m.date, now, json, new TextEncoder().encode(json).length);
      }
      if (!q.filter && !q.query) {
        sql(`DELETE FROM bodies WHERE account=? AND folder=? AND uid>=? AND uid<?
          AND uid NOT IN (SELECT uid FROM headers WHERE account=? AND folder=?)`,
          address, folder, data.next || 0, q.before || 4294967296, address, folder);
      }
      trim("headers", 50);
    });
  }

  function body({ address, folder, uid, validity }:Key, data?:Body):Body|undefined {
    const key = [address, folder, uid, validity];
    const now = Date.now();
    if (data !== undefined) {
      const json = JSON.stringify(data);
      sql("INSERT OR REPLACE INTO bodies VALUES(?,?,?,?,?,?,?)", ...key, now, json, new TextEncoder().encode(json).length);
      trim("bodies", 100);
      return data;
    }
    const row = sql<{content:string}>("UPDATE bodies SET used=? WHERE account=? AND folder=? AND uid=? AND validity=? RETURNING content",
      now, ...key)[0];
    return row && JSON.parse(row.content);
  }

  function changed({ address, folder, uid, validity }:Key, unread?:boolean) {
    const key = [address, folder, uid, validity];
    const where = " WHERE account=? AND folder=? AND uid=? AND validity=?";
    if (typeof unread === "boolean") {
      sql("UPDATE headers SET content=json_set(content,'$.unread',json(?))" + where, JSON.stringify(unread), ...key);
    } else {
      transaction(() => {
        sql("DELETE FROM headers" + where, ...key);
        sql("DELETE FROM bodies" + where, ...key);
      });
    }
  }

  function markFolderRead(address:string,folder:string,validity:number,through:number) {
    sql("UPDATE headers SET content=json_set(content,'$.unread',json('false')) "+
      "WHERE account=? AND folder=? AND validity=? AND uid<=? AND json_extract(content,'$.unread')=1",
      address,folder,validity,through);
  }

  return {folders,forget,cached,savePage,body,changed,markFolderRead,close:()=>db.close()};
}
