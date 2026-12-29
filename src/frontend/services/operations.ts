import { signal } from "@preact/signals-core";
import type { Body, DraftFile, SavedDraft, Source } from "../../shared/contract.ts";

export class Reading {
  private readonly active=signal<{id:string;body:Body|null}>();

  begin(id:string) {
    const read = {id,body:null};
    this.active.value = read;
    return (selected:string|null, body:Body|null) => {
      if (this.active.value!==read || selected!==id) return false;
      this.active.value={id,body};
      return true;
    };
  }
  activeFor(id:string) { return this.active.value?.id===id; }
  clear() { this.active.value = undefined; }
  body(selected:string|null) { return this.active.value?.id===selected ? this.active.value.body : null; }
}

export type DraftFields=Pick<SavedDraft,"address"|"to"|"subject"|"body"|"includeOriginal">;
export interface Draft {
  fields:DraftFields;
  id:string;
  files:DraftFile[];
  missing:string[];
  persisted:boolean;
  replyID:string;
  forwardSource:Source|null;
}
