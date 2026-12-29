import test from "node:test";
import assert from "node:assert/strict";
import { drafts } from "../src/backend/drafts.ts";

test("late picker, stale close, stale clear and mismatched submission",async () => {
  let dialog = Promise.withResolvers<string[]>();
  const d = drafts(() => dialog.promise);
  const old = d.beginDraft();
  const stale = d.pickFiles({draft:old});
  d.endDraft({draft:old});
  const draft = d.beginDraft();
  dialog.resolve(["/old"]);
  await assert.rejects(stale);
  dialog = Promise.withResolvers<string[]>();
  const late = d.pickFiles({draft});
  d.clearFiles({draft});
  dialog.resolve(["/removed"]);
  await assert.rejects(late);
  const [file] = await d.pickFiles({draft});
  assert.ok(file);
  assert.deepEqual(Object.keys(file),["id","name"]);
  d.endDraft({draft:old});
  assert.throws(() => d.clearFiles({draft:old}));
  for (const ids of [[],["other"],undefined]) assert.throws(() => d.selectedFiles(draft,ids));
  assert.deepEqual(d.selectedFiles(draft,[file.id]),["/removed"]);
});
