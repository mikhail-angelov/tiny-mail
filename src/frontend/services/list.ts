import { batch, computed, signal } from "@preact/signals-core";
import type { Viewport } from "./context.ts";
import type { Cursor, MailError, Message, Source, VerifiedRange } from "../../shared/contract.ts";
import { PAGE_SIZE } from "../../shared/contract.ts";

export interface ListPage {
  messages:Message[]; next:Cursor[]; cursors:Cursor[]; sources:Cursor[];
  ranges?:VerifiedRange[];
  failed?:Cursor[];
  error?:MailError|undefined;
}
export interface Chunk {
  cursor:Cursor; messages:Message[]; last?:Message;
  data:{verified?:VerifiedRange;next?:number;validity?:number|undefined}; error?:MailError|undefined; retry?:boolean;
}

export const key = (m:Source) => JSON.stringify([m.account,m.folder,m.validity,m.uid]);

// Each source advances only past the UIDs consumed by the merged page.
export function mergeChunks(cursors:Cursor[], chunks:Chunk[]):ListPage {
  const messages:Message[] = [];
  while (messages.length < PAGE_SIZE) {
    let best:Chunk|undefined;
    for (const chunk of chunks) {
      const first = chunk.messages[0];
      if (first && (!best || first.date > (best.messages[0]?.date ?? -Infinity))) best = chunk;
    }
    if (!best) break;
    const last = best.messages.shift();
    if (!last) break;
    best.last = last;
    messages.push(last);
  }
  const next = [];
  for (const c of chunks) {
    if (c.messages.length || c.retry) {
      next.push(c.last ? {...c.cursor,before:c.last.uid,validity:c.last.validity} : c.cursor);
    } else if (c.data.next) {
      next.push({...c.cursor,before:c.data.next,validity:c.data.validity});
    }
  }
  const sources = chunks.map(({cursor,data}) => ({...cursor,validity:data.validity}));
  const ranges = chunks.flatMap(c => c.data.verified ? [c.data.verified] : []);
  return {cursors,sources,messages,next,ranges,error:chunks.find(c => c.error)?.error};
}

export class MessageList {
  private readonly loaded = signal<ListPage[]>([]);
  private readonly pendingTrash = signal(new Set<string>());
  private readonly visible = computed(()=>{
    const hidden=this.pendingTrash.value;
    const rows=this.loaded.value.flatMap(page=>page.messages);
    return hidden.size ? rows.filter(m=>!hidden.has(key(m))) : rows;
  });
  private readonly highlight = signal<{ids:Set<string>;focus:string|null}>({ids:new Set(),focus:null});
  private anchor:string|null = null;
  history:(Omit<ListPage,"messages"> & {length:number})[] = [];
  start = 0;
  generation = 0;
  readonly searchText = signal("");
  readonly allAccounts = signal(true);
  get query() { return this.searchText.value.trim(); }
  get searchingAll() { return this.allAccounts.value && !!this.query; }
  get pages() { return this.loaded.value; }
  get messages() { return this.visible.value; }
  get selection() { return this.highlight.value.focus; }
  get selected() { return this.selection ? this.messages.find(m => key(m) === this.selection) : undefined; }
  get chosen() { return this.messages.filter(m=>this.includes(m)); }
  includes(m:Source) { return this.highlight.value.ids.has(key(m)); }

  select(m:Source) { this.selectMany([m]); }
  selectMany(messages:Source[],focus?:Source) {
    const ids=new Set(messages.map(key));
    this.anchor=focus && ids.has(key(focus)) ? key(focus) : ids.values().next().value ?? null;
    this.highlight.value={ids,focus:this.anchor};
  }
  toggle(m:Source) {
    const ids=new Set(this.highlight.value.ids);
    const id=key(m);
    if (!ids.delete(id)) ids.add(id);
    this.anchor=ids.has(id)?id:ids.values().next().value ?? null;
    this.highlight.value={ids,focus:this.anchor};
  }
  range(m:Source) {
    const rows=this.messages;
    const start=rows.findIndex(item=>key(item)===this.anchor);
    const end=rows.findIndex(item=>key(item)===key(m));
    if (start<0 || end<0) return this.select(m);
    const ids=new Set(rows.slice(Math.min(start,end),Math.max(start,end)+1).map(key));
    this.highlight.value={ids,focus:key(m)};
  }
  // Use visible rows on both sides of the change. Pending trash still exists
  // in the server pages until the undo period ends.
  keepPosition<T>(viewport:Viewport,change:()=>T):T {
    const rows=this.messages;
    const top=viewport.top;
    const focus=rows.findIndex(m=>key(m)===this.selection);
    const visible=focus>=0 && this.start+focus+1>top && this.start+focus<top+viewport.capacity;
    const index=visible?focus:Math.floor(top)-this.start;
    const anchor=rows[index];
    const offset=this.start+index-top;
    return batch(()=>{
      const result=change();
      const updated=this.messages;
      if (!updated.length) return result;
      const positions=new Map(updated.map((m,i)=>[key(m),i]));
      // Prefer the next surviving row, then the previous one at the end.
      if (focus>=0 && !this.selected) {
        const neighbor=rows.slice(focus+1).find(m=>positions.has(key(m))) ??
          rows.slice(0,focus).findLast(m=>positions.has(key(m)));
        if (neighbor) this.select(neighbor);
      }
      const target=visible?this.selected:anchor;
      const position=target && positions.get(key(target));
      if (position!==undefined) {
        const next=Math.max(0,this.start+position-offset);
        if (next!==top) viewport.top=next;
      }
      return result;
    });
  }

  private prune() {
    const current=this.highlight.value;
    if (!current.ids.size) return;
    const visible=new Set(this.messages.map(key));
    const ids=new Set([...current.ids].filter(id=>visible.has(id)));
    if (ids.size===current.ids.size) return;
    const focus=current.focus && ids.has(current.focus)?current.focus:ids.values().next().value ?? null;
    if (!this.anchor || !ids.has(this.anchor)) this.anchor=focus;
    this.highlight.value={ids,focus};
  }
  setPending(ids:Iterable<string>,pending:boolean) {
    const next=new Set(this.pendingTrash.value);
    for (const id of ids) {
      if (pending) next.add(id);
      else next.delete(id);
    }
    if (next.size===this.pendingTrash.value.size) return;
    batch(()=>{
      this.pendingTrash.value=next;
      if (pending) this.prune();
    });
  }
  private publish(pages:ListPage[]) {
    batch(()=>{
      this.loaded.value=pages;
      this.prune();
    });
  }
  begin(keep:boolean) {
    if (!keep) {
      this.history = [];
      this.start = 0;
      this.publish([]);
    }
    return ++this.generation;
  }
  install(page:ListPage, deep=false) {
    const old = this.messages;
    const compatible = old.every(m => page.sources.some(s => s.address===m.account && s.folder===m.folder &&
      (!s.validity || s.validity===m.validity)));
    if (deep && compatible && old.length) {
      const fresh = new Map(page.messages.map(m => [key(m),m]));
      const ranges = page.ranges ?? [];
      const pages=this.pages.map(page=>({...page}));
      for (const p of pages) {
        p.messages = p.messages.filter(m => !ranges.some(r =>
          r.address===m.account && r.folder===m.folder && r.validity===m.validity &&
          m.uid >= r.next && m.uid < (r.before ?? 2**32) && !r.uids.includes(m.uid)
        )).map(m => fresh.get(key(m)) ?? m);
      }
      // A refreshed first page may consume rows from the next one. Rebuild
      // the join only when every source reaches the old boundary or farther.
      const first = pages[0];
      if (!this.start && first && !page.error && ranges.length===1 && page.sources.length===1 &&
          ranges.every(r => !r.before && r.uids.every(uid => page.messages.some(m=>m.uid===uid))) &&
          page.next.every(n => first.next.some(prev => prev.address===n.address &&
            prev.folder===n.folder && n.before && prev.before && n.before<=prev.before))) {
        pages[0] = page;
        for (const tail of pages.slice(1)) {
          tail.messages = tail.messages.filter(m=>!fresh.has(key(m)));
        }
        if (!page.next.length && ranges[0]?.next===0) pages.length = 1;
      }
      this.publish(pages);
    } else {
      this.history = [];
      this.start = 0;
      this.publish([page]);
    }
    return !!(deep && compatible && old.length);
  }
  replaceWindow(pages:ListPage[]) {
    // The first cursor is unchanged, so previously evicted pages stay adjacent.
    this.publish(pages);
  }
  extend(page:ListPage, up:boolean) {
    let pages=[...this.pages];
    if (up) {
      const previous = this.history.pop();
      if (!previous) return;
      this.start -= previous.length;
      // A page is adjacent only if every source reaches the same boundary.
      // Rebuild the older window on demand when arrivals or deletions shift it.
      if (JSON.stringify(previous.next)!==JSON.stringify(page.next) ||
          page.sources.some(s => previous.sources.some(old => s.address===old.address &&
            s.folder===old.folder && old.validity && s.validity!==old.validity))) {
        pages = [];
      }
      pages.unshift(page);
    } else pages.push(page);
    if (pages.length > 3) {
      if (up) pages.pop();
      else {
        const first = pages.shift();
        if (!first) return;
        const {cursors,sources,next,messages} = first;
        this.history.push({cursors,sources,next,length:messages.length});
        this.start += first.messages.length;
      }
    }
    this.publish(pages);
  }
  apply(changes:Map<string,boolean|undefined>,unreadOnly:boolean) {
    if (!changes.size) return;
    this.publish(this.pages.map(page=>({...page,messages:page.messages.flatMap(m=>{
      const id=key(m);
      if (!changes.has(id)) return [m];
      const unread=changes.get(id);
      if (unread===undefined || (unreadOnly && !unread)) return [];
      return [{...m,unread}];
    })})));
  }
}
